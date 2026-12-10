/**
 * Minimal Telegram Bot API client.
 *
 * Deliberately dependency-free: it only needs global fetch (Node 18+).
 * `baseUrl` exists so tests can point it at a local fake server; in production
 * it stays at the real API. The token never appears in error messages.
 */

export class AbortedError extends Error {
  constructor(message = 'operación cancelada') {
    super(message);
    this.name = 'AbortedError';
  }
}

export class TelegramError extends Error {
  constructor(description, { code, retryAfter, method } = {}) {
    super(method ? `${method}: ${description}` : description);
    this.name = 'TelegramError';
    this.code = code;
    this.retryAfter = retryAfter;
    this.description = description;
    this.method = method;
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
/** Telegram refuses getFile results above 20 MB for bots. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

const MEDIA_TYPES = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['json', 'application/json'],
  ['csv', 'text/csv'],
  ['zip', 'application/zip'],
]);

/** Guess a media type from a Telegram `file_path` extension. */
export function mediaTypeOf(filePath = '') {
  const extension = String(filePath).split('.').pop()?.toLowerCase() ?? '';
  return MEDIA_TYPES.get(extension) ?? 'application/octet-stream';
}

export class TelegramApi {
  #token;
  #baseUrl;
  #fetch;

  constructor({ token, baseUrl = 'https://api.telegram.org', fetchImpl } = {}) {
    if (!token) throw new Error('TelegramApi necesita un token');
    this.#token = token;
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#fetch = fetchImpl ?? globalThis.fetch;
    if (typeof this.#fetch !== 'function') {
      throw new Error('No hay fetch disponible en este runtime');
    }
  }

  /** Safe identifier for logs: never the full token. */
  get maskedToken() {
    const [id] = this.#token.split(':');
    return `${id}:…`;
  }

  async call(method, params = {}, { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const url = `${this.#baseUrl}/bot${this.#token}/${method}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new AbortedError(`timeout en ${method}`)), timeoutMs);
    const forwardAbort = () => controller.abort(new AbortedError());
    if (signal) {
      if (signal.aborted) throw new AbortedError();
      signal.addEventListener('abort', forwardAbort, { once: true });
    }

    let response;
    try {
      response = await this.#fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw new AbortedError();
      // The URL carries the token, so report only the underlying reason.
      throw new TelegramError(`no se pudo contactar a Telegram (${error?.message ?? error})`, { method });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new TelegramError(`respuesta no JSON (HTTP ${response.status})`, { method });
    }

    if (!payload?.ok) {
      throw new TelegramError(payload?.description ?? `HTTP ${response.status}`, {
        method,
        code: payload?.error_code ?? response.status,
        retryAfter: payload?.parameters?.retry_after,
      });
    }
    return payload.result;
  }

  getMe(options) {
    return this.call('getMe', {}, options);
  }

  /**
   * Long polling. Returns immediately with an empty array when no updates exist,
   * so callers own the idle delay.
   */
  getUpdates({ offset, timeoutSec = 30, allowedUpdates = ['message', 'callback_query'], signal } = {}) {
    const params = { timeout: timeoutSec };
    if (offset !== undefined) params.offset = offset;
    if (allowedUpdates) params.allowed_updates = allowedUpdates;
    return this.call('getUpdates', params, { signal, timeoutMs: (timeoutSec + 30) * 1000 });
  }

  sendMessage({ chatId, text, parseMode, replyMarkup, noPreview = true, signal }) {
    const params = { chat_id: chatId, text, link_preview_options: { is_disabled: noPreview } };
    if (parseMode) params.parse_mode = parseMode;
    if (replyMarkup) params.reply_markup = replyMarkup;
    return this.call('sendMessage', params, { signal });
  }

  editMessageText({ chatId, messageId, text, parseMode, replyMarkup, noPreview = true, signal }) {
    const params = { chat_id: chatId, message_id: messageId, text, link_preview_options: { is_disabled: noPreview } };
    if (parseMode) params.parse_mode = parseMode;
    if (replyMarkup !== undefined) params.reply_markup = replyMarkup;
    return this.call('editMessageText', params, { signal });
  }

  answerCallbackQuery({ callbackQueryId, text, showAlert = false, signal }) {
    const params = { callback_query_id: callbackQueryId, show_alert: showAlert };
    if (text) params.text = text;
    return this.call('answerCallbackQuery', params, { signal });
  }

  sendChatAction({ chatId, action = 'typing', signal }) {
    return this.call('sendChatAction', { chat_id: chatId, action }, { signal });
  }

  deleteMessage({ chatId, messageId, signal }) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId }, { signal });
  }

  /** Publish the `/` command menu shown by Telegram clients. */
  setMyCommands({ commands, languageCode, scope, signal }) {
    const params = { commands };
    if (languageCode) params.language_code = languageCode;
    if (scope) params.scope = scope;
    return this.call('setMyCommands', params, { signal });
  }

  getFile({ fileId, signal }) {
    return this.call('getFile', { file_id: fileId }, { signal });
  }

  /**
   * Download one file sent to the bot.
   * Refuses, before downloading, anything above the bot API limit.
   * @returns {Promise<{bytes: Buffer, mediaType: string, filePath: string, size: number}>}
   */
  async downloadFile({ fileId, signal, maxBytes = MAX_DOWNLOAD_BYTES } = {}) {
    const info = await this.getFile({ fileId, signal });
    if (!info?.file_path) {
      throw new TelegramError('Telegram no devolvió la ruta del archivo', { method: 'getFile' });
    }
    if (typeof info.file_size === 'number' && info.file_size > maxBytes) {
      const megabytes = (info.file_size / 1048576).toFixed(1);
      const limit = (maxBytes / 1048576).toFixed(0);
      throw new TelegramError(`el archivo pesa ${megabytes} MB y el máximo por bot es ${limit} MB`, {
        method: 'getFile',
        code: 'TOO_LARGE',
      });
    }

    const url = `${this.#baseUrl}/file/bot${this.#token}/${info.file_path}`;
    const response = await this.#fetch(url, { signal });
    if (!response.ok) {
      throw new TelegramError(`la descarga falló (HTTP ${response.status})`, { method: 'downloadFile' });
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      bytes,
      mediaType: mediaTypeOf(info.file_path),
      filePath: info.file_path,
      size: bytes.length,
    };
  }
}
