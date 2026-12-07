const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule, utils, rendered, fakeDocument, elements, fakeSupabase, plain } = require('./helpers.cjs');

const XSS = '<img src=x onerror=alert(1)>';
const CAJERO = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false, email: 'lasbrisas_kalo@gmail.com' };
const ADMIN = { rol: 'admin', local: null, esAdmin: true, email: 'zzenisx1234@gmail.com' };

const inicioDelDia = (date = new Date()) => { const d = new Date(date); d.setHours(0, 0, 0, 0); return d; };
// Hace unos minutos, pero siempre dentro de hoy (las pruebas no fallan si corren a medianoche).
const hoyHace = minutos => new Date(Math.max(Date.now() - minutos * 60000, inicioDelDia().getTime() + 1000)).toISOString();
const minutosAtras = minutos => new Date(Date.now() - minutos * 60000).toISOString();
const haceDias = dias => { const d = new Date(); d.setDate(d.getDate() - dias); d.setHours(12, 0, 0, 0); return d.toISOString(); };

const venta = (id, overrides = {}) => ({
    id, local: 'LAS BRISAS', fecha: hoyHace(2), total: 10, descuento: 0, subtotal: 10, costo_total: 4,
    efectivo: 10, yape: 0, metodo_pago: 'Efectivo', estado: null, detalles: [{ id: 1, qty: 1, nombre: 'Agua' }],
    creado_por_email: 'lasbrisas_kalo@gmail.com', ...overrides
});

function setupHistory({ ventas = [], perfil = CAJERO, rpc = {}, prompt = 'Cobro duplicado', confirm = true } = {}) {
    const ids = elements(['ventasList', 'cierreFecha', 'cierreFechaWrap', 'cierreResumen', 'historySubtitle', 'historyDayLabel',
        'prevDayBtn', 'nextDayBtn', 'todayBtn', 'refreshHistoryBtn']);
    const supabase = fakeSupabase({ tables: { ventas }, rpc });
    const state = { perfil, currentLocal: 'LAS BRISAS' };
    const alerts = [];
    const toasts = [];
    let stockChanges = 0;
    const { exports } = loadModule('history.js', {
        document: fakeDocument(ids), state, supabase,
        customAlert: async message => { alerts.push(message); },
        customConfirm: async () => confirm,
        customPrompt: async () => prompt,
        showToast: message => toasts.push(message),
        ...utils()
    });
    const history = exports.setupHistory({ onStockChanged: async () => { stockChanges++; } });
    return { ids, supabase, history, alerts, toasts, get stockChanges() { return stockChanges; } };
}

const refundButtons = t => t.ids.ventasList.children.filter(row => row.innerHTML.includes('btn-refund'));
const clickRefund = (t, id) => t.ids.ventasList.dispatch('click', {
    target: { closest: () => ({ getAttribute: () => String(id) }) }
});
const ventasQueries = t => t.supabase.calls.filter(call => call.table === 'ventas');
const historyQuery = t => ventasQueries(t).at(-1);
const cierreQueries = ventasQueries;
const diaDe = iso => utils().toDateInputValue(new Date(iso));
const filtro = (call, op) => call.filters.find(([o, key]) => o === op && key === 'fecha')?.[2];

test('la vendedora entra en hoy y ve todas las ventas del día', async () => {
    const t = setupHistory({ ventas: [venta(1), venta(2, { fecha: haceDias(1) }), venta(3, { fecha: haceDias(5) })] });
    await t.history.loadHistory();
    const q = historyQuery(t);
    assert.equal(filtro(q, 'gte'), inicioDelDia().toISOString(), 'pide solo ventas desde hoy');
    assert.equal(q.limit, null, 'sin tope de 100: todas las de hoy');
    assert.equal(t.ids.ventasList.children.length, 1);
    assert.equal(t.ids.cierreFechaWrap.classList.contains('hidden'), false, 'puede moverse de día');
    assert.equal(t.ids.historySubtitle.textContent, 'Cierre de caja y todas las ventas del día elegido');
    assert.match(t.ids.historyDayLabel.textContent, /^Hoy, /);
    assert.equal(t.supabase.rpcCalls.length, 0, 'hoy no usa la función de cierres');

    const vacio = setupHistory({ ventas: [venta(9, { fecha: haceDias(2) })] });
    await vacio.history.loadHistory();
    assert.match(rendered(vacio.ids.ventasList), /Todavía no hay ventas hoy/);
});

// Imita ventas_del_dia de Supabase: ventas de un local y un día, la más reciente primero.
const ventasDelDia = ({ p_local, p_dia }, db) => db.ventas
    .filter(v => v.local === p_local && diaDe(v.fecha) === p_dia)
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1));

test('la vendedora va al día anterior y ve todas las ventas de ese día con su cierre', async () => {
    const ayer = haceDias(1);
    const ventas = [
        venta(1),
        venta(2, { fecha: ayer, total: 10, efectivo: 10, yape: 0 }),
        venta(3, { fecha: ayer, total: 6, efectivo: 2, yape: 4, metodo_pago: 'Ambos' }),
        venta(4, { fecha: ayer, total: 8, efectivo: 8, estado: 'reembolsada' }),
        venta(5, { fecha: ayer, local: 'LOS PINOS' }),
        venta(6, { fecha: haceDias(2) })
    ];
    const t = setupHistory({ ventas, rpc: { ventas_del_dia: ventasDelDia } });
    await t.history.loadHistory();
    const consultasHoy = ventasQueries(t).length;

    await t.ids.prevDayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(plain(t.supabase.rpcCalls), [{ name: 'ventas_del_dia', params: { p_local: 'LAS BRISAS', p_dia: diaDe(ayer) } }]);
    assert.equal(ventasQueries(t).length, consultasHoy, 'los días anteriores no se leen directo de la tabla');
    assert.equal(t.ids.ventasList.children.length, 3, 'las 3 ventas de ayer de su local');
    assert.match(rendered(t.ids.ventasList), /Agua/);
    assert.equal(refundButtons(t).length, 0, 'la vendedora no reembolsa ventas de otro día');
    const html = t.ids.cierreResumen.innerHTML;
    assert.match(html, /Ventas<\/span>\s*<strong class="cash-card-value">2<\/strong>\s*<span class="cash-card-detail">S\/ 16\.00 cobrados/);
    assert.match(html, /Efectivo en caja<\/span>\s*<strong class="cash-card-value">S\/ 12\.00/);
    assert.match(html, /Yape \/ Plin<\/span>\s*<strong class="cash-card-value">S\/ 4\.00/);
    assert.match(html, /Reembolsos<\/span>\s*<strong class="cash-card-value">1<\/strong>/);
    assert.doesNotMatch(t.ids.historyDayLabel.textContent, /^Hoy/);
    assert.equal(t.ids.nextDayBtn.disabled, false);

    await t.ids.prevDayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(t.ids.ventasList.children.length, 1, 'anteayer: una venta');

    t.ids.cierreFecha.value = diaDe(haceDias(4));
    await t.ids.cierreFecha.dispatch('change');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(rendered(t.ids.ventasList), /No hubo ventas ese día/);

    await t.ids.todayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(rendered(t.ids.ventasList), /products-cell">1x Agua/, 'al volver a hoy ve las de hoy');
});

test('si ventas_del_dia falla por otro motivo, la vendedora ve el error', async () => {
    const t = setupHistory({ ventas: [venta(1)], rpc: { ventas_del_dia: () => { throw new Error('No tienes permiso para ver las ventas de este local.'); } } });
    t.ids.cierreFecha.value = diaDe(haceDias(1));
    await t.history.loadHistory();
    assert.match(rendered(t.ids.ventasList), /No se pudo cargar el historial: No tienes permiso/);
    assert.equal(t.supabase.rpcCalls.length, 1, 'no cae al cierre si el error no es que falte la función');
});

test('sin ventas_del_dia en la base, la vendedora sigue viendo el cierre de un día anterior', async () => {
    const cierre = { cantidad: 7, ventas: 85.5, efectivo: 60.5, yape: 25, descuentos: 2, cantidad_reembolsos: 1, reembolsos: 4 };
    const t = setupHistory({ ventas: [venta(1), venta(2, { fecha: haceDias(1) })], rpc: { cierre_de_caja: () => cierre } });
    await t.history.loadHistory();
    const consultasHoy = ventasQueries(t).length;

    await t.ids.prevDayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(plain(t.supabase.rpcCalls), [
        { name: 'ventas_del_dia', params: { p_local: 'LAS BRISAS', p_dia: diaDe(haceDias(1)) } },
        { name: 'cierre_de_caja', params: { p_local: 'LAS BRISAS', p_dia: diaDe(haceDias(1)) } }
    ]);
    assert.equal(ventasQueries(t).length, consultasHoy, 'no pide la lista de ventas de ese día');
    const html = t.ids.cierreResumen.innerHTML;
    assert.match(html, /Ventas<\/span>\s*<strong class="cash-card-value">7<\/strong>\s*<span class="cash-card-detail">S\/ 85\.50 cobrados/);
    assert.match(html, /Efectivo en caja<\/span>\s*<strong class="cash-card-value">S\/ 60\.50/);
    assert.match(html, /Yape \/ Plin<\/span>\s*<strong class="cash-card-value">S\/ 25\.00/);
    assert.match(html, /Reembolsos<\/span>\s*<strong class="cash-card-value">1<\/strong>/);
    assert.match(rendered(t.ids.ventasList), /falta una actualización de la base de datos/);
    assert.equal(refundButtons(t).length, 0);

    await t.ids.todayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(rendered(t.ids.ventasList), /products-cell">1x Agua/, 'al volver a hoy ve las ventas otra vez');
});

test('si la base todavía no tiene cierre_de_caja, la vendedora ve un aviso entendible', async () => {
    const t = setupHistory({ ventas: [venta(1)] });
    t.ids.cierreFecha.value = diaDe(haceDias(1));
    await t.history.loadHistory();
    assert.match(t.ids.cierreResumen.innerHTML, /todavía no tiene la actualización/);
});

test('muestra más de 100 ventas del día (antes se cortaba en 100)', async () => {
    const ventas = Array.from({ length: 130 }, (_, i) => venta(i + 1));
    const t = setupHistory({ ventas });
    await t.history.loadHistory();
    assert.equal(t.ids.ventasList.children.length, 130);
    assert.match(t.ids.cierreResumen.innerHTML, /Ventas<\/span>\s*<strong class="cash-card-value">130</);
    assert.equal(ventasQueries(t).length, 1, 'una sola consulta para tabla y cierre');
});

test('el admin empieza en hoy y puede ir a días anteriores y volver', async () => {
    const t = setupHistory({ perfil: ADMIN, ventas: [venta(1), venta(2, { fecha: haceDias(1) }), venta(3, { fecha: haceDias(3) })] });
    await t.history.loadHistory();
    assert.equal(filtro(historyQuery(t), 'gte'), inicioDelDia().toISOString(), 'por defecto hoy');
    assert.equal(t.ids.ventasList.children.length, 1);
    assert.equal(t.ids.cierreFechaWrap.classList.contains('hidden'), false);
    assert.equal(t.ids.nextDayBtn.disabled, true, 'no hay día siguiente a hoy');

    await t.ids.prevDayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(t.ids.cierreFecha.value, diaDe(haceDias(1)));
    assert.equal(filtro(historyQuery(t), 'gte'), inicioDelDia(new Date(haceDias(1))).toISOString());
    assert.equal(t.ids.ventasList.children.length, 1);
    assert.match(rendered(t.ids.ventasList), /data-id="2"/);
    assert.equal(t.ids.nextDayBtn.disabled, false);
    assert.doesNotMatch(t.ids.historyDayLabel.textContent, /^Hoy/);

    t.ids.cierreFecha.value = diaDe(haceDias(3));
    await t.ids.cierreFecha.dispatch('change');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(rendered(t.ids.ventasList), /data-id="3"/);

    t.ids.cierreFecha.value = diaDe(haceDias(2));
    await t.history.loadHistory();
    assert.match(rendered(t.ids.ventasList), /No hubo ventas ese día/);

    await t.ids.todayBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(t.ids.cierreFecha.value, utils().toDateInputValue());
    assert.match(rendered(t.ids.ventasList), /data-id="1"/);
});

test('una fecha futura vuelve a hoy', async () => {
    const t = setupHistory({ perfil: ADMIN, ventas: [venta(1)] });
    const manana = new Date(); manana.setDate(manana.getDate() + 1);
    t.ids.cierreFecha.value = utils().toDateInputValue(manana);
    await t.history.loadHistory();
    assert.equal(t.ids.cierreFecha.value, utils().toDateInputValue());
});

test('el historial escapa los datos y muestra reembolsar según el rol', async () => {
    const ventas = [
        venta(1, { metodo_pago: '<b>Yape</b>', detalles: [{ qty: 1, nombre: XSS }], creado_por_email: '<i>x</i>@kalo.pe' }),
        venta(2, { fecha: haceDias(2) }),
        venta(3, { estado: 'reembolsada', motivo_reembolso: '<script>alert(1)</script>', reembolsado_por_email: 'zzenisx1234@gmail.com', reembolsado_en: hoyHace(1) }),
        venta(4, { local: 'LOS PINOS' })
    ];
    const cajero = setupHistory({ ventas });
    await cajero.history.loadHistory();
    const html = rendered(cajero.ids.ventasList);
    for (const raw of ['<img src=x', '<b>Yape', '<script>', '<i>x']) assert.equal(html.includes(raw), false, raw);
    assert.match(html, /&lt;img src=x/);
    assert.match(html, /Reembolsada<\/span><span class="refund-by">por zzenisx1234 · /);
    assert.match(html, /title="Motivo: &lt;script&gt;/, 'el motivo queda escapado en el tooltip');
    assert.equal(cajero.ids.ventasList.children.length, 2, 'solo ventas de hoy y de su local');
    assert.deepEqual(refundButtons(cajero), [], 'la vendedora no ve el botón Reembolsar');

    const admin = setupHistory({ ventas, perfil: ADMIN });
    admin.ids.cierreFecha.value = diaDe(haceDias(2));
    await admin.history.loadHistory();
    assert.deepEqual(refundButtons(admin).map(row => row.innerHTML.match(/data-id="(\d+)"/)[1]), ['2'], 'el admin reembolsa ventas de días anteriores');
});

test('reembolsar pide motivo y usa reembolsar_venta', async () => {
    const t = setupHistory({ perfil: ADMIN, ventas: [venta(1)], rpc: { reembolsar_venta: () => ({ id: 1, estado: 'reembolsada' }) } });
    await t.history.loadHistory();
    await clickRefund(t, 1);
    assert.deepEqual(plain(t.supabase.rpcCalls), [{ name: 'reembolsar_venta', params: { p_venta_id: 1, p_motivo: 'Cobro duplicado' } }]);
    assert.equal(t.stockChanges, 1);
    assert.match(t.toasts[0], /reembolsada/);
});

test('cancelar o dejar el motivo muy corto no reembolsa', async () => {
    for (const prompt of [null, 'ab', '   ']) {
        const t = setupHistory({ perfil: ADMIN, ventas: [venta(1)], prompt, rpc: { reembolsar_venta: () => ({}) } });
        await t.history.loadHistory();
        await clickRefund(t, 1);
        assert.equal(t.supabase.rpcCalls.length, 0, `motivo ${JSON.stringify(prompt)}`);
    }
    const noConfirm = setupHistory({ perfil: ADMIN, ventas: [venta(1)], confirm: false, rpc: { reembolsar_venta: () => ({}) } });
    await noConfirm.history.loadHistory();
    await clickRefund(noConfirm, 1);
    assert.equal(noConfirm.supabase.rpcCalls.length, 0);
});

test('una vendedora no puede reembolsar ni una venta recién cobrada, y el error de la base se muestra', async () => {
    const t = setupHistory();
    await t.history.refundSale(venta(2, { fecha: minutosAtras(1) }));
    assert.equal(t.supabase.rpcCalls.length, 0);
    assert.match(t.alerts[0], /Solo administración/);

    const fails = setupHistory({ perfil: ADMIN, ventas: [venta(1)], rpc: { reembolsar_venta: () => { throw new Error('Solo administración puede anular o reembolsar ventas.'); } } });
    await fails.history.loadHistory();
    await clickRefund(fails, 1);
    assert.match(fails.alerts[0], /Solo administración/);
    assert.equal(fails.stockChanges, 0);
});

test('el cierre de caja suma efectivo y Yape del día sin reembolsos', async () => {
    const mediodia = new Date();
    mediodia.setHours(12, 0, 0, 0);
    const hoy = mediodia.toISOString();
    const ventas = [
        venta(1, { total: 10, efectivo: 10, yape: 0, fecha: hoy }),
        venta(2, { total: 6, efectivo: 2, yape: 4, metodo_pago: 'Ambos', descuento: 1, fecha: hoy }),
        venta(3, { total: 8, efectivo: 8, yape: 0, estado: 'reembolsada', fecha: hoy }),
        venta(4, { total: 99, efectivo: 99, fecha: haceDias(3) })
    ];
    const t = setupHistory({ ventas });
    await t.history.loadCierre();
    const html = t.ids.cierreResumen.innerHTML;
    assert.match(html, /Efectivo en caja<\/span>\s*<strong class="cash-card-value">S\/ 12\.00/);
    assert.match(html, /Yape \/ Plin<\/span>\s*<strong class="cash-card-value">S\/ 4\.00/);
    assert.match(html, /Reembolsos<\/span>\s*<strong class="cash-card-value">1<\/strong>\s*<span class="cash-card-detail">S\/ 8\.00/);
    assert.match(html, /is-total">\s*<span class="cash-card-title">Efectivo \+ Yape \/ Plin<\/span>\s*<strong class="cash-card-value">S\/ 16\.00/, 'la suma de efectivo y Yape/Plin');
    assert.equal(html.includes('Margen'), false, 'el cierre no muestra márgenes');
    const query = cierreQueries(t)[0];
    assert.deepEqual(plain(query.filters.map(f => f.slice(0, 2))), [['eq', 'local'], ['gte', 'fecha'], ['lt', 'fecha']]);
    assert.equal(t.ids.ventasList.children.length, 3, 'la tabla muestra las 3 ventas de hoy');
    assert.equal(query.columns.includes('costo_total'), false, 'no pide costos');
});

test('cada venta muestra Yape/Plin, efectivo y total pagado en columnas aparte (y PNP en amarillo)', async () => {
    const t = setupHistory({ ventas: [
        venta(1, { total: 10, efectivo: 10, yape: 0, fecha: hoyHace(40) }),
        venta(2, { total: 6, efectivo: 2, yape: 4, metodo_pago: 'Ambos', descuento: 0, fecha: hoyHace(30) }),
        venta(3, { total: 5, efectivo: null, yape: null, metodo_pago: 'Yape', fecha: hoyHace(20) }),
        venta(4, { total: 0, subtotal: 12, efectivo: 0, yape: 0, descuento: 12, metodo_pago: 'Efectivo', fecha: hoyHace(10) })
    ] });
    await t.history.loadHistory();
    const celdas = row => [...row.innerHTML.matchAll(/<td class="([^"]*)"[^>]*>([\s\S]*?)<\/td>|<td>([\s\S]*?)<\/td>/g)]
        .map(m => ({ clase: m[1] || '', texto: (m[2] ?? m[3]).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() }));
    const filas = t.ids.ventasList.children.map(celdas);
    assert.equal(filas[0].length, 10, 'hora, método, productos, Yape/Plin, efectivo, total, descuento, atendió, estado, reembolso');
    const columnas = fila => fila.slice(1, 7).filter((_, i) => i !== 1).map(c => c.texto);
    // Más reciente primero
    assert.deepEqual(columnas(filas[0]), ['PNP', '—', '—', 'S/ 0.00', 'S/ 12.00']);
    assert.deepEqual(columnas(filas[1]), ['Yape / Plin', 'S/ 5.00', '—', 'S/ 5.00', '—'], 'venta antigua sin reparto guardado');
    assert.deepEqual(columnas(filas[2]), ['Efectivo + Yape / Plin', 'S/ 4.00', 'S/ 2.00', 'S/ 6.00', '—']);
    assert.deepEqual(columnas(filas[3]), ['Efectivo', '—', 'S/ 10.00', 'S/ 10.00', '—']);
    assert.match(filas[3][3].clase, /yape-cell/);
    assert.match(filas[3][4].clase, /cash-cell/);
    assert.match(filas[3][5].clase, /total-cell/);
    assert.match(t.ids.ventasList.children[0].innerHTML, /class="pnp-pill">PNP</);
});

test('el SQL de cierres anteriores solo da totales de un día y no abre la tabla ventas', () => {
    const sql = require('./helpers.cjs').read('supabase/05_cierres_anteriores.sql');
    assert.match(sql, /create or replace function public\.cierre_de_caja\(p_local text, p_dia date\)/);
    assert.match(sql, /security definer set search_path = ''/);
    assert.match(sql, /not public\.kalo_puede_operar\(p_local\)/);
    assert.match(sql, /revoke all on function public\.cierre_de_caja\(text, date\) from public, anon;/);
    assert.doesNotMatch(sql, /create policy|alter policy|grant select/i, 'no cambia los permisos de la tabla ventas');
});

test('el SQL de ventas de días anteriores da un día y un local a la vez, sin costos y sin abrir la tabla ventas', () => {
    const { read } = require('./helpers.cjs');
    const app = read('history.js').match(/COLUMNAS_HISTORIAL = '([^']+)'/)[1].split(',').map(c => c.trim());
    // 06 la creó; 09 la vuelve a crear con el código de Yape.
    for (const archivo of ['supabase/06_ventas_dias_anteriores.sql', 'supabase/09_yape_compras_mermas.sql']) {
        const sql = read(archivo);
        const funcion = sql.slice(sql.indexOf('create or replace function public.ventas_del_dia'));
        const cuerpo = funcion.slice(0, funcion.indexOf('end $$;'));
        assert.match(cuerpo, /create or replace function public\.ventas_del_dia\(p_local text, p_dia date\)/, archivo);
        assert.match(cuerpo, /security definer set search_path = ''/, archivo);
        assert.match(cuerpo, /not public\.kalo_puede_operar\(p_local\)/, archivo);
        assert.match(cuerpo, /v\.fecha >= v_desde\s+and v\.fecha < v_hasta/, archivo);
        assert.doesNotMatch(cuerpo, /costo_total|subtotal/, `${archivo}: no entrega costos`);
        assert.doesNotMatch(sql, /create policy[^;]*public\.ventas\b|alter policy|grant select on public\.ventas/i, `${archivo}: no cambia los permisos de la tabla ventas`);
        if (archivo.includes('09')) {
            // Las columnas que devuelve son las que la app pide para hoy
            const columnas = cuerpo.match(/select (v\.id[\s\S]*?)\s+from public\.ventas v/)[1].replace(/v\./g, '').split(',').map(c => c.trim());
            assert.deepEqual(columnas, app);
        }
    }
    assert.match(read('supabase/06_ventas_dias_anteriores.sql'), /revoke all on function public\.ventas_del_dia\(text, date\) from public, anon;/);
    assert.match(read('supabase/09_yape_compras_mermas.sql'), /revoke all on function public\.registrar_venta, public\.reembolsar_venta, public\.ventas_del_dia,/);
});

test('el código de Yape / Plin se ve debajo del monto de Yape (escapado), y no en ventas en efectivo', async () => {
    const t = setupHistory({ ventas: [
        venta(1, { total: 5, efectivo: 0, yape: 5, metodo_pago: 'Yape', codigo_yape: '418', fecha: hoyHace(30) }),
        venta(2, { total: 6, efectivo: 2, yape: 4, metodo_pago: 'Ambos', codigo_yape: '<b>9</b>', fecha: hoyHace(20) }),
        venta(3, { total: 10, efectivo: 10, yape: 0, codigo_yape: '777', fecha: hoyHace(10) }),
        venta(4, { total: 5, efectivo: 0, yape: 5, metodo_pago: 'Yape', fecha: hoyHace(5) })
    ] });
    await t.history.loadHistory();
    assert.match(historyQuery(t).columns, /codigo_yape/, 'se pide el código');
    const [sinCodigo, efectivo, ambos, yape] = t.ids.ventasList.children.map(row => row.innerHTML);
    assert.match(yape, /yape-cell"><strong>S\/ 5\.00<\/strong> <small class="yape-code">Cód\. 418<\/small>/);
    assert.match(ambos, /<small class="yape-code">Cód\. &lt;b&gt;9&lt;\/b&gt;<\/small>/);
    assert.doesNotMatch(efectivo, /yape-code/, 'en efectivo no hay código que mostrar');
    assert.doesNotMatch(sinCodigo, /yape-code/, 'venta antigua sin código');
});
