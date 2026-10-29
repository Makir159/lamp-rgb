'use strict';

/* Проверка управления: красит зоны материнки в градиент и включает Static. */

const { OpenRGBClient } = require('../src/main/openrgb/client');

const PALETTE = [
  [0, 180, 255],
  [120, 0, 255],
  [255, 0, 140],
  [255, 120, 0],
];

async function main() {
  const client = new OpenRGBClient({ name: 'Lamp RGB (test)' });
  client.on('ackError', (e) => console.warn('ACK error:', e));
  await client.connect(5000);
  const controllers = await client.loadDevices();

  for (const c of controllers) {
    if (!c.name.includes('ASRock')) continue;

    const zones = c.zones.filter((z) => z.ledsCount > 0);
    zones.forEach((z, i) => {
      z.testColors = Array.from({ length: z.ledsCount }, (_, led) => {
        const t = (led / Math.max(1, z.ledsCount - 1)) * (PALETTE.length - 1);
        const a = PALETTE[Math.floor(t)];
        const b = PALETTE[Math.min(PALETTE.length - 1, Math.floor(t) + 1)];
        const f = t - Math.floor(t);
        return [
          Math.round(a[0] + (b[0] - a[0]) * f),
          Math.round(a[1] + (b[1] - a[1]) * f),
          Math.round(a[2] + (b[2] - a[2]) * f),
        ];
      });
    });

    console.log('Зоны:', zones.map((z) => `${z.name}(${z.ledsCount})`).join(', '));

    for (const z of zones) {
      await client.updateZoneLEDs(c.index, z.index, z.testColors);
      console.log('  цвета зоны:', z.name, 'ок');
    }

    const staticMode = c.modes.find((m) => m.name === 'Static');
    const modeIdx = c.modes.indexOf(staticMode);
    await client.updateMode(c.index, modeIdx, staticMode, {
      speed: 0,
      brightness: 0,
      direction: 0,
      colors: [],
    });
    console.log('Static включён');
  }

  client.close();
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exitCode = 1;
});
