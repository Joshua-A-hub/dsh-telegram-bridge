# Puente de Telegram

Conecta tus conversaciones de DeepSeek Harness con Telegram, para que puedas
pedir cosas y leer respuestas desde el teléfono mientras el trabajo corre en tu
computadora.

## Qué hace hoy

Esta es la **etapa M4**.

- Escucha mensajes del bot de Telegram.
- Empareja a un único dueño con un código de seis dígitos que aparece en el log.
- Ignora a cualquier otro usuario, aunque conozca el nombre del bot.
- Mantiene un interruptor de encendido/apagado: **arranca apagado** y se enciende
  con `/on`.
- Lista tus conversaciones (`/chats`) y enlaza una al chat (`/use <n>`).
- Inyecta tus mensajes en esa conversación y te devuelve lo que el agente responde.
- Reenvía los pedidos de aprobación con botones Permitir/Rechazar; si no contestás
  en tres minutos delega el pedido al escritorio en vez de decidir por vos.
- Le da al agente la herramienta `telegram_send` para que te escriba por su cuenta
  cuando se lo pediste ("avisame si falla algo").
- Guarda su estado en `telegram-bridge.json` dentro de `DSH_HOME`.

## Qué no hace todavía

- No reenvía imágenes ni archivos.
- El streaming es por mensaje del agente, no palabra por palabra.
- La herramienta de avisos usa siempre el chat de la conversación que la llama.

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
