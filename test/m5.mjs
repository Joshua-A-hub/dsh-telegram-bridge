/**
 * M5 test: images from Telegram, the `/` command menu and session titles.
 *
 * Run: node test/m5.mjs
 */

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../index.js';
import { BOT_COMMANDS } from '../src/bridge.js';
import { deliverImageMessage, listSessions } from '../src/dsh.js';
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
    if (logs.length > 0) console.error(`      log: ${logs.slice(-6).join(' | ')}`);
    throw error;
  }
}

// --- fake DSH Context -------------------------------------------------------
const followed = [];
const attachmentsSeen = [];
const services = {
  sessionQuery: {
    listSessions: async () => [
      { header: { id: 'session-alpha', cwd: 'C:\\trabajo\\alpha' }, updatedAt: 2000 },
      {
        header: { id: 'session-beta', cwd: 'C:\\trabajo\\beta' },
        updatedAt: 1000,
        projections: { values: { title: 'Análisis de facturas' } },
      },
    ],
  },
  sessions: {
    get: (id) =>
      id === 'session-alpha'
        ? {
            id,
            snapshotEvents: () => [
              { type: 'turn/start', data: {} },
              { type: 'session/title', data: { title: 'Refactor del sidebar' } },
              { type: 'turn/end', data: {} },
            ],
          }
        : undefined,
    flush: async () => true,
  },
  sessionController: {
    resolveAgent: async (id) => ({
      agent: { id, session: { id }, followup: (message) => followed.push({ id, message }) },
    }),
  },
  attachments: {
    admitPromptContent: async (parts) => {
      attachmentsSeen.push(parts);
      return parts.map((part) =>
        part.type === 'image' ? { type: 'image', attachment: { id: 'att-1', encodedBytes: part.data.length } } : part,
      );
    },
  },
  tools: { register: () => () => {} },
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
  on: () => () => {},
};

// --- harness ----------------------------------------------------------------
const fake = await startFakeTelegram();
const stateFile = path.join(os.tmpdir(), `dsh-telegram-m5-${process.pid}.json`);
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

  await step('publica el menú de comandos en Telegram', async () => {
    await waitFor(() => fake.sent.some((entry) => entry.method === 'setMyCommands'), 3000, 'no llamó a setMyCommands');
    const published = fake.sent.find((entry) => entry.method === 'setMyCommands');
    assert.equal(published.commands.length, BOT_COMMANDS.length);
    assert.deepEqual(published.commands.map((command) => command.command).sort(), [
      'chats', 'help', 'off', 'on', 'pair', 'status', 'use', 'whoami',
    ]);
    assert.ok(published.commands.every((command) => command.description.length >= 3));
  });

  await step('resuelve títulos desde el evento y desde el resumen', async () => {
    const items = await listSessions(fakeCtx);
    const alpha = items.find((item) => item.sessionId === 'session-alpha');
    const beta = items.find((item) => item.sessionId === 'session-beta');
    assert.equal(alpha.title, 'Refactor del sidebar');
    assert.equal(alpha.titleSource, 'event');
    assert.equal(beta.title, 'Análisis de facturas');
    assert.equal(beta.titleSource, 'record');
  });

  await step('/chats muestra los nombres, no los ids', async () => {
    fake.pushText(`/pair ${bridge.state.pairingCode}`, { userId: 999, chatId: 555 });
    await waitFor(() => bridge.allowlist.includes(999), 3000, 'no se emparejó');
    fake.pushText('/chats', { userId: 999, chatId: 555 });
    await waitFor(() => /Conversaciones:/.test(lastText()), 3000, 'no listó');
    assert.match(lastText(), /Refactor del sidebar/);
    assert.match(lastText(), /Análisis de facturas/);
  });

  await step('enlaza y enciende', async () => {
    fake.pushText('/use 2', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.sessionFor(555) === 'session-beta', 3000, 'no enlazó');
    fake.pushText('/on', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === true, 3000, 'no encendió');
  });

  await step('una foto entra en la conversación con su pie', async () => {
    const before = followed.length;
    fake.pushPhoto({ caption: 'mirá este gráfico' });
    await waitFor(() => followed.length > before, 4000, 'no se inyectó la imagen');
    const { message } = followed.at(-1);
    assert.equal(message.role, 'user');
    assert.deepEqual(message.content[0], { type: 'text', text: 'mirá este gráfico' });
    assert.equal(message.content[1].type, 'image');
    assert.ok(message.content[1].attachment, 'la imagen quedó con referencia durable');
    assert.ok(attachmentsSeen.length > 0, 'pasó por admitPromptContent');
  });

  await step('una imagen enviada como archivo también entra', async () => {
    const before = followed.length;
    fake.pushDocument({ caption: '', mimeType: 'image/jpeg', fileName: 'foto.jpg' });
    await waitFor(() => followed.length > before, 4000, 'no entró la imagen como archivo');
    const { message } = followed.at(-1);
    assert.equal(message.content.length, 1, 'sin pie no hay bloque de texto');
    assert.equal(message.content[0].type, 'image');
  });

  await step('un PDF se rechaza con el paso siguiente', async () => {
    const before = followed.length;
    fake.pushDocument({ mimeType: 'application/pdf', fileName: 'informe.pdf' });
    await waitFor(() => /próxima etapa/.test(lastText()), 3000, 'no avisó del PDF');
    assert.equal(followed.length, before);
  });

  await step('una imagen de más de 20 MB se rechaza antes de descargar', async () => {
    fake.pushPhoto({ size: 25 * 1024 * 1024 });
    await waitFor(() => /20 MB/.test(lastText()), 3000, 'no avisó del tamaño');
  });

  await step('un usuario no autorizado no puede subir imágenes', async () => {
    const before = followed.length;
    fake.pushPhoto({ userId: 424242 });
    await waitFor(() => /No autorizado/.test(lastText()), 3000, 'no rechazó al intruso');
    assert.equal(followed.length, before);
  });

  await step('deliverImageMessage arma el mensaje admitido', async () => {
    const result = await deliverImageMessage(fakeCtx, 'session-beta', {
      text: 'pie',
      data: Buffer.from('fake-bytes'),
      mediaType: 'image/png',
    });
    assert.equal(result.content[0].text, 'pie');
    assert.ok(result.content[1].attachment);
  });

  await step('sin puente encendido no se aceptan imágenes', async () => {
    fake.pushText('/off', { userId: 999, chatId: 555 });
    await waitFor(() => bridge.enabled === false, 3000, 'no apagó');
    const before = followed.length;
    fake.pushPhoto({ caption: 'no debería entrar' });
    await waitFor(() => /apagado/.test(lastText()), 3000, 'no avisó del apagado');
    assert.equal(followed.length, before);
  });

  await step('deja telemetría de títulos y build', async () => {
    const stored = JSON.parse(await (await import('node:fs')).promises.readFile(stateFile, 'utf8'));
    assert.match(stored.build ?? '', /^m\d+-\d+$/);
    assert.equal(stored.lastChats.count, 2);
    assert.ok(stored.lastChats.titles.some((entry) => entry.source === 'event'));
  });

  console.log(`\n${results.length} pasos OK`);
} finally {
  await bridge?.stop();
  await fake.close();
  await (await import('node:fs')).promises.rm(stateFile, { force: true });
}
