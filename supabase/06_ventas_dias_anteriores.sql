-- =====================================================================
-- Kalo · 06 · Las vendedoras pueden ver las ventas de días anteriores
--
-- Crea la función ventas_del_dia(local, día). En Historial de caja, con
-- "◀ Día anterior" la vendedora ve TODAS las ventas de ese día de su local
-- (hora, productos, Yape/Plin, efectivo, total, quién atendió, reembolsos),
-- igual que hoy. El cierre de caja de ese día sale de esas mismas ventas.
--
-- Lo que NO cambia:
--   · Solo ve las ventas de SU local, y de un día a la vez: no puede pedir
--     un mes entero (Estadísticas sigue siendo solo para admins).
--   · No ve costos ni márgenes.
--   · La tabla ventas sigue igual: leída directamente, la vendedora solo ve
--     las de hoy. Esta función es la única puerta a otros días.
--   · Reembolsar sigue igual: la vendedora, solo hasta 15 minutos después
--     de cobrar; el admin, siempre.
--   · El admin puede usarla con cualquier local y día.
--
-- Se ejecuta una vez en Supabase → SQL Editor → New query → Run.
-- Volver a ejecutarlo no rompe nada. Necesita la fase A.
-- =====================================================================

do $$
begin
  if to_regprocedure('public.kalo_puede_operar(text)') is null then
    raise exception 'Primero ejecuta 01_fase_a_seguridad.sql (falta public.kalo_puede_operar).';
  end if;
end $$;

create or replace function public.ventas_del_dia(p_local text, p_dia date)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_desde     timestamptz;
  v_hasta     timestamptz;
  v_resultado jsonb;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if p_local is null or p_dia is null or not public.kalo_puede_operar(p_local) then
    raise exception 'No tienes permiso para ver las ventas de este local.' using errcode = '42501';
  end if;
  if p_dia > (now() at time zone 'America/Lima')::date then
    raise exception 'Ese día todavía no llega.' using errcode = '22023';
  end if;

  -- El día completo en hora de Perú
  v_desde := p_dia::timestamp at time zone 'America/Lima';
  v_hasta := (p_dia + 1)::timestamp at time zone 'America/Lima';

  -- Las mismas columnas que la app pide para hoy (sin costos), la más reciente primero.
  select coalesce(jsonb_agg(to_jsonb(r) order by r.fecha desc, r.id desc), '[]'::jsonb)
    into v_resultado
    from (
      select v.id, v.fecha, v.local, v.total, v.descuento, v.efectivo, v.yape, v.metodo_pago,
             v.estado, v.detalles, v.creado_por_email, v.reembolsado_por_email,
             v.reembolsado_en, v.motivo_reembolso
        from public.ventas v
       where v.local = p_local
         and v.fecha >= v_desde
         and v.fecha < v_hasta
    ) r;

  return v_resultado;
end $$;

revoke all on function public.ventas_del_dia(text, date) from public, anon;
grant execute on function public.ventas_del_dia(text, date) to authenticated;

-- Comprobación: debe mostrar la función y "authenticated" con permiso.
select p.proname as funcion,
       pg_get_function_identity_arguments(p.oid) as parametros,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_puede,
       has_function_privilege('anon', p.oid, 'execute') as anon_puede
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname = 'ventas_del_dia';
