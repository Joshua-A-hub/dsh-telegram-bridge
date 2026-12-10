# Instalación paso a paso

Probado en Windows 11 con DeepSeek Harness `0.2.2-rc.5`. Los pasos son los mismos
en Linux y macOS, cambiando las rutas.

## 0. Requisitos

- DSH instalado y abierto al menos una vez (para que exista el perfil).
- Una cuenta de Telegram.
- Node 18 o más nuevo, si querés correr los tests (el plugin en sí lo ejecuta DSH).

## 1. Crear el bot de Telegram

1. Abrí Telegram y buscá `@BotFather` (tiene tilde azul).
2. Mandale `/newbot`.
3. Elegí un nombre visible, por ejemplo `Mi DSH`.
4. Elegí un usuario que termine en `bot`, por ejemplo `mi_dsh_remote_bot`.
5. BotFather te devuelve algo así:

```
Use this token to access the HTTP API:
8123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Guardalo. Es la contraseña del bot: cualquiera que lo tenga puede leer y escribir
mensajes en su nombre. Si se filtra, `/revoke` lo invalida al instante.

## 2. Guardar el token

Creá un archivo llamado `.token` en la raíz del plugin, con el token en una sola
línea y sin comillas ni espacios:

```
dsh-telegram-bridge/.token
```

Alternativas, en orden de prioridad:

1. El almacén de credenciales de DSH (registro `telegram-bridge/bot-token`), si ya
   existe: tiene prioridad sobre todo lo demás.
2. `config.token` en la fila del plugin (no recomendado: queda en el patch).
3. La variable de entorno `TELEGRAM_BOT_TOKEN`.
4. El archivo `.token`.

Al arrancar por primera vez, el plugin copia el token del archivo al almacén de
credenciales y después ya no lo necesita. Podés borrar `.token` cuando `/status`
funcione.

> `.token` está en `.gitignore`: nunca lo subas, nunca lo pegues en un issue.

## 3. Instalar el bundle en DSH

1. Abrí DSH.
2. Andá a **Plugins** (o *Settings → Plugins*, según la versión).
3. **Add plugin** → **local directory** → elegí la carpeta `dsh-telegram-bridge`.
4. Esperá el resultado. Tiene que decir `applied`. La fila aparece **desactivada
   por diseño**: el puente se enciende desde Telegram, no al instalar.

Si preferís la terminal, con `plugin_manager` disponible:

```
install_bundle  target: C:\ruta\a\dsh-telegram-bridge
```

## 4. Emparejar tu cuenta

1. En el log de la app buscá una línea como:

```
telegram-bridge: sin usuarios autorizados: mandá /pair 483920 al bot desde tu Telegram para emparejar
```

2. Abrí el chat con tu bot y mandá:

```
/pair 483920
```

3. El bot responde que quedaste autorizado y **sigue apagado**.

> Si perdiste el código, reiniciá la app: se genera uno nuevo. Después de
> emparejar, el código se borra y el bot queda cerrado a cualquier otro usuario.

## 5. Enlazar una conversación

Desde el chat de Telegram:

```
/chats
```

Vas a ver una lista numerada. Las conversaciones sin título muestran un fragmento
del id y la carpeta de trabajo:

```
Conversaciones:
1. Refactor del sidebar · default-workspace · 10/12/2026, 15:02
2. conversación session-b31c024a… · Huawei-2027 · 10/12/2026, 14:40

Enlazá una con /use <número>.
```

Elegí una:

```
/use 2
```

Si querés una conversación nueva sin abrir el escritorio:

```
/new
```

Usa la carpeta de la conversación actual. Para elegir otra carpeta (se crea si no
existe):

```
/new C:\proyectos\mi-proyecto
```

En ambos casos la conversación nueva queda enlazada a este chat.

## 6. Encender y usar

```
/on
```

Ahora escribí un mensaje normal (sin barra). Va a entrar en esa conversación y la
respuesta vuelve al chat.

Para apagarlo: `/off`. Para ver el estado: `/status`. Para detener un turno que está
corriendo: `/stop` (o el botón **⏹ Detener el turno** que aparece cuando escribís
mientras el agente trabaja).

## Aprobaciones

Cuando el agente pida permiso para algo sensible, te llega:

```
🔐 Permiso para: write

El agente quiere escribir fuera del workspace.

[✅ Permitir]  [❌ Rechazar]
```

- **Permitir** → la acción se ejecuta una sola vez.
- **Rechazar** → el agente recibe el rechazo y sigue.
- **Sin respuesta en 3 minutos** → el pedido se delega al escritorio, no se aprueba.
- Un clic de otra persona se ignora, aunque esté en el mismo chat.

Para cambiar el tiempo: `approvalTimeoutMs` en la configuración del plugin.

## Fotos

Mandá una foto con o sin texto y entra en la conversación enlazada. Para conservar
la calidad original, mandala **como archivo** (clip → Archivo): Telegram recompresa
las fotos normales a ~1280 px.

El límite de descarga por bot es **20 MB**; por encima, el puente avisa y no
descarga. DSH guarda la imagen normalizada en `~/.dsh/attachments` y no la borra
automáticamente (ver [SECURITY.md](../SECURITY.md) y [FUTURE.md](FUTURE.md)).

## Solución de problemas

| Síntoma | Causa y arreglo |
|---|---|
| El bot no contesta nada | La app está cerrada, o el plugin falló al activarse. Revisá **Plugins** y el log |
| `Sin token` en el log | Falta `.token`, la variable de entorno, o la credencial guardada |
| El bot contesta pero no entrega | El puente está apagado (`/on`) o no hay conversación enlazada (`/chats`, `/use`) |
| `No autorizado` | Tu id no está emparejado; mandá `/pair <código>` |
| Los permisos llegan al escritorio y no al teléfono | El pedido viene de una conversación **distinta** a la enlazada: es a propósito. Enlazá esa conversación o pedilo desde Telegram |
| `HMR transactions cannot be nested` al instalar o recargar | La recarga en caliente de DSH quedó trabada. Reiniciá la app y volvé a intentar |
| No aparece el menú al escribir `/` | Se publica al arrancar; si el bot nunca conectó, revisá el token. Los comandos escritos a mano funcionan igual |
| Una foto no entra | El puente está apagado (`/on`), la conversación no está enlazada, o la imagen supera 20 MB |
| `/chats` muestra ids en vez de nombres | Esa conversación nunca generó título (sesión vacía o muy vieja). Las que tienen historial muestran su nombre |
| `build: ?` en `/status` | El plugin cargó una versión vieja. Reiniciá la app |
| El token aparece como inválido (`401`) | Lo revocaste con BotFather. Generá uno nuevo y volvé al paso 2 |

## Desinstalar

1. **Plugins** → desactivar y quitar `dsh-telegram-bridge`.
2. Borrar `telegram-bridge.json` de la carpeta de DSH si querés olvidar el
   emparejamiento y los enlaces.
3. Opcional: borrar el registro `telegram-bridge/bot-token` del almacén de
   credenciales y revocar el bot con `@BotFather`.
