/**
 * A tiny in-process stand-in for the Telegram Bot API.
 *
 * Only the methods the bridge uses are implemented. Tests push updates and
 * inspect what the bridge sent, so the whole flow runs offline with no token.
 */

import http from 'node:http';

export async function startFakeTelegram({ token = '424242:TEST', botUsername = 'fake_warrior_bot' } = {}) {
  const sent = [];
  const queue = [];
  let nextUpdateId = 1;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const match = url.pathname.match(/^\/bot([^/]+)\/([A-Za-z]+)$/);
    const json = (payload) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (!match || match[1] !== token) {
      return json({ ok: false, error_code: 404, description: 'not found' });
    }

    const method = match[2];
    let body = '';
    for await (const chunk of req) body += chunk;
    let params = {};
    if (body) {
      try {
        params = JSON.parse(body);
      } catch {
        return json({ ok: false, error_code: 400, description: 'bad json' });
      }
    }

    switch (method) {
      case 'getMe':
        return json({ ok: true, result: { id: 424242, is_bot: true, first_name: 'Fake', username: botUsername } });

      case 'getUpdates': {
        const offset = Number(params.offset ?? 0);
        while (queue.length && queue[0].update_id < offset) queue.shift();
        return json({ ok: true, result: queue.splice(0, queue.length) });
      }

      case 'sendMessage':
      case 'editMessageText': {
        sent.push({ method, ...params });
        return json({
          ok: true,
          result: { message_id: sent.length, chat: { id: params.chat_id }, text: params.text ?? '' },
        });
      }

      case 'answerCallbackQuery':
      case 'sendChatAction':
      case 'deleteMessage':
        sent.push({ method, ...params });
        return json({ ok: true, result: true });

      default:
        sent.push({ method, ...params });
        return json({ ok: true, result: true });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    sent,
    pending: () => queue.length,
    pushText(text, { chatId = 555, userId = 999 } = {}) {
      const update = {
        update_id: nextUpdateId++,
        message: {
          message_id: nextUpdateId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: 'private' },
          from: { id: userId, is_bot: false, first_name: 'Test' },
          text,
        },
      };
      queue.push(update);
      return update;
    },
    pushCallback(data, { chatId = 555, userId = 999, callbackId = `cb-${Date.now()}` } = {}) {
      const update = {
        update_id: nextUpdateId++,
        callback_query: {
          id: callbackId,
          from: { id: userId, is_bot: false, first_name: 'Test' },
          message: { message_id: 1, chat: { id: chatId, type: 'private' } },
          data,
        },
      };
      queue.push(update);
      return update;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
