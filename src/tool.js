/**
 * `telegram_send`: the tool that lets the agent write to the owner's phone on
 * its own initiative ("avísame si algo falla").
 *
 * The tool never decides where to send: it uses the Telegram chat already bound
 * to the calling session, so one agent cannot post into another conversation's
 * chat. When the bridge is off or the session is unbound it returns a clear
 * refusal instead of throwing, so the model can explain what is missing.
 */

const PARAMETERS = {
  text: {
    type: 'string',
    required: true,
    description:
      'Message to send to the owner\'s Telegram chat. Plain text; keep it short and complete, it is read on a phone.',
  },
};

const OUTPUT = {
  sent: { type: 'boolean', required: true },
  chatId: { type: 'integer' },
  reason: { type: 'string' },
};

/**
 * Convert the DSH parameter-spec shape (`required` on the property) into plain
 * JSON Schema (`required` on the parent). `defineTool` does this internally; the
 * bundle reimplements it to stay free of shipped-package imports.
 */
export function specToJsonSchema(spec) {
  const properties = {};
  const required = [];
  for (const [name, node] of Object.entries(spec)) {
    if (node?.required === true) required.push(name);
    properties[name] = convertNode(node ?? {});
  }
  const schema = { type: 'object', properties, additionalProperties: false };
  if (required.length > 0) schema.required = required;
  return schema;
}

function convertNode(node) {
  const out = { ...node };
  delete out.required;
  if (out.items && typeof out.items === 'object') out.items = convertNode(out.items);
  if (out.properties && typeof out.properties === 'object') {
    const properties = {};
    const required = [];
    for (const [name, child] of Object.entries(out.properties)) {
      if (child?.required === true) required.push(name);
      properties[name] = convertNode(child ?? {});
    }
    out.properties = properties;
    if (required.length > 0) out.required = required;
    else delete out.required;
  }
  return out;
}

/**
 * Build the registry-ready tool definition for `ctx.tools.register`.
 * @param {{ bridge: import('./bridge.js').Bridge, log?: (level: string, message: string) => void }} options
 */
export function createTelegramSendTool({ bridge, log = () => {} } = {}) {
  return {
    name: 'telegram_send',
    description:
      'Send a Telegram message to the owner. Use it to report something they asked to be told about while away, or to deliver a result that is useful outside this conversation. It only works while the owner has the Telegram bridge switched on and this conversation is linked to a chat.',
    parameters: specToJsonSchema(PARAMETERS),
    output: {
      schema: specToJsonSchema(OUTPUT),
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.sent
            ? `Sent to the owner's Telegram chat (${value.chatId}).`
            : `Not sent: ${value?.reason ?? 'unknown reason'}.`,
        },
      ],
    },
    async execute(args, exec) {
      const text = String(args?.text ?? '').trim();
      if (text.length === 0) throw new Error('telegram_send requires non-empty text');

      if (!bridge) return { sent: false, reason: 'the Telegram bridge is not loaded' };
      if (!bridge.enabled) {
        return { sent: false, reason: 'the owner has the Telegram bridge switched off (/on turns it on)' };
      }

      const sessionId = exec?.agent?.session?.id;
      const chatId = bridge.chatForSession(sessionId);
      if (!chatId) {
        return { sent: false, reason: 'this conversation is not linked to any Telegram chat' };
      }

      try {
        await bridge.send(chatId, text);
      } catch (error) {
        log('warn', `telegram_send falló: ${error?.message ?? error}`);
        return { sent: false, reason: `Telegram rejected the message: ${error?.message ?? error}` };
      }
      return { sent: true, chatId };
    },
  };
}
