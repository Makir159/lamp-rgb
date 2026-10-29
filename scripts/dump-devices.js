'use strict';

/* Служебный скрипт: снимает список контроллеров, зон и режимов OpenRGB.
   Запуск: node scripts/dump-devices.js [--json] */

const { OpenRGBClient } = require('../src/main/openrgb/client');

async function main() {
  const client = new OpenRGBClient({ name: 'Lamp RGB (dump)' });
  await client.connect(5000);
  const controllers = await client.loadDevices();
  client.close();

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(controllers, null, 2));
    return;
  }

  console.log(`Протокол SDK: ${client.protocol}`);
  console.log(`Контроллеров: ${controllers.length}\n`);

  for (const c of controllers) {
    console.log(`[${c.index}] ${c.name}`);
    console.log(`    производитель: ${c.vendor || '—'}`);
    console.log(`    описание:     ${c.description || '—'}`);
    console.log(`    зон: ${c.zones.length}, LED: ${c.leds.length}, режимов: ${c.modes.length}`);
    console.log(`    активный режим: ${c.modes[c.activeMode] ? c.modes[c.activeMode].name : c.activeMode}`);

    const zones = c.zones.filter((z) => z.ledsCount > 0);
    console.log(`    зоны: ${zones.map((z) => `${z.name}(${z.ledsCount})`).join(', ') || '—'}`);
    console.log(`    режимы: ${c.modes.map((m) => m.name).join(', ')}`);

    const withSpeed = c.modes.filter((m) => m.speedMax > m.speedMin);
    if (withSpeed.length) {
      console.log(`    скорости: ${withSpeed.map((m) => `${m.name}:${m.speedMin}-${m.speedMax}`).join(', ')}`);
    }
    console.log('');
  }
}

main().catch((err) => {
  console.error('Ошибка:', err.message);
  process.exitCode = 1;
});
