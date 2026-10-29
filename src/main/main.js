'use strict';

const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, screen } = require('electron');
const fs = require('fs');
const path = require('path');

const { OpenRGBService } = require('./openrgb/service');
const { OpenRGBClient } = require('./openrgb/client');
const { Randomizer } = require('./randomizer');

const APP_DIR = path.join(__dirname, '..', '..');
const WIN_WIDTH = 200;
const WIN_HEIGHT = 470;

let mainWindow = null;
let tray = null;
let client = null;
let service = null;
let randomizer = null;
let backendState = {
  connected: false,
  devices: [],
  lastResult: null,
  error: null,
  busy: false,
};

let settings = {
  x: null,
  y: null,
  sound: true,
  includeKeyboards: true,
};

let saveTimer = null;
let logStream = null;
let dragTimer = null;
let dragOffset = null;

/*---------------------------------------------------------------------------*\
| Настройки и лог                                                            |
\*---------------------------------------------------------------------------*/
function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    settings = Object.assign(settings, JSON.parse(raw));
  } catch {
    /* первый запуск */
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    log('Не удалось сохранить настройки:', err.message);
  }
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  console.log(line);
  try {
    if (!logStream) {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      logStream = fs.createWriteStream(path.join(app.getPath('userData'), 'lamp.log'), { flags: 'a' });
    }
    logStream.write(line + '\n');
  } catch {
    /* лог не критичен */
  }
}

/*---------------------------------------------------------------------------*\
| Окно                                                                       |
\*---------------------------------------------------------------------------*/
function defaultPosition() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + (workArea.width - WIN_WIDTH) / 2),
    y: workArea.y,
  };
}

/* Окно всегда подвешено к верхней границе того монитора, где находится шнур. */
function topYFor(x) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + WIN_WIDTH / 2), y: 0 });
  return display.workArea.y;
}

function positionIsVisible(x) {
  return screen.getAllDisplays().some((display) => {
    const a = display.workArea;
    return x + WIN_WIDTH > a.x && x < a.x + a.width;
  });
}

function createWindow() {
  const fallback = defaultPosition();
  const x = Number.isFinite(settings.x) && positionIsVisible(settings.x) ? Math.round(settings.x) : fallback.x;
  const y = topYFor(x);

  mainWindow = new BrowserWindow({
    width: WIN_WIDTH,
    height: WIN_HEIGHT,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    title: 'Шнур RGB',
    icon: path.join(APP_DIR, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (mainWindow.webContents.setBackgroundThrottling) {
    mainWindow.webContents.setBackgroundThrottling(false);
  }
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Прозрачные области не должны перехватывать клики.
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.argv.includes('--dev')) mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  /* На Windows событие 'moved' не приходит — используем 'move' с задержкой,
     чтобы не писать файл на каждый пиксель перетаскивания. */
  mainWindow.on('move', () => {
    if (!mainWindow) return;
    const [wx, wy] = mainWindow.getPosition();
    settings.x = wx;
    settings.y = wy;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 450);
  });

  mainWindow.on('closed', () => {
    if (dragTimer) {
      clearInterval(dragTimer);
      dragTimer = null;
    }
    mainWindow = null;
  });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/*---------------------------------------------------------------------------*\
| Трей и меню                                                                |
\*---------------------------------------------------------------------------*/
function trayIcon() {
  const iconPath = path.join(APP_DIR, 'assets', 'tray.png');
  if (fs.existsSync(iconPath)) {
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) return image;
  }
  return nativeImage.createEmpty();
}

function rebuildTrayMenu() {
  if (!tray) return;

  const status = backendState.connected
    ? `OpenRGB: подключено (${backendState.devices.length} устр.)`
    : 'OpenRGB: нет связи';

  const menu = Menu.buildFromTemplate([
    { label: 'Дёрнуть верёвочку', click: () => triggerFromTray() },
    { label: status, enabled: false },
    { type: 'separator' },
    {
      label: 'Звук',
      type: 'checkbox',
      checked: settings.sound,
      click: (item) => {
        settings.sound = item.checked;
        saveSettings();
        sendToRenderer('lamp:settings', { sound: settings.sound });
      },
    },
    {
      label: 'Менять подсветку клавиатуры',
      type: 'checkbox',
      checked: settings.includeKeyboards,
      click: (item) => {
        settings.includeKeyboards = item.checked;
        saveSettings();
        if (randomizer) randomizer.options.includeKeyboards = settings.includeKeyboards;
      },
    },
    { type: 'separator' },
    { label: 'Переподключить OpenRGB', click: () => connectBackend(true) },
    { label: 'По центру сверху', click: () => centerWindow() },
    { label: 'Показать / скрыть', click: toggleWindow },
    { type: 'separator' },
    { label: 'Выход', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
}

function setupTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('Шнур RGB — дёрни за верёвочку');
  tray.on('click', () => toggleWindow());
  rebuildTrayMenu();
}

function toggleWindow() {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
}

function centerWindow() {
  if (!mainWindow) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  const { x } = defaultPosition();
  mainWindow.setPosition(x, topYFor(x));
  settings.x = x;
  settings.y = topYFor(x);
  saveSettings();
}

/*---------------------------------------------------------------------------*\
| Бэкенд OpenRGB                                                             |
\*---------------------------------------------------------------------------*/
async function connectBackend(force = false) {
  if (backendState.busy && !force) return;
  backendState.busy = true;
  backendState.error = null;

  try {
    if (!service) service = new OpenRGBService({ appDir: APP_DIR, log });

    if (!service.available) {
      throw new Error('OpenRGB.exe не найден. Положите портативный OpenRGB в vendor/OpenRGB');
    }

    await service.ensure();

    if (!client) {
      client = new OpenRGBClient({ name: 'Lamp RGB' });
      client.on('devicesChanged', () => {
        log('OpenRGB: список устройств изменился, перечитываю');
        refreshDevices().catch((err) => log('Ошибка обновления списка:', err.message));
      });
      client.on('disconnected', () => {
        backendState.connected = false;
        rebuildTrayMenu();
        sendToRenderer('backend:status', publicState());
      });
      client.on('ackError', (e) => log(`OpenRGB ACK error: команда ${e.ackedId}, код ${e.status}`));
      client.on('error', (err) => log('OpenRGB client error:', err.message));
    }

    if (!client.connected) {
      await client.connect(5000);
      log('OpenRGB: подключено');
    }

    if (!randomizer) {
      randomizer = new Randomizer(client, { includeKeyboards: settings.includeKeyboards });
    } else {
      randomizer.options.includeKeyboards = settings.includeKeyboards;
    }

    await refreshDevices();

    backendState.connected = true;
    backendState.error = null;
  } catch (err) {
    backendState.connected = false;
    backendState.error = err.message;
    log('Ошибка подключения к OpenRGB:', err.message);
  } finally {
    backendState.busy = false;
    rebuildTrayMenu();
    sendToRenderer('backend:status', publicState());
  }
}

async function refreshDevices() {
  if (!client || !client.connected) return;
  const controllers = await client.loadDevices();
  randomizer.setControllers(controllers);
  backendState.devices = controllers.map((c) => ({
    name: c.name,
    zones: c.zones.filter((z) => z.ledsCount > 0).map((z) => `${z.name} (${z.ledsCount})`),
    modes: c.modes.length,
  }));
  sendToRenderer('backend:status', publicState());
}

function publicState() {
  return {
    connected: backendState.connected,
    devices: backendState.devices,
    lastResult: backendState.lastResult,
    error: backendState.error,
    busy: backendState.busy,
    settings: { sound: settings.sound, includeKeyboards: settings.includeKeyboards },
  };
}

async function triggerPull() {
  if (!client || !client.connected) {
    await connectBackend();
  }
  if (!client || !client.connected) {
    throw new Error(backendState.error || 'Нет связи с OpenRGB');
  }

  const result = await randomizer.apply();
  backendState.lastResult = result;
  sendToRenderer('backend:status', publicState());
  log(`Режим: ${result.devices.map((d) => d.mode).join(' / ')} · палитра «${result.palette}»`);
  return result;
}

async function triggerFromTray() {
  try {
    const result = await triggerPull();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('lamp:external-trigger', result);
    }
  } catch (err) {
    log('Не удалось сменить режим:', err.message);
  }
}

/*---------------------------------------------------------------------------*\
| IPC                                                                        |
\*---------------------------------------------------------------------------*/
function setupIpc() {
  ipcMain.on('lamp:set-interactive', (_event, interactive) => {
    if (!mainWindow) return;
    if (interactive) {
      mainWindow.setIgnoreMouseEvents(false);
    } else {
      mainWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  });

  /* Перетаскивание: окно висит на верхней границе экрана, поэтому двигаем
     только по горизонтали и не даём оторваться от верха. */
  ipcMain.on('lamp:drag-start', () => {
    if (!mainWindow || dragTimer) return;
    const [wx] = mainWindow.getPosition();
    const cursor = screen.getCursorScreenPoint();
    dragOffset = { x: cursor.x - wx };
    log(`Перетаскивание: старт, окно x=${wx}, курсор x=${cursor.x}`);

    dragTimer = setInterval(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const point = screen.getCursorScreenPoint();
      const x = Math.round(point.x - dragOffset.x);
      mainWindow.setPosition(x, topYFor(x));
    }, 16);
  });

  ipcMain.on('lamp:drag-end', () => {
    if (dragTimer) {
      clearInterval(dragTimer);
      dragTimer = null;
    }
    dragOffset = null;
    if (mainWindow) {
      const [wx] = mainWindow.getPosition();
      log(`Перетаскивание: конец, окно x=${wx}`);
    }
  });

  ipcMain.handle('lamp:pull', async () => {
    try {
      return { ok: true, result: await triggerPull() };
    } catch (err) {
      log('Ошибка смены режима:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('lamp:get-state', () => publicState());

  ipcMain.handle('lamp:reconnect', async () => {
    await connectBackend(true);
    return publicState();
  });

  ipcMain.on('lamp:set-sound', (_event, enabled) => {
    settings.sound = Boolean(enabled);
    saveSettings();
    rebuildTrayMenu();
  });

  ipcMain.on('lamp:menu', () => {
    if (tray) tray.popUpContextMenu();
  });

  ipcMain.on('lamp:quit', () => app.quit());
}

/*---------------------------------------------------------------------------*\
| Жизненный цикл                                                             |
\*---------------------------------------------------------------------------*/
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('local.lamp.rgb');
    loadSettings();
    setupIpc();
    createWindow();
    setupTray();
    connectBackend();
  });
}

app.on('window-all-closed', () => {
  // Виджет живёт в трее: не выходим, когда окно скрыто или закрыто.
});

app.on('before-quit', () => {
  clearTimeout(saveTimer);
  saveSettings();
  if (client) client.close();
  if (service) service.stop();
});
