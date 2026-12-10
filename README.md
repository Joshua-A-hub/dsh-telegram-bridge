# Telegram Bridge for DeepSeek Harness

> Talk to your local DeepSeek Harness conversations from Telegram. Send a prompt
> from your phone, read the answer in the same chat, and approve sensitive
> actions with a button — while the work runs on your own machine.

**Estado:** `v0.3.0` — conversaciones (enlazar, crear y detener), mensajes,
aprobaciones, avisos del agente y **fotos** desde el teléfono. El menú de comandos
aparece al escribir `/` y `/chats` muestra los nombres reales de tus
conversaciones, también las cerradas (se leen de su log). Lo que falta está en
[ROADMAP](ROADMAP.md) y las ideas aceptadas en [docs/FUTURE.md](docs/FUTURE.md).

🇬🇧 English summary at the bottom.

---

## Qué es

Un plugin de [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(DSH) que convierte a Telegram en una ventana a **tus** conversaciones: las mismas
que ves en el escritorio, con tu historial, tus herramientas y tus archivos.
No es un agente aparte: lo que escribís desde el teléfono entra en la conversación
que elijas, y lo que el agente responde vuelve al chat.

Si el agente necesita permiso para algo delicado, el pedido llega con dos botones.
Si no contestás en tres minutos, el pedido se delega al escritorio en vez de
decidir por vos.

## Por qué no un bot con su propio agente

Porque ya existen (y están bien) los bots que levantan un agente nuevo por chat.
Este hace otra cosa: engancha la conversación que **ya está viva** en tu DSH, así
que sigue el hilo, respeta tus herramientas y no duplica contexto. Las tres piezas
que lo permiten ya vienen dentro de DSH y las usa su propio programador de tareas:

| Pieza | API de DSH |
|---|---|
| Meter un mensaje en una sesión existente | `createUserMessage` + `agent.followup()` + `ctx.sessions.flush()` |
| Resolver el agente de una sesión | `sessionController.resolveAgent(id)` → `{ agent }` |
| Ver lo que responde | evento `session/event` (`assistant/message`) |
| Contestar aprobaciones | waterfall `approval/request` |
| Listar conversaciones | `sessionQuery.listSessions()` |

## Requisitos

- DeepSeek Harness instalado y funcionando (probado con `0.2.2-rc.5` en Windows 11).
- Un bot de Telegram propio (lo creás en dos minutos con `@BotFather`).
- La app tiene que estar abierta: **no hay demonio ni nube**. Si cerrás DSH, el bot no contesta.

## Instalación rápida

1. **Crear el bot.** En Telegram hablá con `@BotFather` → `/newbot` → elegí nombre
   y un usuario terminado en `bot`. Copiá el token (`123456789:AAH…`).

2. **Guardar el token** en un archivo `.token` dentro de la carpeta del plugin
   (una sola línea, sin comillas):

   ```
   dsh-telegram-bridge/.token
   ```

   También podés usar la variable de entorno `TELEGRAM_BOT_TOKEN`. Al arrancar, el
   plugin copia el token al almacén de credenciales de DSH y ya no vuelve a leer
   el archivo.

3. **Instalar el bundle.** En DSH: **Plugins** → **Add plugin** → elegí la carpeta
   `dsh-telegram-bridge`. La fila queda con `enabled: false` a propósito y el
   plugin arranca **apagado**.

4. **Emparejar tu cuenta.** En el log de la app aparece un código de seis dígitos.
   Mandale al bot:

   ```
   /pair 123456
   ```

5. **Enlazar una conversación.** Desde Telegram:

   ```
   /chats
   /use 3
   /on
   ```

6. **Listo.** Escribí y va a esa conversación.

Los pasos detallados, con capturas del flujo y solución de problemas, están en
[docs/INSTALL.md](docs/INSTALL.md).

## Comandos

| Comando | Qué hace |
|---|---|
| `/pair <código>` | Autoriza tu usuario de Telegram (solo la primera vez) |
| `/chats` | Lista tus conversaciones con su nombre, la más reciente primero |
| `/new [carpeta]` | Crea una conversación y la enlaza a este chat (sin carpeta, usa la de la conversación actual) |
| `/use <n>` | Enlaza este chat a la conversación `n` de la lista |
| `/on` | Enciende el puente: los mensajes van a DSH y las respuestas vuelven |
| `/off` | Lo apaga: no se entrega nada, no se reenvía nada |
| `/stop` | Detiene el turno que está corriendo (lo que estaba en cola sigue) |
| `/status` | Estado, conversación enlazada, build y último permiso visto |
| `/whoami` | Tu id de usuario, el id del chat y el modo |

Cuando el agente está trabajando y le escribís, el mensaje **se encola** y te
aparece un botón **⏹ Detener el turno** para interrumpirlo sin perder la cola.

## Que el agente te avise solo

Decile algo como:

> Me voy de casa. Si algo falla mientras corrés las pruebas, avisame por Telegram.

El agente tiene una herramienta, `telegram_send`, que manda un mensaje al chat
enlazado **cuando él lo decide**. No elige destino: siempre es el chat de la
conversación desde la que actúa, así que no puede escribir en otro lado. Si el
puente está apagado o la conversación no está enlazada, la herramienta devuelve
el motivo en vez de fallar en silencio.

## Fotos

Mandá una foto (con o sin texto) y entra en la conversación enlazada: el agente la
ve y puede trabajar con ella. También podés mandarla **como archivo** si querés
que no la recomprima Telegram y conserve la calidad original.

Límites que conviene saber:

| Límite | Valor | Qué pasa |
|---|---|---|
| Descarga por bot | 20 MB | Las más grandes se rechazan con un mensaje claro, sin colgarse |
| Fotos enviadas como *photo* | ~1280 px | Telegram las recompresa; para calidad, mandalas como archivo |
| Almacenamiento | permanente | DSH guarda las imágenes en `~/.dsh/attachments` y no las borra solo |

Los documentos (PDF, zip, código) todavía no: están en la hoja de ruta y el puente
te lo dice explícitamente cuando mandás uno.

## Menú de comandos

Al escribir `/` en el chat, Telegram muestra la lista de comandos con su
descripción. Se publica solo al arrancar el plugin (`setMyCommands`), así que no
tenés que memorizarlos.

## Seguridad

- **Privado por defecto:** sin emparejamiento el bot solo acepta `/pair`.
- **Apagado por defecto:** el interruptor se enciende a mano.
- **Aprobaciones nunca automáticas:** el puente reenvía la decisión, no la toma.
- **Token fuera de la config:** va al almacén de credenciales de DSH.
- **El clic de un tercero no cuenta:** solo el usuario autorizado puede aprobar.

Detalle completo en [SECURITY.md](SECURITY.md).

## Cómo funciona

```
Teléfono ──► Telegram ──► plugin (dentro de DSH)
                              │
                              ├─ agent.followup() + session.flush()
                              │        └──► tu conversación
                              │
                              ├─ session/event ◄── respuestas del agente
                              │        └──► Telegram
                              │
                              └─ approval/request (prepend) ◄── permisos
                                       └──► botones Permitir / Rechazar
```

Decisiones de diseño y APIs exactas en [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Desarrollo

Sin dependencias: solo Node 18+ y la API de Telegram por `fetch`.

```sh
node test/smoke.mjs   # pairing, allowlist, interruptor, persistencia (12 pasos)
node test/m2.mjs      # listar, enlazar, inyectar, streaming (13 pasos)
node test/m3.mjs      # aprobaciones: permitir, rechazar, expirar, delegar (11 pasos)
node test/m4.mjs      # herramienta telegram_send (6 pasos)
node test/m5.mjs      # fotos, menú de comandos y títulos (12 pasos)
node test/m6.mjs      # títulos de sesiones frías y /stop (11 pasos)
node test/m7.mjs      # crear conversación con /new (7 pasos)
node scripts/verify.mjs           # las siete suites de arriba de una
```

`test/check-bundle.mjs` valida el manifiesto, el patch, los locales y el icono;
necesita el runtime de DSH porque lee el `js-yaml` de la instalación.

Los tests no tocan la red ni tu DSH: levantan un servidor falso de Telegram y un
Context de DSH simulado.

Guía de contribución en [CONTRIBUTING.md](CONTRIBUTING.md).

## Limitaciones conocidas

- El streaming es por mensaje del agente, no palabra por palabra.
- Solo texto: fotos y archivos todavía no.
- Una sola persona autorizada por instalación.
- Necesita la app abierta.
- La recarga en caliente de DSH puede quedar trabada (`HMR transactions cannot be nested`);
  se resuelve reiniciando la app.

## Hoja de ruta

Ver [ROADMAP.md](ROADMAP.md) para lo planificado y [docs/FUTURE.md](docs/FUTURE.md)
para las ideas aceptadas que todavía esperan (notas de voz en español, `/clean`,
documentos entrantes, varias conversaciones en paralelo).

## Licencia

MIT — ver [LICENSE](LICENSE).

---

## English summary

A DeepSeek Harness plugin that bridges Telegram into your **existing** local
conversations: pick a session with `/chats` and `/use`, send prompts from your
phone with `/on`, read the agent's replies in the chat, and answer approval
prompts with inline buttons. The bridge starts switched off, only a paired user
is accepted, and unanswered approvals are delegated to the desktop instead of
being granted. No dependencies; tests run offline against a fake Telegram server.

Install: create a bot with `@BotFather`, save the token to `.token`, add the
folder as a plugin in DSH (**Plugins → Add plugin**), then `/pair`, `/chats`,
`/use <n>`, `/on`. Full steps in [docs/INSTALL.md](docs/INSTALL.md).
