/**
 * The DSH side of the bridge: list conversations, inject a user message, and
 * turn session events into plain text.
 *
 * Every DSH API used here is reached through the plugin Context, so the bundle
 * needs no import of a shipped package. The user message is built exactly like
 * `createUserMessage` from `@deepseek-ai/dsh-llm` builds it: a frozen object
 * with a fresh uuid identity.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { chunkText } from './text.js';

export { chunkText };

const zstdDecompress = promisify(zlib.zstdDecompress);
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
/** Titles already read, so a long log is decompressed at most once per process. */
const titleCache = new Map();
/** sessionId → absolute path of its `*.jsonl.zstd` log. */
let sessionIndex;

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function buildSessionIndex() {
  const root = path.join(dshHome(), 'sessions');
  const index = new Map();
  try {
    for (const workspace of fs.readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      const workspaceDir = path.join(root, workspace.name);
      for (const session of fs.readdirSync(workspaceDir, { withFileTypes: true })) {
        if (!session.isDirectory()) continue;
        const dir = path.join(workspaceDir, session.name);
        for (const file of fs.readdirSync(dir)) {
          if (file.endsWith('.jsonl.zstd')) index.set(session.name, path.join(dir, file));
        }
      }
    }
  } catch {
    /* no sessions directory: nothing to index */
  }
  return index;
}

/**
 * Read the latest `session/title` from one compressed session log.
 *
 * DSH appends one zstd frame per event and both `zstdDecompressSync` and the
 * stream stop after the first frame, so the buffer is split on the frame magic
 * and decoded frame by frame. Each slice is decoded separately (async) to keep
 * the app responsive; a frame that fails is skipped.
 */
export async function readTitleFromLog(file) {
  const buffer = await fs.promises.readFile(file);
  const offsets = [];
  let at = buffer.indexOf(ZSTD_MAGIC, 0);
  while (at !== -1) {
    offsets.push(at);
    at = buffer.indexOf(ZSTD_MAGIC, at + 1);
  }
  if (offsets.length === 0) return undefined;

  let title;
  for (let index = 0; index < offsets.length; index += 1) {
    const slice = buffer.subarray(offsets[index], index + 1 < offsets.length ? offsets[index + 1] : buffer.length);
    let text;
    try {
      text = (await zstdDecompress(slice)).toString('utf8');
    } catch {
      continue; // the magic appeared inside compressed data
    }
    if (!text.includes('session/title')) continue;
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('session/title')) continue;
      try {
        const value = JSON.parse(line)?.data?.title;
        if (typeof value === 'string' && value.trim()) title = value.trim();
      } catch {
        /* a partial line at a frame boundary */
      }
    }
  }
  return title;
}

/** Remember a title seen live, so the log never needs to be read for it. */
export function rememberTitle(sessionId, title) {
  if (!sessionId) return;
  if (typeof title === 'string' && title.trim()) titleCache.set(sessionId, title.trim());
}

/** Title of a persisted Session, read from its log once and cached. */
export async function titleFromLog(sessionId) {
  if (titleCache.has(sessionId)) return titleCache.get(sessionId);
  if (sessionIndex === undefined) sessionIndex = buildSessionIndex();
  const file = sessionIndex.get(sessionId);
  if (!file) return undefined;
  try {
    const title = await readTitleFromLog(file);
    if (title) titleCache.set(sessionId, title);
    return title;
  } catch {
    return undefined;
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

/** Same shape as `createUserMessage({ content, source })` from dsh-llm. */
export function makeUserMessage({ content, source = { kind: 'user' } }) {
  return deepFreeze({ id: randomUUID(), role: 'user', content, source });
}

export function getService(ctx, name) {
  try {
    if (typeof ctx.get === 'function') return ctx.get(name);
  } catch {
    /* service missing in this composition */
  }
  return ctx?.[name];
}

function pick(record, ...keys) {
  for (const key of keys) {
    const value = record?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/**
 * Title recorded by the latest `session/title` event of a live Session.
 * The list summary carries no title, so the event log is the source of truth.
 */
export function eventTitleOf(session) {
  try {
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : session?.log;
    if (!Array.isArray(events)) return undefined;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event?.type !== 'session/title') continue;
      const title = event.data?.title ?? event.data?.text;
      if (typeof title === 'string' && title.trim()) return title.trim();
    }
  } catch {
    /* a session without a readable log simply has no title */
  }
  return undefined;
}

/**
 * Visible conversations, newest first.
 * @returns {Promise<Array<{sessionId: string, cwd?: string, title?: string, titleSource: string, running: boolean, updatedAt?: number}>>}
 */
export async function listSessions(ctx, { limit = 15 } = {}) {
  const query = getService(ctx, 'sessionQuery');
  if (typeof query?.listSessions !== 'function') {
    throw new Error('este perfil no tiene sessionQuery: no puedo listar conversaciones');
  }
  const sessions = getService(ctx, 'sessions');
  const records = (await query.listSessions()) ?? [];
  const items = [];
  for (const record of records) {
    const header = record?.header ?? record ?? {};
    const sessionId = pick(header, 'id', 'sessionId') ?? pick(record, 'id', 'sessionId');
    if (!sessionId) continue;

    const fromRecord =
      pick(record, 'title') ??
      pick(record?.projections?.values ?? {}, 'title') ??
      pick(record?.projections?.values?.sessionTitle ?? {}, 'title') ??
      pick(header, 'title');
    const live = sessions?.get?.(sessionId);
    const fromEvent = typeof fromRecord === 'string' ? undefined : eventTitleOf(live);
    const fromLog = typeof fromRecord === 'string' || fromEvent ? undefined : await titleFromLog(sessionId);
    const title = typeof fromRecord === 'string' ? fromRecord : (fromEvent ?? fromLog);

    items.push({
      sessionId,
      cwd: pick(header, 'cwd') ?? pick(record, 'cwd'),
      createdAt: pick(header, 'createdAt') ?? pick(record, 'createdAt'),
      updatedAt: pick(record, 'updatedAt') ?? pick(header, 'updatedAt'),
      title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
      titleSource: typeof fromRecord === 'string' ? 'record' : fromEvent ? 'event' : fromLog ? 'log' : 'none',
      live: live !== undefined,
      running: record?.running === true,
    });
  }
  items.sort((left, right) => (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0));
  return items.slice(0, limit);
}

/** Live Agent for a persisted session, activating it when needed. */export async function resolveAgent(ctx, sessionId) {
  const controller = getService(ctx, 'sessionController');
  if (typeof controller?.resolveAgent === 'function') {
    // The controller answers `{ agent }` or `{ error }`, never a bare agent.
    const resolved = await controller.resolveAgent(sessionId);
    if (resolved && typeof resolved === 'object') {
      if ('error' in resolved && resolved.error) {
        const error = resolved.error;
        throw error instanceof Error ? error : new Error(String(error));
      }
      if (resolved.agent) return resolved.agent;
    }
    if (typeof resolved?.followup === 'function') return resolved;
  }
  const agents = getService(ctx, 'agents');
  const live = agents?.get?.(sessionId);
  if (live) return live;
  throw new Error(`no pude abrir la conversación ${sessionId}`);
}

/**
 * Create one new conversation (a fresh Agent + Session) in a directory.
 * The controller creates the directory when it does not exist.
 * @param {{ cwd: string, agentPreset?: string }} input
 * @returns {Promise<{sessionId: string, cwd: string, agentPreset?: string}>}
 */
export async function createSession(ctx, { cwd, agentPreset } = {}) {
  const target = String(cwd ?? '').trim();
  if (!target) throw new Error('falta la carpeta de la conversación');
  const controller = getService(ctx, 'sessionController');
  if (typeof controller?.createSession !== 'function') {
    throw new Error('este perfil no permite crear conversaciones');
  }
  const request = { cwd: target };
  if (agentPreset) request.agentPreset = agentPreset;
  const created = await controller.createSession(request);
  const agent = created?.agent ?? created;
  const sessionId = agent?.session?.id ?? created?.sessionId;
  if (!sessionId) throw new Error('la conversación se creó pero no devolvió su id');
  return { sessionId, cwd: target, agentPreset: created?.agentPreset };
}

/** Append one user message to the session inbox and wait for durable flush. */
export async function deliverUserMessage(ctx, sessionId, text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) throw new Error('mensaje vacío');
  const agent = await resolveAgent(ctx, sessionId);
  const message = makeUserMessage({ content: [{ type: 'text', text: trimmed }] });
  agent.followup(message);
  const sessions = getService(ctx, 'sessions');
  if (typeof sessions?.flush === 'function') {
    const flushed = await sessions.flush(agent.session);
    if (flushed === false) throw new Error('la sesión no confirmó el guardado del mensaje');
  }
  return { messageId: message.id, agent, session: agent.session };
}

/**
 * Append one user message carrying an image and an optional caption.
 *
 * The attachment store normalizes the image and returns a durable reference
 * (`admitPromptContent`), so the conversation keeps working after a restart.
 * @param {{ text?: string, data: Buffer|Uint8Array|string, mediaType: string }} input
 */
export async function deliverImageMessage(ctx, sessionId, { text = '', data, mediaType } = {}) {
  const attachments = getService(ctx, 'attachments');
  if (typeof attachments?.admitPromptContent !== 'function') {
    throw new Error('este perfil no tiene almacén de adjuntos: no puedo aceptar imágenes');
  }
  if (!data) throw new Error('imagen vacía');
  if (!mediaType) throw new Error('falta el tipo de imagen');

  const parts = [];
  const caption = String(text ?? '').trim();
  if (caption) parts.push({ type: 'text', text: caption });
  parts.push({
    type: 'image',
    data: Buffer.isBuffer(data) ? data.toString('base64') : String(data),
    mediaType,
  });

  const content = await attachments.admitPromptContent(parts);
  const agent = await resolveAgent(ctx, sessionId);
  const message = makeUserMessage({ content });
  agent.followup(message);
  const sessions = getService(ctx, 'sessions');
  if (typeof sessions?.flush === 'function') {
    const flushed = await sessions.flush(agent.session);
    if (flushed === false) throw new Error('la sesión no confirmó el guardado del mensaje');
  }
  return { messageId: message.id, content, agent };
}

/** Text of one `assistant/message` event, or '' when it carries none. */
export function assistantTextOf(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/**
 * Subscribe to every session event. The listener receives `(session, event)`.
 * @returns {() => void} disposer
 */
export function subscribeSessionEvents(ctx, listener) {
  if (typeof ctx.on !== 'function') return () => {};
  const disposer = ctx.on('session/event', listener);
  return typeof disposer === 'function' ? disposer : () => {};
}

/** `/chats` line for one conversation. */
export function describeSession(item, index) {
  const where = item.cwd ? item.cwd.split(/[\\/]/).filter(Boolean).at(-1) : 'sin carpeta';
  const title = item.title ?? `conversación ${item.sessionId.slice(0, 12)}…`;
  const when = item.updatedAt ? new Date(Number(item.updatedAt)).toLocaleString('es-PE', { timeZone: 'America/Lima' }) : '';
  return `${index + 1}. ${title} · ${where}${when ? ` · ${when}` : ''}`;
}
