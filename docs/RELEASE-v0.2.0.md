# v0.2.0 — que el agente te escriba

Con esta versión el puente deja de ser solo un chat: el agente puede avisarte
cuando él lo decide.

## Lo nuevo

- **Herramienta `telegram_send`.** El agente manda un mensaje al chat enlazado
  cuando se lo pediste ("me voy de casa, avisame si falla algo"). No elige
  destino: siempre usa el chat de la conversación desde la que actúa, así que no
  puede publicar en otro lado. Si el puente está apagado o la conversación no está
  enlazada, devuelve el motivo en vez de fallar en silencio.
- **Esquemas generados desde la spec de DSH.** La herramienta declara parámetros y
  salida con el mismo formato que las nativas, sin importar paquetes del harness.
- **Suite `m4`** (6 pasos) y `scripts/verify.mjs` corriendo 42 pasos offline.

## Lo que ya estaba (v0.1.0)

- Emparejamiento por código y allowlist de un solo dueño.
- Interruptor `/on` `/off`, apagado por defecto y persistente.
- `/chats` y `/use <n>` para enlazar cualquier conversación visible.
- Inyección real (`createUserMessage` + `followup` + `flush`).
- Respuestas del agente al chat (`session/event`).
- Aprobaciones con botones, `prepend` para no tapar al GUI y delegación por `next()`.

## Instalación

Ver [docs/INSTALL.md](INSTALL.md). Resumen: bot en `@BotFather`, token en `.token`,
**Plugins → Add plugin** apuntando a esta carpeta, `/pair`, `/chats`, `/use <n>`, `/on`.

## Requisitos

- DeepSeek Harness `0.2.2-rc.5` (probado en Windows 11).
- La app abierta: no hay demonio ni nube.

## Limitaciones conocidas

- El streaming es por mensaje del agente, no palabra por palabra.
- Solo texto: fotos y archivos llegan en v0.3.0.
- El agente necesita el puente encendido para avisarte.

## Verificado

42 pasos de pruebas offline + 4 validaciones del bundle, y una prueba real de
punta a punta contra Telegram (mensajes, respuestas y botones de aprobación).
