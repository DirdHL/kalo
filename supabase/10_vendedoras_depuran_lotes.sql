-- =====================================================================
-- Kalo · 10 · Las vendedoras depuran los lotes de las alertas de vencimiento
--
-- Pedido de la jefatura (2026-12-16): las vendedoras pueden usar el botón
-- "Depurado" de Alertas de vencimiento: quitar un lote vencido o por vencer
-- y, si ya venció, descontar del stock las unidades que botaron (merma
-- "Vencido"). Poner lotes y fechas de vencimiento sigue siendo solo del admin.
--
-- Qué crea:
--   · La función depurar_lote: quita UN lote de un producto y, si el lote ya
--     venció, descuenta del stock lo que se botó y lo anota como merma
--     "Vencido" en "Compras y mermas", con el nombre de quien lo hizo.
--     Se hace todo junto o no se hace nada.
--
-- Lo que NO cambia: la vendedora sigue sin poder crear o editar productos,
-- poner lotes ni fechas, sumar stock ni usar el botón Merma de la caja.
-- Solo depura lotes de SU local. Una vendedora no puede descontar más
-- unidades de las que tenía el lote.
--
-- Se ejecuta una vez en Supabase → SQL Editor → New query → Run.
-- Volver a ejecutarlo no rompe nada. Necesita 01 y 09.
-- =====================================================================

begin;

do $$
begin
  if to_regprocedure('public.kalo_es_admin()') is null
     or to_regprocedure('public.kalo_puede_operar(text)') is null then
    raise exception 'Primero ejecuta 01_fase_a_seguridad.sql (faltan sus funciones).';
  end if;
  if to_regclass('public.movimientos_stock') is null then
    raise exception 'Primero ejecuta 09_yape_compras_mermas.sql (falta la tabla movimientos_stock).';
  end if;
end $$;

-- Quita un lote de un producto. p_lote es el lote tal como se ve en la app,
-- por ejemplo {"qty": 4, "vencimiento": "2026-12-01"}.
-- p_unidades: cuántas unidades vencidas se botaron (0 si ya se habían vendido).
-- Solo un lote que ya venció descuenta stock.
create or replace function public.depurar_lote(p_local text, p_producto public.productos.id%type,
                                               p_lote jsonb, p_unidades integer default 0)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_unidades integer := coalesce(p_unidades, 0);
  v_hoy      date := (now() at time zone 'America/Lima')::date;
  v_prod     record;
  v_lotes    jsonb;
  v_pos      integer;
  v_vence    date;
  v_qty      numeric;
  v_despues  public.productos.stock%type;
  v_costo    numeric;
  v_mov      bigint;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if p_local is null or not public.kalo_puede_operar(p_local) then
    raise exception 'No tienes permiso para depurar lotes en %.', coalesce(p_local, 'ese local') using errcode = '42501';
  end if;
  if p_lote is null or jsonb_typeof(p_lote) <> 'object' then
    raise exception 'Falta el lote que se va a depurar.';
  end if;
  if v_unidades < 0 or v_unidades > 9999 then
    raise exception 'La cantidad retirada no es válida.';
  end if;

  perform set_config('kalo.stock_por_funcion', 'si', true);

  -- La fila completa como JSON: así sirve sea cual sea el tipo de la columna lotes.
  select p.id, p.nombre, p.stock, p.precio_compra, to_jsonb(p) -> 'lotes' as lotes
    into v_prod
    from public.productos p
   where p.id = p_producto and p.local = p_local
     for update;
  if not found then
    raise exception 'No se encontró el producto en este local. Actualiza la pantalla.';
  end if;

  v_lotes := v_prod.lotes;
  if jsonb_typeof(v_lotes) = 'string' then
    begin
      v_lotes := (v_lotes #>> '{}')::jsonb;
    exception when others then
      v_lotes := null;
    end;
  end if;
  if jsonb_typeof(v_lotes) is distinct from 'array' then
    v_lotes := '[]'::jsonb;
  end if;

  select t.pos::integer - 1 into v_pos
    from jsonb_array_elements(v_lotes) with ordinality as t(lote, pos)
   where t.lote = p_lote
   order by t.pos
   limit 1;
  if v_pos is null then
    raise exception 'Ese lote ya no está en el sistema (quizás ya lo depuraron). Actualiza la pantalla.';
  end if;

  if v_unidades > 0 then
    begin
      v_vence := (p_lote ->> 'vencimiento')::date;
    exception when others then
      v_vence := null;
    end;
    if v_vence is null or v_vence >= v_hoy then
      raise exception 'Este lote todavía no vence: se quita sin descontar stock.';
    end if;
    if exists (select 1 from public.combo_items ci where ci.combo_id = v_prod.id) then
      raise exception 'Los combos no se descuentan como merma: retira sus productos sueltos.';
    end if;
    if not public.kalo_es_admin() then
      begin
        v_qty := (p_lote ->> 'qty')::numeric;
      exception when others then
        v_qty := null;
      end;
      if v_qty is not null and v_unidades > v_qty then
        raise exception 'El lote era de % unidades: no puedes retirar más. Si hay más vencidos, avisa al administrador.', v_qty;
      end if;
    end if;

    v_despues := null;
    if v_prod.stock is not null then
      if v_prod.stock < v_unidades then
        raise exception 'No hay tanto stock de %: quedan %.', replace(v_prod.nombre, '_', ' '), v_prod.stock;
      end if;
      v_despues := v_prod.stock - v_unidades;
      update public.productos set stock = v_despues where id = v_prod.id;
    end if;
    v_costo := greatest(coalesce(v_prod.precio_compra, 0)::numeric, 0);
    insert into public.movimientos_stock (local, producto_id, producto_nombre, tipo, cantidad,
                                          stock_antes, stock_despues, costo_unitario, motivo, nota)
    values (p_local, v_prod.id, replace(coalesce(v_prod.nombre, 'Producto'), '_', ' '), 'merma', -v_unidades,
            v_prod.stock, v_despues, v_costo, 'Vencido',
            left('Lote que vencía el ' || coalesce(p_lote ->> 'vencimiento', '?'), 200))
    returning id into v_mov;
  end if;

  -- Quita el lote. jsonb_populate_record lo vuelve al tipo que tenga la columna.
  v_lotes := v_lotes - v_pos;
  update public.productos
     set lotes = case when jsonb_array_length(v_lotes) = 0 then null
                      else (jsonb_populate_record(null::public.productos, jsonb_build_object('lotes', v_lotes))).lotes
                 end
   where id = v_prod.id;

  return jsonb_build_object('unidades', v_unidades, 'stock', v_despues, 'movimiento', v_mov,
                            'lotes_restantes', jsonb_array_length(v_lotes));
end $$;

revoke all on function public.depurar_lote from public, anon;
grant execute on function public.depurar_lote to authenticated;

commit;

-- Que la API vea la función nueva de inmediato.
notify pgrst, 'reload schema';

-- Comprobación: "authenticated_puede" en true y "anon_puede" en false.
select p.proname as funcion,
       pg_get_function_identity_arguments(p.oid) as parametros,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_puede,
       has_function_privilege('anon', p.oid, 'execute') as anon_puede
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname = 'depurar_lote';
