-- =====================================================================
-- Kalo · 08 · Solo administración reembolsa ventas
--
-- Pedido de la jefa (2026-11-30): una sola persona (oficina) anula las
-- ventas que se registraron mal. Las vendedoras ya no pueden reembolsar,
-- ni siquiera dentro de los 15 minutos que tenían antes.
--
-- Lo que NO cambia:
--   · El admin reembolsa cualquier venta, de cualquier local y día, y queda
--     guardado quién, cuándo y por qué. El stock vuelve al inventario.
--   · Las vendedoras siguen viendo en Historial qué ventas se reembolsaron.
--
-- Se ejecuta una vez en Supabase → SQL Editor → New query → Run.
-- Volver a ejecutarlo no rompe nada. Necesita la fase A.
-- Si algún día vuelves a ejecutar 01, ejecuta este de nuevo después.
-- =====================================================================

begin;

do $$
begin
  if to_regprocedure('public.kalo_es_admin()') is null then
    raise exception 'Primero ejecuta 01_fase_a_seguridad.sql (falta public.kalo_es_admin).';
  end if;
end $$;

-- Reembolsa una venta y devuelve el stock. Solo el admin.
-- Guarda quién, cuándo y por qué.
create or replace function public.reembolsar_venta(p_venta_id public.ventas.id%type, p_motivo text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_venta  record;
  v_motivo text := left(btrim(coalesce(p_motivo, '')), 300);
  v_id     public.productos.id%type;
  r        record;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if not public.kalo_es_admin() then
    raise exception 'Solo administración puede anular o reembolsar ventas.' using errcode = '42501';
  end if;
  if length(v_motivo) < 3 then
    raise exception 'Escribe el motivo del reembolso.';
  end if;

  select v.id, v.local, v.fecha, v.estado into v_venta
    from public.ventas v where v.id = p_venta_id
     for update;
  if not found then
    raise exception 'La venta no existe.';
  end if;
  if v_venta.estado = 'reembolsada' then
    raise exception 'Esta venta ya fue reembolsada.';
  end if;
  if not exists (select 1 from public.venta_items vi where vi.venta_id = v_venta.id) then
    raise exception 'La venta no tiene detalle de productos; no se puede devolver el stock automáticamente.';
  end if;

  -- Devolver stock (mismo orden de bloqueo que registrar_venta)
  for r in
    select x.id_txt, sum(x.cantidad)::integer as cantidad
      from (
        select c ->> 'producto_id' as id_txt, (c ->> 'cantidad')::integer * vi.cantidad as cantidad
          from public.venta_items vi
         cross join lateral jsonb_array_elements(
                 case when jsonb_typeof(vi.componentes) = 'array' then vi.componentes else '[]'::jsonb end) c
         where vi.venta_id = v_venta.id
        union all
        select vi.producto_id::text, vi.cantidad
          from public.venta_items vi
         where vi.venta_id = v_venta.id and vi.componentes is null and vi.producto_id is not null
      ) x
     where x.id_txt is not null
     group by x.id_txt
     order by x.id_txt
  loop
    begin
      v_id := r.id_txt;
    exception when others then
      continue;
    end;
    update public.productos
       set stock = stock + r.cantidad
     where id = v_id and local = v_venta.local and stock is not null;
  end loop;

  update public.ventas
     set estado = 'reembolsada',
         reembolsado_por = auth.uid(),
         reembolsado_por_email = auth.jwt() ->> 'email',
         reembolsado_en = now(),
         motivo_reembolso = v_motivo
   where id = v_venta.id;

  return jsonb_build_object('id', v_venta.id, 'estado', 'reembolsada');
end $$;

revoke all on function public.reembolsar_venta(public.ventas.id%type, text) from public, anon;
grant execute on function public.reembolsar_venta(public.ventas.id%type, text) to authenticated;

commit;
