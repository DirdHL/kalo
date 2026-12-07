-- =====================================================================
-- Kalo · 09 · Código de Yape, registro de compras y mermas
--
-- Pedido de la jefa (2026-12-07):
--   1. Código de Yape / Plin: cada venta cobrada por Yape o Plin guarda el
--      código de la operación, para compararlo después con el celular.
--   2. Registro de compras: cada vez que se suma mercadería al stock
--      ("Sumar" o "¿Llegó mercadería?") queda anotado el producto, cuántas
--      unidades, el stock antes y después, quién y cuándo. Si alguien cambia
--      el "Stock total" a mano o crea un producto con stock, también queda.
--   3. Mermas: el admin descuenta del stock lo que no se vende (vencidos,
--      dañados, el agua de las cafeteras). No es una venta: no entra a la caja.
--
-- Qué crea o cambia:
--   · Columna ventas.codigo_yape.
--   · Tabla movimientos_stock: solo el admin la ve y nadie la escribe directo.
--   · Funciones registrar_compra, registrar_merma y anular_movimiento (solo admin).
--   · Un trigger que anota los cambios de stock hechos a mano.
--   · Vuelve a crear registrar_venta (acepta el código de Yape), reembolsar_venta
--     (solo admin, como la 08) y ventas_del_dia (como la 06, con el código).
--
-- Lo que NO cambia: vender, reembolsar (solo admin) y lo que ve cada vendedora.
--
-- Se ejecuta una vez en Supabase → SQL Editor → New query → Run.
-- Volver a ejecutarlo no rompe nada. Necesita la fase A (01).
-- Si algún día vuelves a ejecutar 01, 06 u 08, ejecuta este de nuevo después.
-- =====================================================================

begin;

do $$
begin
  if to_regprocedure('public.kalo_es_admin()') is null
     or to_regprocedure('public.kalo_puede_operar(text)') is null then
    raise exception 'Primero ejecuta 01_fase_a_seguridad.sql (faltan sus funciones).';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Código de Yape / Plin en cada venta
-- ---------------------------------------------------------------------
alter table public.ventas add column if not exists codigo_yape text;

-- ---------------------------------------------------------------------
-- 2. Registro de movimientos de stock (compras, mermas y cambios a mano)
--    producto_id y las cantidades usan el mismo tipo que productos.
-- ---------------------------------------------------------------------
do $$
declare
  t_producto text;
  t_stock    text;
begin
  select format_type(a.atttypid, a.atttypmod) into t_producto
    from pg_attribute a where a.attrelid = 'public.productos'::regclass and a.attname = 'id';
  select format_type(a.atttypid, a.atttypmod) into t_stock
    from pg_attribute a where a.attrelid = 'public.productos'::regclass and a.attname = 'stock';

  execute format($sql$
    create table if not exists public.movimientos_stock (
      id                bigint generated always as identity primary key,
      fecha             timestamptz not null default now(),
      local             text not null,
      producto_id       %1$s references public.productos(id) on delete set null,
      producto_nombre   text not null,
      tipo              text not null check (tipo in ('compra', 'merma', 'ajuste')),
      cantidad          %2$s not null check (cantidad <> 0),
      stock_antes       %2$s,
      stock_despues     %2$s,
      costo_unitario    numeric(12,4) not null default 0 check (costo_unitario >= 0),
      motivo            text,
      nota              text,
      creado_por        uuid default auth.uid(),
      creado_por_email  text default (auth.jwt() ->> 'email'),
      anulado_en        timestamptz,
      anulado_por       uuid,
      anulado_por_email text,
      motivo_anulacion  text
    )$sql$, t_producto, t_stock);
end $$;

comment on table public.movimientos_stock is
  'Kalo: compras (+), mermas (−) y cambios a mano del stock. Ventas y reembolsos están en ventas/venta_items.';

create index if not exists movimientos_stock_local_fecha_idx on public.movimientos_stock (local, fecha);
create index if not exists movimientos_stock_producto_idx on public.movimientos_stock (producto_id);

-- Solo el admin lo ve. Nadie escribe directo: solo las funciones de abajo.
alter table public.movimientos_stock enable row level security;
revoke all on public.movimientos_stock from anon, authenticated;
grant select on public.movimientos_stock to authenticated;
drop policy if exists kalo_movimientos_ver on public.movimientos_stock;
create policy kalo_movimientos_ver on public.movimientos_stock for select to authenticated
  using ((select public.kalo_es_admin()));

-- ---------------------------------------------------------------------
-- 3. Cambios de stock hechos a mano (formulario de producto)
--    Las funciones de Kalo (venta, reembolso, compra, merma) prenden la
--    marca kalo.stock_por_funcion y anotan lo suyo; esto anota el resto.
-- ---------------------------------------------------------------------
create or replace function public.kalo_anotar_cambio_de_stock()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('kalo.stock_por_funcion', true), '') = 'si' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    -- Producto nuevo con stock: es la mercadería con la que llega.
    if coalesce(new.stock, 0) = 0 then
      return null;
    end if;
    insert into public.movimientos_stock (local, producto_id, producto_nombre, tipo, cantidad,
                                          stock_antes, stock_despues, costo_unitario, nota)
    values (new.local, new.id, replace(coalesce(new.nombre, 'Producto'), '_', ' '), 'compra', new.stock,
            0, new.stock, greatest(coalesce(new.precio_compra, 0)::numeric, 0), 'Producto nuevo');
  elsif coalesce(new.stock, 0) <> coalesce(old.stock, 0) then
    insert into public.movimientos_stock (local, producto_id, producto_nombre, tipo, cantidad,
                                          stock_antes, stock_despues, costo_unitario, nota)
    values (new.local, new.id, replace(coalesce(new.nombre, 'Producto'), '_', ' '), 'ajuste',
            coalesce(new.stock, 0) - coalesce(old.stock, 0), old.stock, new.stock,
            greatest(coalesce(new.precio_compra, 0)::numeric, 0), 'Cambio a mano del stock total');
  end if;
  return null;
end $$;

drop trigger if exists kalo_movimientos_stock on public.productos;
create trigger kalo_movimientos_stock
  after insert or update of stock on public.productos
  for each row execute function public.kalo_anotar_cambio_de_stock();

-- ---------------------------------------------------------------------
-- 4. Ventas: registrar_venta acepta el código de Yape / Plin
--    (cambia de parámetros: se borra la versión anterior y se crea otra)
-- ---------------------------------------------------------------------
do $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = 'registrar_venta'
  loop
    execute 'drop function ' || f;
  end loop;
end $$;

-- Registra una venta completa: valida permisos, toma precios y costos de la
-- base, descuenta stock (también el de los componentes de combos) y guarda
-- la venta con su detalle. Si algo falla, no se guarda nada.
-- p_items: [{"id": <producto>, "cantidad": <entero>}, ...]
-- p_codigo_yape: código de la operación de Yape / Plin (solo si entró algo por Yape).
create function public.registrar_venta(
  p_local          text,
  p_items          jsonb,
  p_descuento      numeric default 0,
  p_metodo         text    default 'Efectivo',
  p_efectivo       numeric default null,
  p_yape           numeric default null,
  p_total_esperado numeric default null,
  p_codigo_yape    text    default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid         uuid := auth.uid();
  v_item        jsonb;
  v_id          public.productos.id%type;
  v_prod        record;
  v_comp        record;
  v_componentes jsonb;
  v_costo_unit  numeric;
  v_precio      numeric;
  v_stock       jsonb := '{}'::jsonb;
  v_items       jsonb := '[]'::jsonb;
  v_subtotal    numeric := 0;
  v_costo       numeric := 0;
  v_descuento   numeric;
  v_total       numeric;
  v_efectivo    numeric;
  v_yape        numeric;
  v_codigo      text := nullif(regexp_replace(coalesce(p_codigo_yape, ''), '\s', '', 'g'), '');
  v_venta_id    public.ventas.id%type;
  v_fecha       timestamptz;
  r             record;
begin
  if v_uid is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if p_local is null or not public.kalo_puede_operar(p_local) then
    raise exception 'No tienes permiso para vender en %.', coalesce(p_local, 'ese local') using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El ticket está vacío.';
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception 'El ticket tiene demasiados productos.';
  end if;
  if p_metodo is null or p_metodo not in ('Efectivo', 'Yape', 'Ambos') then
    raise exception 'Selecciona un método de pago válido.';
  end if;
  if v_codigo is not null and v_codigo !~ '^[0-9A-Za-z-]{3,30}$' then
    raise exception 'El código de Yape / Plin no es válido: usa solo números (de 3 a 30).';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object' or coalesce(v_item ->> 'id', '') = ''
       or coalesce(v_item ->> 'cantidad', '') !~ '^[1-9][0-9]{0,3}$' then
      raise exception 'El ticket tiene un producto o una cantidad inválida.';
    end if;
  end loop;

  -- El stock que cambia aquí ya queda en la venta: no es un movimiento aparte.
  perform set_config('kalo.stock_por_funcion', 'si', true);

  -- Líneas del ticket (agrupadas, en el orden en que se agregaron)
  for r in
    select e ->> 'id' as id_txt, sum((e ->> 'cantidad')::integer)::integer as cantidad
      from jsonb_array_elements(p_items) with ordinality as t(e, orden)
     group by e ->> 'id'
     order by min(orden)
  loop
    begin
      v_id := r.id_txt;
    exception when others then
      raise exception 'El ticket tiene un producto inválido.';
    end;

    select p.id, p.nombre, p.precio_venta, p.precio_compra, p.stock, p.activo
      into v_prod
      from public.productos p
     where p.id = v_id and p.local = p_local;
    if not found or not v_prod.activo then
      raise exception 'Un producto del ticket ya no está disponible. Actualiza la pantalla.';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('producto_id', ci.producto_id::text, 'cantidad', ci.cantidad)
                              order by ci.producto_id::text), '[]'::jsonb),
           coalesce(sum(coalesce(c.precio_compra, 0)::numeric * ci.cantidad), 0)
      into v_componentes, v_costo_unit
      from public.combo_items ci
      join public.productos c on c.id = ci.producto_id
     where ci.combo_id = v_prod.id;

    if jsonb_array_length(v_componentes) > 0 then
      -- Combo: se descuenta el stock de cada componente.
      for v_comp in select ci.producto_id::text as id, ci.cantidad
                      from public.combo_items ci where ci.combo_id = v_prod.id loop
        v_stock := jsonb_set(v_stock, array[v_comp.id],
                             to_jsonb(coalesce((v_stock ->> v_comp.id)::integer, 0) + v_comp.cantidad * r.cantidad));
      end loop;
    else
      v_componentes := null;
      v_costo_unit := coalesce(v_prod.precio_compra, 0)::numeric;
      if v_prod.stock is not null then
        v_stock := jsonb_set(v_stock, array[v_prod.id::text],
                             to_jsonb(coalesce((v_stock ->> v_prod.id::text)::integer, 0) + r.cantidad));
      end if;
    end if;

    v_precio := round(coalesce(v_prod.precio_venta, 0)::numeric, 2);
    v_subtotal := v_subtotal + v_precio * r.cantidad;
    v_costo := v_costo + v_costo_unit * r.cantidad;
    v_items := v_items || jsonb_build_object(
      'producto_id', to_jsonb(v_prod.id),
      'nombre', replace(v_prod.nombre, '_', ' '),
      'cantidad', r.cantidad,
      'precio_unitario', v_precio,
      'costo_unitario', round(v_costo_unit, 4),
      'componentes', v_componentes);
  end loop;

  -- Descuento, total y forma de pago
  v_subtotal := round(v_subtotal, 2);
  v_descuento := round(coalesce(p_descuento, 0), 2);
  if v_descuento < 0 or v_descuento > v_subtotal then
    raise exception 'El descuento debe estar entre S/ 0.00 y el subtotal (S/ %).', to_char(v_subtotal, 'FM9999999990.00');
  end if;
  v_total := v_subtotal - v_descuento;

  if p_total_esperado is not null and round(p_total_esperado, 2) <> v_total then
    raise exception 'Los precios cambiaron: el total correcto es S/ %. Revisa el ticket antes de cobrar.',
      to_char(v_total, 'FM9999999990.00') using errcode = 'KL001';
  end if;

  if p_metodo = 'Efectivo' then
    v_efectivo := v_total;
    v_yape := 0;
  elsif p_metodo = 'Yape' then
    v_efectivo := 0;
    v_yape := v_total;
  else
    v_efectivo := round(coalesce(p_efectivo, -1), 2);
    v_yape := round(coalesce(p_yape, -1), 2);
    if v_efectivo < 0 or v_yape < 0 then
      raise exception 'Los montos de efectivo y Yape deben ser mayores o iguales a cero.';
    end if;
    if v_efectivo + v_yape <> v_total then
      raise exception 'Efectivo + Yape (S/ %) no coincide con el total (S/ %).',
        to_char(v_efectivo + v_yape, 'FM9999999990.00'), to_char(v_total, 'FM9999999990.00');
    end if;
  end if;
  -- Si no entró nada por Yape / Plin, no hay código que guardar.
  if v_yape = 0 then
    v_codigo := null;
  end if;

  -- Descontar stock bloqueando las filas siempre en el mismo orden
  for r in select key as id_txt, value::integer as cantidad from jsonb_each_text(v_stock) order by key loop
    v_id := r.id_txt;
    select p.id, p.nombre, p.stock, p.activo into v_prod
      from public.productos p
     where p.id = v_id and p.local = p_local
       for update;
    if not found or not v_prod.activo then
      raise exception 'Un producto de un combo ya no está disponible. Revisa el combo en Inventario.';
    end if;
    if v_prod.stock is not null then
      if v_prod.stock < r.cantidad then
        raise exception 'Stock insuficiente para %. Disponible: %.', replace(v_prod.nombre, '_', ' '), v_prod.stock;
      end if;
      update public.productos set stock = stock - r.cantidad where id = v_prod.id;
    end if;
  end loop;

  insert into public.ventas (subtotal, descuento, total, metodo_pago, efectivo, yape, costo_total,
                             detalles, local, creado_por, creado_por_email, codigo_yape)
  values (v_subtotal, v_descuento, v_total, p_metodo, v_efectivo, v_yape, round(v_costo, 2),
          (select coalesce(jsonb_agg(jsonb_build_object(
                    'id', i -> 'producto_id', 'nombre', i ->> 'nombre',
                    'qty', (i ->> 'cantidad')::integer, 'precio_venta', (i ->> 'precio_unitario')::numeric)), '[]'::jsonb)
             from jsonb_array_elements(v_items) i),
          p_local, v_uid, auth.jwt() ->> 'email', v_codigo)
  returning id, fecha into v_venta_id, v_fecha;

  insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unitario, costo_unitario, componentes)
  select x.venta_id, x.producto_id, x.nombre, x.cantidad, x.precio_unitario, x.costo_unitario, x.componentes
    from jsonb_populate_recordset(null::public.venta_items,
           (select jsonb_agg(i || jsonb_build_object('venta_id', to_jsonb(v_venta_id)))
              from jsonb_array_elements(v_items) i)) x;

  return jsonb_build_object(
    'id', v_venta_id, 'fecha', v_fecha, 'local', p_local,
    'subtotal', v_subtotal, 'descuento', v_descuento, 'total', v_total,
    'metodo_pago', p_metodo, 'efectivo', v_efectivo, 'yape', v_yape, 'codigo_yape', v_codigo,
    'items', (select jsonb_agg(jsonb_build_object('nombre', i ->> 'nombre',
                                                  'cantidad', (i ->> 'cantidad')::integer,
                                                  'precio_unitario', (i ->> 'precio_unitario')::numeric))
                from jsonb_array_elements(v_items) i));
end $$;

-- Reembolsa una venta y devuelve el stock. Solo el admin (igual que la 08).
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

  -- El stock que vuelve ya queda en la venta reembolsada: no es un movimiento aparte.
  perform set_config('kalo.stock_por_funcion', 'si', true);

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

-- Ventas de un día anterior para la vendedora (igual que la 06, con el código de Yape).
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
             v.reembolsado_en, v.motivo_reembolso, v.codigo_yape
        from public.ventas v
       where v.local = p_local
         and v.fecha >= v_desde
         and v.fecha < v_hasta
    ) r;

  return v_resultado;
end $$;

-- ---------------------------------------------------------------------
-- 5. Compras, mermas y anulaciones (solo el admin)
-- ---------------------------------------------------------------------

-- Suma al stock la mercadería que llegó y la anota. Devuelve el stock antes y después.
create or replace function public.registrar_compra(p_local text, p_producto public.productos.id%type,
                                                   p_cantidad integer, p_nota text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_prod    record;
  v_antes   public.productos.stock%type;
  v_despues public.productos.stock%type;
  v_nota    text := nullif(left(btrim(coalesce(p_nota, '')), 200), '');
  v_mov_id  bigint;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if not public.kalo_es_admin() then
    raise exception 'Solo el administrador registra compras.' using errcode = '42501';
  end if;
  if p_cantidad is null or p_cantidad < 1 or p_cantidad > 100000 then
    raise exception 'Lo que llegó debe ser un número entero entre 1 y 100000.';
  end if;

  select p.id, p.nombre, p.stock, p.precio_compra, p.activo into v_prod
    from public.productos p
   where p.id = p_producto and p.local = p_local
     for update;
  if not found or not v_prod.activo then
    raise exception 'No se encontró el producto en este local. Actualiza la pantalla.';
  end if;
  if exists (select 1 from public.combo_items ci where ci.combo_id = v_prod.id) then
    raise exception 'Un combo no tiene stock propio: suma la mercadería a sus productos.';
  end if;

  perform set_config('kalo.stock_por_funcion', 'si', true);
  v_antes := coalesce(v_prod.stock, 0);
  v_despues := v_antes + p_cantidad;
  update public.productos set stock = v_despues where id = v_prod.id;

  insert into public.movimientos_stock (local, producto_id, producto_nombre, tipo, cantidad,
                                        stock_antes, stock_despues, costo_unitario, nota)
  values (p_local, v_prod.id, replace(coalesce(v_prod.nombre, 'Producto'), '_', ' '), 'compra', p_cantidad,
          v_antes, v_despues, greatest(coalesce(v_prod.precio_compra, 0)::numeric, 0), v_nota)
  returning id into v_mov_id;

  return jsonb_build_object('id', v_mov_id, 'antes', v_antes, 'despues', v_despues);
end $$;

-- Descuenta del stock productos que no se venden (merma) y los anota.
-- p_items: [{"id": <producto>, "cantidad": <entero>}, ...]
-- p_motivo: Vencido, Dañado o roto, Agua para la cafetera u Otro (con nota).
create or replace function public.registrar_merma(p_local text, p_items jsonb, p_motivo text, p_nota text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_motivo   text := left(btrim(coalesce(p_motivo, '')), 60);
  v_nota     text := nullif(left(btrim(coalesce(p_nota, '')), 200), '');
  v_item     jsonb;
  v_id       public.productos.id%type;
  v_prod     record;
  v_costo    numeric;
  v_despues  public.productos.stock%type;
  v_lineas   integer := 0;
  v_unidades integer := 0;
  v_valor    numeric := 0;
  r          record;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if not public.kalo_es_admin() then
    raise exception 'Solo el administrador registra mermas.' using errcode = '42501';
  end if;
  if p_local is null then
    raise exception 'Falta el local.';
  end if;
  if length(v_motivo) < 3 then
    raise exception 'Elige el motivo de la merma.';
  end if;
  if v_motivo = 'Otro' and v_nota is null then
    raise exception 'Escribe qué pasó (motivo "Otro").';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega los productos que se van a descontar.';
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception 'Son demasiados productos para una sola merma.';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object' or coalesce(v_item ->> 'id', '') = ''
       or coalesce(v_item ->> 'cantidad', '') !~ '^[1-9][0-9]{0,3}$' then
      raise exception 'La merma tiene un producto o una cantidad inválida.';
    end if;
  end loop;

  perform set_config('kalo.stock_por_funcion', 'si', true);

  -- Mismo orden de bloqueo que registrar_venta (por el id en texto).
  for r in
    select e ->> 'id' as id_txt, sum((e ->> 'cantidad')::integer)::integer as cantidad
      from jsonb_array_elements(p_items) e
     group by e ->> 'id'
     order by e ->> 'id'
  loop
    begin
      v_id := r.id_txt;
    exception when others then
      raise exception 'La merma tiene un producto inválido.';
    end;
    select p.id, p.nombre, p.stock, p.precio_compra, p.activo into v_prod
      from public.productos p
     where p.id = v_id and p.local = p_local
       for update;
    if not found or not v_prod.activo then
      raise exception 'Un producto ya no está disponible. Actualiza la pantalla.';
    end if;
    if exists (select 1 from public.combo_items ci where ci.combo_id = v_prod.id) then
      raise exception 'Los combos no se registran como merma: agrega sus productos sueltos.';
    end if;
    v_despues := null;
    if v_prod.stock is not null then
      if v_prod.stock < r.cantidad then
        raise exception 'No hay tanto stock de %: quedan %.', replace(v_prod.nombre, '_', ' '), v_prod.stock;
      end if;
      v_despues := v_prod.stock - r.cantidad;
      update public.productos set stock = v_despues where id = v_prod.id;
    end if;
    v_costo := greatest(coalesce(v_prod.precio_compra, 0)::numeric, 0);
    insert into public.movimientos_stock (local, producto_id, producto_nombre, tipo, cantidad,
                                          stock_antes, stock_despues, costo_unitario, motivo, nota)
    values (p_local, v_prod.id, replace(coalesce(v_prod.nombre, 'Producto'), '_', ' '), 'merma', -r.cantidad,
            v_prod.stock, v_despues, v_costo, v_motivo, v_nota);
    v_lineas := v_lineas + 1;
    v_unidades := v_unidades + r.cantidad;
    v_valor := v_valor + v_costo * r.cantidad;
  end loop;

  return jsonb_build_object('productos', v_lineas, 'unidades', v_unidades, 'valor', round(v_valor, 2));
end $$;

-- Anula una compra o una merma mal registrada: el stock vuelve a como estaba.
-- El registro no se borra; queda tachado con quién, cuándo y por qué.
create or replace function public.anular_movimiento(p_id bigint, p_motivo text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_mov    record;
  v_prod   record;
  v_motivo text := left(btrim(coalesce(p_motivo, '')), 300);
  v_nuevo  public.productos.stock%type;
begin
  if auth.uid() is null then
    raise exception 'Tu sesión expiró. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  if not public.kalo_es_admin() then
    raise exception 'Solo el administrador anula compras o mermas.' using errcode = '42501';
  end if;
  if length(v_motivo) < 3 then
    raise exception 'Escribe el motivo de la anulación.';
  end if;

  select m.* into v_mov from public.movimientos_stock m where m.id = p_id for update;
  if not found then
    raise exception 'Ese registro no existe.';
  end if;
  if v_mov.anulado_en is not null then
    raise exception 'Este registro ya fue anulado.';
  end if;
  if v_mov.tipo not in ('compra', 'merma') then
    raise exception 'Solo se anulan compras y mermas. Un cambio a mano se corrige cambiando el stock otra vez.';
  end if;

  perform set_config('kalo.stock_por_funcion', 'si', true);
  if v_mov.producto_id is not null and v_mov.stock_antes is not null then
    select p.id, p.nombre, p.stock into v_prod
      from public.productos p where p.id = v_mov.producto_id
       for update;
    if found and v_prod.stock is not null then
      v_nuevo := v_prod.stock - v_mov.cantidad;
      if v_nuevo < 0 then
        raise exception 'No se puede anular: el stock de % quedaría en %. Ya se vendió parte; corrige el "Stock total" a mano.',
          replace(v_prod.nombre, '_', ' '), v_nuevo;
      end if;
      update public.productos set stock = v_nuevo where id = v_prod.id;
    end if;
  end if;

  update public.movimientos_stock
     set anulado_en = now(),
         anulado_por = auth.uid(),
         anulado_por_email = auth.jwt() ->> 'email',
         motivo_anulacion = v_motivo
   where id = v_mov.id;

  return jsonb_build_object('id', v_mov.id, 'stock', v_nuevo);
end $$;

revoke all on function public.kalo_anotar_cambio_de_stock from public, anon, authenticated;
revoke all on function public.registrar_venta, public.reembolsar_venta, public.ventas_del_dia,
                       public.registrar_compra, public.registrar_merma, public.anular_movimiento from public, anon;
grant execute on function public.registrar_venta, public.reembolsar_venta, public.ventas_del_dia,
                          public.registrar_compra, public.registrar_merma, public.anular_movimiento to authenticated;

commit;

-- Que la API vea la tabla y las funciones nuevas de inmediato.
notify pgrst, 'reload schema';

-- Comprobación: cada función con "authenticated" en true y "anon" en false,
-- y la tabla de movimientos visible solo para el admin.
select p.proname as funcion,
       pg_get_function_identity_arguments(p.oid) as parametros,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_puede,
       has_function_privilege('anon', p.oid, 'execute') as anon_puede
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('registrar_venta', 'reembolsar_venta', 'ventas_del_dia',
                     'registrar_compra', 'registrar_merma', 'anular_movimiento')
union all
select 'tabla movimientos_stock', policyname, true, false
  from pg_policies
 where schemaname = 'public' and tablename = 'movimientos_stock'
 order by 1;
