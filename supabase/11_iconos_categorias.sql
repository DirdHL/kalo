-- =====================================================================
-- Kalo · 11 · Emojis de las categorías
-- ---------------------------------------------------------------------
-- Al crear una categoría (Inventario → producto → "➕ Nueva categoría…")
-- se elige su emoji (🍞 Panadería, 🍭 Golosinas…), y con el ✏️ de los
-- filtros de Inventario se cambia. Aquí se guarda qué emoji usa cada una.
--
-- Las categorías siguen saliendo de productos.categoria: esta tabla solo
-- guarda el emoji. Lo ven todas las cuentas de Kalo; solo el admin lo
-- cambia (igual que los productos con 07). Sin este archivo, las
-- categorías nuevas siguen con 🏷️.
--
-- Necesita 01. Se puede ejecutar más de una vez.
-- =====================================================================

create table if not exists public.categorias_iconos (
  clave text primary key,   -- el nombre sin tildes, en minúsculas y con espacios simples ("panaderia")
  icono text not null
);

-- Reglas mínimas, también para lo que se escriba sin pasar por la app.
alter table public.categorias_iconos drop constraint if exists categorias_iconos_clave_valida;
alter table public.categorias_iconos add constraint categorias_iconos_clave_valida
  check (char_length(clave) between 1 and 60 and clave = lower(btrim(clave)));
alter table public.categorias_iconos drop constraint if exists categorias_iconos_icono_valido;
alter table public.categorias_iconos add constraint categorias_iconos_icono_valido
  check (char_length(icono) between 1 and 16 and icono !~ '[<>&"''`[:space:]]');

alter table public.categorias_iconos enable row level security;
revoke all on public.categorias_iconos from anon;
revoke truncate, references, trigger on public.categorias_iconos from authenticated;
grant select, insert, update, delete on public.categorias_iconos to authenticated;

-- Ver: cualquier cuenta de Kalo (admin o cajero). Cambiar: solo el admin.
drop policy if exists kalo_categorias_iconos_ver on public.categorias_iconos;
create policy kalo_categorias_iconos_ver on public.categorias_iconos for select to authenticated
  using ((select public.kalo_rol()) in ('admin', 'cajero'));

drop policy if exists kalo_categorias_iconos_crear on public.categorias_iconos;
create policy kalo_categorias_iconos_crear on public.categorias_iconos for insert to authenticated
  with check ((select public.kalo_es_admin()));

drop policy if exists kalo_categorias_iconos_cambiar on public.categorias_iconos;
create policy kalo_categorias_iconos_cambiar on public.categorias_iconos for update to authenticated
  using ((select public.kalo_es_admin()))
  with check ((select public.kalo_es_admin()));

drop policy if exists kalo_categorias_iconos_borrar on public.categorias_iconos;
create policy kalo_categorias_iconos_borrar on public.categorias_iconos for delete to authenticated
  using ((select public.kalo_es_admin()));

-- Resultado: debe decir "categorias_iconos lista".
select 'categorias_iconos lista' as estado,
       (select count(*) from public.categorias_iconos) as categorias_con_emoji;
