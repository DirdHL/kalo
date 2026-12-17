// "Compras y mermas" (solo admin): pantalla, anular, Excel y las reglas del SQL 09.
process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { loadModule, utils, constants, element, rendered, fakeDocument, elements, fakeSupabase, plain, read } = require('./helpers.cjs');

const { exports: reporte } = loadModule('reporte.js', { ...utils(), ...constants(), Date });
const IDS = ['movList', 'movResumen', 'movMonth', 'movMonthLabel', 'movPrevMonthBtn', 'movNextMonthBtn', 'movThisMonthBtn',
    'refreshMovBtn', 'exportMovBtn', 'movSearch', 'movTipoFilters'];
const ADMIN = { rol: 'admin', local: null, esAdmin: true, email: 'zzenisx1234@gmail.com' };
const CAJERO = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false };
const XSS = '<img src=x onerror=alert(1)>';
// "Hoy": lunes 7 de diciembre de 2026, 10:00 en Lima.
const AHORA = () => new Date(2026, 11, 7, 10, 0);

const mov = (id, fecha, overrides) => ({
    id, fecha, local: 'LAS BRISAS', producto_id: 1, producto_nombre: 'Agua_Cielo', costo_unitario: 1.2,
    motivo: null, nota: null, creado_por_email: 'zzenisx1234@gmail.com', anulado_en: null, anulado_por_email: null, motivo_anulacion: null, ...overrides
});
const MOVIMIENTOS = [
    mov(1, '2026-12-03T14:00:00Z', { tipo: 'compra', cantidad: 24, stock_antes: 2, stock_despues: 26, nota: 'Factura F001-23' }),
    mov(2, '2026-12-04T14:00:00Z', { tipo: 'merma', cantidad: -3, stock_antes: 26, stock_despues: 23, motivo: 'Vencido' }),
    mov(3, '2026-12-05T14:00:00Z', { tipo: 'merma', cantidad: -5, stock_antes: 23, stock_despues: 18, motivo: 'Agua para la cafetera', producto_id: 2, producto_nombre: 'Agua San Luis', costo_unitario: 0.9 }),
    mov(4, '2026-12-06T14:00:00Z', { tipo: 'ajuste', cantidad: -2, stock_antes: 18, stock_despues: 16, nota: 'Cambio a mano del stock total' }),
    mov(5, '2026-12-06T15:00:00Z', { tipo: 'compra', cantidad: 20, stock_antes: 0, stock_despues: 20, producto_id: 3, producto_nombre: 'Galleta', costo_unitario: 0.8,
        anulado_en: '2026-12-06T16:00:00Z', anulado_por_email: 'nuevohorizonte@gmail.com', motivo_anulacion: 'Eran 2' }),
    mov(6, '2026-11-20T14:00:00Z', { tipo: 'compra', cantidad: 10, stock_antes: 0, stock_despues: 10 }),
    mov(7, '2026-12-03T14:00:00Z', { tipo: 'compra', cantidad: 99, stock_antes: 0, stock_despues: 99, local: 'LOS PINOS' })
];

function setupMov({ movimientos = MOVIMIENTOS, perfil = ADMIN, rpc = {}, fail = {}, confirm = true, prompt = 'Se digitó mal' } = {}) {
    const ids = elements(IDS);
    const botones = ['todos', 'compra', 'merma', 'ajuste'].map(tipo => {
        const boton = element('button');
        boton.attributes['data-tipo'] = tipo;
        return boton;
    });
    ids.movTipoFilters.querySelectorAll = () => botones;
    const supabase = fakeSupabase({ tables: { movimientos_stock: movimientos }, rpc, fail });
    const state = { perfil, currentLocal: 'LAS BRISAS' };
    const alerts = [];
    const toasts = [];
    const confirms = [];
    const files = [];
    let stock = 0;
    const { exports } = loadModule('movimientos.js', {
        document: fakeDocument(ids), state, supabase,
        customAlert: async message => { alerts.push(message); },
        customConfirm: async message => { confirms.push(message); return confirm; },
        customPrompt: async () => prompt,
        showToast: (message, type) => toasts.push({ message, type }),
        localPorId: constants().localPorId,
        COLOR: reporte.COLOR, NOMBRES_MESES: reporte.NOMBRES_MESES, fechaExcel: reporte.fechaExcel,
        ...utils(), Date
    });
    const pantalla = exports.setupMovimientos({
        onStockChanged: async () => { stock++; },
        loadExcel: async () => ExcelJS,
        descargar: async (contenido, nombre) => { files.push({ contenido, nombre }); },
        ahora: AHORA
    });
    const filtrar = tipo => ids.movTipoFilters.dispatch('click', { target: { closest: () => botones.find(b => b.attributes['data-tipo'] === tipo) } });
    const anularFila = id => ids.movList.dispatch('click', { target: { closest: sel => (sel === '.btn-anular' ? { getAttribute: () => String(id) } : null) } });
    return { ids, supabase, pantalla, exports, alerts, toasts, confirms, files, botones, filtrar, anularFila, get stock() { return stock; } };
}

const filas = t => t.ids.movList.children.map(row => row.innerHTML);
const consultas = t => t.supabase.calls.filter(c => c.table === 'movimientos_stock');

test('el admin ve las compras y mermas del mes de su local, con el resumen arriba', async () => {
    const t = setupMov();
    await t.pantalla.cargar();
    const q = consultas(t)[0];
    assert.deepEqual(plain(q.filters), [['eq', 'local', 'LAS BRISAS'], ['gte', 'fecha', '2026-12-01T05:00:00.000Z'], ['lt', 'fecha', '2027-01-01T05:00:00.000Z']]);
    assert.deepEqual(plain(q.orders), [['fecha', false], ['id', false]], 'lo más reciente primero');
    assert.equal(t.ids.movMonthLabel.textContent, 'Diciembre 2026 (mes en curso)');
    assert.equal(t.ids.movNextMonthBtn.disabled, true, 'no hay meses futuros');

    const html = filas(t);
    assert.equal(html.length, 5, 'solo diciembre y solo Las Brisas');
    const compra = html.find(h => h.includes('Factura F001-23'));
    assert.match(compra, /mov-pill is-compra">Compra</);
    assert.match(compra, /Agua Cielo/);
    assert.match(compra, /is-plus">\+24</);
    assert.match(compra, /2 → <strong>26<\/strong>/);
    assert.match(compra, /S\/ 28\.80/);
    assert.match(compra, /zzenisx1234/);
    assert.match(compra, /class="secondary-btn btn-anular" data-id="1">Anular</);
    const merma = html.find(h => h.includes('Vencido'));
    assert.match(merma, /is-minus">-3</);
    assert.match(merma, /btn-anular/, 'una merma también se puede anular');
    const ajuste = html.find(h => h.includes('Cambio a mano del stock total'));
    assert.match(ajuste, /mov-pill is-ajuste">Cambio a mano</);
    assert.doesNotMatch(ajuste, /btn-anular/, 'un cambio a mano no se anula: se corrige cambiando el stock otra vez');
    const anulada = html.find(h => h.includes('Galleta'));
    assert.match(anulada, /status-pill is-refunded" title="Motivo: Eran 2">Anulado</);
    assert.match(anulada, /por nuevohorizonte/);
    assert.match(anulada, /is-struck/);
    assert.doesNotMatch(anulada, /btn-anular/);

    const resumen = t.ids.movResumen.innerHTML;
    assert.match(resumen, /Compras<\/span>\s*<strong class="cash-card-value">S\/ 28\.80<\/strong>\s*<span class="cash-card-detail">24 unidades en 1 ingreso/, 'lo anulado no suma');
    assert.match(resumen, /Mermas<\/span>\s*<strong class="cash-card-value">S\/ 3\.60/);
    assert.match(resumen, /Agua para la cafetera<\/span>\s*<strong class="cash-card-value">S\/ 4\.50<\/strong>\s*<span class="cash-card-detail">5 unidades/);
    assert.match(resumen, /Cambios a mano<\/span>\s*<strong class="cash-card-value">1</);
});

test('filtrar por tipo y buscar un producto', async () => {
    const t = setupMov();
    await t.pantalla.cargar();
    await t.filtrar('merma');
    assert.equal(filas(t).length, 2);
    assert.ok(filas(t).every(h => h.includes('is-merma')));
    assert.equal(t.botones[2].classList.contains('active'), true);
    assert.equal(t.botones[0].classList.contains('active'), false);

    await t.filtrar('todos');
    t.ids.movSearch.value = 'san luis';
    await t.ids.movSearch.dispatch('input');
    assert.equal(filas(t).length, 1);
    assert.match(t.ids.movResumen.innerHTML, /Compras<\/span>\s*<strong class="cash-card-value">S\/ 0\.00/, 'el resumen es del producto buscado');

    await t.filtrar('ajuste');
    assert.match(rendered(t.ids.movList), /No hay registros con ese filtro/);
});

test('ir al mes anterior pide ese mes; un mes sin registros lo dice', async () => {
    const t = setupMov();
    await t.pantalla.cargar();
    await t.ids.movPrevMonthBtn.click();
    const q = consultas(t).at(-1);
    assert.deepEqual(plain(q.filters.slice(1)), [['gte', 'fecha', '2026-11-01T05:00:00.000Z'], ['lt', 'fecha', '2026-12-01T05:00:00.000Z']]);
    assert.equal(filas(t).length, 1);
    assert.equal(t.ids.movMonthLabel.textContent, 'Noviembre 2026');
    assert.doesNotMatch(t.ids.movResumen.innerHTML, /cafetera/, 'si ese mes no se usó agua para la cafetera, la tarjeta no sale');
    assert.match(t.ids.movResumen.innerHTML, /Compras<\/span>/);
    assert.equal(t.ids.movNextMonthBtn.disabled, false);
    await t.ids.movPrevMonthBtn.click();
    assert.match(rendered(t.ids.movList), /No hay compras ni mermas registradas en octubre 2026/);
    await t.ids.movThisMonthBtn.click();
    assert.equal(filas(t).length, 5);
});

test('anular una compra: confirma, pide el motivo, llama a anular_movimiento y vuelve a leer todo', async () => {
    const llamadas = [];
    const t = setupMov({ rpc: { anular_movimiento: params => { llamadas.push(params); return { id: params.p_id, stock: 2 }; } } });
    await t.pantalla.cargar();
    await t.anularFila(1);
    assert.match(t.confirms[0], /Se restarán 24 unidades del stock de "Agua Cielo"\./);
    assert.match(t.confirms[0], /queda tachado, con tu usuario y el motivo/);
    assert.deepEqual(plain(llamadas), [{ p_id: 1, p_motivo: 'Se digitó mal' }]);
    assert.equal(t.stock, 1, 'el inventario se vuelve a leer');
    assert.match(t.toasts[0].message, /se anuló y el stock volvió/);
    assert.equal(consultas(t).length, 2, 'y la lista también');

    await t.anularFila(2);
    assert.match(t.confirms[1], /Volverán 3 unidades al stock de "Agua Cielo"/, 'una merma devuelve el stock');
});

test('anular: cancelar, sin motivo o un error de la base no anulan; la vendedora no puede', async () => {
    for (const opciones of [{ confirm: false }, { prompt: null }, { prompt: ' ab ' }]) {
        const t = setupMov({ ...opciones, rpc: { anular_movimiento: () => ({}) } });
        await t.pantalla.cargar();
        await t.anularFila(1);
        assert.equal(t.supabase.rpcCalls.length, 0, JSON.stringify(opciones));
    }
    const sinMotivo = setupMov({ prompt: 'ab' });
    await sinMotivo.pantalla.cargar();
    await sinMotivo.anularFila(1);
    assert.match(sinMotivo.alerts[0], /motivo de al menos 3 letras/);

    const falla = setupMov({ rpc: { anular_movimiento: () => { throw new Error('No se puede anular: el stock de Agua Cielo quedaría en -4.'); } } });
    await falla.pantalla.cargar();
    await falla.anularFila(1);
    assert.match(falla.alerts[0], /No se pudo anular: No se puede anular: el stock de Agua Cielo quedaría en -4/);
    assert.equal(falla.stock, 0);

    const ajuste = setupMov({ rpc: { anular_movimiento: () => ({}) } });
    await ajuste.pantalla.cargar();
    await ajuste.anularFila(4);
    await ajuste.anularFila(5);
    assert.equal(ajuste.supabase.rpcCalls.length, 0, 'ni un cambio a mano ni algo ya anulado');

    const vendedora = setupMov({ perfil: CAJERO, rpc: { anular_movimiento: () => ({}) } });
    await vendedora.pantalla.cargar();
    assert.equal(consultas(vendedora).length, 0, 'la vendedora no lee el registro');
    await vendedora.pantalla.anular(MOVIMIENTOS[0]);
    await vendedora.pantalla.exportarExcel();
    assert.equal(vendedora.supabase.rpcCalls.length, 0);
    assert.equal(vendedora.files.length, 0);
});

test('si la base todavía no tiene la tabla (falta 09), se explica; los nombres con HTML se muestran como texto', async () => {
    const sin09 = setupMov({ fail: { movimientos_stock: () => ({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.movimientos_stock' in the schema cache" } }) } });
    await sin09.pantalla.cargar();
    assert.match(rendered(sin09.ids.movList), /Falta una actualización de la base de datos \(09\)/);

    const xss = setupMov({ movimientos: [mov(1, '2026-12-03T14:00:00Z', { tipo: 'merma', cantidad: -1, stock_antes: 1, stock_despues: 0, producto_nombre: XSS, motivo: 'Otro', nota: '<script>x</script>', creado_por_email: '<b>x</b>@kalo.pe' })] });
    await xss.pantalla.cargar();
    const html = rendered(xss.ids.movList);
    for (const crudo of ['<img src=x', '<script>', '<b>x']) assert.equal(html.includes(crudo), false, crudo);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('Excel del mes: resumen y cada registro, con lo anulado en gris', async () => {
    const t = setupMov();
    await t.ids.exportMovBtn.click();
    assert.deepEqual(t.alerts, []);
    assert.equal(t.files.length, 1);
    assert.equal(t.files[0].nombre, 'Kalo_Compras-y-mermas_Las-Brisas_2026-12.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(t.files[0].contenido);
    const ws = wb.getWorksheet('Compras y mermas');
    assert.equal(ws.getCell('A1').value, 'Compras y mermas · Las Brisas');
    assert.match(ws.getCell('A2').value, /^Diciembre 2026 · Generado el/);
    assert.deepEqual([ws.getCell('A4').value, ws.getCell('I4').value], ['Compras (mercadería que entró)', 28.8]);
    assert.equal(ws.getCell('I5').value, 3.6);
    assert.equal(ws.getCell('I6').value, 4.5);
    const encabezado = 10;
    assert.equal(ws.getCell(encabezado, 1).value, 'Fecha');
    const primera = ws.getRow(encabezado + 1);
    assert.deepEqual([3, 4, 5, 6, 7, 9, 10, 11, 12].map(c => primera.getCell(c).value),
        ['Compra', 'Agua Cielo', 24, 2, 26, 28.8, 'Factura F001-23', 'zzenisx1234', 'Vigente'], 'en orden de fecha');
    assert.equal(primera.getCell(1).value.getTime(), Date.UTC(2026, 11, 3, 9, 0), 'hora de Perú');
    const anulada = ws.getRow(encabezado + 5);
    assert.equal(anulada.getCell(12).value, 'Anulado por nuevohorizonte: Eran 2');
    assert.equal(anulada.getCell(4).font.italic, true);
    assert.ok(ws.autoFilter);
    assert.equal(t.ids.exportMovBtn.disabled, false);
});

test('Excel: un mes sin registros avisa en vez de descargar un archivo vacío', async () => {
    const t = setupMov({ movimientos: [] });
    await t.pantalla.exportarExcel();
    assert.equal(t.files.length, 0);
    assert.match(t.alerts[0], /No hay compras ni mermas registradas en Diciembre 2026/);
});

// --- Reglas del SQL 09 que no deben romperse con cambios futuros ---
test('el SQL 09 protege el registro: solo el admin lo ve, nadie lo escribe directo y las funciones validan el rol', () => {
    const sql = read('supabase/09_yape_compras_mermas.sql');
    assert.equal(sql.match(/security definer/g).length, sql.match(/security definer set search_path = ''/g).length, 'toda función security definer fija search_path');
    assert.match(sql, /alter table public\.movimientos_stock enable row level security;/);
    assert.match(sql, /revoke all on public\.movimientos_stock from anon, authenticated;\s*grant select on public\.movimientos_stock to authenticated;/);
    assert.match(sql, /create policy kalo_movimientos_ver on public\.movimientos_stock for select to authenticated\s+using \(\(select public\.kalo_es_admin\(\)\)\);/);
    assert.doesNotMatch(sql, /grant (insert|update|delete|all)[^;]*movimientos_stock/i, 'nadie escribe directo en el registro');
    for (const funcion of ['registrar_compra', 'registrar_merma', 'anular_movimiento', 'reembolsar_venta']) {
        const cuerpo = sql.slice(sql.indexOf(`function public.${funcion}(`));
        assert.match(cuerpo.slice(0, cuerpo.indexOf('end $$;')), /if not public\.kalo_es_admin\(\) then/, `${funcion}: solo admin`);
    }
    // Ventas, reembolsos, compras, mermas y anulaciones prenden la marca: el trigger no los anota dos veces.
    const marcas = sql.match(/perform set_config\('kalo\.stock_por_funcion', 'si', true\);/g).length;
    assert.equal(marcas, 5);
    assert.match(sql, /after insert or update of stock on public\.productos/);
    assert.match(sql, /revoke all on function public\.kalo_anotar_cambio_de_stock from public, anon, authenticated;/);
    assert.match(sql, /revoke all on function public\.registrar_venta, public\.reembolsar_venta, public\.ventas_del_dia,\s+public\.registrar_compra, public\.registrar_merma, public\.anular_movimiento from public, anon;/);
    // La app y la base usan los mismos motivos especiales.
    const u = utils();
    assert.match(sql, new RegExp(`v_motivo = '${u.MOTIVOS_MERMA.at(-1)}'`), '"Otro" pide detalle en los dos lados');
    assert.ok(u.MOTIVOS_MERMA.includes(u.MOTIVO_CONSUMO));
    // registrar_venta: una sola versión, con el código y sin obligarlo (las cajas con la app anterior siguen vendiendo).
    assert.match(sql, /p_codigo_yape\s+text\s+default null/);
    assert.match(sql, /if v_yape = 0 then\s+v_codigo := null;/);
});

test('LEEME explica cuándo ejecutar el 09', () => {
    const leeme = read('supabase/LEEME.md');
    assert.match(leeme, /`09_yape_compras_mermas\.sql`/);
});
