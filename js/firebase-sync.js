/**
 * Optional Firebase Realtime Database live sync adapter using REST + EventSource (SSE).
 * Requires zero SDK scripts: simply point to a Firebase RTDB URL and payloads
 * stay end-to-end encrypted with the same Family Room Code.
 *
 * State updates use PATCH on `/family_budget/${topicHash}.json` so lazy
 * receipt thumbnails stored at `/family_budget/${topicHash}/img/${receiptId}.json`
 * are preserved across state broadcasts.
 */

const textEncoder = new TextEncoder();

function encodeRtdbKey(rawId) {
  if (typeof rawId !== 'string') return null;
  const cleanId = rawId.trim();
  if (!cleanId) return null;
  if (/^[A-Za-z0-9_-]+$/.test(cleanId)) {
    return cleanId;
  }
  const bytes = textEncoder.encode(cleanId);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const isSafe =
      (b >= 0x30 && b <= 0x39) || // 0-9
      (b >= 0x41 && b <= 0x5a) || // A-Z
      (b >= 0x61 && b <= 0x7a) || // a-z
      b === 0x5f ||               // _
      b === 0x2d;                 // -
    if (isSafe) {
      out += String.fromCharCode(b);
    } else {
      out += `~${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export class FirebaseRtdbSync {
  constructor({ onStatus, onMessage } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onMessage = onMessage || (() => {});
    this.source = null;
    this.endpoint = null;
    this.baseUrl = null;
    this.topicHash = null;
  }

  connect(baseUrl, topicHash) {
    this.disconnect();
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean) return;
    this.baseUrl = clean;
    this.topicHash = topicHash;
    this.endpoint = `${clean}/family_budget/${topicHash}.json`;
    this.onStatus('connecting');

    try {
      const es = new EventSource(this.endpoint);
      this.source = es;

      es.onopen = () => {
        if (this.source === es) this.onStatus('live');
      };

      const handleEvent = (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          if (
            parsed &&
            typeof parsed.path === 'string' &&
            (parsed.path === '/img' || parsed.path.startsWith('/img/'))
          ) {
            return; // ignore thumbnail child writes in state SSE stream
          }
          if (parsed && typeof parsed.data === 'string') {
            this.onMessage(parsed.data);
          } else if (parsed && parsed.data && typeof parsed.data.payload === 'string') {
            this.onMessage(parsed.data.payload);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };

      es.addEventListener('put', handleEvent);
      es.addEventListener('patch', handleEvent);

      es.onerror = () => {
        if (this.source === es) {
          this.onStatus(navigator?.onLine === false ? 'offline' : 'connecting');
        }
      };
    } catch {
      this.onStatus('offline');
    }
  }

  async publish(payloadStr) {
    if (!this.endpoint) return false;
    try {
      const res = await fetch(this.endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: payloadStr, updatedAt: Date.now() }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  getThumbUrl(receiptId) {
    if (!this.baseUrl || !this.topicHash) return null;
    const safeKey = encodeRtdbKey(receiptId);
    if (!safeKey) return null;
    return `${this.baseUrl}/family_budget/${this.topicHash}/img/${safeKey}.json`;
  }

  async putThumb(receiptId, encryptedPayload) {
    const url = this.getThumbUrl(receiptId);
    if (!url || typeof encryptedPayload !== 'string' || !encryptedPayload) {
      return false;
    }
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: encryptedPayload, updatedAt: Date.now() }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async getThumb(receiptId) {
    const url = this.getThumbUrl(receiptId);
    if (!url) return null;
    try {
      const res = await fetch(url, { method: 'GET' });
      if (!res.ok) return null;
      const data = await res.json();
      if (typeof data === 'string') return data;
      if (data && typeof data.payload === 'string') return data.payload;
      return null;
    } catch {
      return null;
    }
  }

  disconnect() {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    this.endpoint = null;
    this.baseUrl = null;
    this.topicHash = null;
  }
}
