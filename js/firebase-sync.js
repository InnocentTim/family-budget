/**
 * Optional Firebase Realtime Database live sync adapter using REST + EventSource (SSE).
 * Requires zero SDK scripts: simply point to a Firebase RTDB URL and payloads
 * stay end-to-end encrypted with the same Family Room Code.
 */

export class FirebaseRtdbSync {
  constructor({ onStatus, onMessage } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onMessage = onMessage || (() => {});
    this.source = null;
    this.endpoint = null;
  }

  connect(baseUrl, topicHash) {
    this.disconnect();
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean) return;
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
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: payloadStr, updatedAt: Date.now() }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  disconnect() {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    this.endpoint = null;
  }
}
