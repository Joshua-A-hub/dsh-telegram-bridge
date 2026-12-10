# Puente de Telegram

Conecta tus conversaciones de DeepSeek Harness con Telegram, para que puedas
pedir cosas y leer respuestas desde el teléfono mientras el trabajo corre en tu
computadora.

## Qué hace hoy

Esta es la **etapa M5 (v0.3.0)**.

- Escucha mensajes del bot de Telegram y publica el menú de comandos (`/`).
- Empareja a un único dueño con un código de seis dígitos que aparece en el log.
- Ignora a cualquier otro usuario, aunque conozca el nombre del bot.
- Mantiene un interruptor de encendido/apagado: **arranca apagado** y se enciende
  con `/on`.
- Lista tus conversaciones con su **nombre** (`/chats`) —también las cerradas, que
  se leen de su log— y enlaza una al chat (`/use <n>`).
- **Crea conversaciones nuevas** desde el teléfono con `/new [carpeta]` y las deja
  enlazadas al chat.
- Inyecta tus mensajes en esa conversación y te devuelve lo que el agente responde.
- Acepta **fotos** (con o sin pie) y las entrega como imagen durable; las imágenes
  mandadas como archivo conservan la calidad original.
- **Detiene el turno** con `/stop` o con el botón que aparece al escribir mientras
  el agente trabaja; lo que estaba en cola se procesa después.
- Reenvía los pedidos de aprobación con botones Permitir/Rechazar; si no contestás
  en tres minutos delega el pedido al escritorio en vez de decidir por vos.
- Le da al agente la herramienta `telegram_send` para que te escriba por su cuenta.
- Guarda su estado en `telegram-bridge.json` dentro de `DSH_HOME`.

## Qué no hace todavía

- Documentos entrantes (PDF, zip, código) y archivos salientes.
- Notas de voz (la transcripción de DSH no tiene español y su bundle es experimental).
- El streaming es por mensaje del agente, no palabra por palabra.

## Uso

| Comando | Qué hace |
|---|---|
| `/pair <código>` | Autoriza tu usuario de Telegram |
| `/on` | Enciende la entrega hacia DSH |
| `/off` | La apaga |
| `/status` | Muestra el interruptor y la conversación enlazada |
| `/whoami` | Tu id, el id del chat y el modo |

## Seguridad

- Allowlist permanente: sin emparejamiento no hay nada que hacer.
- Con el interruptor apagado, los mensajes se contestan y se descartan.
- El token no se escribe en el código ni en los mensajes de error.
- Desactivar el plugin corta todo de inmediato.

## Límites

- Necesita que la aplicación esté abierta; no hay demonio ni proceso aparte.
- Un solo dueño por instalación.
- Solo texto: los archivos y las fotos llegan en una etapa posterior.
