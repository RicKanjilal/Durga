// Security basics of the HTTP/WS server.
import { startServer, sleep, E, procCount } from './lib/harness.mjs';
import { request } from 'node:http';
import net from 'node:net';
const PORT = 8474;
const server = await startServer({ port: PORT, engines: [['ok', E('ok')]] });
const rec = (n, ok, d = '') => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'} ${n} ${d}`);
const raw = (text) => new Promise((resolve) => {
  const s = net.connect(PORT, '127.0.0.1', () => s.write(text));
  let buf = ''; s.on('data', (d) => (buf += d)); s.on('close', () => resolve(buf)); s.on('error', () => resolve(buf));
  setTimeout(() => { s.destroy(); resolve(buf); }, 1500);
});
const get = (path, host = `127.0.0.1:${PORT}`) => raw(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`).then((r) => r.split('\r\n')[0] + ' ' + r.length + 'B');
for (const p of ['/', '/index.html', '/js/app.js', '/design/tokens.css', '/../server/session.js', '/%2e%2e/server/session.js', '/..%2f..%2fengine/src/uci.cpp',
  '/%2e%2e%2f%2e%2e%2fengine%2fsrc%2fuci.cpp', '/design/../studio/server/main.js', '/design/%2e%2e/studio/package.json', '/design/..%2f..%2fdocs%2fUCI_CONTRACT.md',
  '//etc/passwd', '/%2fetc%2fpasswd', '/js/chess/../../../server/ws.js', '/%00.js', '/%E0%A4%A', '/design/review/bidi.mjs', '/design/review/../../.git/config',
  '/design/DESIGN.md', '/..\\..\\server\\main.js', '/js/app.js?x=../../server/main.js', '/design/', '/design/../../package.json']) {
  console.log(`GET ${p.padEnd(48)} -> ${await get(p)}`);
}
for (const host of ['evil.com', `evil.com:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, `127.0.0.1:${PORT}.evil.com`, `127.0.0.1`, '']) {
  console.log(`Host ${JSON.stringify(host).padEnd(30)} -> ${await get('/', host)}`);
}
console.log('POST ->', (await raw(`POST / HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)).split('\r\n')[0]);
const ws = (origin, host = `127.0.0.1:${PORT}`, path = '/ws') => raw(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${origin === null ? '' : `Origin: ${origin}\r\n`}\r\n`).then((r) => r.split('\r\n')[0]);
for (const [o, h, p] of [[`http://127.0.0.1:${PORT}`], [`http://localhost:${PORT}`], ['http://evil.com'], ['null'], [`http://127.0.0.1:${PORT}.evil.com`], [`https://127.0.0.1:${PORT}`], [null],
  [`http://127.0.0.1:${PORT}`, 'evil.com'], [`http://127.0.0.1:${PORT}`, undefined, '/ws?x=1'], [`http://127.0.0.1:${PORT}`, undefined, '/other']]) {
  console.log(`WS origin=${String(o).padEnd(34)} host=${String(h ?? 'ok').padEnd(9)} path=${(p ?? '/ws').padEnd(8)} -> ${await ws(o, h, p)}`);
}
// slowloris-ish / garbage
console.log('garbage request ->', JSON.stringify((await raw('\x00\x01\x02 garbage\r\n\r\n')).slice(0, 40)));
// 4 sessions without Origin held open by a non-browser client: DoS for the real UI?
const socks = [];
for (let i = 0; i < 4; i++) socks.push(net.connect(PORT, '127.0.0.1', function () { this.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`); }));
await sleep(500);
console.log('5th (browser-like) WS while 4 idle sessions are open ->', await ws(`http://127.0.0.1:${PORT}`));
socks.forEach((s) => s.destroy());
await sleep(300);
console.log('after idle sessions closed ->', await ws(`http://127.0.0.1:${PORT}`));
const bound = await new Promise((r) => { const s = net.connect(PORT, '0.0.0.0'); s.on('connect', () => { r('connect ok via 0.0.0.0 (loopback)'); s.destroy(); }); s.on('error', (e) => r(e.code)); });
console.log('listen address check:', (await import('node:child_process')).execSync(`ss -ltn 'sport = :${PORT}' | tail -n +2`).toString().trim());
await server.stop(); await sleep(500);
console.log('left', procCount('hostile.mjs'));
