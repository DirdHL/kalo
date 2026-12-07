// Reporte del día (Historial): productos vendidos con su stock, cierre de caja y cada venta,
// en Excel (se relee con ExcelJS) y en PDF (jsPDF). Solo para el admin.
process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { jsPDF } = require('jspdf');
const { autoTable } = require('jspdf-autotable');
const { loadModule, utils, constants, plain, elements, fakeDocument, fakeSupabase } = require('./helpers.cjs');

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
// Con venta_items (costo de cada producto) salvo la venta 1, antigua, que solo tiene detalles.
const item = (producto_id, nombre, cantidad, precio_unitario, costo_unitario) => ({ producto_id, nombre, cantidad, precio_unitario, costo_unitario });
const ventas = [
    { id: 2, fecha: enHora(11, 5), total: 5, descuento: 0, costo_total: 2.7, efectivo: 2, yape: 3, metodo_pago: 'Ambos', codigo_yape: '00418', creado_por_email: 'lasbrisas_kalo@gmail.com',
        detalles: [{ id: 1, nombre: 'Agua_Cielo', qty: 1, precio_venta: 2 }, { id: 2, nombre: 'Galleta', qty: 3, precio_venta: 1 }],
        venta_items: [item(1, 'Agua_Cielo', 1, 2, 1.2), item(2, 'Galleta', 3, 1, 0.5)] },
    { id: 1, fecha: enHora(9, 30), total: 4, descuento: 0, costo_total: 2.4, efectivo: 4, yape: 0, metodo_pago: 'Efectivo', creado_por_email: 'lasbrisas_kalo@gmail.com',
        detalles: [{ id: 1, nombre: 'Agua Cielo', qty: 2, precio_venta: 2 }], venta_items: [] },
    { id: 3, fecha: enHora(12, 0), total: 6, descuento: 0, costo_total: 3.6, efectivo: 6, yape: 0, metodo_pago: 'Efectivo', estado: 'reembolsada', motivo_reembolso: 'Cobro <b>doble</b>',
        detalles: [{ id: 1, nombre: 'Agua Cielo', qty: 3, precio_venta: 2 }], venta_items: [item(1, 'Agua Cielo', 3, 2, 1.2)] },
    { id: 4, fecha: enHora(13, 0), total: 0, descuento: 7, costo_total: 3, efectivo: 0, yape: 0, metodo_pago: 'Efectivo', creado_por_email: 'zzenisx1234@gmail.com',
        detalles: [{ id: 9, nombre: 'Combo Lonchera', qty: 1, precio_venta: 7 }, { id: 77, nombre: '<img src=x>', qty: 1, precio_venta: 0 }],
        venta_items: [item(9, 'Combo Lonchera', 1, 7, 3), item(77, '<img src=x>', 1, 0, 0)] }
];

const modelo = () => rd.calcularReporteDia({ ventas, productos, combos, local: 'LAS BRISAS', dia: '2026-11-30', ahora });

test('productos vendidos: suma por producto, sin reembolsadas, con su ganancia y el stock de ahora', () => {
    const m = modelo();
    assert.equal(m.tienda, 'Las Brisas');
    assert.match(m.diaTexto, /^Lunes, 30 de noviembre de 2026/);
    assert.deepEqual(plain(m.productos), [
        { producto: 'Agua Cielo', cantidad: 3, vendido: 6, ganancia: 4.8, stock: 8 },
        { producto: 'Galleta', cantidad: 3, vendido: 3, ganancia: 1.5, stock: 0 },
        { producto: '<img src=x>', cantidad: 1, vendido: 0, ganancia: 0, stock: null },
        { producto: 'Combo Lonchera', cantidad: 1, vendido: 7, ganancia: 4, stock: 4 }
    ], 'Agua: 1 × (2 − 1.20) de venta_items + 2 × 2 de una venta antigua sin costo');
    assert.equal(m.unidades, 8);
    assert.equal(m.vendidoProductos, 16);
    assert.equal(m.gananciaProductos, 10.3);
    assert.equal(m.resumen.margen, 0.9, 'ganancia del día: 9 cobrados − 8.10 de costo (sin la reembolsada)');
    assert.equal(m.resumen.cantidad, 3);
    assert.equal(m.resumen.efectivo, 6);
    assert.equal(m.resumen.yape, 3);
    assert.equal(m.resumen.cantidadReembolsos, 1);
});

test('cada venta en orden de hora, con PNP, reembolso y motivo', () => {
    const m = modelo();
    assert.deepEqual(plain(m.ventas.map(v => v.hora.replace(/\s/g, ' '))), ['09:30 a. m.', '11:05 a. m.', '12:00 p. m.', '01:00 p. m.']);
    assert.equal(m.ventas[1].metodo, 'Efectivo + Yape / Plin');
    assert.equal(m.ventas[1].codigoYape, '00418', 'el código de Yape / Plin, como texto');
    assert.deepEqual(plain(m.ventas.map(v => v.codigoYape)), ['', '00418', '', '']);
    assert.equal(m.ventas[1].productos, '1x Agua Cielo, 3x Galleta');
    assert.equal(m.ventas[2].estado, 'Reembolsada');
    assert.equal(m.ventas[2].motivo, 'Cobro <b>doble</b>');
    assert.equal(m.ventas[3].metodo, 'PNP');
    assert.equal(m.ventas[3].atendio, 'zzenisx1234');
    assert.deepEqual(plain(m.ventas.map(v => v.ganancia)), [1.6, 2.3, null, -3], 'la PNP pierde su costo; la reembolsada no cuenta');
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
    assert.equal(rd.nombrePdfDia(m), 'Kalo_Ventas_Los-Pinos_2026-11-29.pdf');
    const texto = textoPdf(rd.construirPdfDia(jsPDF, autoTable, m));
    assert.match(texto, /No se vendió ningún producto este día/);
    assert.match(texto, /No hubo ventas este día/);
});

// Texto del PDF (jsPDF no comprime por defecto: los textos se leen tal cual).
function textoPdf(doc) {
    return Buffer.from(doc.output('arraybuffer')).toString('latin1');
}

test('PDF: cierre, productos con stock, cada venta y pie con páginas', () => {
    const doc = rd.construirPdfDia(jsPDF, autoTable, modelo());
    const bytes = Buffer.from(doc.output('arraybuffer'));
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const texto = textoPdf(doc);
    for (const frase of ['Productos vendidos', 'Detalle de cada venta', 'Total cobrado', 'S/ 9.00', 'Ganancia', 'S/ 0.90', 'S/ 4.80',
        'S/ 10.30', 'S/ -3.00', 'Agua Cielo', 'Combo Lonchera',
        'doble</b>', 'PNP', 'Página 1 de 1', 'zzenisx1234', 'Cód. 00418']) {
        assert.ok(texto.includes(frase), frase);
    }
    assert.equal(/[  ]/.test(texto.replace(/[^\x20-\xff]/g, '')), false, 'sin espacios raros en la hora');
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
    assert.deepEqual(['A8', 'B8'].map(c => resumen.getCell(c).value), ['Ganancia', 'S/ 0.90']);
    assert.equal(resumen.getCell('A12').value, 'Producto vendido');
    assert.equal(resumen.getCell('D12').value, 'Ganancia');
    assert.deepEqual([1, 2, 3, 4, 5].map(c => resumen.getCell(13, c).value), ['Agua Cielo', 3, 6, 4.8, 8]);
    assert.deepEqual([2, 5].map(c => resumen.getCell(14, c).value), [3, 0]);
    assert.equal(resumen.getCell(15, 5).value, '—', 'sin stock registrado no se inventa un 0');
    assert.deepEqual([1, 2, 3, 4].map(c => resumen.getCell(17, c).value), ['Total', 8, 16, 10.3]);
    assert.match(cada.getCell('D5').numFmt, /"—"/, 'un monto en 0 se ve como raya');
    assert.equal(cada.getCell('C5').value, '2x Agua Cielo');
    assert.equal(cada.getCell('E4').value, 'Código Yape / Plin', 'al lado del monto de Yape');
    assert.deepEqual(['E5', 'E6'].map(c => cada.getCell(c).value), ['—', '00418'], 'texto: conserva los ceros de adelante');
    assert.equal(cada.getCell('K7').value, 'Reembolsada: Cobro <b>doble</b>');
    assert.deepEqual(['I5', 'I7', 'I8'].map(c => cada.getCell(c).value), [1.6, '—', -3]);
    assert.equal(cada.getCell('B8').value, 'PNP');
    assert.ok(cada.autoFilter);
});

const ADMIN = { rol: 'admin', local: null, esAdmin: true };
const CAJERO = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false };

function setupHistory({ perfil = ADMIN, stockOk = true } = {}) {
    const ids = elements(['ventasList', 'cierreFecha', 'cierreFechaWrap', 'cierreResumen', 'historySubtitle', 'historyDayLabel',
        'prevDayBtn', 'nextDayBtn', 'todayBtn', 'refreshHistoryBtn', 'pdfDayBtn', 'excelDayBtn']);
    ids.pdfDayBtn.classList.add('hidden');
    ids.excelDayBtn.classList.add('hidden');
    const hoy = ventas.map(v => ({ ...v, local: 'LAS BRISAS', fecha: new Date(Date.now() - 60000 * v.id).toISOString() }));
    const supabase = fakeSupabase({ tables: { ventas: hoy } });
    const state = { perfil, currentLocal: 'LAS BRISAS', globalProducts: productos, combos };
    const alerts = [];
    const toasts = [];
    const descargas = [];
    let stockLeido = 0;
    const { exports } = loadModule('history.js', {
        document: fakeDocument(ids), state, supabase,
        customAlert: async message => { alerts.push(message); },
        customConfirm: async () => true, customPrompt: async () => 'x',
        showToast: message => toasts.push(message),
        ...utils(), ...rd, Date
    });
    const history = exports.setupHistory({
        onStockChanged: async () => { stockLeido++; return stockOk; },
        loadExcel: async () => ExcelJS,
        loadPdf: async () => ({ jsPDF, autoTable }),
        descargar: async (contenido, nombre, tipo) => descargas.push({ contenido, nombre, tipo }),
        ahora: () => ahora
    });
    return { ids, supabase, history, alerts, toasts, descargas, get stockLeido() { return stockLeido; } };
}

test('PDF del día: el admin lo descarga directo, con ventas y stock releídos', async () => {
    const t = setupHistory();
    await t.history.loadHistory();
    assert.equal(t.ids.pdfDayBtn.classList.contains('hidden'), false, 'el admin ve el botón');
    await t.ids.pdfDayBtn.click();
    assert.equal(t.stockLeido, 1, 'actualiza el stock antes');
    const consulta = t.supabase.calls.filter(c => c.table === 'ventas').at(-1);
    assert.match(consulta.columns, /costo_total/);
    assert.match(consulta.columns, /venta_items\(producto_id, nombre, cantidad, precio_unitario, costo_unitario\)/);
    assert.equal(t.descargas.length, 1);
    assert.match(t.descargas[0].nombre, /^Kalo_Ventas_Las-Brisas_\d{4}-\d{2}-\d{2}\.pdf$/);
    assert.equal(t.descargas[0].tipo, 'application/pdf');
    assert.equal(Buffer.from(t.descargas[0].contenido).subarray(0, 5).toString(), '%PDF-');
    assert.equal(t.ids.pdfDayBtn.disabled, false);
    assert.deepEqual(t.alerts, []);
});

test('Excel del día: el admin descarga el archivo del local y día elegidos', async () => {
    const t = setupHistory({ stockOk: false });
    await t.history.loadHistory();
    await t.ids.excelDayBtn.click();
    assert.equal(t.descargas.length, 1);
    assert.match(t.descargas[0].nombre, /^Kalo_Ventas_Las-Brisas_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const copia = new ExcelJS.Workbook();
    await copia.xlsx.load(t.descargas[0].contenido);
    assert.equal(copia.worksheets.length, 2);
    assert.match(t.toasts.join(' '), /No se pudo actualizar el stock/);
});

test('la vendedora no ve los botones del reporte y no puede descargarlo', async () => {
    const t = setupHistory({ perfil: CAJERO });
    await t.history.loadHistory();
    assert.equal(t.ids.pdfDayBtn.classList.contains('hidden'), true);
    assert.equal(t.ids.excelDayBtn.classList.contains('hidden'), true);
    await t.history.pdfDia();
    await t.history.excelDia();
    assert.equal(t.descargas.length, 0);
    assert.equal(t.stockLeido, 0);
});
