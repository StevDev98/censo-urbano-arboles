-- ============================================================
-- Censo Urbano de Árboles — esquema Supabase (PostgreSQL + PostGIS)
-- Ejecutar completo en Supabase → SQL Editor.
-- ============================================================

-- En Supabase las extensiones viven en el schema "extensions". Incluirlo en el
-- search_path permite usar geography/ST_* sin calificarlos también en funciones.
create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;

set search_path = public, extensions;

-- ---------- Configuración ----------
create table if not exists public.app_config (
  id boolean primary key default true check (id),
  dedup_radius_m double precision not null default 5
    check (dedup_radius_m > 0 and dedup_radius_m <= 100)
);

insert into public.app_config (id, dedup_radius_m)
values (true, 5)
on conflict (id) do nothing;

alter table public.app_config enable row level security;
revoke all on public.app_config from anon, authenticated;

-- ---------- Reportes ----------
create table if not exists public.tree_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id),
  image_url text not null,
  location geography(Point, 4326) not null,
  accuracy_m double precision not null,
  captured_at timestamptz not null,
  location_source text not null default 'gps',
  fix_timestamp timestamptz not null default now(),
  fix_age_ms double precision not null default 0,
  status text not null default 'active'
    check (status in ('active', 'duplicate_candidate', 'rejected')),
  duplicate_of uuid references public.tree_reports(id),
  created_at timestamptz not null default now()
);

-- Migración idempotente para instalaciones con datos existentes: agrega la
-- trazabilidad del GPS y deja los reportes anteriores identificados como GPS
-- (solo los reportes con accuracy ≤ 20 m llegaban al backend antes de este
-- cambio). El fix se documenta a la hora de captura con antigüedad 0.
alter table public.tree_reports
  add column if not exists location_source text,
  add column if not exists fix_timestamp timestamptz,
  add column if not exists fix_age_ms double precision;

update public.tree_reports
   set location_source = 'gps'
 where location_source is null or location_source = '';

update public.tree_reports
   set fix_timestamp = captured_at
 where fix_timestamp is null;

update public.tree_reports
   set fix_age_ms = greatest(
     0,
     least(30000, floor(extract(epoch from (captured_at - fix_timestamp)) * 1000))
   )
 where fix_age_ms is null;

alter table public.tree_reports alter column location_source set default 'gps';
alter table public.tree_reports alter column location_source set not null;
alter table public.tree_reports alter column fix_timestamp set default now();
alter table public.tree_reports alter column fix_timestamp set not null;
alter table public.tree_reports alter column fix_age_ms set default 0;
alter table public.tree_reports alter column fix_age_ms set not null;

-- La ubicación puede ser GPS real (censo oficial) o un respaldo aproximado
-- (EXIF, IP o ajuste manual). El conteo oficial filtra por GPS, accuracy ≤ 20 m
-- y fix ≤ 30 s; los aproximados se conservan visibles pero fuera del censo.
alter table public.tree_reports drop constraint if exists tree_reports_location_source_check;
alter table public.tree_reports drop constraint if exists tree_reports_accuracy_check;
alter table public.tree_reports drop constraint if exists tree_reports_fix_age_check;
alter table public.tree_reports
  add constraint tree_reports_location_source_check
  check (location_source in ('gps', 'exif', 'ip', 'manual'));
alter table public.tree_reports
  add constraint tree_reports_accuracy_check
  check (accuracy_m >= 0 and accuracy_m <= 100000);
alter table public.tree_reports
  add constraint tree_reports_fix_age_check
  check (fix_age_ms >= 0 and fix_age_ms <= 86400000);

-- Índice parcial: la deduplicación y el mapa solo miran reportes activos.
-- Se elimina el índice espacial completo de versiones anteriores para no
-- conservar dos índices con la misma finalidad.
drop index if exists public.tree_reports_location_gix;
create index if not exists tree_reports_active_location_gix
  on public.tree_reports using gist (location)
  where status = 'active';

create index if not exists tree_reports_status_created_idx
  on public.tree_reports (status, created_at desc);

alter table public.tree_reports enable row level security;

-- Solo lectura pública; la escritura pasa únicamente por la RPC, que valida
-- auth.uid() y resuelve la deduplicación.
revoke all on public.tree_reports from anon, authenticated;
grant select on public.tree_reports to anon, authenticated;

-- Lectura pública únicamente de reportes activos.
drop policy if exists "tree_reports_read_active" on public.tree_reports;
create policy "tree_reports_read_active"
  on public.tree_reports
  for select
  to anon, authenticated
  using (status = 'active');

-- ---------- Storage ----------
-- Bucket público, 1 MB por archivo y solo imágenes JPEG/WebP: nada de originales
-- de cámara (5-12 MB). La app ya comprime antes de subir.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tree-photos', 'tree-photos', true, 1048576, array['image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = 1048576,
      allowed_mime_types = array['image/jpeg', 'image/webp'];

drop policy if exists "tree_photos_select_own" on storage.objects;
create policy "tree_photos_select_own"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'tree-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "tree_photos_insert_own" on storage.objects;
create policy "tree_photos_insert_own"
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'tree-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "tree_photos_update_own" on storage.objects;
create policy "tree_photos_update_own"
  on storage.objects
  for update
  to authenticated
  using (bucket_id = 'tree-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'tree-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- Inserción idempotente con deduplicación espacial ----------
-- La RPC:
--   * resuelve user_id con auth.uid() (el cliente no lo envía),
--   * es idempotente por id (reintentos offline no duplican filas),
--   * acepta GPS real y respaldos aproximados (exif, ip, manual),
--   * exige accuracy ≤ 100 km y una hora de fix coherente con la foto,
--   * marca duplicate_candidate si existe otro reporte activo de OTRO usuario
--     dentro de app_config.dedup_radius_m (5 m por defecto).
-- El censo oficial solo cuenta los reportes con location_source = 'gps',
-- accuracy ≤ 20 m y fix ≤ 30 s (ver la vista de conteo). Esto documenta el
-- origen, pero no es una garantía criptográfica: una llamada directa al
-- backend todavía podría falsear los valores.
drop function if exists public.insert_tree_report(
  uuid, double precision, double precision, double precision, timestamptz, text
);
create or replace function public.insert_tree_report(
  p_id uuid,
  p_lat double precision,
  p_lon double precision,
  p_accuracy_m double precision,
  p_captured_at timestamptz,
  p_image_url text,
  p_fix_timestamp timestamptz default null,
  p_location_source text default 'gps'
)
returns table (id uuid, status text, duplicate_of uuid)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_location geography(Point, 4326);
  v_radius double precision;
  v_existing public.tree_reports%rowtype;
  v_duplicate uuid;
  v_status text;
  v_fix_age_ms double precision;
begin
  if v_user is null then
    raise exception 'Se requiere sesión autenticada' using errcode = '28000';
  end if;

  if p_id is null then
    raise exception 'id es obligatorio' using errcode = '22023';
  end if;

  -- Serializa las inserciones para que dos reportes simultáneos en el mismo
  -- radio no puedan pasar ambos la comprobación de duplicados. La transacción
  -- mantiene el lock hasta confirmar el insert.
  perform pg_advisory_xact_lock(hashtextextended('public.insert_tree_report', 0));

  -- Idempotencia: si el id ya existe, devolver el estado actual si es del mismo
  -- usuario; si pertenece a otro, rechazar. Se comprueba antes de las reglas de
  -- payload para que un reintento antiguo pueda recuperar su fila.
  select * into v_existing from public.tree_reports where tree_reports.id = p_id;
  if found then
    if v_existing.user_id is distinct from v_user then
      raise exception 'id ya existe' using errcode = '23505';
    end if;
    return query select v_existing.id, v_existing.status, v_existing.duplicate_of;
    return;
  end if;

  if p_lat is null or p_lon is null
     or p_lat < -90 or p_lat > 90
     or p_lon < -180 or p_lon > 180 then
    raise exception 'Coordenadas fuera de rango' using errcode = '22023';
  end if;

  if p_location_source is null
     or p_location_source not in ('gps', 'exif', 'ip', 'manual') then
    raise exception 'location_source inválido' using errcode = '22023';
  end if;

  if p_accuracy_m is null or p_accuracy_m < 0 or p_accuracy_m > 100000 then
    raise exception 'accuracy_m fuera de rango' using errcode = '22023';
  end if;

  if p_captured_at is null or p_captured_at > now() + interval '1 day' then
    raise exception 'captured_at inválido' using errcode = '22023';
  end if;

  if p_fix_timestamp is null then
    raise exception 'fix_timestamp es obligatorio' using errcode = '22023';
  end if;

  if p_fix_timestamp > p_captured_at + interval '5 seconds' then
    raise exception 'fix_timestamp posterior a captured_at' using errcode = '22023';
  end if;

  v_fix_age_ms := greatest(0, extract(epoch from (p_captured_at - p_fix_timestamp)) * 1000);
  if v_fix_age_ms > 86400000 then
    raise exception 'fix fuera de la ventana de 24 h respecto de la foto'
      using errcode = '22023';
  end if;

  if p_image_url is null or length(trim(p_image_url)) = 0 then
    raise exception 'image_url es obligatorio' using errcode = '22023';
  end if;

  -- La URL debe tener la forma pública del bucket y apuntar a la carpeta del
  -- usuario y al id del reporte. El cliente además comprueba que el host sea el
  -- del backend configurado antes de mostrar la foto.
  if length(p_image_url) > 2048
     or p_image_url !~ (
       '^https://[^/]+/storage/v1/object/public/tree-photos/'
       || v_user::text || '/' || p_id::text || '\.(jpg|webp)$'
     ) then
    raise exception 'image_url no corresponde a la foto del reporte' using errcode = '22023';
  end if;

  v_location := st_setsrid(st_makepoint(p_lon, p_lat), 4326)::geography;

  select coalesce(
           (select dedup_radius_m from public.app_config limit 1),
           5
         )
    into v_radius;

  select tr.id
    into v_duplicate
    from public.tree_reports tr
   where tr.status = 'active'
     and tr.user_id is distinct from v_user
     and st_dwithin(tr.location, v_location, v_radius)
   order by st_distance(tr.location, v_location) asc, tr.id asc
   limit 1;

  v_status := case when v_duplicate is null then 'active' else 'duplicate_candidate' end;

  insert into public.tree_reports (
    id, user_id, image_url, location, accuracy_m, captured_at,
    location_source, fix_timestamp, fix_age_ms, status, duplicate_of
  )
  values (
    p_id, v_user, p_image_url, v_location, p_accuracy_m, p_captured_at,
    p_location_source, p_fix_timestamp, v_fix_age_ms, v_status, v_duplicate
  );

  return query select p_id, v_status, v_duplicate;
end;
$$;

revoke all on function public.insert_tree_report(
  uuid, double precision, double precision, double precision, timestamptz, text,
  timestamptz, text
) from public, anon;
grant execute on function public.insert_tree_report(
  uuid, double precision, double precision, double precision, timestamptz, text,
  timestamptz, text
) to authenticated;

-- ---------- Lectura de puntos para el mapa ----------
-- Incluye los reportes activos aunque sean antiguos/aproximados: siguen
-- visibles en el mapa, pero el cliente los marca fuera del censo oficial.
drop function if exists public.list_active_tree_reports(integer);
create or replace function public.list_active_tree_reports(p_limit integer default 1000)
returns table (
  id uuid,
  lat double precision,
  lon double precision,
  accuracy_m double precision,
  captured_at timestamptz,
  created_at timestamptz,
  location_source text,
  fix_timestamp timestamptz,
  fix_age_ms double precision,
  image_url text,
  user_id uuid,
  status text
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select tr.id,
         st_y(tr.location::geometry) as lat,
         st_x(tr.location::geometry) as lon,
         tr.accuracy_m,
         tr.captured_at,
         tr.created_at,
         tr.location_source,
         tr.fix_timestamp,
         tr.fix_age_ms,
         tr.image_url,
         tr.user_id,
         tr.status
    from public.tree_reports tr
   where tr.status = 'active'
   order by tr.created_at desc
   limit greatest(1, least(coalesce(p_limit, 1000), 5000));
$$;

revoke all on function public.list_active_tree_reports(integer) from public;
grant execute on function public.list_active_tree_reports(integer) to anon, authenticated;

-- ---------- Conteo neto (censo oficial) ----------
-- Solo activos con GPS válido: origen GPS, accuracy ≤ 20 m y fix ≤ 30 s.
-- Los reportes aproximados (EXIF, IP, manual, GPS impreciso o viejo) quedan
-- visibles en el mapa pero fuera del conteo oficial.
create or replace view public.tree_reports_active_count
with (security_invoker = true) as
select count(*)::int as active_trees
  from public.tree_reports
 where status = 'active'
   and location_source = 'gps'
   and accuracy_m >= 0
   and accuracy_m <= 20
   and fix_age_ms >= 0
   and fix_age_ms <= 30000;

grant select on public.tree_reports_active_count to anon, authenticated;

-- ---------- Ajuste del radio de deduplicación ----------
-- update public.app_config set dedup_radius_m = 8 where id;
