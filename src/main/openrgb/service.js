'use strict';

/*---------------------------------------------------------------------------*\
| Управление OpenRGB: поиск исполняемого файла, запуск локального SDK-сервера, |
| ожидание порта 6742 и выгрузка конфликтующего Polychrome RGB.                |
\*---------------------------------------------------------------------------*/

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 6742;
const POLYCHROME_PROCESS = 'AsrPolychromeRGB.exe';

function isPortOpen(host = HOST, port = PORT, timeout = 700) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function killPolychrome() {
  return new Promise((resolve) => {
    execFile('taskkill', ['/IM', POLYCHROME_PROCESS, '/F'], { windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

function waitForPort(port = PORT, host = HOST, timeoutMs = 25000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      if (await isPortOpen(host, port, 500)) return resolve(true);
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`OpenRGB не открыл порт ${port} за ${Math.round(timeoutMs / 1000)} с`));
      }
      setTimeout(tick, 400);
    };
    tick();
  });
}

function resolveOpenRGB(exeDir) {
  const override = process.env.OPENRGB_PATH;
  if (override && fs.existsSync(override)) return override;

  const candidates = [
    // упакованное приложение: resources/OpenRGB/OpenRGB.exe
    path.join(process.resourcesPath || '', 'OpenRGB', 'OpenRGB.exe'),
    // dev-режим: <project>/vendor/OpenRGB/OpenRGB Windows 64-bit/OpenRGB.exe
    path.join(exeDir, 'vendor', 'OpenRGB', 'OpenRGB Windows 64-bit', 'OpenRGB.exe'),
    path.join(exeDir, 'vendor', 'OpenRGB', 'OpenRGB.exe'),
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

class OpenRGBService {
  constructor({ appDir, log = console.log } = {}) {
    this.appDir = appDir;
    this.log = log;
    this.exePath = resolveOpenRGB(appDir);
    this.child = null;
    this.startedByUs = false;
  }

  get available() {
    return Boolean(this.exePath);
  }

  async ensure() {
    if (await isPortOpen()) {
      this.log('OpenRGB: сервер уже запущен, подключаемся к существующему');
      return { alreadyRunning: true, port: PORT };
    }

    if (!this.exePath) {
      throw new Error('Не найден OpenRGB.exe (ожидался в vendor/OpenRGB)');
    }

    const killed = await killPolychrome();
    this.log(killed ? 'Polychrome RGB остановлен' : 'Polychrome RGB не запущен');

    this.log(`Запуск OpenRGB: ${this.exePath}`);
    this.child = spawn(this.exePath, ['--server', '--noautoconnect', '--server-host', HOST, '--server-port', String(PORT)], {
      cwd: path.dirname(this.exePath),
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
    });

    this.startedByUs = true;
    this.child.on('exit', (code) => {
      this.log(`OpenRGB завершился с кодом ${code}`);
      this.child = null;
    });

    await waitForPort(PORT, HOST, 25000);
    this.log('OpenRGB: сервер слушает порт 6742');
    return { alreadyRunning: false, port: PORT };
  }

  stop() {
    if (!this.startedByUs || !this.child) return;
    try {
      this.child.kill();
    } catch (err) {
      this.log('Не удалось остановить OpenRGB:', err.message);
    }
    this.child = null;
    this.startedByUs = false;
  }
}

module.exports = { OpenRGBService, isPortOpen, killPolychrome, resolveOpenRGB, HOST, PORT };
