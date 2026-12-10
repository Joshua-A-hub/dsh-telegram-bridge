/**
 * Host half of the Telegram bridge bundle.
 *
 * M2 scope: list conversations (`/chats`), bind one (`/use`), inject a user
 * message into it, and stream its assistant messages back to the bound chat.
 * Approvals and the agent-initiated send tool land in M3/M4.
 *
 * No `Config` export on purpose: the bundle stays dependency-free, so the row's
 * `config` is validated by hand.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge } from './src/bridge.js';
import { TelegramApi } from './src/telegram.js';
import {
  assistantTextOf,
  createSession,
  deliverImageMessage,
  deliverUserMessage,
  describeSession,
  listSessions,
  rememberTitle,
  resolveAgent,
  subscribeSessionEvents,
} from './src/dsh.js';
import { createTelegramSendTool } from './src/tool.js';

export const name = 'telegram-bridge';
// `credentials` is optional: config or env alone is enough to run.
export const inject = [];

const PLUGIN_LABEL = 'telegram-bridge';
const CREDENTIAL_SCOPE = 'telegram-bridge';
const CREDENTIAL_ID = 'bot-token';
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
/** Bumped by hand; persisted so a live check can prove which code is running. */
const BUILD = 'm7-1';

function makeLogger(ctx) {
  return (level, message) => {
    const line = `${PLUGIN_LABEL}: ${message}`;
    try {
      const logger = typeof ctx.logger === 'function' ? ctx.logger(PLUGIN_LABEL) : ctx.logger;
      const sink = logger?.[level] ?? logger?.info;
      if (typeof sink === 'function') return sink.call(logger, line);
    } catch {
      /* fall through to console */
    }
    (console[level] ?? console.log)(line);
  };
}

function stateFilePath(config) {
  if (typeof config.stateFile === 'string' && config.stateFile.length > 0) return config.stateFile;
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'telegram-bridge.json');
}

function readState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Cordis service lookup that tolerates both `ctx.get` and direct properties. */
function getService(ctx, serviceName) {
  try {
    if (typeof ctx.get === 'function') return ctx.get(serviceName);
  } catch {
    /* service not available in this composition */
  }
  return ctx?.[serviceName];
}

/** `<scope>/<id>` key, using the branded helper when the package resolves. */
async function credentialKeyOf() {
  const fallback = `${CREDENTIAL_SCOPE}/${CREDENTIAL_ID}`;
  try {
    const mod = await import('@deepseek-ai/dsh-credentials');
    return mod?.credentialKey?.(CREDENTIAL_SCOPE, CREDENTIAL_ID) ?? fallback;
  } catch {
    return fallback;
  }
}

async function readStoredToken(ctx, log) {
  const credentials = getService(ctx, 'credentials');
  if (typeof credentials?.readRecord !== 'function') return undefined;
  try {
    const record = await credentials.readRecord(await credentialKeyOf());
    const token = record?.payload?.token;
    return typeof token === 'string' && token.trim() ? token.trim() : undefined;
  } catch (error) {
    log('warn', `no pude leer la credencial guardada: ${error?.message ?? error}`);
    return undefined;
  }
}

async function storeToken(ctx, log, token) {
  const credentials = getService(ctx, 'credentials');
  if (typeof credentials?.modifyRecord !== 'function') return false;
  try {
    await credentials.modifyRecord(await credentialKeyOf(), async () => ({
      kind: 'grant',
      payload: { token },
    }));
    return true;
  } catch (error) {
    log('warn', `no pude guardar la credencial: ${error?.message ?? error}`);
    return false;
  }
}

function tokenFromFile(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    return value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Precedence: stored credential → config.token → environment → tokenFile. */
async function resolveToken(ctx, config, log) {
  const stored = await readStoredToken(ctx, log);
  if (stored) return { token: stored, source: 'credencial guardada' };

  if (typeof config.token === 'string' && config.token.trim()) {
    return { token: config.token.trim(), source: 'config.token' };
  }
  const fromEnv = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (fromEnv) return { token: fromEnv, source: 'TELEGRAM_BOT_TOKEN' };

  const file =
    typeof config.tokenFile === 'string' && config.tokenFile.length > 0
      ? config.tokenFile
      : path.join(PACKAGE_DIR, '.token');
  const fromFile = tokenFromFile(file);
  if (fromFile) return { token: fromFile, source: file };
  return {};
}

/** Run `fn` when the plugin is disposed, tolerating Cordis API drift. */
function onDispose(ctx, fn) {
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => fn);
    return;
  }
  if (typeof ctx.on === 'function') {
    ctx.on('dispose', fn);
    return;
  }
  process.once('beforeExit', fn);
}

export function apply(ctx, config = {}) {
  const log = makeLogger(ctx);
  const dryRun = config.dryRun === true;
  const file = stateFilePath(config);
  let bridge;
  let disposed = false;
  let unsubscribe = () => {};
  let unsubscribeApprovals = () => {};
  let unsubscribeTools = () => {};

  const boot = (async () => {
    const { token, source } = await resolveToken(ctx, config, log);
    if (!token) {
      log('info', 'sin token: el puente queda inerte. Configurá la credencial o TELEGRAM_BOT_TOKEN.');
      return undefined;
    }
    if (source !== 'credencial guardada' && (await storeToken(ctx, log, token))) {
      log('info', `token copiado al almacén de credenciales (origen: ${source})`);
    } else if (source !== 'credencial guardada') {
      log('info', `token tomado de ${source} (sin almacén de credenciales disponible)`);
    }

    if (disposed) return undefined;
    bridge = new Bridge({
      api: new TelegramApi({ token, baseUrl: config.baseUrl }),
      state: readState(file),
      dryRun,
      pollTimeoutSec: config.pollTimeoutSec ?? 30,
      pollIdleMs: config.pollIdleMs ?? 400,
      log: ({ level, message }) => log(level, message),
      persist: (next) => writeState(file, next),
      sessions: {
        list: () => listSessions(ctx),
        describe: describeSession,
      },
      onUserMessage: async ({ chatId, text }) => {
        const sessionId = bridge.sessionFor(chatId);
        if (!sessionId) return 'Primero enlazá una conversación: /chats y después /use <número>.';
        try {
          const agent = await resolveAgent(ctx, sessionId);
          const busy = agent?.status === 'running';
          await deliverUserMessage(ctx, sessionId, text);
          void bridge.typing(chatId);
          if (busy) {
            return {
              text: 'En cola: el agente está trabajando. Se procesa cuando termine, o podés detener el turno ahora.',
              buttons: [{ text: '⏹ Detener el turno', action: 'stop' }],
            };
          }
          return undefined; // the reply arrives through session/event
        } catch (error) {
          const message = error?.message ?? String(error);
          log('warn', `no pude entregar a ${sessionId}: ${message}`);
          return `No pude entregar el mensaje: ${message}`;
        }
      },
      onCreateSession: async ({ chatId, cwd }) => {
        let target = String(cwd ?? '').trim();
        if (!target) {
          const bound = bridge.sessionFor(chatId);
          if (bound) {
            try {
              const agent = await resolveAgent(ctx, bound);
              target = String(agent?.session?.header?.cwd ?? '').trim();
            } catch {
              /* sin sesión viva: se busca otra carpeta */
            }
          }
        }
        if (!target) {
          try {
            const items = await listSessions(ctx, { limit: 1 });
            target = String(items[0]?.cwd ?? '').trim();
          } catch {
            /* sin lista: se usa el home */
          }
        }
        if (!target) target = os.homedir();

        const created = await createSession(ctx, { cwd: target });
        bridge.setSessionFor(chatId, created.sessionId);
        log('info', `conversación ${created.sessionId} creada en ${target}`);
        return [
          `Conversación nueva enlazada: ${created.sessionId}`,
          `Carpeta: ${target}`,
          bridge.enabled ? 'Puente: encendido, escribí y va para allá.' : 'Puente: apagado — mandá /on para escribirle.',
        ].join('\n');
      },
      onAction: async ({ action, chatId }) => {
        if (action !== 'stop') return 'Acción desconocida.';
        const sessionId = bridge.sessionFor(chatId);
        if (!sessionId) return 'No hay una conversación enlazada en este chat.';
        try {
          const agent = await resolveAgent(ctx, sessionId);
          if (agent?.status !== 'running') return 'No hay nada corriendo en esa conversación.';
          // Same call the desktop UI makes: cancel the turn, keep queued input.
          agent.cancel({ kind: 'user' }, { keepInbox: true });
          return '⏹ Turno detenido. Lo que estaba en cola se procesa ahora.';
        } catch (error) {
          return `No pude detener el turno: ${error?.message ?? error}`;
        }
      },
      onUserAttachment: async ({ sessionId, bytes, mediaType, caption }) => {
        try {
          await deliverImageMessage(ctx, sessionId, { text: caption, data: bytes, mediaType });
          return undefined; // the agent answers through session/event
        } catch (error) {
          const message = error?.message ?? String(error);
          log('warn', `no pude entregar la imagen a ${sessionId}: ${message}`);
          return `No pude entregar la imagen: ${message}`;
        }
      },
    });

    log('info', `estado en ${file}; puente ${bridge.enabled ? 'encendido' : 'apagado'} (build ${BUILD})`);
    await bridge.start();

    bridge.state.build = BUILD;
    try {
      writeState(file, bridge.state);
    } catch {
      /* the state is advisory; a failed write must not break activation */
    }

    unsubscribe = subscribeSessionEvents(ctx, (session, event) => {
      try {
        const sessionId = session?.id ?? event?.sessionId;
        if (sessionId && event?.type === 'session/title') {
          rememberTitle(sessionId, event?.data?.title);
        }
        if (!bridge?.enabled) return;
        const type = event?.type;
        if (!sessionId) return;
        if (type === 'turn/start') {
          const chatId = bridge.chatForSession(sessionId);
          if (chatId) void bridge.typing(chatId);
          return;
        }
        if (type !== 'assistant/message') return;
        const text = assistantTextOf(event);
        if (!text) return;
        void bridge.notifySession(sessionId, text);
      } catch (error) {
        log('warn', `evento de sesión ignorado: ${error?.message ?? error}`);
      }
    });

    // Approval relay. A waterfall stops at the first listener that answers, and
    // the desktop UI registers its own listener before this bundle, so we must
    // be *prepended*: otherwise every prompt would be consumed by the browser.
    // `next()` delegates, which is the only way the desktop prompt still works.
    if (typeof ctx.on === 'function') {
      const onApproval = (req, next) => {
        return (async () => {
          try {
            if (!bridge?.enabled) return await next();
            const sessionId = req?.agent?.session?.id ?? req?.agent?.id;
            const chatId = bridge.chatForSession(sessionId);
            // Telemetry: proves the waterfall reached us, even when we delegate.
            void bridge.noteDiagnostic('lastApproval', {
              at: new Date().toISOString(),
              sessionId: sessionId ?? null,
              toolName: req?.toolName ?? null,
              bound: chatId !== null,
            });
            if (!chatId) return await next();

            const decision = await bridge.requestApproval({
              chatId,
              title: `🔐 Permiso para: ${req?.toolName ?? 'una herramienta'}`,
              detail: req?.displayReason ?? req?.reason ?? '',
              timeoutMs: config.approvalTimeoutMs ?? 180_000,
              signal: req?.signal,
            });
            if (decision === 'allow') return 'allowed-once';
            if (decision === 'reject') return 'rejected';
            if (decision === 'cancelled') return 'cancelled';
            return await next(); // no answer on the phone: let the desktop ask
          } catch (error) {
            log('warn', `aprobación no atendida desde Telegram: ${error?.message ?? error}`);
            return next();
          }
        })();
      };
      try {
        // Third argument `true` is the listener-options shorthand for prepend.
        unsubscribeApprovals = ctx.on('approval/request', onApproval, true);
      } catch {
        unsubscribeApprovals = ctx.on('approval/request', onApproval);
      }
    }

    // `telegram_send`: the agent writes to the owner on its own initiative.
    const tools = getService(ctx, 'tools');
    if (typeof tools?.register === 'function') {
      try {
        const dispose = tools.register(createTelegramSendTool({ bridge, log }));
        if (typeof dispose === 'function') unsubscribeTools = dispose;
        log('info', 'herramienta telegram_send registrada');
      } catch (error) {
        log('warn', `no pude registrar telegram_send: ${error?.message ?? error}`);
      }
    } else {
      log('info', 'sin servicio tools: telegram_send no disponible');
    }

    // Test/Host seam: lets the caller hold the live bridge without a service.
    if (typeof config.onBridge === 'function') config.onBridge(bridge);
    return bridge;
  })();

  boot.catch((error) => log('warn', `no arrancó: ${error?.message ?? error}`));
  onDispose(ctx, () => {
    disposed = true;
    unsubscribe();
    unsubscribeApprovals();
    unsubscribeTools();
    bridge?.cancelApprovals('cancelled');
    void bridge?.stop();
  });
  return undefined;
}
