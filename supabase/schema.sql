-- ============================================================
-- Censo Urbano de Árboles — esquema Supabase (PostgreSQL + PostGIS)
-- Ejecutar completo en Supabase → SQL Editor.
-- ============================================================

create extension if not exists postgis;
create extension if not exists pgcrypto;

-- En Supabase las extensiones viven en el schema "extensions". Incluirlo en el
-- search_path permite usar geography/ST_* sin calificarlos también en funciones.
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
  status text not null default 'active'
    check (status in ('active', 'duplicate_candidate', 'rejected')),
  duplicate_of uuid references public.tree_reports(id),
  created_at timestamptz not null default now()
);

create index if not exists tree_reports_location_gix
  on public.tree_reports using gist (location);

create index if not exists tree_reports_status_created_idx
  on public.tree_reports (status, created_at desc);

alter table public.tree_reports enable row level security;

-- Lectura pública únicamente de reportes activos. La escritura pasa por la RPC.
drop policy if exists "tree_reports_read_active" on public.tree_reports;
create policy "tree_reports_read_active"
  on public.tree_reports
  for select
  to anon, authenticated
  using (status = 'active');

-- ---------- Storage ----------
insert into storage.buckets (id, name, public)
values ('tree-photos', 'tree-photos', true)
on conflict (id) do update set public = true;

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
--   * marca duplicate_candidate si existe otro reporte activo de OTRO usuario
--     dentro de app_config.dedup_radius_m (5 m por defecto).
create or replace function public.insert_tree_report(
  p_id uuid,
  p_lat double precision,
  p_lon double precision,
  p_accuracy_m double precision,
  p_captured_at timestamptz,
  p_image_url text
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
begin
  if v_user is null then
    raise exception 'Se requiere sesión autenticada' using errcode = '28000';
  end if;

  if p_id is null then
    raise exception 'id es obligatorio' using errcode = '22023';
  end if;

  if p_lat is null or p_lon is null
     or p_lat < -90 or p_lat > 90
     or p_lon < -180 or p_lon > 180 then
    raise exception 'Coordenadas fuera de rango' using errcode = '22023';
  end if;

  if p_accuracy_m is null or p_accuracy_m < 0 or p_accuracy_m > 1000 then
    raise exception 'accuracy_m fuera de rango' using errcode = '22023';
  end if;

  if p_captured_at is null or p_captured_at > now() + interval '1 day' then
    raise exception 'captured_at inválido' using errcode = '22023';
  end if;

  if p_image_url is null or length(trim(p_image_url)) = 0 then
    raise exception 'image_url es obligatorio' using errcode = '22023';
  end if;

  -- Idempotencia: si el id ya existe, devolver el estado actual si es del mismo
  -- usuario; si pertenece a otro, rechazar.
  select * into v_existing from public.tree_reports where tree_reports.id = p_id;
  if found then
    if v_existing.user_id is distinct from v_user then
      raise exception 'id ya existe' using errcode = '23505';
    end if;
    return query select v_existing.id, v_existing.status, v_existing.duplicate_of;
    return;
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
   order by st_distance(tr.location, v_location) asc
   limit 1;

  v_status := case when v_duplicate is null then 'active' else 'duplicate_candidate' end;

  insert into public.tree_reports (id, user_id, image_url, location, accuracy_m, captured_at, status, duplicate_of)
  values (p_id, v_user, p_image_url, v_location, p_accuracy_m, p_captured_at, v_status, v_duplicate);

  return query select p_id, v_status, v_duplicate;
end;
$$;

revoke all on function public.insert_tree_report(
  uuid, double precision, double precision, double precision, timestamptz, text
) from public, anon;
grant execute on function public.insert_tree_report(
  uuid, double precision, double precision, double precision, timestamptz, text
) to authenticated;

-- ---------- Lectura de puntos para el mapa ----------
create or replace function public.list_active_tree_reports(p_limit integer default 1000)
returns table (
  id uuid,
  lat double precision,
  lon double precision,
  accuracy_m double precision,
  captured_at timestamptz,
  created_at timestamptz,
  image_url text,
  user_id uuid,
  status text
)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select tr.id,
         st_y(tr.location::geometry) as lat,
         st_x(tr.location::geometry) as lon,
         tr.accuracy_m,
         tr.captured_at,
         tr.created_at,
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

-- ---------- Conteo neto (solo activos; los candidatos a duplicado no suman) ----------
create or replace view public.tree_reports_active_count
with (security_invoker = true) as
select count(*)::int as active_trees from public.tree_reports where status = 'active';

grant select on public.tree_reports_active_count to anon, authenticated;

-- ---------- Ajuste del radio de deduplicación ----------
-- update public.app_config set dedup_radius_m = 8 where id;
