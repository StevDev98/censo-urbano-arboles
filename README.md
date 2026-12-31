# Censo Urbano de Árboles

MVP web (sin build, sin servidor) del censo ciudadano de árboles: **abrir cámara → foto → GPS fresco del dispositivo → enviar al mapa**.

Basado en los flujos de `mapilio/mobile-apps` (Apache-2.0) y en las reglas de `SPEC.md`.

## Probar

- **Run** en FreeMilk abre el preview (`censo-urbano-de-arboles-o3jo--preview.freemilk.app`).
- Sin backend configurado, la app funciona en **modo local**: los reportes se guardan en IndexedDB y se ven en el mapa del dispositivo.
- **Ajustes está oculto en la página pública.** Para abrirlo, agregá `?ajustes=1` (o `#ajustes`) a la URL; el botón de ajustes aparece y la vista se abre directamente. Sin ese parámetro, los visitantes solo ven Mapa, Reportar y Reportes.
- Para publicar al backend: abrí la app con `?ajustes=1` → pegá **Project URL** y **anon key** de Supabase → *Guardar y probar*. Los reportes locales con GPS preciso pasan a la cola de subida; los aproximados quedan solo en el dispositivo.

> La cámara en vivo (`getUserMedia`) y el GPS requieren **HTTPS** (el preview de FreeMilk lo es). Si el navegador bloquea la cámara, el botón **Cámara** abre la cámara nativa (`capture="environment"`).

## Ubicación en el mapa

- Al abrir la app se intenta obtener la **ubicación real del dispositivo** (`getCurrentPosition`) y el mapa se centra ahí con zoom de calle.
- En el navegador integrado de FreeMilk la API de geolocalización puede no llamar nunca a sus callbacks aunque estén los permisos. La app lo detecta con un timeout propio de 4 s y usa un **respaldo por red (IP)** para centrar el mapa en la ciudad aproximada.
- Con el respaldo por red aparece el botón **Ajustar** en el aviso del mapa: movés el mapa hasta tu ubicación exacta y tocás «Usar esta ubicación». Esa ubicación manual queda guardada en el dispositivo y se usa para los reportes.
- Si el GPS real empieza a responder, tiene prioridad y reemplaza a la ubicación aproximada o manual.
- Los reportes con ubicación aproximada por red se marcan como «aproximada» (`accuracy_m = 1000`); los ajustados manualmente guardan `±20 m` y origen manual, y las estadísticas los cuentan como aproximados, no como GPS preciso. Ambos quedan solo en el dispositivo y no se suben a Supabase.
- El GPS conserva las últimas lecturas recientes y elige la más precisa: una lectura nueva con peor precisión no reemplaza a una buena todavía vigente.
- En el mapa, los puntos aproximados se muestran en color ámbar y el contador los separa de los árboles con GPS preciso.
- La ubicación de un reporte nunca sale de EXIF.
- Si no hay ni GPS ni red, el mapa queda en una vista mundial con un aviso y el botón **Ajustar** permite marcar la ubicación manualmente. No se usa una ciudad fija de ejemplo.

## Reglas implementadas (SPEC §3)

| Regla | Dónde |
|---|---|
| Ubicación del dispositivo, nunca EXIF | `js/location.js`, `js/image.js`, `js/store.js` |
| Frescura ≤ 30 s y accuracy ≤ 20 m | `js/gps.js` (puro, con tests) |
| `accuracy_m` y `captured_at` persistidos | `js/store.js` (IndexedDB) y `supabase/schema.sql` |
| `pending_gps` sin GPS válido, vence a los 2 min | `js/store.js` (`settlePendingGps`) |
| Cola offline con reintento al reconectar | `js/store.js`, `js/db.js`, eventos `online/offline` |
| Deduplicación 5 m entre usuarios en backend | `insert_tree_report` en `supabase/schema.sql` |
| Sin taxonomía, DAP ni fitosanitario | alcance cerrado |

## Backend Supabase

1. Crear proyecto en Supabase.
2. Authentication → Sign In / Providers → activar **Allow anonymous sign-ins**.
3. SQL Editor → ejecutar `supabase/schema.sql` completo (crea `tree_reports`, `app_config`, bucket `tree-photos`, policies RLS, RPC `insert_tree_report`, RPC `list_active_tree_reports` y la vista `tree_reports_active_count`).
4. Project Settings → API → copiar Project URL y anon key a Ajustes en la app (abriendo la URL con `?ajustes=1`).

El `service_role` nunca se usa en el cliente. `user_id` se resuelve con `auth.uid()` dentro de la RPC.

## Publicar en GitHub

El repositorio no incluye credenciales ni claves: la URL y la anon key de Supabase se cargan en Ajustes y quedan solo en el navegador. Para subirlo a una cuenta de GitHub:

```bash
git remote add origin https://github.com/<usuario>/censo-urbano-arboles.git
git push -u origin main
```

El sitio es estático (sin build): en GitHub Pages se puede publicar directamente desde la rama `main` (el archivo `.nojekyll` evita que Jekyll procese los archivos).

## Archivos

- `index.html`, `styles/app.css`: shell de la app (mapa, cámara, reportes, ajustes).
- `js/config.js`: constantes (`LIMITS`) y configuración de Supabase.
- `js/gps.js`: evaluación pura de GPS fresco.
- `js/location.js`, `js/camera.js`, `js/image.js`: cámara, GPS y compresión de imagen.
- `js/db.js`: cola local en IndexedDB.
- `js/backend.js`: Supabase Auth anónima, Storage y RPC.
- `js/store.js`: máquina de estados (`pending_gps → queued → uploading → synced|failed`).
- `js/map.js`: MapLibre + puntos GeoJSON.
- `js/app.js`, `js/icons.js`, `js/util.js`: UI.
- `js/stats.js`: resumen local de árboles registrados, GPS preciso, aproximados, pendientes y duplicados.
- `vendor/`: MapLibre GL JS 5.6.1 y supabase-js 2.121.0 (copias locales, sin CDN en runtime).
- `supabase/schema.sql`: SQL del backend.
- `tests/`: pruebas de validación de GPS y estadísticas (`npm test`).

## Notas

- `capture="environment"` en el input de cámara nativa es una sugerencia: en escritorio abre el selector de archivos normal y la foto solo se acepta si el GPS del dispositivo está fresco en ese instante.
- Si el estilo de OpenFreeMap no carga (sin red), el mapa cae a un fondo local y sigue mostrando los reportes guardados.
- Límite de la cámara del navegador: en algunos WebViews iOS `getUserMedia` no está disponible; en ese caso la app usa la cámara nativa.
- FreeMilk inyecta `<freemilk-badge>` en el HTML publicado; `js/remove-badge.js` lo elimina al cargar para que no tape la barra de navegación.
