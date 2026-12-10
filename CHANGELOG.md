# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/).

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
