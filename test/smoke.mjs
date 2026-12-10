/**
 * M0 smoke test: pairing, allowlist, on/off switch and message forwarding,
 * all against a local fake Telegram API. No token, no network, no DSH.
 *
 * Run: node test/smoke.mjs
 */

import assert from 'node:assert/strict';
import { Bridge } from '../src/bridge.js';
import { TelegramApi } from '../src/telegram.js';
import { startFakeTelegram } from './fake-telegram.mjs';

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error?.message ?? error}`);
    throw error;
  }
}

const fake = await startFakeTelegram();
const api = new TelegramApi({ token: fake.token, baseUrl: fake.url });

let persisted = 0;
const delivered = [];
const bridge = new Bridge({
  api,
  autoStart: false,
  pollIdleMs: 0,
  log: () => {},
  onUserMessage: async ({ chatId, userId, text }) => {
    delivered.push({ chatId, userId, text });
    return `recibido: ${text}`;
  },
  persist: () => {
    persisted += 1;
  },
});

const lastText = () => fake.sent.filter((m) => m.method === 'sendMessage').at(-1)?.text ?? '';
const clearSent = () => fake.sent.splice(0, fake.sent.length);

try {
  await bridge.start();

  await step('arranca sin usuarios y genera código de emparejamiento', async () => {
    assert.equal(bridge.allowlist.length, 0);
    assert.match(bridge.pairingCode ?? '', /^\d{6}$/);
    assert.equal(bridge.botUsername, 'fake_warrior_bot');
  });

  await step('rechaza un código de emparejamiento incorrecto', async () => {
    fake.pushText('/pair 000000', { userId: 999 });
    await bridge.pollOnce();
    assert.equal(bridge.allowlist.length, 0);
    assert.match(lastText(), /incorrecto/i);
  });

  await step('empareja con el código correcto y persiste', async () => {
    fake.pushText(`/pair ${bridge.pairingCode}`, { userId: 999 });
    await bridge.pollOnce();
    assert.deepEqual(bridge.allowlist, [999]);
    assert.match(lastText(), /autorizado/i);
    assert.ok(persisted >= 1, 'el estado se guardó');
    assert.equal(bridge.pairingCode, null);
  });

  await step('ignora a un usuario no autorizado', async () => {
    fake.pushText('hola', { userId: 1234 });
    await bridge.pollOnce();
    assert.match(lastText(), /no autorizado/i);
  });

  await step('con el puente apagado no entrega nada a DSH', async () => {
    clearSent();
    fake.pushText('hola', { userId: 999 });
    await bridge.pollOnce();
    assert.equal(delivered.length, 0);
    assert.match(lastText(), /apagado/i);
  });

  await step('/on enciende y permite entregar', async () => {
    fake.pushText('/on', { userId: 999 });
    await bridge.pollOnce();
    assert.equal(bridge.enabled, true);
    assert.match(lastText(), /encendido/i);

    clearSent();
    fake.pushText('hola', { userId: 999 });
    await bridge.pollOnce();
    assert.deepEqual(delivered, [{ chatId: 555, userId: 999, text: 'hola' }]);
    assert.equal(lastText(), 'recibido: hola');
  });

  await step('/whoami informa estado y sesión', async () => {
    fake.pushText('/whoami', { userId: 999 });
    await bridge.pollOnce();
    assert.match(lastText(), /usuario: 999/);
    assert.match(lastText(), /puente: encendido/);
    assert.match(lastText(), /sin enlazar/);
  });

  await step('/off vuelve a bloquear la entrega', async () => {
    fake.pushText('/off', { userId: 999 });
    await bridge.pollOnce();
    assert.equal(bridge.enabled, false);

    clearSent();
    fake.pushText('otra vez', { userId: 999 });
    await bridge.pollOnce();
    assert.equal(delivered.length, 1, 'no se entregó nada nuevo');
    assert.match(lastText(), /apagado/i);
  });

  await step('enlaza una sesión y la reporta', async () => {
    bridge.setSessionFor(555, 'session-demo');
    assert.equal(bridge.sessionFor(555), 'session-demo');
    fake.pushText('/whoami', { userId: 999 });
    await bridge.pollOnce();
    assert.match(lastText(), /sesión: session-demo/);
  });

  await step('modo seco no envía nada por la red', async () => {
    const drySentBefore = fake.sent.length;
    const dry = new Bridge({ api, autoStart: false, dryRun: true });
    await dry.start();
    const reply = await dry.send(555, 'no debería salir');
    assert.equal(reply, undefined);
    assert.equal(fake.sent.length, drySentBefore);
    await dry.stop();
  });

  await step('el estado guardado se puede recargar', async () => {
    const raw = JSON.parse(JSON.stringify(bridge.state));
    const reloaded = new Bridge({ api, autoStart: false, state: raw });
    assert.deepEqual(reloaded.allowlist, [999]);
    assert.equal(reloaded.enabled, false);
    assert.equal(reloaded.sessionFor(555), 'session-demo');
  });

  await step('stop detiene el bucle y no deja timers', async () => {
    await bridge.stop();
    assert.equal(bridge.started, false);
  });

  console.log(results.join('\n'));
  console.log(`\n${results.length} pasos OK`);
} finally {
  await fake.close();
}
