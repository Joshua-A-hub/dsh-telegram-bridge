/**
 * M4 test: the `telegram_send` tool.
 *
 * Level 1 checks the tool in isolation against a fake Telegram server.
 * Level 2 boots the real plugin entry with a fake DSH Context and verifies the
 * tool gets registered on `ctx.tools`.
 *
 * Run: node test/m4.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Bridge } from '../src/bridge.js';
import { TelegramApi } from '../src/telegram.js';
import { createTelegramSendTool, specToJsonSchema } from '../src/tool.js';
import { apply } from '../index.js';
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
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error?.message ?? error}`);
    console.error(`FAIL  ${name}\n      ${error?.message ?? error}`);
    throw error;
  }
}

const fake = await startFakeTelegram();
const api = new TelegramApi({ token: fake.token, baseUrl: fake.url });
const state = () => ({ version: 1, allowedUsers: [999], enabled: true, chats: { 555: { sessionId: 'session-alpha' } } });
const newBridge = (overrides = {}) => {
  const bridge = new Bridge({ api, autoStart: false, state: { ...state(), ...overrides } });
  return bridge;
};

const sentTexts = () => fake.sent.filter((entry) => entry.method === 'sendMessage').map((entry) => entry.text);

try {
  await step('convierte la spec de parámetros a JSON Schema', async () => {
    const schema = specToJsonSchema({ text: { type: 'string', required: true, description: 'x' } });
    assert.deepEqual(schema.required, ['text']);
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.text.type, 'string');
    assert.equal(schema.properties.text.required, undefined, 'required no debe quedar en la propiedad');
  });

  await step('envía al chat enlazado de la sesión que llama', async () => {
    const tool = createTelegramSendTool({ bridge: newBridge() });
    const result = await tool.execute({ text: 'aviso de prueba' }, { agent: { session: { id: 'session-alpha' } } });
    assert.deepEqual(result, { sent: true, chatId: 555 });
    await waitFor(() => sentTexts().includes('aviso de prueba'), 3000, 'no llegó el mensaje');
  });

  await step('no inventa destino si la sesión no está enlazada', async () => {
    const tool = createTelegramSendTool({ bridge: newBridge() });
    const result = await tool.execute({ text: 'no debería salir' }, { agent: { session: { id: 'session-beta' } } });
    assert.equal(result.sent, false);
    assert.match(result.reason, /not linked/);
    assert.ok(!sentTexts().includes('no debería salir'));
  });

  await step('se niega con el puente apagado', async () => {
    const tool = createTelegramSendTool({ bridge: newBridge({ enabled: false }) });
    const result = await tool.execute({ text: 'tampoco' }, { agent: { session: { id: 'session-alpha' } } });
    assert.equal(result.sent, false);
    assert.match(result.reason, /switched off/);
  });

  await step('rechaza texto vacío', async () => {
    const tool = createTelegramSendTool({ bridge: newBridge() });
    await assert.rejects(() => tool.execute({ text: '   ' }, { agent: { session: { id: 'session-alpha' } } }), /non-empty/);
  });

  await step('el plugin registra la herramienta en ctx.tools', async () => {
    const registered = [];
    const services = {
      sessionQuery: { listSessions: async () => [] },
      sessions: { flush: async () => true },
      tools: {
        register: (tool) => {
          registered.push(tool);
          return () => {};
        },
      },
    };
    const fakeCtx = {
      logger: () => ({ info: () => {}, warn: () => {}, debug: () => {} }),
      effect: (fn) => {
        fn();
      },
      get: (name) => services[name],
      on: () => () => {},
    };
    let bridge;
    apply(fakeCtx, {
      token: fake.token,
      baseUrl: fake.url,
      stateFile: path.join(os.tmpdir(), `dsh-telegram-m4-${process.pid}.json`),
      pollIdleMs: 50,
      onBridge: (instance) => {
        bridge = instance;
      },
    });
    await waitFor(() => bridge !== undefined, 5000, 'el plugin no arrancó');
    await waitFor(() => registered.length === 1, 5000, 'no registró la herramienta');
    const tool = registered[0];
    assert.equal(tool.name, 'telegram_send');
    assert.equal(tool.parameters.additionalProperties, false);
    assert.deepEqual(tool.parameters.required, ['text']);
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.output.render, 'function');

    const rendered = tool.output.render({ text: 'x' }, { sent: true, chatId: 42 });
    assert.match(rendered[0].text, /42/);

    await bridge.stop();
    const fs = await import('node:fs');
    fs.rmSync(path.join(os.tmpdir(), `dsh-telegram-m4-${process.pid}.json`), { force: true });
  });

  console.log(`\n${results.length} pasos OK`);
} finally {
  await fake.close();
}
