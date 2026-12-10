/**
 * The bridge state machine: pairing, allowlist, on/off switch, long polling.
 *
 * This module knows nothing about DSH on purpose. The Host plugin injects the
 * real behaviour through `onUserMessage`, which makes the whole thing testable
 * with plain Node against a fake Telegram server.
 *
 * The bridge always polls, so `/on` can arrive from the phone. What the switch
 * gates is *forwarding*: with the bridge off, messages are acknowledged and
 * discarded.
 */

import { randomUUID } from 'node:crypto';
import { AbortedError, MAX_DOWNLOAD_BYTES, TelegramError } from './telegram.js';
import { chunkText } from './text.js';

/** Command menu published to Telegram; `/` shows it in every client. */
export const BOT_COMMANDS = [
  { command: 'chats', description: 'Listar tus conversaciones' },
  { command: 'new', description: 'Crear una conversación nueva' },
  { command: 'use', description: 'Enlazar una conversación por número' },
  { command: 'on', description: 'Encender el puente' },
  { command: 'off', description: 'Apagar el puente' },
  { command: 'stop', description: 'Detener el turno en curso' },
  { command: 'status', description: 'Estado, sesión y build' },
  { command: 'whoami', description: 'Tu id y el de este chat' },
  { command: 'help', description: 'Ayuda y lista de comandos' },
  { command: 'pair', description: 'Autorizar tu usuario con un código' },
];

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export const DEFAULT_STATE = () => ({ version: 1, allowedUsers: [], enabled: false, chats: {} });

export function normalizeState(raw) {
  const base = DEFAULT_STATE();
  if (!raw || typeof raw !== 'object') return base;
  return {
    version: 1,
    allowedUsers: Array.isArray(raw.allowedUsers)
      ? [...new Set(raw.allowedUsers.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [],
    enabled: raw.enabled === true,
    chats: raw.chats && typeof raw.chats === 'object' ? { ...raw.chats } : {},
  };
}

/** Six digits, no leading zero, as a readable pairing code. */
export function makePairingCode(random = Math.random) {
  return String(100000 + Math.floor(random() * 900000));
}

export class Bridge {
  /**
   * @param {object} options
   * @param {import('./telegram.js').TelegramApi} options.api
   * @param {(entry: {level: string, message: string}) => void} [options.log]
   * @param {object} [options.state] persisted state (normalized in place)
   * @param {(state: object) => void | Promise<void>} [options.persist]
   * @param {(context: {chatId: number, userId: number, text: string}) => Promise<string | undefined>} [options.onUserMessage]
   * @param {boolean} [options.dryRun]
   * @param {number} [options.pollTimeoutSec]
   * @param {number} [options.pollIdleMs]
   * @param {number} [options.errorBackoffMs]
   * @param {boolean} [options.autoStart]
   */
  constructor(options = {}) {
    const {
      api,
      log = () => {},
      state,
      persist = () => {},
      onUserMessage,
      onUserAttachment,
      onAction,
      onCreateSession,
      sessions,
      dryRun = false,
      pollTimeoutSec = 30,
      pollIdleMs = 400,
      errorBackoffMs = 3000,
      autoStart = true,
    } = options;

    if (!api) throw new Error('Bridge necesita un cliente de Telegram');
    this.api = api;
    this.log = log;
    this.state = normalizeState(state);
    this.persist = persist;
    this.onUserMessage = onUserMessage;
    this.onUserAttachment = onUserAttachment;
    this.onAction = onAction;
    this.onCreateSession = onCreateSession;
    this.sessions = sessions ?? null;
    this.dryRun = dryRun;
    this.pollTimeoutSec = pollTimeoutSec;
    this.pollIdleMs = pollIdleMs;
    this.errorBackoffMs = errorBackoffMs;

    this.pairingCode = null;
    this.botUsername = null;
    this.lastError = null;
    this.started = false;

    this.#offset = 0;
    this.#controller = null;
    this.#loop = null;
    this.#autoStart = autoStart;
    this.#queue = Promise.resolve();
    this.#lastList = new Map();
    this.#approvals = new Map();
  }

  #offset;
  #controller;
  #loop;
  #autoStart;
  #queue;
  #lastList;
  #approvals;

  get enabled() {
    return this.state.enabled === true;
  }

  get allowlist() {
    return [...this.state.allowedUsers];
  }

  isAuthorized(userId) {
    return this.state.allowedUsers.includes(Number(userId));
  }

  sessionFor(chatId) {
    return this.state.chats?.[String(chatId)]?.sessionId ?? null;
  }

  setSessionFor(chatId, sessionId) {
    const key = String(chatId);
    this.state.chats[key] = { ...(this.state.chats[key] ?? {}), sessionId };
    this.#save();
  }

  async setEnabled(enabled) {
    this.state.enabled = enabled === true;
    await this.#save();
    return this.state.enabled;
  }

  /** Record a small diagnostic fact in the persisted state (single writer). */
  async noteDiagnostic(key, value) {
    this.state[key] = value;
    await this.#save();
  }

  async #save() {
    try {
      await this.persist(this.state);
    } catch (error) {
      this.log({ level: 'warn', message: `no se pudo guardar el estado: ${error?.message ?? error}` });
    }
  }

  /** Start polling. Safe to call twice. */
  async start() {
    if (this.started) return this;
    this.started = true;
    this.#controller = new AbortController();

    if (this.state.allowedUsers.length === 0) {
      this.pairingCode = makePairingCode();
      this.state.pairingCode = this.pairingCode;
      await this.#save();
      this.log({
        level: 'info',
        message: `sin usuarios autorizados: mandá /pair ${this.pairingCode} al bot desde tu Telegram para emparejar`,
      });
    }

    try {
      const me = await this.api.getMe({ signal: this.#controller.signal });
      this.botUsername = me?.username ?? null;
      this.log({ level: 'info', message: `conectado como @${this.botUsername ?? 'bot'}` });
    } catch (error) {
      if (error instanceof AbortedError) return this;
      this.lastError = error;
      this.log({ level: 'warn', message: `getMe falló: ${error.message}` });
    }

    // Publish the `/` menu. Failure is cosmetic: the commands still work.
    // A dry run stays side-effect free, so it never touches the bot profile.
    if (!this.dryRun) {
      try {
        await this.api.setMyCommands({ commands: BOT_COMMANDS, signal: this.#controller.signal });
        this.log({ level: 'info', message: 'menú de comandos publicado' });
      } catch (error) {
        if (!(error instanceof AbortedError)) {
          this.log({ level: 'warn', message: `no pude publicar el menú: ${error.message}` });
        }
      }
    }

    if (this.#autoStart) this.#loop = this.#pollLoop();
    return this;
  }

  /** Poll once; useful for tests and for a Host that drives its own timer. */
  async pollOnce() {
    const signal = this.#controller?.signal;
    const updates = await this.api.getUpdates({
      offset: this.#offset || undefined,
      timeoutSec: 0,
      signal,
    });
    for (const update of updates ?? []) {
      this.#offset = Math.max(this.#offset, Number(update.update_id) + 1);
      await this.#handleUpdate(update);
    }
    return updates?.length ?? 0;
  }

  async stop() {
    this.started = false;
    this.cancelApprovals('cancelled');
    this.#controller?.abort();
    this.#controller = null;
    const loop = this.#loop;
    this.#loop = null;
    if (loop) await loop.catch(() => {});
  }

  async #pollLoop() {
    while (this.started) {
      try {
        const updates = await this.api.getUpdates({
          offset: this.#offset || undefined,
          timeoutSec: this.pollTimeoutSec,
          signal: this.#controller.signal,
        });
        if (updates?.length) {
          for (const update of updates) {
            this.#offset = Math.max(this.#offset, Number(update.update_id) + 1);
            await this.#handleUpdate(update);
          }
        } else {
          await sleep(this.pollIdleMs, this.#controller.signal);
        }
      } catch (error) {
        if (!this.started || error instanceof AbortedError) break;
        this.lastError = error;
        if (error instanceof TelegramError && error.code === 409) {
          this.log({ level: 'warn', message: 'otra instancia está haciendo polling (409); reintento en 2s' });
          await sleep(2000, this.#controller.signal).catch(() => {});
          continue;
        }
        this.log({ level: 'warn', message: `error de polling: ${error.message}` });
        await sleep(this.errorBackoffMs, this.#controller.signal).catch(() => {});
      }
    }
  }

  async #handleUpdate(update) {
    if (update.callback_query) {
      await this.#handleCallback(update.callback_query);
      return;
    }
    if (update.message) await this.#handleMessage(update.message);
  }

  async #handleMessage(message) {
    const chatId = message.chat?.id;
    const userId = message.from?.id;
    const text = (message.text ?? '').trim();
    if (!chatId || !userId) return;

    const photo = Array.isArray(message.photo) && message.photo.length > 0 ? message.photo.at(-1) : undefined;
    if (photo || message.document) {
      await this.#handleAttachment({
        chatId,
        userId,
        photo,
        document: message.document,
        caption: (message.caption ?? '').trim(),
      });
      return;
    }

    if (!text) {
      await this.#reply(chatId, 'Por ahora entiendo texto, fotos e imágenes enviadas como archivo.');
      return;
    }

    const command = text.startsWith('/') ? text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '') : null;

    if (command === '/pair') return this.#handlePair(text, chatId, userId);
    if (!this.isAuthorized(userId)) {
      await this.#reply(chatId, `No autorizado (id ${userId}). Este bot es privado.`);
      return;
    }

    switch (command) {
      case '/start':
      case '/help':
        return this.#reply(chatId, this.#helpText());
      case '/whoami':
        return this.#reply(
          chatId,
          [
            `usuario: ${userId}`,
            `chat: ${chatId}`,
            `puente: ${this.enabled ? 'encendido' : 'apagado'}`,
            `sesión: ${this.sessionFor(chatId) ?? 'sin enlazar'}`,
            this.dryRun ? 'modo: seco (no toca DSH)' : 'modo: real',
          ].join('\n'),
        );
      case '/on': {
        await this.setEnabled(true);
        const target = this.sessionFor(chatId);
        return this.#reply(
          chatId,
          target
            ? `Puente encendido → sesión ${target}. Escribí y va para allá.`
            : 'Puente encendido, pero no hay sesión enlazada todavía. Usá /chats cuando esté listo.',
        );
      }
      case '/off':
        await this.setEnabled(false);
        return this.#reply(chatId, 'Puente apagado. Nada de lo que escribas va a DSH.');
      case '/status': {
        const seen = this.state.lastApproval;
        const last = seen ? `\núltimo permiso: ${seen.toolName ?? '?'} · ${seen.at}` : '';
        return this.#reply(
          chatId,
          `puente: ${this.enabled ? 'encendido' : 'apagado'}\nsesión: ${this.sessionFor(chatId) ?? 'sin enlazar'}\nbuild: ${this.state.build ?? '?'}${last}`,
        );
      }
      case '/chats':
        return this.#handleChats(chatId);
      case '/new':
        return this.#handleNew(text, chatId);
      case '/use':
        return this.#handleUse(text, chatId);
      case '/stop':
        return this.#handleStop(chatId);
      default:
        break;
    }

    if (!this.enabled) {
      await this.#reply(chatId, 'El puente está apagado. Mandá /on para encenderlo.');
      return;
    }

    let answer;
    try {
      answer = await this.onUserMessage?.({ chatId, userId, text });
    } catch (error) {
      this.log({ level: 'warn', message: `onUserMessage falló: ${error?.message ?? error}` });
      await this.#reply(chatId, `No pude entregar el mensaje a DSH: ${error?.message ?? error}`);
      return;
    }
    if (typeof answer === 'string' && answer.length > 0) await this.#reply(chatId, answer);
    else if (answer && typeof answer === 'object' && typeof answer.text === 'string') {
      await this.#replyWithButtons(chatId, answer.text, answer.buttons);
    }
  }

  /** Stop the running turn through the Host hook, then report what happened. */
  async #handleStop(chatId) {
    if (typeof this.onAction !== 'function') {
      await this.#reply(chatId, 'Este perfil de DSH no permite detener turnos.');
      return;
    }
    let reply;
    try {
      reply = await this.onAction({ action: 'stop', chatId });
    } catch (error) {
      reply = `No pude detener el turno: ${error?.message ?? error}`;
    }
    if (typeof reply === 'string' && reply.length > 0) await this.#reply(chatId, reply);
  }

  /** Send one message with inline action buttons (`act:<action>` callbacks). */
  async #replyWithButtons(chatId, text, buttons = []) {
    const rows = (Array.isArray(buttons) ? buttons : [])
      .filter((button) => button && button.action)
      .map((button) => [{ text: button.text ?? button.action, callback_data: `act:${button.action}` }]);
    if (rows.length === 0) return this.#reply(chatId, text);
    this.log({ level: 'debug', message: `→ ${chatId}: ${text.split('\n')[0].slice(0, 120)} [botones]` });
    if (this.dryRun) return { dryRun: true };
    try {
      return await this.api.sendMessage({ chatId, text, replyMarkup: { inline_keyboard: rows } });
    } catch (error) {
      if (error instanceof AbortedError) return null;
      this.log({ level: 'warn', message: `no pude responder con botones a ${chatId}: ${error.message}` });
      return null;
    }
  }

  /**
   * Download an incoming photo or image document and hand the bytes to the Host.
   * Documents that are not images are refused with a clear next step.
   */
  async #handleAttachment({ chatId, userId, photo, document, caption }) {
    if (!this.isAuthorized(userId)) {
      await this.#reply(chatId, `No autorizado (id ${userId}). Este bot es privado.`);
      return;
    }
    if (!this.enabled) {
      await this.#reply(chatId, 'El puente está apagado: la imagen no se envió. Mandá /on para encenderlo.');
      return;
    }
    if (!this.sessionFor(chatId)) {
      await this.#reply(chatId, 'Primero enlazá una conversación: /chats y después /use <número>.');
      return;
    }
    if (typeof this.onUserAttachment !== 'function') {
      await this.#reply(chatId, 'Este perfil no puede recibir adjuntos todavía.');
      return;
    }

    const fileId = photo?.file_id ?? document?.file_id;
    const isImage = Boolean(photo) || /^image\//i.test(document?.mime_type ?? '');
    if (!isImage) {
      await this.#reply(
        chatId,
        'Por ahora solo acepto fotos e imágenes enviadas como archivo. Los documentos (PDF, zip, etc.) llegan en la próxima etapa.',
      );
      return;
    }
    if (!fileId) {
      await this.#reply(chatId, 'No pude identificar el archivo en el mensaje.');
      return;
    }
    const declared = photo?.file_size ?? document?.file_size;
    if (typeof declared === 'number' && declared > MAX_DOWNLOAD_BYTES) {
      await this.#reply(
        chatId,
        `La imagen pesa ${(declared / 1048576).toFixed(1)} MB y el máximo por bot es 20 MB. Mandala más chica o como enlace.`,
      );
      return;
    }

    try {
      await this.api.sendChatAction({ chatId, action: 'upload_photo' });
    } catch {
      /* the indicator is cosmetic */
    }

    let file;
    try {
      file = await this.api.downloadFile({ fileId });
    } catch (error) {
      await this.#reply(chatId, `No pude descargar la imagen: ${error?.message ?? error}`);
      return;
    }

    let answer;
    try {
      answer = await this.onUserAttachment({
        chatId,
        userId,
        sessionId: this.sessionFor(chatId),
        bytes: file.bytes,
        mediaType: file.mediaType,
        caption,
      });
    } catch (error) {
      this.log({ level: 'warn', message: `adjunto falló: ${error?.message ?? error}` });
      await this.#reply(chatId, `No pude entregar la imagen a DSH: ${error?.message ?? error}`);
      return;
    }
    if (typeof answer === 'string' && answer.length > 0) await this.#reply(chatId, answer);
  }

  async #handlePair(text, chatId, userId) {
    const code = text.split(/\s+/)[1] ?? '';
    if (this.isAuthorized(userId)) {
      await this.#reply(chatId, `Ya estás autorizado (id ${userId}).`);
      return;
    }
    if (!this.pairingCode) this.pairingCode = makePairingCode();
    if (code !== this.pairingCode) {
      await this.#reply(chatId, 'Código incorrecto. Pedilo en el log de la app o probá de nuevo.');
      return;
    }
    this.state.allowedUsers = [...new Set([...this.state.allowedUsers, Number(userId)])];
    this.pairingCode = null;
    delete this.state.pairingCode;
    await this.#save();
    this.log({ level: 'info', message: `usuario ${userId} emparejado` });
    await this.#reply(chatId, `Listo, quedaste autorizado (id ${userId}). El puente sigue apagado: /on cuando quieras.`);
  }

  #helpText() {
    return [
      'Comandos:',
      '/chats — listar tus conversaciones',
      '/new [carpeta] — crear una conversación y enlazarla a este chat',
      '/use <n> — enlazar este chat a una conversación',
      '/on — encender el puente',
      '/off — apagarlo',
      '/stop — detener el turno que está corriendo',
      '/status — estado actual',
      '/whoami — tu id y tu chat',
      '/pair <código> — autorizarte (solo la primera vez)',
      '',
      'También podés mandar una foto (con o sin texto) y entra en la conversación enlazada.',
    ].join('\n');
  }

  async #handleChats(chatId) {
    if (typeof this.sessions?.list !== 'function') {
      await this.#reply(chatId, 'Este perfil de DSH no expone el listado de conversaciones.');
      return;
    }
    let items;
    try {
      items = await this.sessions.list();
    } catch (error) {
      await this.#reply(chatId, `No pude listar las conversaciones: ${error?.message ?? error}`);
      return;
    }
    if (!Array.isArray(items) || items.length === 0) {
      await this.#reply(chatId, 'No encontré conversaciones visibles.');
      return;
    }
    this.#lastList.set(chatId, items);
    void this.noteDiagnostic('lastChats', {
      at: new Date().toISOString(),
      count: items.length,
      titles: items.slice(0, 3).map((item) => ({
        id: item.sessionId.slice(0, 18),
        source: item.titleSource ?? 'unknown',
        title: item.title ?? null,
      })),
    });
    const format =
      typeof this.sessions.describe === 'function'
        ? (item, index) => this.sessions.describe(item, index)
        : (item, index) => `${index + 1}. ${item.sessionId}`;
    const lines = items.map(format);
    const current = this.sessionFor(chatId);
    const marked = lines.map((line, index) => (items[index].sessionId === current ? `${line}   ← en uso` : line));
    await this.#reply(chatId, ['Conversaciones:', ...marked, '', 'Enlazá una con /use <número>.'].join('\n'));
  }

  /**
   * Create a new conversation and bind it to this chat.
   * `/new` reuses the bound conversation's folder; `/new <ruta>` uses that folder
   * (the Host creates it when it does not exist).
   */
  async #handleNew(text, chatId) {
    if (typeof this.onCreateSession !== 'function') {
      await this.#reply(chatId, 'Este perfil de DSH no permite crear conversaciones.');
      return;
    }
    const argument = text.split(/\s+/).slice(1).join(' ').trim();
    let result;
    try {
      result = await this.onCreateSession({ chatId, cwd: argument.length > 0 ? argument : undefined });
    } catch (error) {
      await this.#reply(chatId, `No pude crear la conversación: ${error?.message ?? error}`);
      return;
    }
    if (typeof result === 'string' && result.length > 0) await this.#reply(chatId, result);
  }

  async #handleUse(text, chatId) {
    const chosen = Number(text.split(/\s+/)[1]);
    const items = this.#lastList.get(chatId);
    if (!Array.isArray(items) || items.length === 0) {
      await this.#reply(chatId, 'Primero mandá /chats para ver la lista.');
      return;
    }
    if (!Number.isInteger(chosen) || chosen < 1 || chosen > items.length) {
      await this.#reply(chatId, `Elegí un número entre 1 y ${items.length}.`);
      return;
    }
    const item = items[chosen - 1];
    this.setSessionFor(chatId, item.sessionId);
    const label = item.title ?? item.sessionId;
    await this.#reply(
      chatId,
      `Enlazado: ${label}\nPuente: ${this.enabled ? 'encendido' : 'apagado'}${this.enabled ? '' : ' — mandá /on para escribirle'}`,
    );
  }

  async #reply(chatId, text) {
    this.log({ level: 'debug', message: `→ ${chatId}: ${text.split('\n')[0].slice(0, 120)}` });
    if (this.dryRun) return { dryRun: true };
    try {
      return await this.api.sendMessage({ chatId, text });
    } catch (error) {
      if (error instanceof AbortedError) return null;
      this.log({ level: 'warn', message: `no pude responder a ${chatId}: ${error.message}` });
      return null;
    }
  }

  /** Public send from the Host: long text is split into Telegram-sized messages. */
  async send(chatId, text) {
    for (const chunk of chunkText(text)) await this.#reply(chatId, chunk);
  }

  /** The Telegram chat bound to one DSH session, when a binding exists. */
  chatForSession(sessionId) {
    if (!sessionId) return null;
    for (const [chatId, binding] of Object.entries(this.state.chats ?? {})) {
      if (binding?.sessionId === sessionId) return Number(chatId);
    }
    return null;
  }

  /**
   * Forward one assistant message to the chat that owns its session.
   * Silent when the bridge is off or nobody is bound: no spam, no side effects.
   */
  async notifySession(sessionId, text) {
    if (!this.enabled) return false;
    const chatId = this.chatForSession(sessionId);
    if (!chatId) return false;
    const clean = String(text ?? '').trim();
    if (!clean) return false;
    await this.send(chatId, clean);
    return true;
  }

  /** Best-effort "escribiendo…" indicator. */
  async typing(chatId) {
    try {
      await this.api.sendChatAction({ chatId, action: 'typing' });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Ask the owner to allow one sensitive action.
   *
   * @returns {Promise<'allow'|'reject'|'timeout'|'cancelled'>}
   *   `timeout` means nobody answered and the caller should delegate; it is not
   *   a rejection, so the desktop UI can still ask.
   */
  async requestApproval({ chatId, title, detail, timeoutMs = 180_000, signal } = {}) {
    if (signal?.aborted) return 'cancelled';
    const id = randomUUID().slice(0, 8);
    const header = String(title ?? '').trim() || 'El agente pide permiso';
    const body = String(detail ?? '').trim();
    const text = (body ? `${header}\n\n${body}` : header).slice(0, 3500);
    const keyboard = {
      inline_keyboard: [
        [
          { text: '✅ Permitir', callback_data: `ap:${id}:a` },
          { text: '❌ Rechazar', callback_data: `ap:${id}:r` },
        ],
      ],
    };

    let messageId;
    try {
      const sent = await this.api.sendMessage({ chatId, text, replyMarkup: keyboard });
      messageId = sent?.message_id;
    } catch (error) {
      this.log({ level: 'warn', message: `no pude mostrar la aprobación: ${error?.message ?? error}` });
      return 'timeout';
    }

    return await new Promise((resolve) => {
      const settle = (decision) => {
        const entry = this.#approvals.get(id);
        if (!entry) return;
        this.#approvals.delete(id);
        clearTimeout(entry.timer);
        if (entry.onAbort) signal?.removeEventListener('abort', entry.onAbort);
        entry.resolve(decision);
        void this.#finishApproval(chatId, messageId, text, decision);
      };

      const entry = { resolve, settle, timer: null, onAbort: null, text };
      this.#approvals.set(id, entry);
      entry.timer = setTimeout(() => settle('timeout'), timeoutMs);

      if (signal) {
        const onAbort = () => settle('cancelled');
        entry.onAbort = onAbort;
        // The signal can abort between the send and this registration.
        if (signal.aborted) {
          settle('cancelled');
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /** Cancel every pending approval prompt (used when the bridge stops). */
  cancelApprovals(reason = 'cancelled') {
    for (const entry of [...this.#approvals.values()]) entry.settle(reason);
  }

  async #handleCallback(query) {
    const data = String(query?.data ?? '');
    const match = /^ap:([A-Za-z0-9]+):([ar])$/.exec(data);
    const answer = async (text) => {
      try {
        await this.api.answerCallbackQuery({ callbackQueryId: query.id, text });
      } catch {}
    };

    if (!match) {
      const actionMatch = /^act:([a-z]+)$/.exec(data);
      if (!actionMatch) return answer('Botón desconocido.');
      if (!this.isAuthorized(query.from?.id)) return answer('No autorizado.');
      const actionChatId = query.message?.chat?.id;
      let reply;
      try {
        reply = await this.onAction?.({ action: actionMatch[1], chatId: actionChatId });
      } catch (error) {
        reply = `No pude completar la acción: ${error?.message ?? error}`;
      }
      await answer(typeof reply === 'string' ? reply.slice(0, 180) : 'Hecho');
      if (typeof reply === 'string' && reply.length > 0 && actionChatId) await this.#reply(actionChatId, reply);
      return;
    }
    const [, id, action] = match;
    if (!this.isAuthorized(query.from?.id)) return answer('No autorizado.');

    const entry = this.#approvals.get(id);
    if (!entry) return answer('Ese pedido ya expiró.');

    entry.settle(action === 'a' ? 'allow' : 'reject');
    return answer(action === 'a' ? 'Permitido' : 'Rechazado');
  }

  async #finishApproval(chatId, messageId, originalText, decision) {
    const suffix = {
      allow: '✅ Permitido desde Telegram',
      reject: '❌ Rechazado desde Telegram',
      timeout: '⏱️ Sin respuesta en el teléfono',
      cancelled: '⛔ Cancelado',
    }[decision] ?? decision;
    if (!messageId) return;
    try {
      await this.api.editMessageText({
        chatId,
        messageId,
        text: `${originalText}\n\n${suffix}`,
        replyMarkup: { inline_keyboard: [] },
      });
    } catch {
      /* the decision already counted; a failed edit is cosmetic */
    }
  }
}
