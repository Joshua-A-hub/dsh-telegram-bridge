# Funciones a futuro

Ideas aceptadas pero todavía no implementadas, con la razón por la que esperan.
No es una promesa de entrega: es la lista donde una idea queda anotada en lugar
de perderse en el chat.

## Voces y audio

- **Notas de voz con transcripción en español.** DSH trae transcripción
  (SenseVoice), pero el bundle es experimental y **no está montado** en el perfil
  de escritorio, y su modelo no incluye español. Sin eso, una nota de voz llega
  como archivo que el agente no puede escuchar. Cuando DSH sume un modelo en
  español (o se pueda elegir), se retoma.
- **Respuestas por audio (TTS).** Requiere un servicio de voz que DSH no expone
  hoy.

## Privacidad y limpieza

- **`/clean`** para borrar las fotos y archivos que subiste desde Telegram. DSH
  nunca borra adjuntos automáticamente (son inmutables porque las sesiones
  reanudadas los comparten), así que borrar requiere un barrido consciente y una
  lista blanca de referencias. Se dejó fuera a propósito de v0.3.
- **Cifrado local del estado** del puente, por si alguien copia `DSH_HOME`.

## Adjuntos

- **Documentos entrantes (PDF, zip, código).** Es la siguiente etapa natural:
  `saveFile` ya los guarda byte a byte; falta el mensaje de tipo `file` y las
  pruebas.
- **Archivos salientes** (`present` → `sendDocument`, y `/send <ruta>`).
- **Múltiples fotos en un mismo mensaje** (álbum de Telegram).

## Varias conversaciones

- **Un chat de Telegram por conversación** en paralelo.
- **`/new`** para abrir una conversación desde el teléfono.
- **Resumen diario** de lo que pasó en las conversaciones enlazadas.

## Calidad de vida

- **`/diag`** con el estado del enganche (listener de aprobaciones registrado,
  último evento visto, cola de mensajes).
- **Streaming palabra por palabra** (editar el mensaje mientras el modelo escribe).
- **Botones de "permitir siempre en esta sesión"**, con confirmación extra.
- **Empaquetado como bundle publicado** para `Plugins → Discover`.

## Descartado por ahora

- Correr sin la app abierta: no hay nube ni demonio, y no lo va a haber.
- Aprobar acciones sin preguntar.
- Puente hacia bots de terceros o grupos.
