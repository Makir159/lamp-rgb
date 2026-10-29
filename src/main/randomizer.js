'use strict';

/*---------------------------------------------------------------------------*\
| Рандомайзер режимов: выбирает эффект, палитру, скорость и раскладывает      |
| цвета по зонам всех контроллеров OpenRGB.                                   |
\*---------------------------------------------------------------------------*/

const PALETTES = [
  { name: 'Неон', colors: [[255, 45, 149], [0, 229, 255], [122, 0, 255]] },
  { name: 'Закат', colors: [[255, 122, 0], [255, 45, 85], [122, 31, 255]] },
  { name: 'Лёд', colors: [[0, 212, 255], [127, 231, 255], [77, 107, 255]] },
  { name: 'Кислота', colors: [[166, 255, 0], [0, 255, 163], [0, 255, 234]] },
  { name: 'Лаванда', colors: [[179, 136, 255], [225, 190, 231], [124, 77, 255]] },
  { name: 'Тёплый ламповый', colors: [[255, 179, 71], [255, 216, 155], [255, 140, 66]] },
  { name: 'Изумруд', colors: [[0, 255, 157], [0, 184, 148], [110, 231, 183]] },
  { name: 'Кровь дракона', colors: [[255, 30, 30], [255, 107, 0], [255, 204, 0]] },
  { name: 'Океан', colors: [[0, 102, 255], [0, 212, 255], [0, 31, 84]] },
  { name: 'Розовый кварц', colors: [[255, 158, 205], [255, 209, 220], [199, 125, 255]] },
  { name: 'Матрица', colors: [[0, 255, 65], [0, 143, 17], [127, 255, 0]] },
  { name: 'Северное сияние', colors: [[0, 255, 163], [123, 47, 247], [0, 194, 255]] },
  { name: 'Белый шум', colors: [[255, 255, 255], [154, 165, 177], [74, 85, 104]] },
  { name: 'Манго', colors: [[255, 196, 0], [255, 87, 34], [233, 30, 99]] },
  { name: 'Глубокий космос', colors: [[88, 24, 255], [0, 229, 255], [255, 0, 200]] },
];

const MODE_BLACKLIST = new Set(['Off', 'Music']);
const MODE_WEIGHTS = {
  Direct: 3,
  Static: 2,
  Breathing: 2,
  Wave: 2,
  Neon: 2,
  Rainbow: 2,
  'Spectrum Cycle': 2,
  Water: 1,
  Spring: 1,
  Strobe: 1,
  Scan: 1,
  Stack: 1,
  Cram: 1,
};

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function randomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function weightedPick(items, weightFn) {
  const weights = items.map(weightFn);
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return randomItem(items);
  let roll = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return items[i];
  }
  return items[items.length - 1];
}

function lerpColor(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function gradient(palette, count, offset = 0) {
  if (count <= 0) return [];
  const rotated = palette.slice();
  const shift = ((offset % rotated.length) + rotated.length) % rotated.length;
  for (let i = 0; i < shift; i++) rotated.push(rotated.shift());

  const out = [];
  const segments = rotated.length - 1;
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : (i / (count - 1)) * segments;
    const idx = Math.floor(t);
    const frac = t - idx;
    const a = rotated[Math.min(rotated.length - 1, idx)];
    const b = rotated[Math.min(rotated.length - 1, idx + 1)];
    out.push(lerpColor(a, b, frac));
  }
  return out;
}

function scaleColor(rgb, factor) {
  return [
    clamp(Math.round(rgb[0] * factor), 0, 255),
    clamp(Math.round(rgb[1] * factor), 0, 255),
    clamp(Math.round(rgb[2] * factor), 0, 255),
  ];
}

function toHex([r, g, b]) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickSpeed(mode) {
  const { speedMin, speedMax } = mode;
  if (speedMin === speedMax) return speedMin;
  // У ASRock диапазон перевёрнут: 255 — медленно, 0 — быстро.
  if (speedMin > speedMax) return randInt(32, 224);
  return randInt(speedMin, speedMax);
}

function pickBrightness(mode) {
  if (mode.brightnessMax <= mode.brightnessMin) return mode.brightness;
  const lo = mode.brightnessMin;
  const hi = mode.brightnessMax;
  return randInt(Math.max(lo, Math.ceil(hi * 0.55)), hi);
}

function pickDirection(mode) {
  // MODE_FLAG_HAS_DIRECTION_LR = 2, UD = 4, HV = 8
  if (mode.flags & 2) return Math.random() < 0.5 ? 0 : 1;
  if (mode.flags & 4) return Math.random() < 0.5 ? 0 : 2;
  if (mode.flags & 8) return randInt(0, 2);
  return 0;
}

class Randomizer {
  constructor(client, options = {}) {
    this.client = client;
    this.options = Object.assign({ includeKeyboards: true, brightness: 0.9 }, options);
    this.lastPalette = null;
    this.lastModeByDevice = new Map();
    this.lastResult = null;
  }

  setControllers(controllers) {
    this.controllers = controllers;
  }

  activeControllers() {
    return (this.controllers || []).filter((c) => {
      if (!c.modes.length) return false;
      const isKeyboard = /keyboard|клавиатур/i.test(c.name) || c.type === 4;
      if (isKeyboard && !this.options.includeKeyboards) return false;
      return c.zones.some((z) => z.ledsCount > 0) || c.leds.length > 0;
    });
  }

  choosePalette() {
    const pool = PALETTES.filter((p) => p.name !== (this.lastPalette && this.lastPalette.name));
    return randomItem(pool.length ? pool : PALETTES);
  }

  chooseMode(controller) {
    const last = this.lastModeByDevice.get(controller.index);
    const candidates = controller.modes.filter(
      (m) => !MODE_BLACKLIST.has(m.name) && m.name !== last && !/^off$/i.test(m.name),
    );
    const pool = candidates.length ? candidates : controller.modes.filter((m) => m.name !== 'Off');
    if (!pool.length) return null;
    return weightedPick(pool, (m) => MODE_WEIGHTS[m.name] || 1);
  }

  buildZoneColors(controller, mode, palette, brightnessFactor) {
    const zones = controller.zones.filter((z) => z.ledsCount > 0);
    const result = [];

    if (!zones.length && controller.leds.length) {
      const colors = gradient(palette, controller.leds.length).map((c) => scaleColor(c, brightnessFactor));
      result.push({ zone: null, colors });
      return result;
    }

    zones.forEach((zone, zoneIdx) => {
      const colors = gradient(palette, zone.ledsCount, zoneIdx % palette.length).map((c) =>
        scaleColor(c, brightnessFactor),
      );
      result.push({ zone, colors });
    });

    return result;
  }

  async apply() {
    if (!this.client || !this.client.connected) {
      throw new Error('OpenRGB не подключён');
    }

    const controllers = this.activeControllers();
    if (!controllers.length) {
      throw new Error('Не найдено ни одного устройства с подсветкой');
    }

    const palette = this.choosePalette();
    const applied = [];

    for (const controller of controllers) {
      const mode = this.chooseMode(controller);
      if (!mode) continue;

      const modeIndex = controller.modes.indexOf(mode);
      const brightness = pickBrightness(mode);
      const speed = pickSpeed(mode);
      const brightnessFactor =
        this.options.brightness *
        (mode.brightnessMax > mode.brightnessMin ? Math.max(0.45, brightness / mode.brightnessMax) : 1);

      const zoneColors = this.buildZoneColors(controller, mode, palette.colors, brightnessFactor);

      // 1. Раскладываем цвета по зонам (ASRock берёт colors[0] каждой зоны).
      for (const entry of zoneColors) {
        if (entry.zone) {
          await this.client.updateZoneLEDs(controller.index, entry.zone.index, entry.colors);
        }
      }

      // 2. Включаем выбранный эффект.
      await this.client.updateMode(controller.index, modeIndex, mode, {
        speed,
        brightness,
        direction: pickDirection(mode),
        colors: [],
      });

      // 3. Для Direct нужен отдельный проход по всем LED — получается градиент.
      if (mode.name === 'Direct' || mode.name === 'Custom') {
        const flat = zoneColors.flatMap((entry) => entry.colors);
        if (flat.length) await this.client.updateLEDs(controller.index, flat);
      } else if (!controller.zones.some((z) => z.ledsCount > 0) && zoneColors[0]) {
        await this.client.updateLEDs(controller.index, zoneColors[0].colors);
      }

      this.lastModeByDevice.set(controller.index, mode.name);

      applied.push({
        device: controller.name,
        mode: mode.name,
        speed: mode.speedMin === mode.speedMax ? null : speed,
      });
    }

    if (!applied.length) throw new Error('Не удалось подобрать режим');

    this.lastPalette = palette;

    // Цвет для свечения лампы: самый насыщенный из палитры.
    const score = (c) => (Math.max(...c) - Math.min(...c)) * (Math.max(...c) / 255);
    const glow = palette.colors.reduce((best, c) => (score(c) > score(best) ? c : best));

    const result = {
      palette: palette.name,
      paletteColors: palette.colors.map(toHex),
      glow: toHex(glow),
      devices: applied,
      at: Date.now(),
    };

    this.lastResult = result;
    return result;
  }
}

module.exports = { Randomizer, PALETTES, toHex };
