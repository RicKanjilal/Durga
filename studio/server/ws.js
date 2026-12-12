// Minimal RFC 6455 server side (text messages only), so Studio needs no packages.

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1 << 20;
const OP = { CONT: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 };

/** Emits "message" (string) and "close". */
export class WebSocketConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.open = true;
    this._buffer = Buffer.alloc(0);
    this._fragments = [];
    this._size = 0;
    socket.on('data', (chunk) => this._receive(chunk));
    socket.on('error', () => this._closed());
    socket.on('close', () => this._closed());
    socket.on('end', () => this._closed());
  }

  send(text) {
    if (this.open) this._frame(OP.TEXT, Buffer.from(text));
  }

  close(code = 1000) {
    if (!this.open) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this._frame(OP.CLOSE, payload);
    this.socket.end();
    this._closed();
  }

  _closed() {
    if (!this.open) return;
    this.open = false;
    this.socket.destroy();
    this.emit('close');
  }

  _frame(opcode, payload) {
    const n = payload.length;
    let header;
    if (n < 126) header = Buffer.from([0x80 | opcode, n]);
    else if (n < 65536) {
      header = Buffer.from([0x80 | opcode, 126, 0, 0]);
      header.writeUInt16BE(n, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(n), 2);
    }
    this.socket.write(Buffer.concat([header, payload]));
  }

  _receive(chunk) {
    this._buffer = Buffer.concat([this._buffer, chunk]);
    while (this.open) {
      const buf = this._buffer;
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let length = buf[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buf.length < 4) return;
        length = buf.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buf.length < 10) return;
        length = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      // Clients must mask; anything else is a protocol error.
      if (!masked || (buf[0] & 0x70) !== 0) return this.close(1002);
      if (length > MAX_MESSAGE) return this.close(1009);
      if (buf.length < offset + 4 + length) return;
      const mask = buf.subarray(offset, offset + 4);
      const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this._buffer = buf.subarray(offset + 4 + length);
      this._handle(fin, opcode, payload);
    }
  }

  _handle(fin, opcode, payload) {
    if (opcode === OP.CLOSE) return this.close();
    if (opcode === OP.PING) return this._frame(OP.PONG, payload);
    if (opcode === OP.PONG) return;
    if (opcode !== OP.TEXT && opcode !== OP.CONT) return this.close(1003);
    if ((opcode === OP.CONT) !== this._fragments.length > 0) return this.close(1002);
    this._size += payload.length;
    if (this._size > MAX_MESSAGE) return this.close(1009);
    this._fragments.push(payload);
    if (!fin) return;
    const text = Buffer.concat(this._fragments).toString('utf8');
    this._fragments = [];
    this._size = 0;
    this.emit('message', text);
  }
}

/** Complete the handshake for an HTTP "upgrade" request. */
export function acceptWebSocket(request, socket) {
  const key = request.headers['sec-websocket-key'];
  if (!key || request.headers.upgrade?.toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  return new WebSocketConnection(socket);
}
