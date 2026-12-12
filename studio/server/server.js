// HTTP (static files) + WebSocket (engine sessions), loopback only.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Session } from './session.js';
import { acceptWebSocket } from './ws.js';

const studioDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(studioDir, 'web');
const designDir = path.resolve(studioDir, '..', 'design');
const MAX_SESSIONS = 4;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.pgn': 'application/x-chess-pgn; charset=utf-8',
};

/** Map a URL path to a file under web/ or the shared design/ assets. */
export function resolveAsset(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const isDesign = decoded.startsWith('/design/');
  const base = isDesign ? designDir : webDir;
  const relative = isDesign ? decoded.slice('/design/'.length) : decoded.slice(1) || 'index.html';
  const file = path.resolve(base, relative);
  if (!file.startsWith(base + path.sep) || !TYPES[path.extname(file)]) return null;
  return file;
}

export function createStudioServer(registry) {
  const sessions = new Set();

  // Reject foreign Host/Origin so other web pages (or DNS rebinding) cannot
  // drive the engine.
  const allowedHosts = () => {
    const { port } = server.address();
    return [`127.0.0.1:${port}`, `localhost:${port}`];
  };

  const server = createServer(async (request, response) => {
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
      'Cache-Control': 'no-cache',
    };
    const reply = (status, text) => {
      response.writeHead(status, { ...headers, 'Content-Type': 'text/plain' });
      response.end(text);
    };
    if (!allowedHosts().includes(request.headers.host)) return reply(403, 'Forbidden');
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, 'Method not allowed');

    const file = resolveAsset(request.url.split(/[?#]/)[0]);
    const info = file && (await stat(file).catch(() => null));
    if (!info?.isFile()) return reply(404, 'Not found');
    response.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)], 'Content-Length': info.size });
    if (request.method === 'HEAD') return response.end();
    createReadStream(file).pipe(response);
  });

  server.on('upgrade', (request, socket) => {
    const hosts = allowedHosts();
    const { host, origin } = request.headers;
    // Browsers always send Origin; command-line clients may omit it.
    const foreign = !hosts.includes(host) || (origin && !hosts.some((h) => origin === `http://${h}`));
    if (request.url !== '/ws' || foreign) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    if (sessions.size >= MAX_SESSIONS) {
      socket.end('HTTP/1.1 503 Too many sessions\r\n\r\n');
      return;
    }
    const connection = acceptWebSocket(request, socket);
    if (!connection) return;
    const session = new Session(connection, registry);
    sessions.add(session);
    connection.on('close', () => sessions.delete(session));
  });

  return {
    server,
    listen: (port) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server.address().port));
      }),
    async close() {
      await Promise.all(
        [...sessions].map(async (session) => {
          await session.dispose();
          session.socket.close(1001);
        }),
      );
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
