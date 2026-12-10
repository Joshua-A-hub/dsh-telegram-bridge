# Hoja de ruta

## v0.1.0 — actual

- [x] Emparejamiento por código + allowlist de un solo dueño
- [x] Interruptor `/on` `/off`, apagado por defecto y persistente
- [x] `/chats` y `/use <n>`: enlazar cualquier conversación visible
- [x] Inyección real en la conversación enlazada (`followup` + `flush`)
- [x] Respuestas del agente al chat, troceadas si son largas
- [x] Aprobaciones con botones, timeout que delega, `prepend` para no tapar al GUI
- [x] Telemetría mínima (`lastApproval`, `build`) y `/status`

## v0.2.0 — que el agente te escriba

- [x] Herramienta `telegram_send` para que el agente notifique cuando él decida
      ("me voy de casa, avisame si algo falla")
- [ ] `/diag` con el estado del enganche (listener registrado, último evento, cola)
- [ ] Mensaje de cierre de turno opcional (`/verbose on`) con herramientas usadas

## v0.3.0 — fotos y comodidad

- [x] Fotos entrantes con `admitPromptContent` (pie opcional, límite de 20 MB)
- [x] Imágenes mandadas como archivo, sin recomprimir
- [x] Menú de comandos en Telegram (`setMyCommands`)
- [x] `/chats` con el nombre real de cada conversación
- [x] `/stop` y botón de detener el turno (conserva la cola)
- [x] `/new [carpeta]`: crear una conversación desde el teléfono
- [ ] Documentos entrantes (PDF, zip, código) con `saveFile`
- [ ] Archivos salientes (`present` → `sendDocument`, y `/send <ruta>`)
- [ ] Álbumes: varias fotos en un mismo mensaje

## v0.4.0 — varias conversaciones

- [ ] Dos chats en paralelo (una conversación por chat de Telegram)
- [ ] Resumen diario opcional de lo que pasó en cada conversación enlazada

## Ideas sin fecha

Ver [docs/FUTURE.md](docs/FUTURE.md): notas de voz en español, `/clean`, `/diag`,
streaming fino, "permitir siempre" y empaquetado publicado.

## No va a pasar

- Correr sin la app abierta (no hay nube ni demonio).
- Aprobar acciones sin preguntar.
- Hablar con bots de terceros o reenviar a grupos.
