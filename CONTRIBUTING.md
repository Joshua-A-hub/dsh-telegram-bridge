# Contribuir

Gracias por querer sumar. Esto es un plugin chico y con una regla principal:
**no romper el escritorio**. Cualquier cambio que interfiera con los diálogos de
aprobación o con las conversaciones normales se rechaza, por lindo que sea.

## Preparar el entorno

No hay dependencias que instalar.

```sh
git clone https://github.com/Joshua-A-hub/dsh-telegram-bridge.git
cd dsh-telegram-bridge
node --version   # 18 o más
node scripts/verify.mjs
```

Si los tres suites pasan, estás listo.

## Probar contra un DSH real

1. Creá un bot de pruebas con `@BotFather` y guardá el token en `.token`.
2. Instalá el bundle en un perfil de pruebas (idealmente con su propio
   `DSH_HOME`, para no mezclar credenciales).
3. Verificá en `/status` que el `build` sea el tuyo.

No commitees `.token`, ni `telegram-bridge.json`, ni capturas con tu id de
usuario o el de tus conversaciones.

## Qué se espera de un cambio

- **Tests primero.** Cada comportamiento nuevo lleva un paso en `test/m2.mjs` o
  `test/m3.mjs`. Los tests no tocan la red: usan `test/fake-telegram.mjs`.
- **Sin dependencias.** El cliente de Telegram es `fetch` a mano a propósito.
- **Fallar cerrado.** Si algo no está claro, el puente delega (`next()`) o
  rechaza; nunca aprueba por su cuenta.
- **Español en la interfaz del bot**, inglés en el código y los comentarios
  cuando el resto del archivo ya está en inglés.

## Estructura de un cambio típico

1. `src/bridge.js` si es comportamiento de Telegram.
2. `src/dsh.js` si es una API de DSH.
3. `index.js` si es cableado entre ambos.
4. Tests + `docs/ARCHITECTURE.md` si cambia el enganche con DSH.

## Reportar un bug

Incluí:

- `build` que muestra `/status`,
- versión de DSH y sistema operativo,
- qué esperabas y qué pasó,
- la línea del log de la app si la hay.

Para problemas de seguridad, seguí [SECURITY.md](SECURITY.md) en lugar de abrir
un issue público.

## Estilo

- Sin `console.log` fuera de los logs del plugin (`ctx.logger`).
- Nada de `process.exit` en el plugin.
- Los errores que no se pueden resolver se loguean y se delegan.
- Comentarios solo donde explican un *por qué* (el `prepend` de aprobaciones es el
  ejemplo canónico).
