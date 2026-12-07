// Lo entregado a la PNP entre dos fechas (Estadísticas): PDF para la jefatura y Excel.
process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { jsPDF } = require('jspdf');
const { autoTable } = require('jspdf-autotable');
const { loadModule, utils, constants, plain } = require('./helpers.cjs');

const { exports: reporte } = loadModule('reporte.js', { ...utils(), ...constants(), Date });
const { exports: rd } = loadModule('reporte-dia.js', { ...utils(), ...constants(), COLOR: reporte.COLOR, Date });
const { exports: rp } = loadModule('reporte-pnp.js', { ...utils(), ...constants(), ...reporte, RGB: rd.RGB, pdfTexto: rd.pdfTexto, Date });

const ahora = new Date(2026, 11, 7, 15, 40);
const item = (producto_id, nombre, cantidad, precio_unitario, costo_unitario) => ({ producto_id, nombre, cantidad, precio_unitario, costo_unitario });
const ventas = [
    { id: 30, fecha: '2026-11-03T20:15:00Z', local: 'LAS BRISAS', subtotal: 5, descuento: 5, total: 0, costo_total: 2.4, creado_por_email: 'lasbrisas_kalo@gmail.com',
        venta_items: [item(1, 'Agua_Cielo', 2, 2.5, 1.2)] },
    { id: 41, fecha: '2026-12-02T15:00:00Z', local: 'LAS BRISAS', subtotal: 6.5, descuento: 6.5, total: 0, costo_total: 1.2, creado_por_email: 'zzenisx1234@gmail.com',
        venta_items: [item(1, 'Agua Cielo', 1, 2.5, 1.2), item(7, 'Empanada', 2, 2, 0)] },
    // De cuando la caja todavía tenía descuentos de 25 %, 50 %...
    { id: 12, fecha: '2026-11-02T15:00:00Z', local: 'LAS BRISAS', subtotal: 8, descuento: 4, total: 4, costo_total: 3, creado_por_email: 'lasbrisas_kalo@gmail.com',
        venta_items: [item(2, 'Galleta', 4, 2, 0.75)] },
    { id: 35, fecha: '2026-11-20T15:00:00Z', local: 'LAS BRISAS', subtotal: 2.5, descuento: 2.5, total: 0, costo_total: 1.2, estado: 'reembolsada',
        venta_items: [item(1, 'Agua Cielo', 1, 2.5, 1.2)] }
];
const modelo = (extra = {}) => rp.calcularReportePnp({ ventas, local: 'LAS BRISAS', desde: '2026-11-01', hasta: '2026-12-07', ahora, ...extra });
const textoPdf = doc => Buffer.from(doc.output('arraybuffer')).toString('latin1');

test('el modelo: periodo en palabras, entregas por mes y productos; nombre de los archivos', () => {
    const m = modelo();
    assert.equal(m.tienda, 'Las Brisas');
    assert.equal(m.periodoTexto, 'Del 1 de noviembre de 2026 al 7 de diciembre de 2026');
    assert.match(m.generado, /^7 de diciembre de 2026, 03:40/);
    assert.deepEqual(plain(m.totales), { entregas: 2, unidades: 5, valor: 11.5, costo: 3.6 });
    assert.deepEqual(plain(m.porMes.map(x => [x.clave, x.entregas, x.valor])), [['2026-11', 1, 5], ['2026-12', 1, 6.5]]);
    assert.deepEqual(plain(m.productos.map(p => [p.producto, p.unidades, p.valor, p.costo])), [['Agua Cielo', 3, 7.5, 3.6], ['Empanada', 2, 4, 0]]);
    assert.equal(m.otros.length, 1);
    assert.equal(rp.nombreArchivoPnp(m, 'pdf'), 'Kalo_PNP_Las-Brisas_2026-11-01_al_2026-12-07.pdf');
    assert.equal(rp.nombreArchivoPnp(m), 'Kalo_PNP_Las-Brisas_2026-11-01_al_2026-12-07.xlsx');
    const unDia = rp.calcularReportePnp({ ventas: [], local: 'EL POLIDEPORTIVO', desde: '2026-12-07', hasta: '2026-12-07', ahora });
    assert.equal(unDia.periodoTexto, 'El 7 de diciembre de 2026');
    assert.equal(rp.nombreArchivoPnp(unDia, 'pdf'), 'Kalo_PNP_El-Polideportivo_2026-12-07_al_2026-12-07.pdf');
});

test('PDF: tarjetas, por mes, productos, cada entrega, otros descuentos y páginas', () => {
    const doc = rp.construirPdfPnp(jsPDF, autoTable, modelo());
    const bytes = Buffer.from(doc.output('arraybuffer'));
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const texto = textoPdf(doc);
    for (const frase of ['Entregado a la PNP', 'Las Brisas', 'Del 1 de noviembre de 2026 al 7 de diciembre de 2026',
        'Entregas a la PNP', 'Valor a precio de venta', 'S/ 11.50', 'Costo para la tienda', 'S/ 3.60',
        'Por mes', 'Noviembre 2026', 'Diciembre 2026', 'Productos entregados', 'Agua Cielo', 'Empanada',
        'Cada entrega', '03/11/2026', '02/12/2026', '2x Agua Cielo', '1x Agua Cielo, 2x Empanada', 'zzenisx1234',
        'Otros descuentos', '4x Galleta', 'S/ 8.00', 'S/ 4.00', 'Página 1 de 1']) {
        assert.ok(texto.includes(frase), frase);
    }
    assert.equal(texto.includes('Agua_Cielo'), false, 'sin guiones bajos');
    assert.equal(/[  ]/.test(texto.replace(/[^\x20-\xff]/g, '')), false, 'sin espacios raros en la hora');
});

test('PDF de un solo mes y sin otros descuentos: no trae esas secciones', () => {
    const texto = textoPdf(rp.construirPdfPnp(jsPDF, autoTable, modelo({ ventas: [ventas[1]], desde: '2026-12-01' })));
    assert.ok(texto.includes('Cada entrega'));
    assert.equal(texto.includes('Por mes'), false);
    assert.equal(texto.includes('Otros descuentos'), false);
    const vacio = textoPdf(rp.construirPdfPnp(jsPDF, autoTable, modelo({ ventas: [] })));
    assert.ok(vacio.includes('No hubo entregas a la PNP en estas fechas.'));
    assert.ok(vacio.includes('No se entreg'), 'productos: no se entregó nada');
});

test('muchas entregas: el PDF pasa a varias páginas y numera cada una', () => {
    const muchas = Array.from({ length: 90 }, (_, i) => ({ ...ventas[0], id: 100 + i, fecha: new Date(Date.UTC(2026, 10, 1 + (i % 30), 15)).toISOString() }));
    const doc = rp.construirPdfPnp(jsPDF, autoTable, modelo({ ventas: muchas }));
    const paginas = doc.getNumberOfPages();
    assert.ok(paginas >= 2, `${paginas} páginas`);
    assert.ok(textoPdf(doc).includes(`Página ${paginas} de ${paginas}`));
});

test('Excel: la hoja "PNP" con el periodo, el resumen y cada entrega', async () => {
    const wb = rp.construirExcelPnp(ExcelJS, modelo());
    const copia = new ExcelJS.Workbook();
    await copia.xlsx.load(await wb.xlsx.writeBuffer());
    assert.deepEqual(copia.worksheets.map(ws => ws.name), ['PNP']);
    const ws = copia.getWorksheet('PNP');
    assert.equal(ws.getCell('A1').value, 'Entregado a la PNP');
    assert.match(ws.getCell('A2').value, /^Las Brisas · Del 1 de noviembre de 2026 al 7 de diciembre de 2026 · Generado el 7 de diciembre de 2026/);
    const fila = texto => {
        let encontrada = null;
        ws.eachRow(row => { if (!encontrada && row.getCell(1).value === texto) encontrada = row; });
        return encontrada;
    };
    assert.equal(fila('Valor a precio de venta (lo que no se cobró)').getCell(4).value, 11.5);
    assert.deepEqual([4, 5, 7].map(c => fila('Noviembre 2026').getCell(c).value), [2, 5, 1], 'por mes');
    const empanada = fila('Empanada');
    assert.deepEqual([4, 5, 6].map(c => empanada.getCell(c).value), [2, 4, 0]);
    assert.match(empanada.getCell(6).numFmt, /"—"/, 'sin precio de compra se ve como raya, no como S/ 0.00');
    let entregas = 0;
    ws.eachRow(row => { if ([30, 41].includes(row.getCell(8).value)) entregas++; });
    assert.equal(entregas, 2);
    assert.match(ws.headerFooter.oddFooter, /PNP del 2026-11-01 al 2026-12-07/);
});
