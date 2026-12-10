/**
 * A tiny in-process stand-in for the Telegram Bot API.
 *
 * Only the methods the bridge uses are implemented, plus the file endpoints so
 * attachment tests run offline. Tests push updates and inspect what the bridge
 * sent; nothing here touches the network.
 */

import http from 'node:http';

/** 1x1 PNG: enough bytes to exercise the download path. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export async function startFakeTelegram({ token = '424242:TEST', botUsername = 'fake_warrior_bot' } = {}) {
  const sent = [];
  const queue = [];
  const files = new Map();
  let nextUpdateId = 1;
  let nextFileId = 1;

  const registerFile = (path, bytes) => {
    const fileId = `file-${nextFileId++}`;
    files.set(fileId, { path, bytes });
    return { fileId, bytes };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (payload) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    // File download endpoint: /file/bot<token>/<path>
    if (req.method === 'GET') {
      const fileMatch = url.pathname.match(/^\/file\/bot([^/]+)\/(.+)$/);
      if (!fileMatch || fileMatch[1] !== token) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const wanted = decodeURIComponent(fileMatch[2]);
      const entry = [...files.values()].find((candidate) => candidate.path === wanted);
      if (!entry) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(entry.bytes);
      return;
    }

    const match = url.pathname.match(/^\/bot([^/]+)\/([A-Za-z]+)$/);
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

      case 'getFile': {
        const entry = files.get(params.file_id);
        if (!entry) return json({ ok: false, error_code: 400, description: 'file not found' });
        return json({ ok: true, result: { file_id: params.file_id, file_size: entry.bytes.length, file_path: entry.path } });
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
      case 'setMyCommands':
        sent.push({ method, ...params });
        return json({ ok: true, result: true });

      default:
        sent.push({ method, ...params });
        return json({ ok: true, result: true });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const nextBase = () => ({
    update_id: nextUpdateId++,
    message: {
      message_id: nextUpdateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 555, type: 'private' },
      from: { id: 999, is_bot: false, first_name: 'Test' },
    },
  });

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    sent,
    files,
    pending: () => queue.length,
    pushText(text, { chatId = 555, userId = 999 } = {}) {
      const update = nextBase();
      update.message.chat = { id: chatId, type: 'private' };
      update.message.from = { id: userId, is_bot: false, first_name: 'Test' };
      update.message.text = text;
      queue.push(update);
      return update;
    },
    /** Push a photo message; returns the registered file id. */
    pushPhoto({ chatId = 555, userId = 999, caption, size, bytes = PNG_1X1, path = `photos/photo-${Date.now()}.png` } = {}) {
      const file = registerFile(path, bytes);
      const update = nextBase();
      update.message.chat = { id: chatId, type: 'private' };
      update.message.from = { id: userId, is_bot: false, first_name: 'Test' };
      update.message.photo = [
        { file_id: 'small', file_unique_id: 'u1', width: 90, height: 90, file_size: 100 },
        { file_id: file.fileId, file_unique_id: 'u2', width: 1280, height: 1280, file_size: size ?? file.bytes.length },
      ];
      if (caption) update.message.caption = caption;
      queue.push(update);
      return { update, fileId: file.fileId };
    },
    /** Push an image sent as a document (no Telegram recompression). */
    pushDocument({
      chatId = 555,
      userId = 999,
      caption,
      mimeType = 'image/png',
      fileName = 'captura.png',
      bytes = PNG_1X1,
      size,
    } = {}) {
      const file = registerFile(`documents/${fileName}`, bytes);
      const update = nextBase();
      update.message.chat = { id: chatId, type: 'private' };
      update.message.from = { id: userId, is_bot: false, first_name: 'Test' };
      update.message.document = {
        file_id: file.fileId,
        file_unique_id: 'u3',
        file_name: fileName,
        mime_type: mimeType,
        file_size: size ?? file.bytes.length,
      };
      if (caption) update.message.caption = caption;
      queue.push(update);
      return { update, fileId: file.fileId };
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
