/**
 * M3 test: approval relay over Telegram.
 *
 * Covers the button round-trip, the timeout that delegates instead of deciding,
 * unauthorized clicks, cancellation through the request signal, and the rule
 * that the bridge only answers for a bound session with the switch on.
 *
 * Run: node test/m3.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

// --- fake DSH Context -------------------------------------------------------
const sessions = [{ id: 'session-alpha', cwd: 'C:\\trabajo\\alpha' }];
const services = {
  sessionQuery: { listSessions: async () => sessions.map((session) => ({ header: session })) },
  sessionController: {
    resolveAgent: async (id) => ({ agent: { id, session: { id }, followup: () => {} } }),
  },
  sessions: { flush: async () => true },
};
const sessionListeners = [];
const approvalListeners = [];
const approvalRegistrations = [];
const fakeCtx = {
  logger: () => ({ info: () => {}, warn: () => {}, debug: () => {} }),
  effect: (fn) => {
    fn();
  },
  get: (name) => services[name],
  on: (event, callback, options) => {
    if (event === 'session/event') sessionListeners.push(callback);
    if (event === 'approval/request') {
      approvalListeners.push(callback);
      approvalRegistrations.push(options);
    }
    return () => {};
  },
};

// --- harness ----------------------------------------------------------------
const fake = await startFakeTelegram();
const stateFile = path.join(os.tmpdir(), `dsh-telegram-m3-${process.pid}.json`);
let bridge;
apply(fakeCtx, {
  token: fake.token,
  baseUrl: fake.url,
  stateFile,
  pollIdleMs: 50,
  approvalTimeoutMs: 700,
  onBridge: (instance) => {
    bridge = instance;
  },
});

const approvalPrompt = () => fake.sent.filter((entry) => entry.method === 'sendMessage' && entry.reply_markup).at(-1);
const buttonData = (prompt, index) => prompt?.reply_markup?.inline_keyboard?.[0]?.[index]?.callback_data;
const next = async () => 'delegated';

try {
  await waitFor(() => bridge !== undefined && bridge.botUsername === 'fake_warrior_bot', 5000, 'el plugin no arrancó');

  // Pair + bind + enable, all through Telegram like a real user.
  fake.pushText(`/pair ${bridge.state.pairingCode}`, { userId: 999, chatId: 555 });
  await waitFor(() => bridge.allowlist.includes(999), 3000, 'no se emparejó');
  fake.pushText('/chats', { userId: 999, chatId: 555 });
  await waitFor(() => /Conversaciones:/.test(fake.sent.filter((e) => e.method === 'sendMessage').at(-1)?.text ?? ''), 3000, 'no listó');
  fake.pushText('/use 1', { userId: 999, chatId: 555 });
  await waitFor(() => bridge.sessionFor(555) === 'session-alpha', 3000, 'no enlazó');
  fake.pushText('/on', { userId: 999, chatId: 555 });
  await waitFor(() => bridge.enabled === true, 3000, 'no encendió');

  await step('el pedido de permiso llega con dos botones', async () => {
    const pending = bridge.requestApproval({ chatId: 555, title: '🔐 Permiso para: bash', detail: 'escribir fuera' });
    await waitFor(() => approvalPrompt() !== undefined, 3000, 'no mandó el pedido');
    const prompt = approvalPrompt();
    assert.match(prompt.text, /Permiso para: bash/);
    assert.match(prompt.text, /escribir fuera/);
    assert.equal(prompt.reply_markup.inline_keyboard[0].length, 2);
    assert.match(buttonData(prompt, 0), /^ap:[A-Za-z0-9]+:a$/);
    assert.match(buttonData(prompt, 1), /^ap:[A-Za-z0-9]+:r$/);

    fake.pushCallback(buttonData(prompt, 0), { userId: 999, chatId: 555 });
    assert.equal(await pending, 'allow');
  });

  await step('el mensaje queda marcado como permitido y sin botones', async () => {
    await waitFor(
      () => fake.sent.some((entry) => entry.method === 'editMessageText' && /Permitido/.test(entry.text ?? '')),
      3000,
      'no editó el mensaje',
    );
    const edit = fake.sent.filter((entry) => entry.method === 'editMessageText').at(-1);
    assert.deepEqual(edit.reply_markup, { inline_keyboard: [] });
  });

  await step('rechazar devuelve rejected', async () => {
    const pending = bridge.requestApproval({ chatId: 555, title: '🔐 Permiso para: pwsh', detail: 'borrar' });
    await waitFor(() => approvalPrompt()?.text.includes('pwsh'), 3000, 'no mandó el segundo pedido');
    fake.pushCallback(buttonData(approvalPrompt(), 1), { userId: 999, chatId: 555 });
    assert.equal(await pending, 'reject');
  });

  await step('un clic de un usuario no autorizado no decide nada', async () => {
    const pending = bridge.requestApproval({ chatId: 555, title: '🔐 Permiso para: bash', detail: 'x' });
    await waitFor(() => approvalPrompt()?.text.includes('Permiso para: bash'), 3000, 'no mandó el pedido');
    const prompt = approvalPrompt();
    fake.pushCallback(buttonData(prompt, 0), { userId: 424242, chatId: 555 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    let settled = 'pending';
    void pending.then((decision) => {
      settled = decision;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(settled, 'pending', 'el clic ajeno no debe resolver');

    fake.pushCallback(buttonData(prompt, 1), { userId: 999, chatId: 555 });
    assert.equal(await pending, 'reject');
  });

  await step('sin respuesta, el puente delegá en vez de decidir', async () => {
    const started = Date.now();
    const decision = await bridge.requestApproval({ chatId: 555, title: '🔐 Permiso para: bash', timeoutMs: 200 });
    assert.equal(decision, 'timeout');
    assert.ok(Date.now() - started >= 180);
  });

  await step('cancelar el pedido desde DSH resuelve cancelled', async () => {
    const before = fake.sent.filter((entry) => entry.method === 'sendMessage' && entry.reply_markup).length;
    const controller = new AbortController();
    const pending = bridge.requestApproval({ chatId: 555, title: '🔐 Permiso para: bash', signal: controller.signal });
    await waitFor(
      () => fake.sent.filter((entry) => entry.method === 'sendMessage' && entry.reply_markup).length > before,
      3000,
      'no mandó el pedido cancelable',
    );
    controller.abort();
    assert.equal(await pending, 'cancelled');
  });

  await step('el waterfall responde allowed-once en la sesión enlazada', async () => {
    assert.equal(approvalListeners.length, 1, 'debe registrar un listener de approval/request');
    assert.ok(approvalRegistrations[0], 'debe registrarse con prepend para ir antes que el GUI');
    const handler = approvalListeners[0];
    const prompts = () => fake.sent.filter((entry) => entry.method === 'sendMessage' && entry.reply_markup);
    const before = prompts().length;
    const answer = handler({ agent: { session: { id: 'session-alpha' } }, toolName: 'bash', reason: 'escribir' }, next);
    await waitFor(() => prompts().length > before, 3000, 'no mandó el pedido del waterfall');
    fake.pushCallback(buttonData(prompts().at(-1), 0), { userId: 999, chatId: 555 });
    assert.equal(await answer, 'allowed-once');
  });

  await step('delega cuando la sesión no está enlazada', async () => {
    const handler = approvalListeners[0];
    const answer = await handler({ agent: { session: { id: 'session-otra' } }, toolName: 'bash' }, next);
    assert.equal(answer, 'delegated');
  });

  await step('delega con el puente apagado', async () => {
    fake.pushText('/off', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === false, 3000, 'no apagó');
    const handler = approvalListeners[0];
    const answer = await handler({ agent: { session: { id: 'session-alpha' } }, toolName: 'bash' }, next);
    assert.equal(answer, 'delegated');
  });

  await step('delega cuando no hay respuesta a tiempo', async () => {
    fake.pushText('/on', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === true, 3000, 'no encendió');
    const handler = approvalListeners[0];
    const answer = await handler({ agent: { session: { id: 'session-alpha' } }, toolName: 'bash' }, next);
    assert.equal(answer, 'delegated');
  });

  await step('deja una marca de build válida', async () => {
    const stored = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.match(stored.build ?? '', /^m\d+-\d+$/);
  });

  console.log(`\n${results.length} pasos OK`);
} finally {
  await bridge?.stop();
  await fake.close();
  fs.rmSync(stateFile, { force: true });
}
