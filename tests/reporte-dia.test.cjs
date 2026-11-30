// Reporte del día (Historial): productos vendidos con su stock, cierre de caja y cada venta,
// en Excel (se escribe y se vuelve a leer con ExcelJS) y en la hoja para imprimir / PDF.
process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { loadModule, utils, constants, plain, element, elements, fakeDocument, fakeSupabase, rendered } = require('./helpers.cjs');

const { exports: reporte } = loadModule('reporte.js', { ...utils(), ...constants(), Date });
const deps = { ...utils(), ...constants(), COLOR: reporte.COLOR, Date };
const { exports: rd } = loadModule('reporte-dia.js', deps);

const ahora = new Date(2026, 10, 30, 21, 15);
const enHora = (h, m) => new Date(2026, 10, 30, h, m).toISOString();
const productos = [
    { id: 1, nombre: 'Agua Cielo', stock: 8 },
    { id: 2, nombre: 'Galleta', stock: 0 },
    { id: 3, nombre: 'Chicle', stock: null },
    { id: 9, nombre: 'Combo Lonchera', stock: null }
];
const combos = new Map([['9', [{ producto_id: '1', cantidad: 2 }, { producto_id: '3', cantidad: 1 }]]]);
const ventas = [
    { id: 2, fecha: enHora(11, 5), total: 5, descuento: 0, efectivo: 2, yape: 3, metodo_pago: 'Ambos', creado_por_email: 'lasbrisas_kalo@gmail.com',
        detalles: [{ id: 1, nombre: 'Agua_Cielo', qty: 1, precio_venta: 2 }, { id: 2, nombre: 'Galleta', qty: 3, precio_venta: 1 }] },
    { id: 1, fecha: enHora(9, 30), total: 4, descuento: 0, efectivo: 4, yape: 0, metodo_pago: 'Efectivo', creado_por_email: 'lasbrisas_kalo@gmail.com',
        detalles: [{ id: 1, nombre: 'Agua Cielo', qty: 2, precio_venta: 2 }] },
    { id: 3, fecha: enHora(12, 0), total: 6, descuento: 0, efectivo: 6, yape: 0, metodo_pago: 'Efectivo', estado: 'reembolsada', motivo_reembolso: 'Cobro <b>doble</b>',
        detalles: [{ id: 1, nombre: 'Agua Cielo', qty: 3, precio_venta: 2 }] },
    { id: 4, fecha: enHora(13, 0), total: 0, descuento: 7, efectivo: 0, yape: 0, metodo_pago: 'Efectivo', creado_por_email: 'zzenisx1234@gmail.com',
        detalles: [{ id: 9, nombre: 'Combo Lonchera', qty: 1, precio_venta: 7 }, { id: 77, nombre: '<img src=x>', qty: 1, precio_venta: 0 }] }
];

const modelo = () => rd.calcularReporteDia({ ventas, productos, combos, local: 'LAS BRISAS', dia: '2026-11-30', ahora });

test('productos vendidos: suma por producto, sin reembolsadas, con el stock de ahora', () => {
    const m = modelo();
    assert.equal(m.tienda, 'Las Brisas');
    assert.match(m.diaTexto, /^Lunes, 30 de noviembre de 2026/);
    assert.deepEqual(plain(m.productos), [
        { producto: 'Agua Cielo', cantidad: 3, vendido: 6, stock: 8 },
        { producto: 'Galleta', cantidad: 3, vendido: 3, stock: 0 },
        { producto: '<img src=x>', cantidad: 1, vendido: 0, stock: null },
        { producto: 'Combo Lonchera', cantidad: 1, vendido: 7, stock: 4 }
    ].sort((a, b) => b.cantidad - a.cantidad || a.producto.localeCompare(b.producto, 'es', { sensitivity: 'base' })));
    assert.equal(m.unidades, 8);
    assert.equal(m.resumen.cantidad, 3);
    assert.equal(m.resumen.efectivo, 6);
    assert.equal(m.resumen.yape, 3);
    assert.equal(m.resumen.cantidadReembolsos, 1);
});

test('cada venta en orden de hora, con PNP, reembolso y motivo', () => {
    const m = modelo();
    assert.deepEqual(plain(m.ventas.map(v => v.hora.replace(/\s/g, ' '))), ['09:30 a. m.', '11:05 a. m.', '12:00 p. m.', '01:00 p. m.']);
    assert.equal(m.ventas[1].metodo, 'Efectivo + Yape / Plin');
    assert.equal(m.ventas[1].productos, '1x Agua Cielo, 3x Galleta');
    assert.equal(m.ventas[2].estado, 'Reembolsada');
    assert.equal(m.ventas[2].motivo, 'Cobro <b>doble</b>');
    assert.equal(m.ventas[3].metodo, 'PNP');
    assert.equal(m.ventas[3].atendio, 'zzenisx1234');
});

test('stock de un combo: los combos que alcanzan con sus productos', () => {
    const porId = new Map(productos.map(p => [String(p.id), p]));
    assert.equal(rd.stockActual(productos[3], porId, combos), 4, 'Agua 8 / 2 = 4; el chicle no lleva stock');
    assert.equal(rd.stockActual(productos[3], porId, new Map([['9', [{ producto_id: '3', cantidad: 1 }]]])), null);
    assert.equal(rd.stockActual(productos[1], porId, combos), 0);
    assert.equal(rd.stockActual(undefined, porId, combos), null);
});

test('día sin ventas', () => {
    const m = rd.calcularReporteDia({ ventas: [], productos, combos, local: 'LOS PINOS', dia: '2026-11-29', ahora });
    assert.equal(m.productos.length, 0);
    assert.equal(m.ventas.length, 0);
    assert.equal(rd.nombreArchivoDia(m), 'Kalo_Ventas_Los-Pinos_2026-11-29.xlsx');
    assert.match(rd.htmlReporteDia(m), /No se vendió ningún producto este día/);
    assert.match(rd.htmlReporteDia(m), /No hubo ventas este día/);
});

test('la hoja para imprimir escapa los datos y muestra cierre, productos y ventas', () => {
    const html = rd.htmlReporteDia(modelo());
    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('<b>doble'), false);
    assert.match(html, /&lt;img src=x&gt;/);
    assert.match(html, /Ventas del día · Las Brisas/);
    assert.match(html, /Total cobrado<\/span><strong>S\/ 9\.00/);
    assert.match(html, /<td class="rd-num rd-agotado">0<\/td>/, 'agotado en rojo');
    assert.match(html, /class="rd-reembolsada"/);
    assert.equal((html.match(/<tr/g) || []).length, 2 + 4 + 1 + 4, 'encabezados + 4 productos + total + 4 ventas');
    assert.match(html, /<tr class="rd-total"><td>Total<\/td><td class="rd-num">8<\/td><td class="rd-num">S\/ 16\.00/);
});

test('Excel: hoja de resumen con productos y stock, y hoja con cada venta', async () => {
    const wb = rd.construirExcelDia(ExcelJS, modelo());
    const copia = new ExcelJS.Workbook();
    await copia.xlsx.load(await wb.xlsx.writeBuffer());
    const [resumen, cada] = copia.worksheets;
    assert.equal(resumen.name, 'Resumen del día');
    assert.equal(cada.name, 'Cada venta');
    assert.equal(resumen.getCell('A1').value, 'Ventas del día · Las Brisas');
    assert.deepEqual(['A7', 'B7'].map(c => resumen.getCell(c).value), ['Total cobrado', 'S/ 9.00']);
    assert.equal(resumen.getCell('A11').value, 'Producto vendido');
    assert.deepEqual([1, 2, 3, 4].map(c => resumen.getCell(12, c).value), ['Agua Cielo', 3, 6, 8]);
    assert.deepEqual([2, 4].map(c => resumen.getCell(13, c).value), [3, 0]);
    assert.equal(resumen.getCell(14, 4).value, '—', 'sin stock registrado no se inventa un 0');
    assert.deepEqual([1, 2, 3].map(c => resumen.getCell(16, c).value), ['Total', 8, 16]);
    assert.match(cada.getCell('D5').numFmt, /"—"/, 'un monto en 0 se ve como raya');
    assert.equal(cada.getCell('C5').value, '2x Agua Cielo');
    assert.equal(cada.getCell('I7').value, 'Reembolsada: Cobro <b>doble</b>');
    assert.equal(cada.getCell('B8').value, 'PNP');
    assert.ok(cada.autoFilter);
});

function setupHistory({ perfil = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false }, stockOk = true, rpc = {} } = {}) {
    const ids = elements(['ventasList', 'cierreFecha', 'cierreFechaWrap', 'cierreResumen', 'historySubtitle', 'historyDayLabel',
        'prevDayBtn', 'nextDayBtn', 'todayBtn', 'refreshHistoryBtn', 'printDayBtn', 'excelDayBtn', 'reporteDiaPrint']);
    const hoy = ventas.map(v => ({ ...v, local: 'LAS BRISAS', fecha: new Date(Date.now() - 60000 * v.id).toISOString() }));
    const supabase = fakeSupabase({ tables: { ventas: hoy }, rpc });
    const state = { perfil, currentLocal: 'LAS BRISAS', globalProducts: productos, combos };
    const document = { ...fakeDocument(ids), title: 'Kalo', body: element('body') };
    const alerts = [];
    const toasts = [];
    const descargas = [];
    let impreso = null;
    let stockLeido = 0;
    const { exports } = loadModule('history.js', {
        document, state, supabase,
        customAlert: async message => { alerts.push(message); },
        customConfirm: async () => true, customPrompt: async () => 'x',
        showToast: message => toasts.push(message),
        ...utils(), ...rd, Date
    });
    const history = exports.setupHistory({
        onStockChanged: async () => { stockLeido++; return stockOk; },
        loadExcel: async () => ExcelJS,
        descargar: async (contenido, nombre) => descargas.push({ contenido, nombre }),
        ahora: () => ahora,
        imprimir: async () => {
            impreso = { html: ids.reporteDiaPrint.innerHTML, clase: document.body.classList.contains('imprimiendo-dia'), titulo: document.title };
        }
    });
    return { ids, document, history, alerts, toasts, descargas, get impreso() { return impreso; }, get stockLeido() { return stockLeido; } };
}

test('Imprimir / PDF: relee ventas y stock, muestra solo la hoja y luego la limpia', async () => {
    const t = setupHistory();
    await t.ids.printDayBtn.click();
    assert.equal(t.stockLeido, 1, 'actualiza el stock antes');
    assert.ok(t.impreso, 'abre la ventana de imprimir');
    assert.equal(t.impreso.clase, true);
    assert.match(t.impreso.titulo, /^Kalo_Ventas_Las-Brisas_\d{4}-\d{2}-\d{2}$/, 'nombre propuesto para el PDF');
    assert.match(t.impreso.html, /Agua Cielo/);
    assert.equal(t.document.body.classList.contains('imprimiendo-dia'), false);
    assert.equal(t.document.title, 'Kalo');
    assert.equal(t.ids.reporteDiaPrint.innerHTML, '');
    assert.equal(t.ids.printDayBtn.disabled, false);
    assert.deepEqual(t.alerts, []);
});

test('Excel del día: descarga el archivo del local y día elegidos', async () => {
    const t = setupHistory({ stockOk: false });
    await t.ids.excelDayBtn.click();
    assert.equal(t.descargas.length, 1);
    assert.match(t.descargas[0].nombre, /^Kalo_Ventas_Las-Brisas_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const copia = new ExcelJS.Workbook();
    await copia.xlsx.load(t.descargas[0].contenido);
    assert.equal(copia.worksheets.length, 2);
    assert.match(t.toasts.join(' '), /No se pudo actualizar el stock/);
});

test('vendedora en un día anterior sin la actualización de la base: aviso, sin reporte', async () => {
    const t = setupHistory({ rpc: {
        ventas_del_dia: () => { const e = new Error('Could not find the function'); e.code = 'PGRST202'; throw e; },
        cierre_de_caja: () => ({ cantidad: 1 })
    } });
    const ayer = new Date();
    ayer.setDate(ayer.getDate() - 1);
    t.ids.cierreFecha.value = utils().toDateInputValue(ayer);
    await t.ids.excelDayBtn.click();
    assert.equal(t.descargas.length, 0);
    assert.match(t.alerts[0], /falta una actualización/);
    assert.match(rendered(t.ids.ventasList), /falta una actualización/);
});
