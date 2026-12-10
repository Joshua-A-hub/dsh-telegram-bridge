# Arquitectura

## Mapa de módulos

| Archivo | Rol |
|---|---|
| `index.js` | Entrada del plugin: resuelve el token, crea el puente, registra los listeners de DSH y limpia al desactivarse |
| `src/bridge.js` | Máquina de estados sin dependencias de DSH: emparejamiento, allowlist, interruptor, polling, botones de aprobación, streaming |
| `src/telegram.js` | Cliente de la Bot API sobre `fetch`: long polling, envío, edición, callbacks |
| `src/dsh.js` | Adaptador DSH: listar, resolver agente, inyectar, leer eventos |
| `src/text.js` | Troceado de mensajes largos |
| `test/` | Servidor falso de Telegram + Context de DSH simulado |

`src/bridge.js` no importa nada de DSH a propósito: se testea con Node puro.
Todo el acoplamiento vive en `src/dsh.js` e `index.js`.

## Cómo se inyecta un mensaje

```js
const message = createUserMessage({ content: [{ type: 'text', text }] }); // {id, role:'user', content, source:{kind:'user'}}
agent.followup(message);              // encola en el inbox y despierta el agente
await ctx.sessions.flush(agent.session); // espera el guardado durable
```

`createUserMessage` vive en `@deepseek-ai/dsh-llm` y solo agrega identidad y
congela. El bundle lo replica con `randomUUID` + `deepFreeze` para no depender de
un paquete que no se resuelve desde el perfil.

`followup` (a diferencia de `steer` e `inject`) usa el destino `next-turn` y
despierta al agente: es exactamente lo que hace el GUI cuando escribís.

## Cómo se resuelve el agente

```js
const resolved = await ctx.get('sessionController').resolveAgent(sessionId);
if ('error' in resolved) throw resolved.error;
return resolved.agent;   // ¡no es el agente directo!
```

Devolver `{ agent }` o `{ error }` es el contrato del controlador; tratarlo como
un agente produce `agent.followup is not a function`.

## Cómo se leen las respuestas

```js
ctx.on('session/event', (session, event) => {
  if (event.type !== 'assistant/message') return;
  const text = event.data.message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
});
```

El evento trae `{ turn, step, message, usage, stream }`. Se reenvían solo los
bloques de texto: las llamadas a herramientas y el razonamiento no se mandan.

## Aprobaciones: por qué `prepend`

El servicio de aprobaciones despacha un **waterfall** y corta en el primer
listener que devuelve un resultado. El GUI de DSH registra el suyo al montarse, y
los bundles del perfil se montan después: sin `prepend`, el GUI se queda con todos
los pedidos y a Telegram no llega ninguno.

```js
ctx.on('approval/request', handler, true); // true = prepend
```

El handler devuelve `'allowed-once'`, `'rejected'`, `'cancelled'`, o llama a
`next()` para delegar. Delega siempre que:

- el puente está apagado,
- la sesión que pide no está enlazada a ningún chat,
- nadie contestó en el teléfono (`timeout`),
- ocurrió cualquier error.

Así el escritorio sigue funcionando igual que antes del plugin.

## Adjuntos entrantes

Telegram entrega una foto como un `file_id`; el puente llama a `getFile`, comprueba
el tamaño declarado (máximo 20 MB por bot) y descarga los bytes.

La imagen se admite con el mismo servicio que usa el escritorio:

```js
const content = await ctx.attachments.admitPromptContent([
  { type: 'text', text: pie },
  { type: 'image', data: base64, mediaType: 'image/jpeg' },
]);
// → [{type:'text',…}, {type:'image', attachment: <ref durable>}]
```

`isEncodedImage` distingue una imagen codificada (`{type:'image', data}`) de una ya
almacenada (`{type:'image', attachment}`); `admitPromptContent` normaliza, guarda y
devuelve las referencias en el mismo orden. Después se arma el mensaje de usuario y
se sigue el camino normal (`followup` + `flush`).

Los documentos que no son imagen se rechazan con un mensaje explícito: guardarlos
requiere `saveFile` y un bloque `file` (v0.3.x). Las notas de voz quedan fuera
porque la transcripción de DSH no tiene español y su bundle no está montado.

## Títulos de conversación

El resumen de `sessionQuery` no trae título (`listFields` solo expone `cwd`,
`origin` y `parentSession`), y la proyección `sessionListMetadata` solo guarda
`blank` y `lastPromptAt`. El puente resuelve el título en tres pasos:

1. **Sesión viva:** se lee el último evento `session/title` de
   `session.snapshotEvents()` (fuente `event`).
2. **Sesión cerrada:** se lee su log `sessions/<workspace>/<id>/*.jsonl.zstd`
   (fuente `log`). El log se descomprime **frame por frame**: DSH agrega un frame
   zstd por evento y tanto `zstdDecompressSync` como el stream de Node se detienen
   en el primero. Se parte el buffer por el magic `28 B5 2F FD` y se decodifica
   cada tramo en asíncrono (una sesión de 8 MB tarda ~0,5 s y no bloquea la app).
   El resultado se cachea en memoria.
3. **Sin título:** se muestra un fragmento del id (fuente `none`).

Los títulos que llegan en vivo (`session/title` en `session/event`) actualizan la
caché, así que no hace falta volver a leer el log. `/chats` guarda qué fuente usó
(`titleSource`) para diagnosticarlo.

## Crear una conversación

```js
const created = await ctx.get('sessionController').createSession({ cwd });
const sessionId = created.agent.session.id;   // → { agent, agentPreset }
```

El controlador crea la carpeta si no existe (`mkdir` recursivo), compone el preset
de agente y devuelve el agente ya vivo. Después el chat se enlaza con
`bridge.setSessionFor`, que persiste el estado. `/new` sin argumento reusa el
`cwd` de la conversación enlazada (`agent.session.header.cwd`); si no hay, el de la
conversación más reciente; y si tampoco, el home del usuario.

## Detener un turno

`/stop` y el botón **⏹ Detener** usan la misma llamada que el escritorio:

```js
agent.cancel({ kind: 'user' }, { keepInbox: true });
```

`keepInbox` conserva los mensajes encolados, así que al detener el turno el
mensaje que habías mandado mientras trabajaba se procesa igual. `agent.status`
(`'running' | 'idle'`) decide si se ofrece el botón y si `/stop` tiene algo que
detener.

## Menú de comandos

`setMyCommands` se llama al arrancar; Telegram lo cachea por bot, así que no hace
falta repetirlo en cada sesión. Si la llamada falla, los comandos siguen andando:
el menú es solo descubrimiento.

## Estado persistido

`<DSH_HOME>/telegram-bridge.json`:

```json
{
  "version": 1,
  "allowedUsers": [5673761200],
  "enabled": true,
  "chats": { "5673761200": { "sessionId": "session-…" } },
  "lastApproval": { "at": "…", "sessionId": "…", "toolName": "write", "bound": true },
  "build": "m3-3"
}
```

- Escritura atómica (`tmp` + `rename`), un solo escritor a través del puente.
- `lastApproval` es telemetría para diagnosticar si el waterfall llegó al plugin.
- `build` permite verificar qué versión cargó la app (`/status`).

## Resolución del token

1. Credencial de DSH `telegram-bridge/bot-token` (`ctx.credentials.readRecord`).
2. `config.token`.
3. `TELEGRAM_BOT_TOKEN`.
4. Archivo `.token` junto al paquete.

Si el token vino de 2, 3 o 4, el plugin intenta guardarlo en el almacén de
credenciales al arrancar (`ctx.credentials.modifyRecord`).

## Por qué no usa ACP

DSH expone un servidor ACP (`dsh --profile acp`) que sería un buen puente para un
bot "con su propio agente". Este proyecto quiere lo contrario: hablar con las
conversaciones que ya están abiertas en la app, con sus herramientas y su
historial. Eso solo es posible dentro del proceso, como plugin.

## Referencias verificadas (DSH 0.2.2-rc.5)

| Qué | Dónde |
|---|---|
| `createUserMessage` | `@deepseek-ai/dsh-llm/lib/index.js:60` |
| `agent.followup` / `whenIdle` | `@deepseek-ai/dsh-agent-loop/lib/index.js:579` y `:647` |
| `assistant/message` | `@deepseek-ai/dsh-agent-loop/lib/index.js:962` |
| `session/event` (firma `(session, event)`) | `@deepseek-ai/dsh-session/lib/index.js:1661` |
| `resolveAgent` → `{ agent }` | `@deepseek-ai/dsh-api-session-controller/lib/index.js:175` |
| Vocabulario de outcomes | `@deepseek-ai/dsh-user-approval/lib/index.js:30` |
| Waterfall de aprobación | `@deepseek-ai/dsh-user-approval/lib/index.js:201` |
| `prepend` en `ctx.on` | `@deepseek-ai/cordis/lib/index.js:948` |
| Entrega programada (patrón de referencia) | `@deepseek-ai/dsh-schedule/lib/index.js:1381` |
