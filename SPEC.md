# SPEC — Censo Urbano de Árboles (Reporte Fotográfico Georreferenciado)

Estado: MVP. Este documento es la única fuente de verdad de alcance.
Todo lo que no esté aquí no se construye.

---

## 1. Objetivo del Producto

App móvil minimalista para censo ciudadano de árboles con fricción cero:

> abrir cámara → tomar foto de un árbol → capturar GPS fresco del dispositivo → enviar al mapa

El usuario **no** cuenta árboles ni llena formularios forestales. Cada foto enviada
representa el reporte de **un** árbol en una coordenada específica.

## 2. Base Arquitectónica y Stack

- **Repositorio base:** fork de `mapilio/mobile-apps` (Expo / React Native + MapLibre).
- **Estrategia:** recortar el flujo de captura en ráfaga/secuencias de calle y conservar
  solo disparo único, subida de imagen, autenticación básica y visualización en mapa.
- **Backend:** Supabase (Auth + Storage + PostgreSQL con **PostGIS**).

## 3. Reglas de Negocio y Guardrails (no negociables)

1. **Ubicación del dispositivo, no EXIF.** `lat`/`lon` se capturan en tiempo real desde la
   API de ubicación del SO en el momento del disparo. No se leen metadatos EXIF y no se
   permite subir fotos antiguas sin ubicación verificada en campo.
2. **Validación de GPS fresco** (patrón de comportamiento de `konkomaji/geotagcamera`):
   - Descartar ubicaciones cacheadas con antigüedad **> 30 s**.
   - Exigir `accuracy` **≤ 20 m** antes de habilitar el envío definitivo. Si es peor, el
     reporte queda en estado local `pending_gps` y se reintenta.
   - Persistir `accuracy_m` y `captured_at` junto con la imagen.
3. **Resiliencia offline.** Sin señal al disparar: la imagen y el payload JSON quedan en una
   cola local y la subida se reintenta al recuperar conectividad.
4. **Deduplicación espacial.** Dos reportes de usuarios distintos dentro de un radio
   configurable (inicial `5 m`) se marcan como posible duplicado en backend **antes** de
   sumarlos al conteo neto.
5. **Alcance acotado.** Sin taxonomía, sin DAP/circunferencia, sin estado fitosanitario en el MVP.

## 4. Modelo de Datos Mínimo

```sql
create extension if not exists postgis;

create table tree_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id),
  image_url text not null,
  location geography(Point, 4326) not null,
  accuracy_m double precision not null,
  captured_at timestamptz not null,
  status text not null default 'active'
    check (status in ('active', 'duplicate_candidate', 'rejected')),
  created_at timestamptz default now()
);

create index tree_reports_location_gix on tree_reports using gist (location);
```

### 4.1 Precisiones sobre el modelo

- **`pending_gps` no es un estado de base de datos.** Es un estado de la cola local del
  teléfono: un reporte que aún no tiene GPS válido nunca llega al servidor. El `check` de
  `status` se queda con los tres valores de arriba.
- **Radio de deduplicación configurable**: `dedup_radius_m` en una tabla de configuración
  (`app_config` con una fila), valor inicial `5`. No se codifica el 5 dentro de la función.
- **El cliente no elige `user_id`.** El insert pasa por una función RPC que lo resuelve con
  `auth.uid()`; la tabla tiene RLS activo.
- **Bucket de Storage:** `tree-photos`, lectura pública, escritura solo en la carpeta
  `{user_id}/*` del propio usuario.

## 5. Detección de Duplicados (PostGIS)

Consulta base, dentro de la función de inserción, para marcar el candidato antes de insertar
(o marcar el nuevo) cuando ya existe un reporte **activo de otro usuario** en el radio:

```sql
select id,
       st_distance(location, st_setsrid(st_makepoint(:lon, :lat), 4326)::geography) as distance_m
from tree_reports
where status = 'active'
  and user_id <> :user_id
  and st_dwithin(location, st_setsrid(st_makepoint(:lon, :lat), 4326)::geography, :radius_m);
```

Nota de diseño: la consulta solo compara contra `active`, así que un tercer reporte junto a
un `duplicate_candidate` se marcaría `active`. Para el MVP es aceptable; se documenta como
deuda conocida y no se resuelve con lógica adicional.

## 6. Fases de Implementación

1. **Fase 1 — Limpieza del fork.** Auditar `mapilio/mobile-apps`, identificar módulos de
   cámara, GPS, subida y MapLibre; eliminar o desacoplar la lógica de secuencias de
   video/ráfaga. Entregable: plan de recorte, sin tocar código todavía.
2. **Fase 2 — Captura con GPS fresco.** Servicio/hook de ubicación que valide frescura
   (≤ 30 s) y precisión (≤ 20 m) al disparar la foto.
3. **Fase 3 — Persistencia y cola local.** Supabase Storage + `tree_reports` + cola offline.
4. **Fase 4 — Mapa.** Renderizar puntos `active` en MapLibre con miniatura de la foto al
   seleccionar un marcador.
5. **Fase 5 — Deduplicación.** Verificación `ST_DWithin` (radio configurable) en RPC de
   Supabase o trigger.

## 7. Criterios de Aceptación (MVP)

- [ ] Un usuario abre la app, toma una foto en **menos de 3 toques** y ve su reporte en el mapa.
- [ ] La app bloquea o retiene el envío si el GPS tiene **> 30 s** de antigüedad o **> 20 m** de error.
- [ ] Con la red móvil desactivada, el reporte se encola localmente y se sincroniza al reconectar.
- [ ] Dos reportes a **< 5 m** de distancia se marcan correctamente como `duplicate_candidate`.

## 8. Restricciones de Licencia (importante)

- `mapilio/mobile-apps` es **Apache-2.0**, pero los assets visuales propietarios listados en
  `asset-rights-manifest.json` **no** lo están: hay que quitarlos en el fork (nombre Mapilio,
  logo, watermark `MapilioBetaWatermark`, ilustraciones SVG de la marca).
- `konkomaji/geotagcamera` es **GPL-3.0**. Se implementa el *comportamiento* descrito en §3.2 con
  código propio; **no se copia ni se traduce su código fuente** al fork Apache-2.0.
