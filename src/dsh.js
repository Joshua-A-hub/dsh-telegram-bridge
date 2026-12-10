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
import { chunkText } from './text.js';

export { chunkText };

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
 * Visible conversations, newest first.
 * @returns {Promise<Array<{sessionId: string, cwd?: string, title?: string, running: boolean, updatedAt?: number}>>}
 */
export async function listSessions(ctx, { limit = 15 } = {}) {
  const query = getService(ctx, 'sessionQuery');
  if (typeof query?.listSessions !== 'function') {
    throw new Error('este perfil no tiene sessionQuery: no puedo listar conversaciones');
  }
  const records = (await query.listSessions()) ?? [];
  const items = [];
  for (const record of records) {
    const header = record?.header ?? record ?? {};
    const sessionId = pick(header, 'id', 'sessionId') ?? pick(record, 'id', 'sessionId');
    if (!sessionId) continue;
    const title = pick(record, 'title') ?? pick(record?.metadata ?? {}, 'title') ?? pick(header, 'title');
    items.push({
      sessionId,
      cwd: pick(header, 'cwd') ?? pick(record, 'cwd'),
      createdAt: pick(header, 'createdAt') ?? pick(record, 'createdAt'),
      updatedAt: pick(record, 'updatedAt') ?? pick(header, 'updatedAt'),
      title: typeof title === 'string' ? title : undefined,
      running: record?.running === true || record?.agentAvailable === false ? record?.running === true : false,
    });
  }
  items.sort((left, right) => (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0));
  return items.slice(0, limit);
}

/** Live Agent for a persisted session, activating it when needed. */
export async function resolveAgent(ctx, sessionId) {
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
