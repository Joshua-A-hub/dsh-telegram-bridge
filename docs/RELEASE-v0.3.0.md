# v0.3.0 — fotos, menú de comandos y nombres reales

Esta versión convierte el puente en algo que se siente nativo: Telegram te muestra
los comandos, `/chats` habla en nombres y podés mandarle fotos al agente.

## Lo nuevo

- **Fotos entrantes.** Mandás una foto con o sin pie y entra en la conversación
  enlazada como imagen durable (`ctx.attachments.admitPromptContent`), igual que si
  la hubieras subido en el escritorio. El agente la ve y puede trabajar con ella.
- **Imágenes como archivo.** Si la mandás por "Archivo", no pasa por la
  recompresión de Telegram y conserva la calidad original.
- **Límite honesto de 20 MB.** Se comprueba el tamaño declarado antes de descargar,
  así una foto enorme recibe un mensaje claro en vez de colgar el bot.
- **Menú de comandos.** Al escribir `/` Telegram lista los comandos con su
  descripción; se publica con `setMyCommands` al arrancar.
- **`/chats` con nombres.** El título se lee del evento `session/title` de la sesión
  viva, con respaldo en el resumen y telemetría (`titleSource`) para diagnosticar.
- **`docs/FUTURE.md`**: las ideas aceptadas que todavía no están (notas de voz en
  español, `/clean`, documentos, varias conversaciones en paralelo).

## Lo que sigue sin funcionar

- **Documentos** (PDF, zip, código): el puente los rechaza con un mensaje explícito
  y quedan para v0.3.x, con `saveFile` y el bloque `file`.
- **Archivos salientes**: el agente todavía no puede mandarte un archivo.
- **Notas de voz**: DSH no tiene transcripción en español y su bundle es
  experimental, así que no se promete.
- **Streaming palabra por palabra**: las respuestas llegan por mensaje completo.

## Instalación

Ver [INSTALL.md](INSTALL.md). Resumen: bot en `@BotFather`, token en `.token`,
**Plugins → Add plugin** apuntando a esta carpeta, `/pair`, `/chats`, `/use <n>`,
`/on`, y después mandá una foto.

## Requisitos

- DeepSeek Harness `0.2.2-rc.5` (probado en Windows 11).
- La app abierta: no hay demonio ni nube.

## Verificado

- 54 pasos de pruebas offline (puente, conversaciones, aprobaciones, avisos,
  imágenes y menú) + 4 validaciones del bundle.
- Prueba real de punta a punta contra Telegram: mensajes, respuestas, botones de
  aprobación y fotos.
- Un bug encontrado por las pruebas propias: `onUserAttachment` no se guardaba en
  el puente y las fotos se rechazaban en silencio.
