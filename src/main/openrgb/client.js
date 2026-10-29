'use strict';

const net = require('net');
const { EventEmitter } = require('events');

const MAGIC = 'ORGB';
const HEADER_SIZE = 16;
const CLIENT_PROTOCOL = 5;

const PKT = Object.freeze({
  CONTROLLER_COUNT: 0,
  CONTROLLER_DATA: 1,
  ACK: 10,
  PROTOCOL_VERSION: 40,
  SET_CLIENT_NAME: 50,
  DEVICE_LIST_UPDATED: 100,
  UPDATE_LEDS: 1050,
  UPDATE_ZONE_LEDS: 1051,
  SET_CUSTOM_MODE: 1100,
  UPDATE_MODE: 1101,
});

/*---------------------------------------------------------------------------*\
| Курсор для разбора бинарных структур протокола OpenRGB (little-endian).     |
\*---------------------------------------------------------------------------*/
class Cursor {
  constructor(buf) {
    this.buf = buf;
    this.off = 0;
  }

  ensure(n) {
    if (this.off + n > this.buf.length) {
      throw new Error(`OpenRGB: неожиданный конец пакета (нужно ${n}, есть ${this.buf.length - this.off})`);
    }
  }

  u8() {
    this.ensure(1);
    return this.buf.readUInt8(this.off++);
  }

  u16() {
    this.ensure(2);
    const v = this.buf.readUInt16LE(this.off);
    this.off += 2;
    return v;
  }

  i32() {
    this.ensure(4);
    const v = this.buf.readInt32LE(this.off);
    this.off += 4;
    return v;
  }

  u32() {
    this.ensure(4);
    const v = this.buf.readUInt32LE(this.off);
    this.off += 4;
    return v;
  }

  skip(n) {
    this.ensure(n);
    this.off += n;
  }

  str() {
    const len = this.u16();
    if (len === 0) return '';
    this.ensure(len);
    const raw = this.buf.subarray(this.off, this.off + len);
    this.off += len;
    let end = raw.length;
    while (end > 0 && raw[end - 1] === 0) end--;
    return raw.toString('utf8', 0, end);
  }

  colors(count) {
    const out = [];
    for (let i = 0; i < count; i++) {
      this.ensure(4);
      out.push([this.buf[this.off], this.buf[this.off + 1], this.buf[this.off + 2]]);
      this.off += 4;
    }
    return out;
  }
}

/*---------------------------------------------------------------------------*\
| Кодирование структур                                                       |
\*---------------------------------------------------------------------------*/
function colorBytes(rgb) {
  return Buffer.from([rgb[0] & 0xff, rgb[1] & 0xff, rgb[2] & 0xff, 0]);
}

function packColors(colors) {
  const parts = colors.map(colorBytes);
  return Buffer.concat(parts);
}

function packMode(mode, opts, protocol) {
  const parts = [];
  const name = Buffer.from((mode.name || '') + '\0', 'utf8');
  const p = (buf) => parts.push(buf);

  p(Buffer.from([name.length & 0xff, (name.length >> 8) & 0xff]));
  p(name);

  // В протоколе 5 поле mode_value ещё передаётся, в протоколе 6+ его нет.
  if (protocol < 6) {
    const v = Buffer.alloc(4);
    v.writeInt32LE(mode.value | 0, 0);
    p(v);
  }

  const nums = [
    mode.flags | 0,
    mode.speedMin | 0,
    mode.speedMax | 0,
    mode.brightnessMin | 0,
    mode.brightnessMax | 0,
    mode.colorsMin | 0,
    mode.colorsMax | 0,
    opts.speed | 0,
    opts.brightness | 0,
    opts.direction | 0,
    mode.colorMode | 0,
  ];
  for (const n of nums) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0, 0);
    p(b);
  }

  const colors = opts.colors || [];
  const cb = Buffer.alloc(2);
  cb.writeUInt16LE(colors.length, 0);
  p(cb);
  p(packColors(colors));

  return Buffer.concat(parts);
}

function clamp(value, min, max) {
  if (min > max) return value;
  return Math.min(max, Math.max(min, value));
}

/*---------------------------------------------------------------------------*\
| Разбор данных контроллера                                                  |
\*---------------------------------------------------------------------------*/
function parseMode(c) {
  const name = c.str();
  const value = c.i32();
  const flags = c.u32();
  const speedMin = c.u32();
  const speedMax = c.u32();
  const brightnessMin = c.u32();
  const brightnessMax = c.u32();
  const colorsMin = c.u32();
  const colorsMax = c.u32();
  const speed = c.u32();
  const brightness = c.u32();
  const direction = c.u32();
  const colorMode = c.u32();
  const numColors = c.u16();
  const colors = c.colors(numColors);
  return {
    name,
    value,
    flags,
    speedMin,
    speedMax,
    brightnessMin,
    brightnessMax,
    colorsMin,
    colorsMax,
    speed,
    brightness,
    direction,
    colorMode,
    colors,
  };
}

function parseZone(c) {
  const name = c.str();
  const type = c.i32();
  const ledsMin = c.u32();
  const ledsMax = c.u32();
  const ledsCount = c.u32();

  const matrixLen = c.u16();
  if (matrixLen > 0) c.skip(matrixLen);

  const numSegments = c.u16();
  const segments = [];
  for (let i = 0; i < numSegments; i++) {
    segments.push({
      name: c.str(),
      type: c.i32(),
      start: c.u32(),
      ledsCount: c.u32(),
    });
  }

  const flags = c.u32();
  return { name, type, ledsMin, ledsMax, ledsCount, segments, flags };
}

function parseDevice(buf, protocol) {
  const c = new Cursor(buf);
  c.u32(); // data_size
  const type = c.i32();
  const name = c.str();
  const vendor = protocol >= 1 ? c.str() : '';
  const description = c.str();
  const version = c.str();
  const serial = c.str();
  const location = c.str();

  const numModes = c.u16();
  const activeMode = c.i32();
  const modes = [];
  for (let i = 0; i < numModes; i++) modes.push(parseMode(c));

  const numZones = c.u16();
  const zones = [];
  for (let i = 0; i < numZones; i++) {
    const zone = parseZone(c);
    zone.index = i;
    zones.push(zone);
  }

  const numLeds = c.u16();
  const leds = [];
  for (let i = 0; i < numLeds; i++) {
    leds.push({ name: c.str(), value: protocol < 6 ? c.u32() : i });
  }

  const numColors = c.u16();
  const colors = c.colors(numColors);

  const ledDisplayNames = [];
  if (protocol >= 5 && c.off < buf.length) {
    const numNames = c.u16();
    for (let i = 0; i < numNames; i++) ledDisplayNames.push(c.str());
  }

  let flags = 0;
  if (protocol >= 5 && c.off + 4 <= buf.length) {
    flags = c.u32();
  }

  return {
    type,
    name,
    vendor,
    description,
    version,
    serial,
    location,
    activeMode,
    modes,
    zones,
    leds,
    colors,
    ledDisplayNames,
    flags,
  };
}

/*---------------------------------------------------------------------------*\
| Клиент                                                                    |
\*---------------------------------------------------------------------------*/
class OpenRGBClient extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 6742, name = 'Lamp RGB' } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.name = name;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.connected = false;
    this.protocol = CLIENT_PROTOCOL;
    this.controllers = [];
  }

  connect(timeoutMs = 4000) {
    if (this.socket) this.close();

    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      socket.setNoDelay(true);

      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`OpenRGB SDK: таймаут подключения к ${this.host}:${this.port}`));
      }, timeoutMs);

      socket.once('connect', async () => {
        clearTimeout(timer);
        this.connected = true;
        try {
          await this.handshake();
          this.send(PKT.SET_CLIENT_NAME, 0, Buffer.from(this.name + '\0', 'utf8'));
          resolve(this);
        } catch (err) {
          reject(err);
        }
      });

      socket.on('data', (chunk) => this._onData(chunk));

      socket.on('error', (err) => {
        if (!this.connected) {
          clearTimeout(timer);
          reject(err);
        }
        this.emit('error', err);
      });

      socket.on('close', () => {
        this.connected = false;
        this._failWaiters(new Error('OpenRGB SDK: соединение закрыто'));
        this.emit('disconnected');
      });
    });
  }

  close() {
    if (this.socket) {
      this.socket.removeAllListeners('close');
      this.socket.destroy();
      this.socket = null;
    }
    this.connected = false;
    this._failWaiters(new Error('OpenRGB SDK: клиент закрыт'));
  }

  async handshake() {
    const reply = await this._request(
      PKT.PROTOCOL_VERSION,
      0,
      (() => {
        const b = Buffer.alloc(4);
        b.writeUInt32LE(CLIENT_PROTOCOL, 0);
        return b;
      })(),
    );
    const serverMax = reply.readUInt32LE(0);
    this.protocol = Math.min(serverMax, CLIENT_PROTOCOL);
  }

  async loadDevices() {
    const countBuf = await this._request(PKT.CONTROLLER_COUNT, 0, Buffer.alloc(0));
    const count = countBuf.readUInt32LE(0);

    const controllers = [];
    for (let i = 0; i < count; i++) {
      const version = Buffer.alloc(4);
      version.writeUInt32LE(this.protocol, 0);
      const data = await this._request(PKT.CONTROLLER_DATA, i, version);
      const device = parseDevice(data, this.protocol);
      device.index = i;
      controllers.push(device);
    }

    this.controllers = controllers;
    return controllers;
  }

  /*-- низкий уровень ------------------------------------------------------*/

  send(pktId, devId, payload = Buffer.alloc(0)) {
    if (!this.socket || !this.socket.writable) {
      throw new Error('OpenRGB SDK: нет соединения');
    }
    const header = Buffer.alloc(HEADER_SIZE);
    header.write(MAGIC, 0, 'ascii');
    header.writeUInt32LE(devId >>> 0, 4);
    header.writeUInt32LE(pktId >>> 0, 8);
    header.writeUInt32LE(payload.length, 12);
    this.socket.write(header);
    if (payload.length) this.socket.write(payload);
  }

  _onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;

    while (this.buffer.length >= HEADER_SIZE) {
      if (this.buffer.toString('ascii', 0, 4) !== MAGIC) {
        this.emit('error', new Error('OpenRGB SDK: неверная сигнатура пакета'));
        this.buffer = Buffer.alloc(0);
        return;
      }

      const devId = this.buffer.readUInt32LE(4);
      const pktId = this.buffer.readUInt32LE(8);
      const size = this.buffer.readUInt32LE(12);

      if (this.buffer.length < HEADER_SIZE + size) return;

      const data = this.buffer.subarray(HEADER_SIZE, HEADER_SIZE + size);
      this.buffer = this.buffer.subarray(HEADER_SIZE + size);
      this._dispatch({ devId, pktId, data });
    }
  }

  _dispatch(packet) {
    if (packet.pktId === PKT.DEVICE_LIST_UPDATED) {
      this.emit('devicesChanged');
      return;
    }

    if (packet.pktId === PKT.ACK) {
      if (packet.data.length >= 8) {
        const ackedId = packet.data.readUInt32LE(0);
        const status = packet.data.readUInt32LE(4);
        if (status !== 0) {
          this.emit('ackError', { ackedId, status });
        }
      }
    }

    const idx = this.waiters.findIndex(
      (w) => w.pktId === packet.pktId && (w.devId === null || w.devId === packet.devId),
    );

    if (idx === -1) return;
    const waiter = this.waiters.splice(idx, 1)[0];
    clearTimeout(waiter.timer);
    waiter.resolve(packet.data);
  }

  _waitFor(pktId, devId, timeoutMs) {
    return new Promise((resolve, reject) => {
      const waiter = {
        pktId,
        devId,
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i !== -1) this.waiters.splice(i, 1);
          reject(new Error(`OpenRGB SDK: таймаут пакета ${pktId} для устройства ${devId}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  _failWaiters(err) {
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  async _request(pktId, devId, payload, timeoutMs = 4000) {
    const promise = this._waitFor(pktId, devId, timeoutMs);
    this.send(pktId, devId, payload);
    return promise;
  }

  /*-- операции ------------------------------------------------------------*/

  /* На протоколе 5 сервер не присылает ACK (он появился в протоколе 6),
     поэтому команды отправляются без ожидания подтверждения. */
  async _command(pktId, devId, payload) {
    if (this.protocol >= 6) {
      const ack = this._waitFor(PKT.ACK, devId, 4000);
      this.send(pktId, devId, payload);
      const data = await ack;
      if (data.length >= 8 && data.readUInt32LE(4) !== 0) {
        throw new Error(`OpenRGB: команда ${pktId} отклонена (код ${data.readUInt32LE(4)})`);
      }
      return;
    }
    this.send(pktId, devId, payload);
  }

  async updateZoneLEDs(devId, zoneIndex, colors) {
    const head = Buffer.alloc(10);
    const size = 10 + colors.length * 4;
    head.writeUInt32LE(size, 0);
    head.writeUInt32LE(zoneIndex, 4);
    head.writeUInt16LE(colors.length, 8);
    await this._command(PKT.UPDATE_ZONE_LEDS, devId, Buffer.concat([head, packColors(colors)]));
  }

  async updateLEDs(devId, colors) {
    const head = Buffer.alloc(6);
    const size = 6 + colors.length * 4;
    head.writeUInt32LE(size, 0);
    head.writeUInt16LE(colors.length, 4);
    await this._command(PKT.UPDATE_LEDS, devId, Buffer.concat([head, packColors(colors)]));
  }

  async updateMode(devId, modeIndex, mode, opts) {
    const modeData = packMode(mode, opts, this.protocol);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(8 + modeData.length, 0);
    head.writeInt32LE(modeIndex, 4);
    await this._command(PKT.UPDATE_MODE, devId, Buffer.concat([head, modeData]));
  }

  async setCustomMode(devId) {
    await this._command(PKT.SET_CUSTOM_MODE, devId, Buffer.alloc(0));
  }
}

module.exports = {
  OpenRGBClient,
  PKT,
  CLIENT_PROTOCOL,
  clamp,
};
