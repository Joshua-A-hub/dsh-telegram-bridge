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

## v0.3.0 — adjuntos

- [ ] Fotos y documentos entrantes como adjuntos de la conversación
- [ ] Archivos salientes (`present`) enviados al chat
- [ ] Notas de voz (descarga + transcripción, si el perfil la tiene)

## v0.4.0 — varias conversaciones

- [ ] `/use` con dos chats en paralelo (una conversación por chat de Telegram)
- [ ] `/new` para crear una conversación desde el teléfono
- [ ] Resumen diario opcional de lo que pasó en cada conversación enlazada

## Ideas sin fecha

- Streaming fino (editar el mensaje mientras el modelo escribe), si el evento lo permite
- Botones de "permitir siempre en esta sesión" con cuidado extra
- Soporte de señales (`SIGTERM`) para cerrar limpio desde systemd o el Programador de tareas
- Empaquetado como bundle publicado, para `Plugins → Discover`

## No va a pasar

- Correr sin la app abierta (no hay nube ni demonio).
- Aprobar acciones sin preguntar.
- Hablar con bots de terceros o reenviar a grupos.
