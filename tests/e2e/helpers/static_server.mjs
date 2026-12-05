import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

/**
 * Resolve a request URL pathname safely within rootDir.
 * Returns { status: 200, filePath } or { status: 400 | 403, message }.
 */
export function resolveSafePath(rootDir, rawUrl) {
  const absRoot = path.resolve(rootDir);
  const rawPathPart = String(rawUrl || '/').split('?')[0];
  let decodedRawPath;
  try {
    decodedRawPath = decodeURIComponent(rawPathPart);
  } catch {
    return { status: 400, message: 'Bad Request' };
  }

  if (decodedRawPath.includes('\0') || rawPathPart.includes('..') || decodedRawPath.includes('..')) {
    return { status: 403, message: 'Forbidden' };
  }

  let pathname;
  try {
    const urlObj = new URL(rawUrl || '/', 'http://127.0.0.1');
    pathname = decodeURIComponent(urlObj.pathname);
  } catch {
    return { status: 400, message: 'Bad Request' };
  }

  if (pathname.includes('\0') || pathname.includes('..')) {
    return { status: 403, message: 'Forbidden' };
  }

  if (pathname === '/' || pathname === '') {
    pathname = '/index.html';
  }

  const relative = pathname.replace(/^\/+/, '');
  const resolved = path.resolve(absRoot, relative);
  const rootPrefix = absRoot.endsWith(path.sep) ? absRoot : `${absRoot}${path.sep}`;

  if (resolved !== absRoot && !resolved.startsWith(rootPrefix)) {
    return { status: 403, message: 'Forbidden' };
  }

  return { status: 200, filePath: resolved };
}

export async function startStaticServer(rootDir, { host = '127.0.0.1', port = 0 } = {}) {
  const absRoot = path.resolve(rootDir);

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Method Not Allowed');
      return;
    }

    const resolved = resolveSafePath(absRoot, req.url);
    if (resolved.status !== 200) {
      res.writeHead(resolved.status, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(resolved.message);
      return;
    }

    let filePath = resolved.filePath;
    try {
      const stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': data.byteLength,
        'Cache-Control': 'no-store',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(data);
      }
    } catch (err) {
      const code = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR') ? 404 : 500;
      res.writeHead(code, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(code === 404 ? 'Not Found' : 'Internal Server Error');
    }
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
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });

  return { server, url, port: actualPort, close };
}

// Standalone CLI mode (used when pytest runs outside run.mjs)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootArg = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const srv = await startStaticServer(rootArg);
  process.stdout.write(`${JSON.stringify({ url: srv.url, port: srv.port })}\n`);
  const shutdown = async () => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
