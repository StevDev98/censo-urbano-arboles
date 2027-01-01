# Censo Urbano de Árboles

MVP web (sin build, sin servidor) del censo ciudadano de árboles: **abrir cámara → foto → GPS real del dispositivo → enviar al mapa**.

Basado en los flujos de `mapilio/mobile-apps` (Apache-2.0) y en las reglas de `SPEC.md`.

## Captura oficial en campo

El censo oficial usa **la ubicación de alta precisión que entrega el sistema operativo al navegador del teléfono** para los reportes que cuentan en el censo. Para no bloquear nunca al censista, si el GPS no está disponible o no alcanza la precisión, la app guarda el reporte con la **mejor ubicación aproximada posible** y lo marca como fuera del censo oficial.

1. Abrí la URL pública del censo en **Safari (iPhone)** o **Chrome (Android)**, sobre **HTTPS**. Dentro de FreeMilk la app sirve para consultar el mapa y los reportes, o para capturar con ubicación aproximada; para que el reporte cuente en el censo oficial hace falta un navegador que entregue GPS.
2. Permití la ubicación **precisa** cuando el navegador la pida. En iPhone: Ajustes → Safari → Ubicación → Permitir. En Android: Chrome → Configuración del sitio → Ubicación → Permitir.
3. Entrá a **Reportar**: la cámara nativa del teléfono se abre directamente. Si el GPS da **±20 m o mejor** y la lectura tiene **30 s o menos**, la tarjeta muestra **GPS real listo** y el reporte cuenta para el censo oficial.
4. Apuntá al árbol y dispará. El obturador está siempre habilitado: la app elige la mejor ubicación disponible en ese instante, en este orden: GPS real válido (censo oficial), GPS real aunque sea impreciso o viejo, coordenadas EXIF de la foto cuando se usa el selector/cámara nativa, última ubicación reciente del dispositivo y, si hay red, ubicación aproximada por IP. Si no hay ninguna, guarda el reporte solo en el dispositivo sin coordenada para que la captura no se pierda.
5. Sin conexión, la captura con coordenadas queda en cola y se sube al reconectar. Perder señal no borra un reporte válido. El GPS del teléfono funciona sin red, aunque el primer fix puede tardar más.

Tipos de ubicación y qué significan:

- **GPS real válido** (`gps`, ±20 m y ≤ 30 s): cuenta para el censo oficial.
- **GPS aproximado** (`gps` pero impreciso o viejo): se conserva con su precisión real y queda fuera del censo oficial.
- **EXIF** (`exif`): coordenadas de los metadatos de la foto, útiles con la cámara nativa; aproximadas y fuera del censo.
- **Red / IP** (`ip`) y **última ubicación conocida**: respaldo aproximado para no bloquear la captura; fuera del censo oficial.
- **Sin coordenada** (`none`): último recurso guardado solo en el dispositivo.

La tarjeta y el diagnóstico indican el caso y qué revisar: permiso denegado, ubicación desactivada, búsqueda sin señal o precisión insuficiente. Un GPS obtenido después de la foto no completa una captura anterior: `pending_gps` ya no se crea para capturas nuevas.

## Probar

- **Run** en FreeMilk abre el preview (`censo-urbano-de-arboles-o3jo--preview.freemilk.app`). Para el censo oficial abrí esa misma URL en Safari o Chrome.
- Sin backend configurado, la app funciona en **modo local** (prueba, no inventario oficial): los reportes se guardan en IndexedDB y se ven en el mapa del dispositivo.
- **Ajustes está oculto en la página pública.** Para abrirlo, agregá `?ajustes=1` (o `#ajustes`) a la URL; el botón de ajustes aparece y la vista se abre directamente. Sin ese parámetro, los visitantes solo ven Mapa, Reportar y Reportes.
- Para publicar al backend: abrí la app con `?ajustes=1` → pegá **Project URL** y **anon key** de Supabase → *Guardar y probar*. Los reportes con coordenadas (GPS o aproximados) pasan a la cola de subida; los que no tienen ninguna coordenada quedan locales.

> El GPS requiere **HTTPS** (el preview de FreeMilk lo es). La foto se toma directamente con la **cámara nativa del teléfono** mediante el selector de imagen con `capture="environment"`, sin usar la cámara web (`getUserMedia`).

## Ubicación en el mapa

- Al iniciar la página la app pide la ubicación del usuario y centra el mapa cuando llega un fix GPS real. El botón de ubicación permite repetir la consulta; el mapa se centra con GPS real, nunca con IP.
- El seguimiento usa solo `watchPosition` con alta precisión y `maximumAge: 0`, sin corte de tiempo propio. Si el sistema tarda o está abierto el pedido de permiso, se espera su respuesta; el tiempo de espera nunca se convierte en ubicación aproximada.
- Se evalúa siempre la **lectura más reciente**; no se rescata una lectura anterior más precisa que pueda ser de otro lugar. Límites: antigüedad ≤ 30 s y precisión ≤ 20 m.
- El seguimiento se activa solo durante la captura o una consulta explícita y se detiene al salir. Al volver del segundo plano se descarta la lectura anterior y se exige una nueva.
- En un navegador integrado que no entrega ubicación (como el WebView de FreeMilk) aparece el aviso con la URL y un botón **Copiar enlace** para abrirla en Safari o Chrome.
- Los reportes aproximados (GPS impreciso o viejo, EXIF, IP, ajuste manual o reportes antiguos sin GPS validado) se conservan visibles en el mapa y en la lista, pero quedan marcados como **fuera del censo** y fuera de los recuentos oficiales. Los `pending_gps` viejos no se completan con una ubicación obtenida después.
- Todas las fotos se toman con la cámara nativa del teléfono; las que traen EXIF con GPS usan esas coordenadas como respaldo aproximado.

## Reglas implementadas (SPEC §3)

| Regla | Dónde |
|---|---|
| Ubicación del dispositivo; EXIF/IP solo como respaldo aproximado | `js/location.js`, `js/exif.js`, `js/fallback-location.js`, `js/store.js` |
| Censo oficial solo con GPS real ≤ 20 m y ≤ 30 s | `js/gps.js` (puro, con tests), `js/stats.js` |
| Fix congelado al disparar; la captura nunca se bloquea | `js/store.js` (`freezeCaptureFix`, `createReport`) |
| `accuracy_m`, `captured_at`, `location_source`, hora y antigüedad del fix | `js/store.js` y `supabase/schema.sql` |
| Cola offline con reintento al reconectar | `js/store.js`, `js/db.js`, eventos `online/offline` |
| Deduplicación 5 m entre usuarios en backend | `insert_tree_report` en `supabase/schema.sql` |
| Sin taxonomía, DAP ni fitosanitario | alcance cerrado |

## Backend Supabase

La base ya está creada en el proyecto `larlrrlcfmemwwrwzzad`: PostGIS en `extensions`, tablas `tree_reports` y `app_config`, bucket público `tree-photos` con policies, RPC `insert_tree_report` (dedup espacial de 5 m e idempotencia por id) y `list_active_tree_reports`, y la vista `tree_reports_active_count`. La app apunta a ese proyecto por defecto.

Después de este cambio hay que ejecutar `supabase/schema.sql` completo en el SQL Editor de Supabase. Es idempotente: agrega a `tree_reports` las columnas `location_source`, `fix_timestamp` y `fix_age_ms`, migra los reportes existentes (los anteriores quedan como GPS con antigüedad 0), actualiza `insert_tree_report` y `list_active_tree_reports`, y deja `tree_reports_active_count` contando solo reportes con GPS válido (`location_source = 'gps'`, `accuracy_m ≤ 20` y `fix_age_ms ≤ 30000`). La RPC admite orígenes `gps`, `exif`, `ip` y `manual`, con `accuracy_m ≤ 100000` y una diferencia coherente entre la hora del fix y la hora de la foto (hasta 24 h). Los reportes aproximados se guardan y se muestran en el mapa, pero la vista oficial los excluye. Esto documenta el origen, pero una llamada directa al backend todavía puede falsear valores: no es una garantía criptográfica.

El bucket `tree-photos` es público, acepta solo JPEG/WebP y rechaza archivos de más de 1 MB. Las fotos se recomprimen en el teléfono a 1280 px (calidad 0,82) y, si igual superan ese límite, la app baja la calidad antes de subir, así que nunca se acumulan originales de cámara. Cada reporte tiene una URL fija, cacheada un año en la CDN: cambiar la foto de un árbol significa subirla con otro id.

Falta un único interruptor del lado de Auth: Authentication → Sign In / Providers → activar **Allow anonymous sign-ins**. Mientras esté apagado, los reportes quedan en el dispositivo y la app muestra el aviso correspondiente.

Para usar otro proyecto: ejecutar `supabase/schema.sql` completo en el SQL Editor y cambiar Project URL y clave desde Ajustes (`?ajustes=1`).

El `service_role` nunca se usa en el cliente. `user_id` se resuelve con `auth.uid()` dentro de la RPC; `anon` solo puede leer reportes activos y no puede insertar ni editar directamente.

## Comprobación en campo

En un iPhone con Safari y un Android con Chrome, sobre HTTPS:

1. Con un punto conocido, comparar las coordenadas que muestra la ficha del reporte y verificar `accuracy_m`, `location_source`, `captured_at`, `fix_timestamp` y `fix_age_ms` en la tabla `tree_reports`.
2. Confirmar que el reporte con GPS real válido cuenta en `tree_reports_active_count` y que uno aproximado aparece en el mapa pero queda fuera del conteo.
3. Repetir denegando el permiso, con Servicios de ubicación apagados, con el teléfono dentro de un vehículo y bajo copa densa: la captura debe guardarse igual con la mejor ubicación aproximada disponible y quedar marcada fuera del censo, sin bloquear al usuario.
4. Dentro de FreeMilk, confirmar que la captura funciona con EXIF/IP/última ubicación conocida y que aparece el aviso con el enlace copiable para abrir en Safari/Chrome.
5. Con la página ya cargada y sin red, comprobar que una captura con coordenadas queda en cola; al reconectar debe sincronizarse.
6. Revisar que los reportes antiguos aproximados sigan visibles pero marcados fuera del censo.

## Publicar en GitHub

El repositorio no incluye claves secretas. Solo lleva la clave pública (`publishable`) del proyecto, pensada para el navegador y protegida por RLS; las políticas de la base deciden qué puede hacer. Se puede cambiar en Ajustes. Para subirlo a una cuenta de GitHub:

```bash
git remote add origin https://github.com/<usuario>/censo-urbano-arboles.git
git push -u origin main
```

El sitio es estático (sin build): en GitHub Pages se puede publicar directamente desde la rama `main` (el archivo `.nojekyll` evita que Jekyll procese los archivos).

## Archivos

- `index.html`, `styles/app.css`: shell de la app (mapa, cámara, reportes, ajustes).
- `js/config.js`: constantes (`LIMITS`) y configuración de Supabase.
- `js/gps.js`: evaluación pura de GPS fresco y origen.
- `js/location.js`, `js/image.js`: GPS real (`watchPosition`) y compresión de imagen.
- `js/exif.js`, `js/fallback-location.js`: respaldo aproximado por EXIF, última ubicación conocida y red (IP).
- `js/db.js`: cola local en IndexedDB.
- `js/backend.js`: Supabase Auth anónima, Storage y RPC.
- `js/store.js`: máquina de estados (`queued → uploading → synced|failed`, con `active` local) y congelamiento del fix al disparar.
- `js/map.js`: MapLibre + puntos GeoJSON.
- `js/app.js`, `js/icons.js`, `js/util.js`: UI.
- `js/stats.js`: resumen local de árboles registrados, GPS válidos, aproximados, pendientes y duplicados.
- `vendor/`: MapLibre GL JS 5.6.1 y supabase-js 2.121.0 (copias locales, sin CDN en runtime).
- `supabase/schema.sql`: SQL del backend y migración idempotente.
- `tests/`: pruebas de GPS, ubicación, EXIF, estadísticas, cola local y sanitización (`npm test`).

## Notas

- La foto se pide directamente a la cámara nativa con `capture="environment"`; en escritorio abre el selector de archivos normal. Si la foto trae EXIF con GPS se usa como respaldo aproximado; si no, se completa con la ubicación del dispositivo o la última conocida.
- Si el estilo de OpenFreeMap no carga (sin red), el mapa cae a un fondo local y sigue mostrando los reportes guardados.
- Si la cámara del navegador no está disponible, no importa: la app siempre usa la cámara nativa del teléfono.
- FreeMilk inyecta `<freemilk-badge>` en el HTML publicado; `js/remove-badge.js` lo elimina al cargar para que no tape la barra de navegación.
