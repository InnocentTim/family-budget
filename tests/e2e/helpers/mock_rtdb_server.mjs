import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
});

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Local HTTP SSE + PUT/PATCH mock Firebase Realtime Database server.
 * Speaks the exact REST + EventSource protocol expected by js/firebase-sync.js:
 * - GET   /family_budget/:topicHash.json               (SSE text/event-stream or JSON)
 * - PUT   /family_budget/:topicHash.json               (replace + fanout SSE event: put)
 * - PATCH /family_budget/:topicHash.json               (shallow-merge + fanout SSE event: patch)
 * - PUT   /family_budget/:topicHash/img/:receiptId.json (store encrypted thumbnail)
 * - GET   /family_budget/:topicHash/img/:receiptId.json (fetch encrypted thumbnail)
 * - GET   /__inspect/state/:topicHash                  (test inspection endpoint)
 * - GET   /__inspect/img/:topicHash/:receiptId         (test inspection endpoint)
 * - GET   /__inspect/imgs/:topicHash                   (list stored thumb IDs for topic)
 */
export async function startMockRtdbServer({ host = '127.0.0.1', port = 0 } = {}) {
  const stateStore = new Map(); // topicHash -> parsed JSON
  const thumbStore = new Map(); // `${topicHash}/${receiptId}` -> parsed JSON
  const subscribers = new Map(); // topicHash -> Set<{ res, timer }>

  const broadcastEvent = (topicHash, eventName, data) => {
    const subs = subscribers.get(topicHash);
    if (!subs || subs.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify({ path: '/', data })}\n\n`;
    for (const sub of subs) {
      try {
        sub.res.write(frame);
      } catch {
        clearInterval(sub.timer);
        subs.delete(sub);
      }
    }
  };

  const broadcastPut = (topicHash, data) => broadcastEvent(topicHash, 'put', data);
  const broadcastPatch = (topicHash, data) => broadcastEvent(topicHash, 'patch', data);

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    // Inspection endpoint: state
    const inspectStateMatch = pathname.match(/^\/__inspect\/state\/([^/]+)$/);
    if (method === 'GET' && inspectStateMatch) {
      const topicHash = decodeURIComponent(inspectStateMatch[1]);
      const exists = stateStore.has(topicHash);
      const state = exists ? stateStore.get(topicHash) : null;
      const rawLength = exists ? JSON.stringify(state).length : 0;
      const subscriberCount = subscribers.get(topicHash)?.size || 0;
      sendJson(res, 200, { topicHash, exists, state, rawLength, subscriberCount });
      return;
    }

    // Inspection endpoint: list thumbs for a topic
    const inspectImgsMatch = pathname.match(/^\/__inspect\/imgs\/([^/]+)$/);
    if (method === 'GET' && inspectImgsMatch) {
      const topicHash = decodeURIComponent(inspectImgsMatch[1]);
      const prefix = `${topicHash}/`;
      const receiptIds = [];
      for (const key of thumbStore.keys()) {
        if (key.startsWith(prefix)) {
          receiptIds.push(key.slice(prefix.length));
        }
      }
      sendJson(res, 200, { topicHash, receiptIds });
      return;
    }

    // Inspection endpoint: single thumb
    const inspectImgMatch = pathname.match(/^\/__inspect\/img\/([^/]+)\/([^/]+)$/);
    if (method === 'GET' && inspectImgMatch) {
      const topicHash = decodeURIComponent(inspectImgMatch[1]);
      const receiptId = decodeURIComponent(inspectImgMatch[2]);
      const key = `${topicHash}/${receiptId}`;
      const exists = thumbStore.has(key);
      sendJson(res, 200, {
        topicHash,
        receiptId,
        exists,
        data: exists ? thumbStore.get(key) : null,
      });
      return;
    }

    // Thumbnail endpoint: /family_budget/:topicHash/img/:receiptId.json
    const imgMatch = pathname.match(/^\/family_budget\/([^/]+)\/img\/([^/]+)\.json$/);
    if (imgMatch) {
      const topicHash = decodeURIComponent(imgMatch[1]);
      const receiptId = decodeURIComponent(imgMatch[2]);
      const key = `${topicHash}/${receiptId}`;

      if (method === 'GET') {
        const value = thumbStore.has(key) ? thumbStore.get(key) : null;
        sendJson(res, 200, value);
        return;
      }

      if (method === 'PUT') {
        try {
          const raw = await readRequestBody(req);
          const parsed = raw ? JSON.parse(raw) : null;
          thumbStore.set(key, parsed);
          sendJson(res, 200, parsed);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
        }
        return;
      }

      if (method === 'DELETE') {
        thumbStore.delete(key);
        sendJson(res, 200, null);
        return;
      }
    }

    // State endpoint: /family_budget/:topicHash.json
    const stateMatch = pathname.match(/^\/family_budget\/([^/]+)\.json$/);
    if (stateMatch) {
      const topicHash = decodeURIComponent(stateMatch[1]);

      if (method === 'GET') {
        const accept = String(req.headers.accept || '');
        const stored = stateStore.has(topicHash) ? stateStore.get(topicHash) : null;

        if (accept.includes('text/event-stream')) {
          res.writeHead(200, {
            ...CORS_HEADERS,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          // Flush initial put event immediately so EventSource.onopen fires and late joiners get state
          res.write(`event: put\ndata: ${JSON.stringify({ path: '/', data: stored })}\n\n`);

          const timer = setInterval(() => {
            try {
              res.write(': keepalive\n\n');
            } catch {
              clearInterval(timer);
            }
          }, 15000);
          timer.unref?.();

          const sub = { res, timer };
          if (!subscribers.has(topicHash)) {
            subscribers.set(topicHash, new Set());
          }
          subscribers.get(topicHash).add(sub);

          res.on('close', () => {
            clearInterval(timer);
            const set = subscribers.get(topicHash);
            if (set) {
              set.delete(sub);
              if (set.size === 0) subscribers.delete(topicHash);
            }
          });
          return;
        }

        sendJson(res, 200, stored);
        return;
      }

      if (method === 'PUT') {
        try {
          const raw = await readRequestBody(req);
          const parsed = raw ? JSON.parse(raw) : null;
          stateStore.set(topicHash, parsed);
          sendJson(res, 200, parsed);
          broadcastPut(topicHash, parsed);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
        }
        return;
      }

      if (method === 'PATCH') {
        try {
          const raw = await readRequestBody(req);
          const parsed = raw ? JSON.parse(raw) : null;
          const existing = stateStore.get(topicHash);
          const nextState =
            isPlainObject(existing) && isPlainObject(parsed)
              ? { ...existing, ...parsed }
              : parsed;
          stateStore.set(topicHash, nextState);
          sendJson(res, 200, parsed);
          broadcastPatch(topicHash, parsed);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
        }
        return;
      }

      if (method === 'DELETE') {
        stateStore.delete(topicHash);
        sendJson(res, 200, null);
        broadcastPut(topicHash, null);
        return;
      }
    }

    sendJson(res, 404, { error: 'Not Found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  let closed = false;
  const close = () =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      for (const subs of subscribers.values()) {
        for (const sub of subs) {
          clearInterval(sub.timer);
          try {
            sub.res.end();
          } catch {
            // ignore
          }
        }
        subs.clear();
      }
      subscribers.clear();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });

  return { server, url, port: actualPort, stateStore, thumbStore, close };
}

// Standalone CLI mode (used when pytest runs outside run.mjs)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const srv = await startMockRtdbServer();
  process.stdout.write(`${JSON.stringify({ url: srv.url, port: srv.port })}\n`);
  const shutdown = async () => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
