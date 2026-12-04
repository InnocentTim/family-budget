/**
 * End-to-end encryption for live family sync using Web Crypto API (AES-256-GCM).
 * All budget payloads are encrypted on-device with the shared Family Room Code
 * before leaving the phone, so sync relays only ever see opaque ciphertext.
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

export async function encryptPayload(roomCode, dataObj) {
  const key = await deriveAesKey(roomCode);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plaintext = encoder.encode(JSON.stringify(dataObj));
  const cipherBuf = await getSubtle().encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  const combined = new Uint8Array(iv.length + cipherBuf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipherBuf), iv.length);
  return `v1:${bytesToBase64(combined)}`;
}

export async function decryptPayload(roomCode, encoded) {
  if (typeof encoded !== 'string' || !encoded.startsWith('v1:')) {
    throw new Error('Invalid encrypted payload format.');
  }
  const key = await deriveAesKey(roomCode);
  const combined = base64ToBytes(encoded.slice(3));
  if (combined.length < 13) {
    throw new Error('Encrypted payload too short.');
  }
  const iv = combined.subarray(0, 12);
  const ciphertext = combined.subarray(12);
  const plainBuf = await getSubtle().decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return JSON.parse(decoder.decode(plainBuf));
}
