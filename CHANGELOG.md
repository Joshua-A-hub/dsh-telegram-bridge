# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/).

## [0.3.0] — 2026-12-10

Fotos desde el teléfono, menú de comandos y nombres reales en `/chats`.

### Agregado

- **Fotos entrantes.** Una foto (con o sin pie) se descarga y se admite con
  `ctx.attachments.admitPromptContent(...)`, así que entra en la conversación como
  una imagen durable, igual que si la hubieras subido en el escritorio.
- **Imágenes enviadas como archivo** sin recomprimir, y rechazo explícito de
  documentos no-imagen con el paso siguiente ("llegan en la próxima etapa").
- **Límite de 20 MB por bot** comprobado antes de descargar, para no colgarse.
- **Menú de comandos** publicado con `setMyCommands`: al escribir `/` Telegram
  lista los comandos con su descripción.
- **`/chats` con nombres.** El título se lee del evento `session/title` de la
  sesión viva; para las sesiones cerradas se lee su log comprimido
  (`session/title` en el `*.jsonl.zstd`), se cachea en memoria y el streaming
  refresca la caché en vivo. Antes solo se mostraban nombres de sesiones vivas.
- **`/stop` y detener desde el botón.** Mientras el agente trabaja, un mensaje se
  encola y llega con un botón **⏹ Detener el turno**; el comando `/stop` hace lo
  mismo. Usa `agent.cancel({kind:'user'}, {keepInbox:true})`, igual que el GUI, así
  que lo que estaba en cola se procesa después.
- **`/new` para crear conversaciones desde el teléfono.** Sin argumento reusa la
  carpeta de la conversación enlazada; con `/new C:\ruta` usa esa carpeta (el Host
  la crea si no existe). La conversación nueva queda enlazada al chat.
- Suite `test/m5.mjs` (12 pasos), `test/m6.mjs` (11 pasos), `test/m7.mjs` (7 pasos)
  y `docs/FUTURE.md` con las ideas aceptadas.

### Corregido

- `onUserAttachment` no se guardaba en el puente: las fotos se rechazaban con
  "este perfil no puede recibir adjuntos". Lo detectó la suite M5.
- Node no decompone los frames encadenados de un log de sesión (ni sync ni
  stream): el puente parte el buffer por el magic de zstd y decodifica frame por
  frame, en asíncrono para no bloquear la app.

## [0.2.0] — 2026-12-10

El agente puede escribirte por su cuenta.

### Agregado

- Herramienta `telegram_send`: el agente manda un mensaje al chat enlazado cuando
  él lo decide ("avisame si algo falla"). No elige destino: usa el chat de la
  sesión que la llama, y se niega con un motivo claro si el puente está apagado o
  la conversación no está enlazada.
- Suite `test/m4.mjs` (6 pasos) y el adaptador de esquemas `specToJsonSchema`.

### Cambiado

- `scripts/verify.mjs` corre las cuatro suites (42 pasos en total).

## [0.1.0] — 2026-12-10

Primera versión usable: Telegram como ventana a las conversaciones de DSH.

### Agregado

- Bundle de DSH (`@local/dsh-telegram`) con fila propia, apagada por defecto.
- Cliente de la Bot API sin dependencias: long polling, envío, edición y callbacks.
- Emparejamiento por código de seis dígitos y allowlist de un único dueño.
- Interruptor `/on` `/off` persistente; arranca apagado.
- Comandos `/chats`, `/use <n>`, `/status`, `/whoami`, `/pair`, `/help`.
- Inyección de mensajes en la conversación enlazada con `followup` + `flush`.
- Reenvío de las respuestas del agente (`session/event` → `assistant/message`).
- Aprobaciones remotas con botones, timeout configurable y delegación al escritorio
  mediante `next()` cuando no hay respuesta.
- Token en el almacén de credenciales de DSH, con archivo `.token` como arranque.
- Telemetría local: `lastApproval` y `build` en el estado, visibles en `/status`.
- Tres suites de pruebas offline (36 pasos) y un validador de bundle.

### Corregido durante el desarrollo

- `resolveAgent` devuelve `{ agent }`; tratarlo como agente rompía la inyección.
- El waterfall de aprobaciones corta en el primer listener: sin `prepend` el GUI
  se quedaba con todos los pedidos.
- Un `AbortSignal` que abortaba entre el envío y el registro del listener dejaba
  la aprobación colgada.
- El estado se escribe con un solo escritor y de forma atómica para evitar
  colisiones con el guardado del puente.
