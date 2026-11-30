-- =====================================================================
-- Kalo · 07 · Solo el administrador modifica productos
--
-- Pedido de la jefa (2026-11-30): una sola persona registra compras y hace
-- cambios. Las vendedoras VEN el inventario (precios, costos, stock, lotes)
-- pero ya no pueden:
--   · crear, editar ni eliminar productos;
--   · sumar stock ("Sumar" / "¿Llegó mercadería?");
--   · crear combos;
--   · eliminar categorías ni marcar lotes como depurados;
--   · subir ni borrar imágenes.
--
-- Lo que NO cambia:
--   · Vender y reembolsar (dentro de los 15 minutos) siguen igual: esas
--     funciones descuentan y devuelven el stock por su cuenta.
--   · El admin puede hacer todo en cualquier local.
--
-- Se ejecuta una vez en Supabase → SQL Editor → New query → Run.
-- Volver a ejecutarlo no rompe nada. Necesita la fase A, la fase B y la 04.
-- Si algún día vuelves a ejecutar 01 o 04, ejecuta este de nuevo después.
-- =====================================================================

begin;

do $$
begin
  if to_regprocedure('public.kalo_es_admin()') is null then
    raise exception 'Primero ejecuta 01_fase_a_seguridad.sql (falta public.kalo_es_admin).';
  end if;
end $$;

-- Productos: crear, editar y borrar solo el admin. Ver: igual que antes.
drop policy if exists kalo_productos_crear on public.productos;
drop policy if exists kalo_productos_editar on public.productos;
drop policy if exists kalo_productos_borrar on public.productos;
create policy kalo_productos_crear on public.productos for insert to authenticated
  with check ((select public.kalo_es_admin()));
create policy kalo_productos_editar on public.productos for update to authenticated
  using ((select public.kalo_es_admin()))
  with check ((select public.kalo_es_admin()));
create policy kalo_productos_borrar on public.productos for delete to authenticated
  using ((select public.kalo_es_admin()));

-- Combos: crear_combo inserta saltándose las políticas, así que revisa el rol.
create or replace function public.crear_combo(p_local text, p_nombre text, p_precio numeric, p_imagen text, p_items jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_nombre   text := btrim(coalesce(p_nombre, ''));
  v_combo_id public.productos.id%type;
  v_id       public.productos.id%type;
  v_items    jsonb := '[]'::jsonb;
  v_count    integer;
  r          record;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if not public.kalo_es_admin() then
    raise exception 'Solo el administrador puede crear combos.' using errcode = '42501';
  end if;
  if p_local is null or not public.kalo_puede_operar(p_local) then
    raise exception 'No tienes permiso para crear combos en %.', coalesce(p_local, 'ese local') using errcode = '42501';
  end if;
  if v_nombre = '' or length(v_nombre) > 120 then
    raise exception 'Escribe un nombre para el combo (máximo 120 caracteres).';
  end if;
  if p_precio is null or p_precio <= 0 or p_precio > 100000 then
    raise exception 'Ingresa un precio válido para el combo.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Selecciona los productos del combo.';
  end if;

  for r in select e ->> 'id' as id_txt, e ->> 'cantidad' as cantidad_txt from jsonb_array_elements(p_items) e loop
    if coalesce(r.id_txt, '') = '' or coalesce(r.cantidad_txt, '') !~ '^[1-9][0-9]{0,3}$' then
      raise exception 'Las cantidades del combo deben ser números enteros mayores a cero.';
    end if;
    begin
      v_id := r.id_txt;
    exception when others then
      raise exception 'El combo tiene un producto inválido.';
    end;
    if not exists (select 1 from public.productos p
                    where p.id = v_id and p.local = p_local and p.activo
                      and p.categoria is distinct from 'Combos'
                      and not exists (select 1 from public.combo_items ci where ci.combo_id = p.id)) then
      raise exception 'Un producto del combo no existe en este local o es otro combo.';
    end if;
    v_items := v_items || jsonb_build_object('producto_id', to_jsonb(v_id), 'cantidad', r.cantidad_txt::integer);
  end loop;

  select count(distinct i ->> 'producto_id') into v_count from jsonb_array_elements(v_items) i;
  if v_count < 2 or v_count <> jsonb_array_length(v_items) then
    raise exception 'Selecciona al menos 2 productos distintos para armar el combo.';
  end if;

  insert into public.productos (nombre, categoria, precio_compra, precio_venta, stock, alerta_stock, codigo, imagen, local)
  values (v_nombre, 'Combos', 0, round(p_precio, 2), null, null, null,
          nullif(left(btrim(coalesce(p_imagen, '')), 200), ''), p_local)
  returning id into v_combo_id;

  insert into public.combo_items (combo_id, producto_id, cantidad)
  select x.combo_id, x.producto_id, x.cantidad
    from jsonb_populate_recordset(null::public.combo_items,
           (select jsonb_agg(i || jsonb_build_object('combo_id', to_jsonb(v_combo_id)))
              from jsonb_array_elements(v_items) i)) x;

  return jsonb_build_object('id', v_combo_id);
end $$;

revoke all on function public.crear_combo(text, text, numeric, text, jsonb) from public, anon;
grant execute on function public.crear_combo(text, text, numeric, text, jsonb) to authenticated;

-- Imágenes: ver la lista, cualquiera de Kalo; subir y borrar, solo el admin.
do $$
begin
  if exists (select 1 from storage.buckets where id = 'imagenes') then
    drop policy if exists kalo_imagenes_subir on storage.objects;
    drop policy if exists kalo_imagenes_borrar on storage.objects;
    create policy kalo_imagenes_subir on storage.objects for insert to authenticated
      with check (
        bucket_id = 'imagenes'
        and public.kalo_es_admin()
        and name ~ '^[A-Z0-9][A-Z0-9-]{0,79}\.(webp|jpg|png)$'
      );
    create policy kalo_imagenes_borrar on storage.objects for delete to authenticated
      using (bucket_id = 'imagenes' and public.kalo_es_admin());
  end if;
end $$;

commit;

notify pgrst, 'reload schema';

-- Comprobación: productos crear/editar/borrar y las imágenes subir/borrar
-- deben decir "solo admin".
select tablename as tabla, policyname as politica, cmd as operacion,
       case when coalesce(qual, '') || coalesce(with_check, '') like '%kalo_local%' then 'admin y vendedora'
            when coalesce(qual, '') || coalesce(with_check, '') like '%kalo_rol%' then 'admin y vendedora'
            else 'solo admin' end as quien
  from pg_policies
 where (schemaname = 'public' and tablename = 'productos')
    or (schemaname = 'storage' and tablename = 'objects' and policyname like 'kalo_imagenes_%')
 order by 1, 3;
