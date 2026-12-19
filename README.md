# Inventario Super Mass – CEDIS Los Reyes

Aplicación web instalable (PWA) para el conteo físico del CEDIS Los Reyes. Varias personas cuentan al mismo tiempo, cada una con su enlace, y todo se junta en **un solo inventario**.

Pensada para teléfono y tableta (Android y iPhone/iPad): letra grande, botones amplios y escáner de código de barras con la cámara. Si se va la señal, el conteo se guarda en el teléfono y se envía solo al volver la red.

Los participantes no ven costos, precios ni la existencia del sistema. Eso solo lo ve el administrador.

## Qué puede hacer el administrador

1. Entrar con la contraseña. La primera vez, si todavía no hay contraseña, la app pide **Crear contraseña de administrador** (mínimo 8 caracteres, con confirmación). Después se entra normal, y desde la pantalla de inventarios se puede cambiar.
2. Crear un inventario (nombre y fecha).
3. Crear un enlace por persona. Puede asignar zonas (pasillo, rack, bodega). La persona escribe su nombre al abrir el enlace.
4. Compartir el enlace o el código QR. Puede anular un enlace si ya no debe usarse.
5. Ver el avance en vivo: capturas por persona, total por artículo, artículos sin contar y **repetidos** (el mismo producto en la misma zona contado por dos personas).
6. Corregir o anular una captura. El motivo queda en el historial.
7. Cerrar el inventario. Después de cerrarlo ya no se puede capturar; se puede reabrir.
8. Exportar Excel con cuatro hojas: Consolidado, Detalle, Repetidos y Sin contar.
9. Sustituir el catálogo subiendo Excel, CSV o JSON. Las columnas de costo o precio se ignoran.

## Qué hace quien cuenta

1. Abre el enlace que le dio el administrador (o escanea el QR).
2. Escribe su nombre.
3. Elige o escribe la zona.
4. Busca por descripción o por código. Puede escribir el código o usar la cámara.
5. Captura piezas o cajas. Si el catálogo trae “piezas por caja”, la app convierte las cajas a piezas.
6. Ve si su conteo ya está en el inventario o sigue en el teléfono.

La primera vez necesita señal para entrar y bajar el catálogo. Después puede contar sin señal.

## Requisitos

- Node.js 20 o superior (el proyecto se probó con Node 22).
- Para producción: Postgres. En la computadora, si no hay `DATABASE_URL`, usa SQLite.

## Variables de entorno

| Variable | Obligatoria | Para qué sirve |
|---|---|---|
| `ADMIN_PASSWORD` | No | Contraseña del administrador. Si se define (mínimo 8 caracteres), se usa esta y la app no deja cambiarla. Si se deja vacía, el administrador crea su contraseña la primera vez que abre la app y queda guardada cifrada (scrypt) en la base. |
| `SESSION_SECRET` | Recomendada | Secreto de la sesión. Si falta, al reiniciar hay que entrar otra vez. |
| `DATABASE_URL` | En Render | Conexión a Postgres. Si no está, se usa SQLite. |
| `SQLITE_PATH` | No | Archivo SQLite. Por defecto `data/inventario.sqlite`. |
| `CATALOG_PATH` | No | JSON inicial si la base está vacía. Por defecto `seed/articulos.json`. |
| `PORT` | No | Puerto HTTP. Render lo asigna. En local, 3000. |
| `DATABASE_SSL` | No | `require` o `disable`. Si se omite, SSL se usa solo cuando el host de Postgres tiene dominio (conexión externa). |
| `NODE_ENV` | No | `production` en Render. |

Hay un ejemplo en `.env.example`. No subas el archivo `.env` al repositorio.

## Correr en esta computadora

```bash
npm ci
export SESSION_SECRET='otro-secreto-largo'
npm start
```

Abre `http://localhost:3000`. La primera vez carga el catálogo de `seed/articulos.json` (el de la app v1, sin costos).

## Contraseña del administrador

- Si `ADMIN_PASSWORD` no está definida y todavía no hay contraseña guardada, la pantalla de administrador muestra **Crear contraseña de administrador** (mínimo 8 caracteres y confirmación). Se guarda cifrada con scrypt en la base (`app_meta`, clave `admin_password_hash`), nunca en claro.
- Después de crearla, el formulario de creación se cierra: `POST /api/admin/configurar` responde 409. Las siguientes veces se entra con el formulario normal.
- Con la sesión abierta, en la pantalla de inventarios hay **Cambiar contraseña de administrador** (pide la actual). Al cambiarla se cierran las demás sesiones de administrador.
- Si `ADMIN_PASSWORD` sí está definida, se usa esa contraseña, no aparece el formulario de creación y no se puede cambiar desde la app.
- Estado del acceso: `GET /api/admin/estado` (`needsSetup: true` cuando falta crear la contraseña).

Pruebas:

```bash
npm test
```

## Docker

La imagen escucha en `0.0.0.0` y usa el puerto de la variable `PORT`.

```bash
export SESSION_SECRET='otro-secreto-largo'
docker compose up --build
```

Los conteos de SQLite quedan en el volumen `inventario-datos`. El catálogo inicial vive dentro de la imagen (`seed/`), así que el volumen no lo tapa.

Con Postgres propio:

```bash
docker build -t inventario-cedis .
docker run --rm -p 3000:3000 \
  -e PORT=3000 \
  -e ADMIN_PASSWORD \
  -e SESSION_SECRET \
  -e DATABASE_URL \
  inventario-cedis
```

## Publicar en Render

El archivo `render.yaml` crea:

- un servicio web Node en el plan **free**
- una base Postgres en el plan **free**, en la región Oregon
- `DATABASE_URL` tomado de esa base
- `SESSION_SECRET` generado por Render
- No hace falta `ADMIN_PASSWORD`: el Blueprint no pide ningún dato. La contraseña del administrador se crea la primera vez que se abre la app.

Límites del plan gratuito que importan el día del inventario:

- El servicio web se apaga después de 15 minutos sin visitas. La siguiente apertura tarda cerca de un minuto. Conviene un plan de pago pequeño ese día para que no se duerma mientras cuentan.
- La base Postgres gratuita caduca a los 30 días. Exporta el Excel antes de esa fecha o pasa a un plan de pago.
- El disco del servicio es temporal. Los conteos viven en Postgres, no en el disco.

Pasos:

1. Sube este repositorio a GitHub, GitLab o Bitbucket (Render lee el Blueprint desde ahí).
2. Entra a Render y abre un Blueprint nuevo con la URL del repo: `https://dashboard.render.com/blueprint/new?repo=URL_HTTPS_DEL_REPO`
3. Aplica el Blueprint y espera a que el servicio y la base queden en verde. No pide contraseñas.
4. Abre la URL `https://….onrender.com`. La primera vez aparece **Crear contraseña de administrador**: escribe una contraseña de al menos 8 caracteres, confírmala y guarda. No la compartas con quienes cuentan.
5. Las siguientes veces entras con esa contraseña y creas el inventario. Para cambiarla, usa “Cambiar contraseña de administrador” en la pantalla de inventarios.

Salud del servicio: `GET /api/health`.

### Si se olvida la contraseña

Se puede restablecer una sola vez con la variable `RESET_ADMIN_PASSWORD_TOKEN`:

1. En el servidor, agrega `RESET_ADMIN_PASSWORD_TOKEN` con un valor nuevo (por ejemplo `2026-12-18-1`) y reinicia o vuelve a publicar.
2. Al arrancar, si el valor es distinto del último usado (`app_meta`, clave `last_password_reset_token`), la app borra la contraseña guardada y cierra las sesiones de administrador. No toca inventarios, capturas, participantes ni catálogo. Queda en el log: `[admin] Contraseña de administrador restablecida`.
3. Al abrir la app aparece otra vez **Crear contraseña de administrador**.
4. Con el mismo valor, los siguientes reinicios no borran la contraseña nueva. Para volver a restablecer, usa un valor distinto.

No aplica si `ADMIN_PASSWORD` está definida en el servidor.

## Catálogo semilla y su versión

`seed/articulos.json` es el catálogo inicial. Trae un campo `version` y, al arrancar, la app calcula su huella (sha256) y la compara con la guardada en la base (`app_meta`, clave `seed_hash`):

- Base sin artículos: carga la semilla.
- Semilla distinta de la cargada **y** sin ninguna captura de conteo **y** sin catálogo subido por el administrador: reemplaza el catálogo por la semilla nueva.
- Si ya hay capturas, o el administrador subió su propio catálogo (`catalog_source = manual`): conserva el catálogo actual y lo deja escrito en el log (`[catálogo] Semilla nueva … NO aplicada`).

Así se puede actualizar el catálogo subiendo un `seed/articulos.json` nuevo a GitHub sin tocar la contraseña ni los conteos. La semilla del 2026-12-10 sale de MyBusinessCedis (`dbo.prods` y `dbo.clavesadd`), sin costos ni precios.

## Reiniciar inventario, subir la base y aviso de guardado

- **Reiniciar inventario** (solo administrador): dentro de un inventario, botón rojo “Reiniciar inventario”. La ventana ofrece **Descargar respaldo (Excel)** y pide escribir **REINICIAR**. Borra todas las capturas de ese inventario, pero conserva el inventario, los enlaces de participantes y sus zonas. Queda en el historial como “Inventario reiniciado”.
  - Cada inventario tiene una “época” (`count_epoch`) que sube en cada reinicio. El teléfono guarda la época con cada captura. Si el teléfono intenta subir una captura de una época anterior, el servidor la rechaza (`code: reiniciado`) salvo que se haya capturado después de la hora del reinicio (teléfono sin señal que siguió contando). Las capturas que ya estaban en el servidor al reiniciar quedan en `reset_discards` y nunca se vuelven a aceptar.
  - Al volver a tener señal, el teléfono quita de su cola las capturas descartadas y las que ya estaban en el inventario, y avisa que el administrador reinició.
- **Subir base (catálogo)**: tarjeta en la pantalla principal del administrador, antes de crear un inventario. Muestra cuántos artículos tiene el catálogo actual, cuándo se actualizó y de dónde viene. Permite subir Excel, CSV o JSON y confirma cuántos artículos se cargaron. **Cargar catálogo incluido (10 dic 2026, 3,084 artículos)** aplica el `seed/articulos.json` que viene con la app. En los dos casos las capturas se conservan.
- **Pantalla de quien cuenta**: al guardar, aparece un aviso “✓ Guardado” que se cierra solo a los 1.5 segundos y no bloquea la pantalla. El foco vuelve al campo de búsqueda; si la cámara estaba abierta, sigue lista para el siguiente código. Se quitó la ventana de “éxito” que pedía tocar “Seguir contando”.

## Instalar en el teléfono

La cámara solo funciona con HTTPS (Render ya lo da).

- Android (Chrome): menú ⋮ → Instalar aplicación, o Agregar a pantalla principal.
- iPhone o iPad (Safari): Compartir → Agregar a inicio.

Cada participante instala desde **su** enlace, para que al abrirla entre directo a contar.

## Catálogo

Formato JSON de la versión anterior (`articulos` + `equivalencias`) o una hoja con encabezados como:

`codigo`, `descripcion`, `linea`, `unidad`, `existencia`

y, si hay cajas, `codigo caja` y `piezas por caja`. Una segunda hoja puede llamarse como equivalencias, con `articulo`, `codigo`, `piezas` y `empaque`.

Si el archivo trae artículos, reemplaza todo el catálogo. Si solo trae equivalencias, solo cambia las presentaciones de caja. No se guardan columnas llamadas costo, precio o importe.

## Cómo está armado

- Node.js y Express sirven la PWA y la API.
- Postgres si existe `DATABASE_URL`; si no, SQLite (`better-sqlite3`).
- Los enlaces de participante son aleatorios (192 bits). No se adivinan.
- La contraseña del administrador se compara sin filtrar el tiempo de respuesta. Si se creó desde la app, se guarda cifrada con scrypt. Tras varios intentos fallidos, el acceso espera.
- Cada captura lleva un identificador del teléfono. Si se envía dos veces (por la cola sin señal), cuenta una sola vez.
- Montserrat va incluida para usarla sin internet. Licencia SIL OFL en `public/fonts/OFL.txt`.
- El escáner es html5-qrcode (Apache 2.0, ver `public/lib/LICENSE-html5-qrcode.txt`).

## Marca

Logo de la canasta Super Mass y mascota Massito. Rojo `#D0181C`, amarillo `#FCE400` / `#FFE500`, texto `#181818`.
