/**
 * M7 test: `/new` creates a conversation from Telegram and binds it.
 *
 * Run: node test/m7.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { BOT_COMMANDS } from '../src/bridge.js';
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

// --- fake DSH Context -------------------------------------------------------
const followed = [];
const created = [];
let failCreate = false;

const makeAgent = (id, cwd) => ({
  id,
  status: 'idle',
  session: { id, header: { cwd } },
  followup: (message) => followed.push({ id, message }),
  cancel: () => {},
});

const services = {
  sessionQuery: {
    listSessions: async () => [{ header: { id: 'session-alpha', cwd: 'C:\\trabajo\\alpha' }, updatedAt: 1000 }],
  },
  sessions: { get: () => undefined, flush: async () => true },
  sessionController: {
    resolveAgent: async (id) => ({ agent: makeAgent(id, 'C:\\trabajo\\alpha') }),
    createSession: async (request) => {
      if (failCreate) throw new Error('no hay cupo para otra sesión');
      created.push(request);
      const id = `session-new-${created.length}`;
      return { agent: makeAgent(id, request.cwd), agentPreset: request.agentPreset };
    },
  },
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
const stateFile = path.join(os.tmpdir(), `dsh-telegram-m7-${process.pid}.json`);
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

try {
  await waitFor(() => bridge !== undefined && bridge.botUsername === 'fake_warrior_bot', 5000, 'el plugin no arrancó');

  await step('publica /new en el menú', async () => {
    await waitFor(() => fake.sent.some((entry) => entry.method === 'setMyCommands'), 3000, 'no publicó el menú');
    const published = fake.sent.find((entry) => entry.method === 'setMyCommands');
    assert.deepEqual(
      published.commands.map((command) => command.command).sort(),
      [...BOT_COMMANDS].map((command) => command.command).sort(),
    );
    assert.ok(published.commands.some((command) => command.command === 'new'));
  });

  await step('prepara el chat', async () => {
    fake.pushText(`/pair ${bridge.state.pairingCode}`, { userId: 999, chatId: 555 });
    await waitFor(() => bridge.allowlist.includes(999), 3000, 'no se emparejó');
    fake.pushText('/chats', { userId: 999, chatId: 555 });
    await waitFor(() => /Conversaciones:/.test(lastText()), 3000, 'no listó');
    fake.pushText('/use 1', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.sessionFor(555) === 'session-alpha', 3000, 'no enlazó');
  });

  await step('/new sin ruta usa la carpeta de la conversación actual', async () => {
    fake.pushText('/new', { userId: 999, chatId: 555 });
    await waitFor(() => created.length === 1, 3000, 'no creó la conversación');
    assert.equal(created[0].cwd, 'C:\\trabajo\\alpha');
    await waitFor(() => bridge.sessionFor(555) === 'session-new-1', 3000, 'no enlazó la nueva');
    assert.match(lastText(), /Conversación nueva enlazada: session-new-1/);
    assert.match(lastText(), /Carpeta: C:\\trabajo\\alpha/);
  });

  await step('/new con ruta usa esa carpeta', async () => {
    fake.pushText('/new C:\\proyectos\\otro', { userId: 999, chatId: 555 });
    await waitFor(() => created.length === 2, 3000, 'no creó la segunda');
    assert.equal(created[1].cwd, 'C:\\proyectos\\otro');
    await waitFor(() => bridge.sessionFor(555) === 'session-new-2', 3000, 'no enlazó la segunda');
  });

  await step('los mensajes van a la conversación nueva', async () => {
    fake.pushText('/on', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === true, 3000, 'no encendió');
    fake.pushText('hola desde la nueva', { userId: 999, chatId: 555 });
    await waitFor(() => followed.length === 1, 3000, 'no se inyectó');
    assert.equal(followed[0].id, 'session-new-2');
    assert.equal(followed[0].message.content[0].text, 'hola desde la nueva');
  });

  await step('un fallo al crear se informa sin romper el enlace', async () => {
    failCreate = true;
    const before = bridge.sessionFor(555);
    fake.pushText('/new', { userId: 999, chatId: 555 });
    await waitFor(() => /No pude crear la conversación/.test(lastText()), 3000, 'no avisó del fallo');
    assert.match(lastText(), /no hay cupo/);
    assert.equal(bridge.sessionFor(555), before, 'el enlace anterior se conserva');
    failCreate = false;
  });

  await step('un usuario no autorizado no crea conversaciones', async () => {
    const before = created.length;
    fake.pushText('/new', { userId: 424242, chatId: 555 });
    await waitFor(() => /No autorizado/.test(lastText()), 3000, 'no rechazó al intruso');
    assert.equal(created.length, before);
  });

  console.log(`\n${results.length} pasos OK`);
} finally {
  await bridge?.stop();
  await fake.close();
  fs.rmSync(stateFile, { force: true });
}
