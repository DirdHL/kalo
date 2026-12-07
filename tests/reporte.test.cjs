// Reporte Excel: cálculos y libro real con ExcelJS (se escribe y se vuelve a leer).
process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { loadModule, utils, constants, plain } = require('./helpers.cjs');

const { exports: reporte } = loadModule('reporte.js', { ...utils(), ...constants(), Date });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const productos = [
    { id: 1, nombre: 'Agua_Cielo', categoria: 'Bebidas', local: 'LAS BRISAS', stock: 2, alerta_stock: 5, precio_compra: 1.2, precio_venta: 2.5, lotes: [{ qty: 3, vencimiento: '2026-10-01' }, { qty: 4, vencimiento: '2026-11-05' }] },
    { id: 2, nombre: 'Galleta', categoria: 'Snacks', local: 'LAS BRISAS', stock: 0, alerta_stock: 2, precio_compra: 0.8, precio_venta: 1.5, lotes: null },
    { id: 3, nombre: 'Chicle', categoria: 'Dulces', local: 'LAS BRISAS', stock: 50, alerta_stock: null, precio_compra: null, precio_venta: 0.5, lotes: null },
    { id: 9, nombre: 'Combo Lonchera', categoria: 'Combos', local: 'LAS BRISAS', stock: null, alerta_stock: null, precio_compra: 0, precio_venta: 6, lotes: null }
];
const item = (producto_id, nombre, cantidad, precio_unitario, costo_unitario, componentes = null) => ({ producto_id, nombre, cantidad, precio_unitario, costo_unitario, componentes });
const ventas = [
    { id: 101, fecha: '2026-10-05T15:00:00Z', local: 'LAS BRISAS', subtotal: 10, descuento: 0, total: 10, costo_total: 4.6, metodo_pago: 'Efectivo', efectivo: 10, yape: 0, estado: null, creado_por_email: 'lasbrisas_kalo@gmail.com',
        venta_items: [item(1, 'Agua Cielo', 2, 2.5, 1.2), item(9, 'Combo Lonchera', 1, 5, 2.2, [{ producto_id: '1', cantidad: 2 }])] },
    { id: 102, fecha: '2026-10-05T23:30:00Z', local: 'LAS BRISAS', subtotal: 2.5, descuento: 0.5, total: 2, costo_total: 1.6, metodo_pago: 'Yape', efectivo: 0, yape: 2, codigo_yape: '00123', estado: null, creado_por_email: 'caja1@kalo.pe',
        venta_items: [item(2, 'Galleta', 2, 0.5, 0.8), item(3, 'Chicle', 3, 0.5, 0)] },
    { id: 103, fecha: '2026-10-12T16:00:00Z', local: 'LAS BRISAS', subtotal: 5, descuento: 0, total: 5, costo_total: 2.4, metodo_pago: 'Efectivo', efectivo: 5, yape: 0, estado: 'reembolsada', creado_por_email: 'lasbrisas_kalo@gmail.com',
        reembolsado_por_email: 'zzenisx1234@gmail.com', reembolsado_en: '2026-10-12T16:05:00Z', motivo_reembolso: 'Cobro duplicado', venta_items: [item(1, 'Agua Cielo', 2, 2.5, 1.2)] },
    { id: 104, fecha: '2026-10-20T20:00:00Z', local: 'LAS BRISAS', subtotal: null, descuento: 0, total: 2.5, costo_total: 1.2, metodo_pago: 'Efectivo', efectivo: null, yape: null, estado: null, creado_por_email: null,
        detalles: [{ id: 1, qty: 1, nombre: 'Agua_Cielo', precio_venta: 2.5, precio_compra: 1.2 }] }
];
const ventasPrevias = [
    { id: 90, total: 8, descuento: 0, costo_total: 3, estado: null, efectivo: 8, yape: 0 },
    { id: 91, total: 2, descuento: 0, costo_total: 1, estado: 'reembolsada', efectivo: 2, yape: 0 }
];
const ahora = new Date(2026, 9, 15, 12, 0);

function modelo(opciones = {}) {
    const rango = reporte.rangoPeriodo(opciones.periodo || 'mes', '2026-10');
    return reporte.calcularReporte({ ventas, ventasPrevias, productos, rango, locales: ['LAS BRISAS'], generadoPor: 'zzenisx1234@gmail.com', ahora, ...opciones, rango });
}

async function releer(wb) {
    const copia = new ExcelJS.Workbook();
    await copia.xlsx.load(await wb.xlsx.writeBuffer());
    return copia;
}

const buscarFila = (ws, columna, texto) => {
    let encontrada = null;
    ws.eachRow(row => { if (!encontrada && row.getCell(columna).value === texto) encontrada = row; });
    return encontrada;
};

test('el periodo se arma bien para un mes, un año y el mes anterior', () => {
    const mes = reporte.rangoPeriodo('mes', '2026-01');
    assert.equal(mes.titulo, 'Enero 2026');
    assert.equal(mes.tituloAnterior, 'Diciembre 2025');
    assert.equal(mes.anteriorDesde.getFullYear(), 2025);
    const anio = reporte.rangoPeriodo('anio', '2026-10');
    assert.equal(anio.titulo, 'Año 2026');
    assert.equal(anio.hasta.getFullYear(), 2027);
    assert.equal(reporte.rangoPeriodo('mes', 'basura'), null);
});

test('los totales cuentan ventas válidas, separan reembolsos y comparan con el mes anterior', () => {
    const m = modelo();
    const t = m.totales;
    assert.deepEqual([t.cantidad, t.ventas, t.descuentos, t.costo, t.margen, t.efectivo, t.yape], [3, 14.5, 0.5, 7.4, 7.1, 12.5, 2]);
    assert.deepEqual([t.reembolsos, t.cantidadReembolsos, t.unidades, t.subtotal, t.conDescuento, t.ticket], [5, 1, 9, 15, 1, 4.83]);
    const ventasFila = m.comparacion.find(c => c.clave === 'ventas');
    assert.equal(ventasFila.anterior, 8);
    assert.ok(Math.abs(ventasFila.variacion - 0.8125) < 1e-9);
    assert.match(m.periodoTexto, /^Del 1 de octubre de 2026 al 15 de octubre de 2026 \(periodo en curso\)$/);
    assert.equal(m.alcanceNombre, 'Las Brisas');
});

test('productos, categorías y vendedoras', () => {
    const m = modelo();
    assert.deepEqual(plain(m.productos.map(p => [p.producto, p.unidades, p.ventas, p.costo, p.margen])), [
        ['Agua Cielo', 3, 7.5, 3.6, 3.9], ['Combo Lonchera', 1, 5, 2.2, 2.8], ['Chicle', 3, 1.5, 0, 1.5], ['Galleta', 2, 1, 1.6, -0.6]
    ]);
    const galleta = m.productos.find(p => p.producto === 'Galleta');
    assert.equal(galleta.observacion, 'Vendido por debajo de su costo');
    assert.equal(m.productos.find(p => p.producto === 'Chicle').observacion, 'Sin precio de compra registrado');
    assert.equal(m.productos[0].participacion, 0.5);
    assert.equal(m.productos.find(p => p.producto === 'Combo Lonchera').categoria, 'Combos');
    assert.deepEqual(plain(m.categorias.map(c => c.categoria)), ['Bebidas', 'Combos', 'Dulces', 'Snacks']);
    const brisas = m.vendedoras.find(v => v.nombre === 'lasbrisas_kalo');
    assert.deepEqual([brisas.cantidad, brisas.ventas, brisas.reembolsadas, brisas.montoReembolsado], [1, 10, 1, 5]);
    assert.ok(m.vendedoras.some(v => v.nombre === 'Sin registrar (ventas antiguas)'));
});

test('serie diaria, días de la semana, horas y destacados', () => {
    const m = modelo();
    assert.equal(m.serie.length, 31);
    const dia5 = m.serie[4];
    assert.deepEqual([dia5.etiqueta, dia5.cantidad, dia5.ventas, dia5.descuentos, dia5.costo, dia5.margen], ['Lunes', 2, 12, 0.5, 6.2, 5.8]);
    assert.equal(m.serie[11].reembolsos, 5);
    assert.deepEqual([m.serie[14].futuro, m.serie[15].futuro], [false, true], 'los días que aún no llegan quedan marcados (el gráfico los deja vacíos)');
    assert.deepEqual(plain(m.porHora.map(h => h.hora)), [10, 15, 18]);
    assert.equal(m.porDiaSemana[0].dia, 'Lunes');
    assert.equal(m.porDiaSemana[0].dias, 2, 'lunes 5 y 12 de octubre; el 19 aún no llega');
    assert.match(m.destacados[0], /^Mejor día: lunes 5 de octubre de 2026, con S\/ 12\.00 en 2 ventas\.$/);
    assert.ok(m.destacados.some(d => /Producto más vendido: Agua Cielo \(3 unidades\)/.test(d)));
    assert.ok(m.destacados.some(d => /Pérdidas reales: S\/ 4\.20/.test(d)));
});

test('pérdidas: bajo costo, vencido, por vencer y stock bajo', () => {
    const p = modelo().perdidas;
    assert.deepEqual(plain(p.bajoCosto), [{ producto: 'Galleta', unidades: 2, ventas: 1, costo: 1.6, perdida: 0.6 }]);
    assert.deepEqual([p.vencidos.length, p.totalVencidos, p.porVencer.length, p.totalPorVencer, p.totalReales], [1, 3.6, 1, 4.8, 4.2]);
    assert.deepEqual(plain(p.stockBajo.map(s => [s.producto, s.estado])), [['Galleta', 'Sin stock'], ['Agua Cielo', 'Stock bajo']]);
    assert.equal(p.sinCosto[0].producto, 'Chicle');
});

test('el Excel tiene las hojas, cifras, formatos y enlaces esperados (y se puede volver a abrir)', async () => {
    const m = modelo();
    const wb = await releer(reporte.construirExcel(ExcelJS, m, { serie: PNG, top: PNG }));
    assert.deepEqual(wb.worksheets.map(ws => ws.name), ['Resumen', 'Por día', 'Productos', 'Categorías', 'Vendedoras', 'Pérdidas y alertas', 'PNP', 'Ventas', 'Reembolsos', 'Compras y mermas', 'Inventario']);
    const resumen = wb.getWorksheet('Resumen');
    assert.equal(resumen.getCell('A1').value, 'KALO · Reporte de ventas');
    assert.equal(resumen.getCell('A2').value, 'Octubre 2026 · Las Brisas');
    assert.equal(resumen.getCell('A6').value, 14.5);
    assert.match(resumen.getCell('A6').numFmt, /"S\/" #,##0\.00/);
    assert.equal(resumen.getImages().length, 2, 'los gráficos van como imágenes');
    let enlace = null;
    resumen.eachRow(row => row.eachCell(cell => { if (cell.value?.hyperlink === "#'Productos'!A1") enlace = cell; }));
    assert.ok(enlace, 'el índice enlaza a la hoja Productos');

    const productosWs = wb.getWorksheet('Productos');
    const galleta = buscarFila(productosWs, 2, 'Galleta');
    assert.equal(galleta.getCell(7).value, -0.6);
    assert.equal(galleta.getCell(10).value, 'Vendido por debajo de su costo');
    assert.equal(productosWs.views[0].state, 'frozen');
    assert.ok(productosWs.autoFilter);

    const ventasWs = wb.getWorksheet('Ventas');
    const v101 = buscarFila(ventasWs, 1, 101);
    assert.equal(v101.getCell(2).value.getTime(), Date.UTC(2026, 9, 5, 10, 0), 'la hora se ve como en Perú (10:00)');
    assert.equal(v101.getCell(2).numFmt, 'dd/mm/yyyy');
    const total = buscarFila(ventasWs, 1, 'TOTAL');
    assert.equal(total.getCell(9).value, 14.5);
    const encabezadoVentas = buscarFila(ventasWs, 1, 'N° venta');
    assert.deepEqual([encabezadoVentas.getCell(10).value, encabezadoVentas.getCell(11).value], ['Efectivo', 'Yape / Plin']);
    assert.deepEqual([v101.getCell(10).value, v101.getCell(11).value], [10, 0]);
    assert.match(v101.getCell(11).numFmt, /"—"/, 'un 0 se ve como raya');
    const v102 = buscarFila(ventasWs, 1, 102);
    assert.deepEqual([v102.getCell(10).value, v102.getCell(11).value], [0, 2]);
    assert.deepEqual([total.getCell(10).value, total.getCell(11).value], [12.5, 2], 'total de efectivo y de Yape / Plin');
    assert.equal(encabezadoVentas.getCell(12).value, 'Código Yape / Plin', 'al lado del monto de Yape / Plin');
    assert.equal(v102.getCell(12).value, '00123', 'texto: el Excel no le quita los ceros');
    assert.equal(v101.getCell(12).value, null, 'en efectivo no hay código');
    assert.equal(buscarFila(ventasWs, 1, 103).getCell(15).value, 'Reembolsada');

    const perdidas = wb.getWorksheet('Pérdidas y alertas');
    assert.equal(buscarFila(perdidas, 1, 'Mercadería vencida que sigue en stock (a precio de compra)').getCell(4).value, 3.6);
    assert.equal(buscarFila(wb.getWorksheet('Reembolsos'), 8, 'Cobro duplicado').getCell(5).value, 5);
    const inventario = wb.getWorksheet('Inventario');
    assert.equal(buscarFila(inventario, 1, 'TOTAL').getCell(10).value, 2 * 1.2 + 50 * 0);
});

test('con todos los locales aparece la comparación entre locales; el año agrupa por mes', async () => {
    const otros = ventas.map((v, i) => ({ ...v, id: 200 + i, local: i % 2 ? 'LOS PINOS' : 'LAS BRISAS' }));
    const multi = reporte.calcularReporte({ ventas: otros, ventasPrevias: [], productos, rango: reporte.rangoPeriodo('mes', '2026-10'), locales: ['LAS BRISAS', 'LOS PINOS', 'EL POLIDEPORTIVO'], ahora });
    assert.equal(multi.alcanceNombre, 'Todos los locales');
    assert.equal(multi.anteriores, null);
    const wbMulti = await releer(reporte.construirExcel(ExcelJS, multi));
    assert.ok(wbMulti.getWorksheet('Locales'));
    assert.equal(reporte.nombreArchivoReporte(multi), 'Kalo_Reporte_2026-10_Todos.xlsx');

    const anual = modelo({ periodo: 'anio' });
    assert.equal(anual.serie.length, 12);
    assert.equal(anual.serie[9].ventas, 14.5);
    const wbAnual = await releer(reporte.construirExcel(ExcelJS, anual));
    assert.ok(wbAnual.getWorksheet('Por mes'));
    assert.equal(reporte.nombreArchivoReporte(modelo()), 'Kalo_Reporte_2026-10_Las-Brisas.xlsx');
});

test('las fechas de Excel conservan la hora local de Perú', () => {
    const d = reporte.fechaExcel(new Date('2026-10-05T23:30:00Z'));
    assert.equal(d.toISOString(), '2026-10-05T18:30:00.000Z');
    assert.equal(reporte.fechaExcel('no es fecha'), null);
});

// --- Compras y mermas (09) ---
const ADMIN = 'zzenisx1234@gmail.com';
const mov = (id, dia, overrides) => ({ id, fecha: `2026-10-${dia}T14:00:00Z`, local: 'LAS BRISAS', producto_id: 1, producto_nombre: 'Agua_Cielo',
    costo_unitario: 1.2, motivo: null, nota: null, creado_por_email: ADMIN, anulado_en: null, ...overrides });
const movimientos = [
    mov(1, '03', { tipo: 'compra', cantidad: 24, stock_antes: 2, stock_despues: 26, nota: 'Factura F001-23' }),
    mov(2, '04', { tipo: 'compra', cantidad: 20, stock_antes: 0, stock_despues: 20, producto_id: 2, producto_nombre: 'Galleta', costo_unitario: 0.8,
        anulado_en: '2026-10-04T15:00:00Z', anulado_por_email: ADMIN, motivo_anulacion: 'Eran 2' }),
    mov(3, '06', { tipo: 'merma', cantidad: -3, stock_antes: 26, stock_despues: 23, motivo: 'Vencido' }),
    mov(4, '07', { tipo: 'merma', cantidad: -5, stock_antes: 23, stock_despues: 18, motivo: 'Agua para la cafetera' }),
    mov(5, '08', { tipo: 'ajuste', cantidad: -2, stock_antes: 18, stock_despues: 16, nota: 'Cambio a mano del stock total' })
];

test('compras y mermas: las mermas suman a las pérdidas; el agua de la cafetera va aparte; lo anulado no suma', () => {
    const m = modelo({ movimientos });
    const r = m.resumenMovimientos;
    assert.deepEqual([r.compras, r.unidadesCompradas, r.valorCompras], [1, 24, 28.8], 'la compra anulada no cuenta');
    assert.deepEqual([r.mermas, r.unidadesMerma, r.valorPerdidas, r.valorConsumo, r.ajustes, r.anulados], [2, 8, 3.6, 6, 1, 1]);
    const p = m.perdidas;
    assert.deepEqual([p.totalMermas, p.totalConsumo], [3.6, 6]);
    assert.equal(p.totalReales, 7.8, 'bajo costo 0.60 + lotes vencidos 3.60 + mermas 3.60');
    assert.ok(m.destacados.some(d => /Compras registradas: 24 unidades, S\/ 28\.80/.test(d)));
    assert.deepEqual(plain(m.movimientos.map(x => [x.tipo, x.producto, x.cantidad, x.valor, x.estado])), [
        ['Compra', 'Agua Cielo', 24, 28.8, 'Vigente'],
        ['Compra', 'Galleta', 20, 16, 'Anulado por zzenisx1234: Eran 2'],
        ['Merma', 'Agua Cielo', -3, 3.6, 'Vigente'],
        ['Merma', 'Agua Cielo', -5, 6, 'Vigente'],
        ['Cambio a mano', 'Agua Cielo', -2, 2.4, 'Vigente']
    ]);
    const sin = modelo();
    assert.equal(sin.perdidas.totalReales, 4.2, 'sin movimientos, igual que antes');
});

test('el Excel del mes trae la hoja "Compras y mermas" y las mermas en "Pérdidas y alertas"', async () => {
    const wb = await releer(reporte.construirExcel(ExcelJS, modelo({ movimientos })));
    const ws = wb.getWorksheet('Compras y mermas');
    assert.equal(ws.getCell('A1').value, 'Compras y mermas');
    const resumenCompras = buscarFila(ws, 1, 'Compras (mercadería que entró)');
    assert.deepEqual([2, 3, 4].map(c => resumenCompras.getCell(c).value), [1, 24, 28.8]);
    assert.deepEqual([2, 3, 4].map(c => buscarFila(ws, 1, 'Mermas: agua para la cafetera (consumo del local)').getCell(c).value), [1, 5, 6]);
    const compra = buscarFila(ws, 10, 'Factura F001-23');
    assert.deepEqual([3, 4, 5, 6, 7, 9, 11, 12].map(c => compra.getCell(c).value), ['Compra', 'Agua Cielo', 24, 2, 26, 28.8, 'zzenisx1234', 'Vigente']);
    assert.equal(compra.getCell(1).value.getTime(), Date.UTC(2026, 9, 3, 9, 0), 'fecha y hora de Perú');
    const anulada = buscarFila(ws, 12, 'Anulado por zzenisx1234: Eran 2');
    assert.equal(anulada.getCell(4).value, 'Galleta');
    assert.equal(anulada.getCell(4).font.italic, true, 'lo anulado se ve en gris');
    assert.equal(buscarFila(ws, 10, 'Vencido').getCell(5).value, -3);
    assert.ok(ws.autoFilter);

    const perdidas = wb.getWorksheet('Pérdidas y alertas');
    assert.equal(buscarFila(perdidas, 1, 'Mermas registradas: vencidos, dañados u otros (a precio de compra)').getCell(4).value, 3.6);
    assert.equal(buscarFila(perdidas, 1, 'Consumo del local: agua para la cafetera (a precio de compra)').getCell(2).value, 'Consumo');
    assert.deepEqual([2, 3, 4].map(c => buscarFila(perdidas, 1, 'Vencido').getCell(c).value), ['Pérdida real', 3, 3.6]);
    let enlace = null;
    wb.getWorksheet('Resumen').eachRow(row => row.eachCell(cell => { if (cell.value?.hyperlink === "#'Compras y mermas'!A1") enlace = cell; }));
    assert.ok(enlace, 'el índice enlaza a la hoja nueva');
});

test('si no se pudieron leer las compras y mermas (falta 09), el Excel sale igual y lo dice', async () => {
    const m = modelo({ movimientos: null });
    assert.equal(m.conMovimientos, false);
    const wb = await releer(reporte.construirExcel(ExcelJS, m));
    let aviso = false;
    wb.getWorksheet('Compras y mermas').eachRow(row => { if (/No se pudieron leer las compras y mermas \(falta la actualización 09/.test(String(row.getCell(1).value))) aviso = true; });
    assert.ok(aviso);
    const vacio = await releer(reporte.construirExcel(ExcelJS, modelo()));
    let sinDatos = false;
    vacio.getWorksheet('Compras y mermas').eachRow(row => { if (row.getCell(1).value === 'No hubo compras ni mermas registradas en este periodo.') sinDatos = true; });
    assert.ok(sinDatos);
});

// --- PNP: los jefes buscaban en el Excel lo entregado a la PNP ---
const ventaPnp = { id: 105, fecha: '2026-10-14T17:00:00Z', local: 'LAS BRISAS', subtotal: 7.5, descuento: 7.5, total: 0, costo_total: 3.6, metodo_pago: 'Efectivo', efectivo: 0, yape: 0,
    estado: null, creado_por_email: 'lasbrisas_kalo@gmail.com', venta_items: [item(1, 'Agua Cielo', 3, 2.5, 1.2)] };

test('PNP en el modelo: total entregado, "PNP" como método y un destacado', () => {
    const m = modelo({ ventas: [...ventas, ventaPnp] });
    assert.deepEqual(plain(m.pnp.totales), { entregas: 1, unidades: 3, valor: 7.5, costo: 3.6 });
    assert.deepEqual(plain(m.pnp.otros.map(o => [o.id, o.descuento])), [[102, 0.5]], 'la venta 102 tuvo un descuento parcial: no es PNP');
    assert.equal(m.detalle.find(d => d.id === 105).metodo, 'PNP');
    assert.equal(m.detalle.find(d => d.id === 102).metodo, 'Yape / Plin');
    assert.ok(m.destacados.some(d => d === 'Entregado a la PNP: S/ 7.50 a precio de venta, en 1 venta (ver la hoja "PNP").'));
    assert.equal(modelo().destacados.some(d => /PNP/.test(d)), false, 'sin entregas no se menciona');
});

test('el Excel del mes trae la hoja "PNP" y en "Ventas" se puede filtrar Método = PNP', async () => {
    const wb = await releer(reporte.construirExcel(ExcelJS, modelo({ ventas: [...ventas, ventaPnp] })));
    assert.deepEqual(wb.worksheets.map(ws => ws.name).slice(5, 8), ['Pérdidas y alertas', 'PNP', 'Ventas']);

    const ventasWs = wb.getWorksheet('Ventas');
    const pnp = buscarFila(ventasWs, 1, 105);
    assert.equal(buscarFila(ventasWs, 1, 'N° venta').getCell(5).value, 'Método');
    assert.equal(pnp.getCell(5).value, 'PNP', 'el filtro de la columna Método ofrece "PNP"');
    assert.equal(pnp.getCell(5).fill.fgColor.argb, 'FFFFD84D', 'en amarillo, como el botón de la caja');
    assert.equal(pnp.getCell(5).font.bold, true);
    assert.notEqual(buscarFila(ventasWs, 1, 101).getCell(5).fill?.fgColor?.argb, 'FFFFD84D', 'las demás ventas no cambian');
    assert.ok(ventasWs.autoFilter);
    assert.match(String(ventasWs.getCell('A3').value), /filtra por "PNP"/);

    const ws = wb.getWorksheet('PNP');
    assert.equal(ws.getCell('A1').value, 'Entregado a la PNP');
    assert.equal(ws.getCell('A2').value, 'Octubre 2026 · Las Brisas');
    assert.deepEqual([
        'Entregas a la PNP (ventas)', 'Unidades entregadas', 'Valor a precio de venta (lo que no se cobró)', 'Costo para la tienda (precio de compra)'
    ].map(texto => buscarFila(ws, 1, texto).getCell(4).value), [1, 3, 7.5, 3.6]);
    assert.equal(buscarFila(ws, 1, 'Otros descuentos: 1 venta cobrada en parte (ver abajo)').getCell(4).value, 0.5);
    assert.deepEqual([4, 5, 6].map(c => buscarFila(ws, 1, 'Agua Cielo').getCell(c).value), [3, 7.5, 3.6], 'productos entregados');
    let entrega = null;
    let otro = null;
    ws.eachRow(row => {
        if (row.getCell(8).value === 105) entrega = row;
        if (row.getCell(8).value === 102) otro = row;
    });
    assert.deepEqual([3, 4, 5, 6, 7].map(c => entrega.getCell(c).value), ['3x Agua Cielo', 3, 7.5, 3.6, 'lasbrisas_kalo']);
    assert.equal(entrega.getCell(1).value.getTime(), Date.UTC(2026, 9, 14, 12, 0), 'fecha y hora de Perú');
    assert.ok(ws.autoFilter, 'cada entrega se puede filtrar por fecha');
    assert.deepEqual([3, 4, 5, 6].map(c => otro.getCell(c).value), ['2x Galleta, 3x Chicle', 2.5, 0.5, 2], 'otros descuentos: precio normal, descuento y cobrado');
    assert.equal(ws.getCell('A1').isMerged, true);

    const resumen = wb.getWorksheet('Resumen');
    assert.deepEqual(['C9', 'C10', 'C11'].map(c => resumen.getCell(c).value), ['Entregado a la PNP', 7.5, '1 venta · otros descuentos: S/ 0.50']);
    assert.equal(buscarFila(resumen, 1, 'Entregado a la PNP (100% de descuento, a precio de venta)').getCell(4).value, 7.5);
    let enlace = null;
    resumen.eachRow(row => row.eachCell(cell => { if (cell.value?.hyperlink === "#'PNP'!A1") enlace = cell; }));
    assert.ok(enlace, 'el índice enlaza a la hoja PNP');
    const perdidas = wb.getWorksheet('Pérdidas y alertas');
    assert.deepEqual([3, 4].map(c => buscarFila(perdidas, 1, 'Entregado a la PNP (100% de descuento, a precio de venta)').getCell(c).value), [1, 7.5]);
});

test('hoja PNP sin entregas y con varios meses (reporte del año)', async () => {
    const vacio = await releer(reporte.construirExcel(ExcelJS, modelo({ ventas: ventas.filter(v => v.id !== 102) })));
    const ws = vacio.getWorksheet('PNP');
    let avisos = 0;
    ws.eachRow(row => { if (/^No (se entregó nada|hubo entregas) a la PNP en este periodo\.$/.test(String(row.getCell(1).value))) avisos++; });
    assert.equal(avisos, 2);
    assert.equal(buscarFila(ws, 1, 'Entregas a la PNP (ventas)').getCell(4).value, 0);
    assert.equal(buscarFila(vacio.getWorksheet('Resumen'), 1, 'Otros descuentos (ventas cobradas en parte)'), null, 'sin otros descuentos no aparece esa línea');

    const marzo = { ...ventaPnp, id: 106, fecha: '2026-03-02T15:00:00Z' };
    const anual = await releer(reporte.construirExcel(ExcelJS, modelo({ periodo: 'anio', ventas: [...ventas, ventaPnp, marzo] })));
    const hojaAnual = anual.getWorksheet('PNP');
    assert.deepEqual([4, 5, 7].map(c => buscarFila(hojaAnual, 1, 'Marzo 2026').getCell(c).value), [3, 7.5, 1]);
    assert.deepEqual([4, 5, 7].map(c => buscarFila(hojaAnual, 1, 'Octubre 2026').getCell(c).value), [3, 7.5, 1]);
});
