/**
 * M6 test: titles for cold sessions (read from the compressed log) and the
 * stop / interrupt action.
 *
 * Run: node test/m6.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { apply } from '../index.js';
import { listSessions, readTitleFromLog } from '../src/dsh.js';
import { startFakeTelegram } from './fake-telegram.mjs';

const results = [];
const waitFor = async (predicate, timeoutMs, message) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timeout: ${message}`);
};
async function step(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error?.message ?? error}`);
    console.error(`FAIL  ${name}\n      ${error?.message ?? error}`);
    throw error;
  }
}

// --- fixture: a temp DSH_HOME with one cold session log ----------------------
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tg-home-'));
const sessionDir = path.join(fakeHome, 'sessions', '--ws--', 'session-cold-1');
fs.mkdirSync(sessionDir, { recursive: true });
const frame = (obj) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(obj), 'utf8'));
const logFile = path.join(sessionDir, 'session.v4.jsonl.zstd');
fs.writeFileSync(
  logFile,
  Buffer.concat([
    frame({ type: 'session', version: 4, id: 'session-cold-1', createdAt: 1, cwd: 'C:\\x' }),
    frame({ type: 'user/message', data: {} }),
    frame({ type: 'session/title', data: { title: 'Primer título' } }),
    frame({ type: 'turn/end', data: {} }),
    frame({ type: 'session/title', data: { title: 'Título final del log' } }),
  ]),
);
process.env.DSH_HOME = fakeHome;

// --- fake DSH Context -------------------------------------------------------
const followed = [];
const cancellations = [];
const agent = {
  status: 'running',
  session: { id: 'session-alpha' },
  followup: (message) => followed.push(message),
  cancel: (cause, options) => {
    cancellations.push({ cause, options });
    agent.status = 'idle';
  },
};
const services = {
  sessionQuery: {
    listSessions: async () => [
      { header: { id: 'session-alpha', cwd: 'C:\\trabajo\\alpha' }, updatedAt: 3000 },
      { header: { id: 'session-cold-1', cwd: 'C:\\trabajo\\frio' }, updatedAt: 2000 },
    ],
  },
  sessions: {
    // session-alpha is live but has no title event yet; session-cold-1 is cold.
    get: (id) => (id === 'session-alpha' ? { id, snapshotEvents: () => [] } : undefined),
    flush: async () => true,
  },
  sessionController: { resolveAgent: async () => ({ agent }) },
  attachments: { admitPromptContent: async (parts) => parts },
  tools: { register: () => () => {} },
};
const fakeCtx = {
  logger: () => ({ info: () => {}, warn: () => {}, debug: () => {} }),
  effect: (fn) => {
    fn();
  },
  get: (name) => services[name],
  on: () => () => {},
};

const fake = await startFakeTelegram();
const stateFile = path.join(fakeHome, 'state.json');
let bridge;
apply(fakeCtx, {
  token: fake.token,
  baseUrl: fake.url,
  stateFile,
  pollIdleMs: 50,
  onBridge: (instance) => {
    bridge = instance;
  },
});

const texts = () => fake.sent.filter((entry) => entry.method === 'sendMessage').map((entry) => entry.text ?? '');
const lastText = () => texts().at(-1) ?? '';
const lastPrompt = () => fake.sent.filter((entry) => entry.method === 'sendMessage' && entry.reply_markup).at(-1);

try {
  await waitFor(() => bridge !== undefined && bridge.botUsername === 'fake_warrior_bot', 5000, 'el plugin no arrancó');

  await step('lee el último título de un log comprimido por frames', async () => {
    const title = await readTitleFromLog(logFile);
    assert.equal(title, 'Título final del log');
  });

  await step('/chats resuelve el título de una sesión fría', async () => {
    const items = await listSessions(fakeCtx);
    const cold = items.find((item) => item.sessionId === 'session-cold-1');
    assert.equal(cold.title, 'Título final del log');
    assert.equal(cold.titleSource, 'log');
    assert.equal(cold.live, false);
  });

  await step('una sesión sin título en el log sigue sin título', async () => {
    const items = await listSessions(fakeCtx);
    const live = items.find((item) => item.sessionId === 'session-alpha');
    assert.equal(live.title, undefined);
    assert.equal(live.titleSource, 'none');
  });

  await step('publica el menú con /stop incluido', async () => {
    await waitFor(() => fake.sent.some((entry) => entry.method === 'setMyCommands'), 3000, 'no publicó el menú');
    const published = fake.sent.find((entry) => entry.method === 'setMyCommands');
    assert.ok(published.commands.some((command) => command.command === 'stop'));
  });

  await step('prepara el chat: empareja, enlaza y enciende', async () => {
    fake.pushText(`/pair ${bridge.state.pairingCode}`, { userId: 999, chatId: 555 });
    await waitFor(() => bridge.allowlist.includes(999), 3000, 'no se emparejó');
    fake.pushText('/chats', { userId: 999, chatId: 555 });
    await waitFor(() => /Conversaciones:/.test(lastText()), 3000, 'no listó');
    assert.match(lastText(), /Título final del log/);
    fake.pushText('/use 1', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.sessionFor(555) === 'session-alpha', 3000, 'no enlazó');
    fake.pushText('/on', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === true, 3000, 'no encendió');
  });

  await step('con el agente corriendo, el mensaje se encola y ofrece detener', async () => {
    agent.status = 'running';
    fake.pushText('hacé otra cosa mientras', { userId: 999, chatId: 555 });
    await waitFor(() => followed.length === 1, 3000, 'no encoló el mensaje');
    await waitFor(() => lastPrompt() !== undefined, 3000, 'no ofreció el botón');
    assert.match(lastPrompt().text, /En cola/);
    assert.equal(lastPrompt().reply_markup.inline_keyboard[0][0].callback_data, 'act:stop');
  });

  await step('el botón detiene el turno conservando la cola', async () => {
    fake.pushCallback('act:stop', { userId: 999, chatId: 555 });
    await waitFor(() => cancellations.length === 1, 3000, 'no canceló');
    assert.deepEqual(cancellations[0].cause, { kind: 'user' });
    assert.equal(cancellations[0].options.keepInbox, true);
    await waitFor(() => /Turno detenido/.test(lastText()), 3000, 'no confirmó la detención');
  });

  await step('/stop con el agente inactivo avisa que no hay nada', async () => {
    fake.pushText('/stop', { userId: 999, chatId: 555 });
    await waitFor(() => /No hay nada corriendo/.test(lastText()), 3000, 'no avisó');
  });

  await step('/stop sin conversación enlazada no rompe', async () => {
    fake.pushText('/stop', { userId: 999, chatId: 777 });
    await waitFor(() => /no hay una conversación enlazada/i.test(lastText()), 3000, 'no avisó del enlace');
  });

  await step('un usuario no autorizado no puede detener el turno', async () => {
    agent.status = 'running';
    const before = cancellations.length;
    fake.pushCallback('act:stop', { userId: 424242, chatId: 555 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(cancellations.length, before);
  });

  await step('recuerda el título que llega en vivo', async () => {
    assert.ok(bridge !== undefined);
    const { rememberTitle } = await import('../src/dsh.js');
    rememberTitle('session-alpha', 'Título en vivo');
    const items = await listSessions(fakeCtx);
    const live = items.find((item) => item.sessionId === 'session-alpha');
    assert.equal(live.title, 'Título en vivo');
  });

  console.log(`\n${results.length} pasos OK`);
} finally {
  await bridge?.stop();
  await fake.close();
  fs.rmSync(fakeHome, { recursive: true, force: true });
}
