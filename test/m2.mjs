/**
 * M2 test: /chats, /use, injection into a DSH session and streaming back.
 *
 * Runs the real plugin entry against a fake DSH Context and a fake Telegram
 * server. No token, no network, no app: only the wiring is under test.
 *
 * Run: node test/m2.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../index.js';
import { assistantTextOf, deliverUserMessage, listSessions } from '../src/dsh.js';
import { chunkText } from '../src/text.js';
import { startFakeTelegram } from './fake-telegram.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error?.message ?? error}`);
    throw error;
  }
}

// --- fake DSH Context -------------------------------------------------------
const sessions = [
  { id: 'session-alpha', cwd: 'C:\\trabajo\\alpha' },
  { id: 'session-beta', cwd: 'C:\\trabajo\\beta' },
];
const followed = [];
const flushed = [];
const listeners = [];
const services = {
  sessionQuery: {
    listSessions: async () => sessions.map((session) => ({ header: session })),
  },
  sessionController: {
    // Real shape: `{ agent }` or `{ error }`, never a bare agent.
    resolveAgent: async (id) => ({
      agent: {
        id,
        session: { id },
        status: 'idle',
        followup: (message) => followed.push({ id, message }),
      },
    }),
  },
  sessions: {
    flush: async (session) => {
      flushed.push(session.id);
      return true;
    },
  },
};
const logs = [];
const fakeCtx = {
  logger: () => ({
    info: (line) => logs.push(line),
    warn: (line) => logs.push(line),
    debug: () => {},
  }),
  effect: (fn) => {
    fn();
  },
  get: (name) => services[name],
  on: (event, callback) => {
    if (event === 'session/event') listeners.push(callback);
    return () => {
      const index = listeners.indexOf(callback);
      if (index >= 0) listeners.splice(index, 1);
    };
  },
};

// --- harness ----------------------------------------------------------------
const fake = await startFakeTelegram();
const stateFile = path.join(os.tmpdir(), `dsh-telegram-m2-${process.pid}.json`);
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

const sentTexts = () => fake.sent.filter((entry) => entry.method === 'sendMessage').map((entry) => entry.text);
const lastText = () => sentTexts().at(-1) ?? '';
const emitSession = (sessionId, event) => {
  for (const listener of [...listeners]) listener({ id: sessionId }, event);
};
const assistantEvent = (text) => ({
  type: 'assistant/message',
  data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
});

try {
  await waitFor(() => bridge !== undefined && bridge.botUsername === 'fake_warrior_bot', 5000, 'el plugin no arrancó');

  await step('lista conversaciones desde sessionQuery', async () => {
    const items = await listSessions(fakeCtx);
    assert.equal(items.length, 2);
    assert.equal(items[0].sessionId, 'session-alpha');
    assert.equal(items[0].cwd, 'C:\\trabajo\\alpha');
  });

  await step('arma el mensaje de usuario con rol y fuente', async () => {
    const { messageId } = await deliverUserMessage(fakeCtx, 'session-alpha', '  hola agente  ');
    assert.match(messageId, /^[0-9a-f-]{36}$/);
    assert.equal(followed.length, 1);
    const { message } = followed[0];
    assert.equal(message.role, 'user');
    assert.deepEqual(message.source, { kind: 'user' });
    assert.deepEqual(message.content, [{ type: 'text', text: 'hola agente' }]);
    assert.ok(Object.isFrozen(message), 'el mensaje va congelado como en dsh-llm');
    assert.deepEqual(flushed, ['session-alpha'], 'espera el flush durable');
  });

  await step('propaga el error del controlador y acepta un agente directo', async () => {
    const original = services.sessionController.resolveAgent;
    services.sessionController.resolveAgent = async () => ({ error: new Error('session/writer-held') });
    await assert.rejects(() => deliverUserMessage(fakeCtx, 'session-beta', 'x'), /writer-held/);

    services.sessionController.resolveAgent = async (id) => ({
      id,
      session: { id },
      followup: (message) => followed.push({ id, message }),
    });
    await deliverUserMessage(fakeCtx, 'session-beta', 'directo');
    assert.equal(followed.at(-1).id, 'session-beta');
    services.sessionController.resolveAgent = original;
  });

  await step('extrae solo los bloques de texto del evento', async () => {
    assert.equal(assistantTextOf(assistantEvent('uno')), 'uno');
    assert.equal(
      assistantTextOf({ data: { message: { content: [{ type: 'tool-call' }, { type: 'text', text: 'dos' }] } } }),
      'dos',
    );
    assert.equal(assistantTextOf({ data: {} }), '');
  });

  await step('parte textos largos sin romper líneas', async () => {
    const long = Array.from({ length: 400 }, (_, index) => `línea ${index} de relleno`).join('\n');
    const chunks = chunkText(long, 1000);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 1000));
    assert.equal(chunks.join('\n').replace(/\n+/g, '\n'), long.replace(/\n+/g, '\n'));
  });

  await step('/pair autoriza y /chats lista', async () => {
    fake.pushText(`/pair ${bridge.state.pairingCode}`, { userId: 999, chatId: 555 });
    await waitFor(() => bridge.allowlist.includes(999), 3000, 'no se emparejó');
    fake.pushText('/chats', { userId: 999, chatId: 555 });
    await waitFor(() => /Conversaciones:/.test(lastText()), 3000, 'no listó');
    assert.match(lastText(), /session-alpha|alpha/);
  });

  await step('/use enlaza la conversación elegida', async () => {
    fake.pushText('/use 1', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.sessionFor(555) === 'session-alpha', 3000, 'no enlazó');
    await waitFor(() => /Enlazado/.test(lastText()), 3000, 'no confirmó el enlace');
  });

  await step('/use rechaza un número fuera de rango', async () => {
    fake.pushText('/use 99', { userId: 999, chatId: 555 });
    await waitFor(() => /número entre 1 y 2/.test(lastText()), 3000, 'no avisó del rango');
  });

  await step('/on y un mensaje llegan a la sesión', async () => {
    fake.pushText('/on', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === true, 3000, 'no se encendió');

    const before = followed.length;
    fake.pushText('hola agente', { userId: 999, chatId: 555 });
    await waitFor(() => followed.length === before + 1, 3000, 'no se inyectó el mensaje');
    assert.equal(followed.at(-1).id, 'session-alpha');
    assert.equal(followed.at(-1).message.content[0].text, 'hola agente');
    assert.equal(flushed.at(-1), 'session-alpha');
  });

  await step('la respuesta del agente vuelve al chat enlazado', async () => {
    emitSession('session-alpha', assistantEvent('respuesta del agente'));
    await waitFor(() => sentTexts().includes('respuesta del agente'), 3000, 'no se reenvió la respuesta');
  });

  await step('ignora eventos de otra sesión', async () => {
    const before = sentTexts().length;
    emitSession('session-beta', assistantEvent('no debería salir'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(sentTexts().length, before);
    assert.ok(!sentTexts().includes('no debería salir'));
  });

  await step('con el puente apagado no reenvía nada', async () => {
    fake.pushText('/off', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === false, 3000, 'no se apagó');
    await waitFor(() => /apagado/i.test(lastText()), 3000, 'no confirmó el apagado');
    const before = sentTexts().length;
    emitSession('session-alpha', assistantEvent('silencio'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(sentTexts().length, before);
  });

  await step('deja la marca de build en el estado', async () => {
    const stored = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.match(stored.build ?? '', /^m\d+-\d+$/);
    assert.equal(stored.chats['555'].sessionId, 'session-alpha');
  });

  console.log(results.join('\n'));
  console.log(`\n${results.length} pasos OK`);
} finally {
  await bridge?.stop();
  await fake.close();
  fs.rmSync(stateFile, { force: true });
}
