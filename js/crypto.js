/**
 * End-to-end encryption for live family sync using Web Crypto API (AES-256-GCM).
 * All budget payloads and receipt thumbnails are encrypted on-device with the
 * shared Family Room Code before leaving the phone, so sync relays only ever
 * see opaque ciphertext.
 *
 * Formats:
 *  - `v2:<base64>` : gzip-compressed JSON + AES-256-GCM (default when supported)
 *  - `v1:<base64>` : plain UTF-8 JSON + AES-256-GCM (legacy / fallback)
 *  - `b1:<base64>` : raw binary bytes + AES-256-GCM (compact thumbnail sync)
 */

const SALT_PREFIX = 'family-budget-e2ee-v1:';
const PBKDF2_ITERATIONS = 100000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function getSubtle() {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API is unavailable (HTTPS required).');
  }
  return globalThis.crypto.subtle;
}

export function normalizeRoomCode(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
}

export function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += alphabet[bytes[i] % alphabet.length];
    part2 += alphabet[bytes[i + 4] % alphabet.length];
  }
  return `FAM-${part1}-${part2}`;
}

export async function deriveTopicHash(roomCode) {
  const normalized = normalizeRoomCode(roomCode);
  const digest = await getSubtle().digest(
    'SHA-256',
    encoder.encode(`${SALT_PREFIX}topic:${normalized}`)
  );
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const keyCache = new Map();

async function deriveAesKey(roomCode) {
  const normalized = normalizeRoomCode(roomCode);
  if (keyCache.has(normalized)) {
    return keyCache.get(normalized);
  }
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    encoder.encode(normalized),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const aesKey = await subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode(`${SALT_PREFIX}key:${normalized}`),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  keyCache.set(normalized, aesKey);
  return aesKey;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function supportsGzipStreams() {
  return (
    typeof globalThis.CompressionStream === 'function' &&
    typeof globalThis.DecompressionStream === 'function'
  );
}

async function transformStreamBytes(bytes, stream) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writeAll = async () => {
    try {
      await writer.write(bytes);
      await writer.close();
    } catch (err) {
      try {
        await writer.abort(err);
      } catch {
        // ignore abort error
      }
      throw err;
    }
  };

  const readAll = async () => {
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  };

  const [, result] = await Promise.all([writeAll(), readAll()]);
  return result;
}

async function gzipBytes(bytes) {
  return transformStreamBytes(bytes, new globalThis.CompressionStream('gzip'));
}

async function gunzipBytes(bytes) {
  return transformStreamBytes(bytes, new globalThis.DecompressionStream('gzip'));
}

async function encryptRawBytes(roomCode, uint8Bytes) {
  const key = await deriveAesKey(roomCode);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const cipherBuf = await getSubtle().encrypt(
    { name: 'AES-GCM', iv },
    key,
    uint8Bytes
  );
  const combined = new Uint8Array(iv.length + cipherBuf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipherBuf), iv.length);
  return combined;
}

async function decryptRawBytes(roomCode, combinedBytes) {
  if (combinedBytes.length < 28) {
    throw new Error('Encrypted payload too short.');
  }
  const key = await deriveAesKey(roomCode);
  const iv = combinedBytes.subarray(0, 12);
  const ciphertext = combinedBytes.subarray(12);
  const plainBuf = await getSubtle().decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return new Uint8Array(plainBuf);
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected Uint8Array, ArrayBuffer, or ArrayBufferView.');
}

export async function encryptPayload(roomCode, dataObj, options = {}) {
  const jsonBytes = encoder.encode(JSON.stringify(dataObj));
  const shouldCompress = options?.compress !== false && supportsGzipStreams();

  if (shouldCompress) {
    try {
      const compressed = await gzipBytes(jsonBytes);
      const combined = await encryptRawBytes(roomCode, compressed);
      return `v2:${bytesToBase64(combined)}`;
    } catch {
      // Fall back to v1 uncompressed format if CompressionStream fails unexpectedly
    }
  }

  const combined = await encryptRawBytes(roomCode, jsonBytes);
  return `v1:${bytesToBase64(combined)}`;
}

export async function decryptPayload(roomCode, encoded) {
  if (typeof encoded !== 'string') {
    throw new Error('Invalid encrypted payload format.');
  }

  let version = 0;
  if (encoded.startsWith('v2:')) {
    version = 2;
  } else if (encoded.startsWith('v1:')) {
    version = 1;
  } else {
    throw new Error('Invalid encrypted payload format.');
  }

  const combined = base64ToBytes(encoded.slice(3));
  const plainBytes = await decryptRawBytes(roomCode, combined);

  if (version === 2) {
    if (typeof globalThis.DecompressionStream !== 'function') {
      throw new Error('DecompressionStream is unavailable for v2 payload.');
    }
    const decompressed = await gunzipBytes(plainBytes);
    return JSON.parse(decoder.decode(decompressed));
  }

  return JSON.parse(decoder.decode(plainBytes));
}

export async function encryptBytes(roomCode, bytes) {
  const uint8 = toUint8Array(bytes);
  const combined = await encryptRawBytes(roomCode, uint8);
  return `b1:${bytesToBase64(combined)}`;
}

export async function decryptBytes(roomCode, encoded) {
  if (typeof encoded !== 'string' || !encoded.startsWith('b1:')) {
    throw new Error('Invalid encrypted bytes format.');
  }
  const combined = base64ToBytes(encoded.slice(3));
  return decryptRawBytes(roomCode, combined);
}
