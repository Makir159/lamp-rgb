'use strict';

const { OpenRGBClient } = require('../src/main/openrgb/client');
const { Randomizer } = require('../src/main/randomizer');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const client = new OpenRGBClient({ name: 'Lamp RGB (random test)' });
  client.on('ackError', (e) => console.warn('ACK error:', e));
  await client.connect(5000);

  const randomizer = new Randomizer(client, { includeKeyboards: true });
  randomizer.setControllers(await client.loadDevices());

  for (let i = 0; i < 6; i++) {
    const result = await randomizer.apply();
    console.log(
      `#${i + 1}`,
      result.palette.padEnd(18),
      result.glow,
      '|',
      result.devices.map((d) => `${d.device.split(' ')[0]}:${d.mode}`).join(' / '),
    );
    await sleep(1200);
  }

  const check = await client.loadDevices();
  for (const c of check) {
    const mode = c.modes[c.activeMode];
    console.log(`ИТОГ ${c.name}: ${mode ? mode.name : '—'}`);
  }

  client.close();
}

main().catch((err) => {
  console.error('Ошибка:', err.message);
  process.exitCode = 1;
});
