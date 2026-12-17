const test = require('node:test');
const assert = require('node:assert/strict');
const { utils, plain } = require('./helpers.cjs');

const u = utils();

function withTimezone(tz, fn) {
    const previous = process.env.TZ;
    process.env.TZ = tz;
    try {
        return fn();
    } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
    }
}

test('escapeHtml neutraliza HTML y acepta cualquier valor', () => {
    assert.equal(u.escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    assert.equal(u.escapeHtml("O'Brien & Co"), 'O&#39;Brien &amp; Co');
    assert.equal(u.escapeHtml(null), '');
    assert.equal(u.escapeHtml(undefined), '');
    assert.equal(u.escapeHtml(12.5), '12.5');
});

test('formatMoney y roundMoney', () => {
    assert.equal(u.formatMoney(2.5), 'S/ 2.50');
    assert.equal(u.formatMoney('abc'), 'S/ 0.00');
    assert.equal(u.roundMoney(0.1 + 0.2), 0.3);
    assert.equal(u.roundMoney(1.005), 1.01);
});

test('las fechas de vencimiento se leen en hora local (un lote que vence hoy no está vencido)', () => {
    withTimezone('America/Lima', () => {
        const date = u.parseLocalDate('2026-11-04');
        assert.equal(date.getFullYear(), 2026);
        assert.equal(date.getMonth(), 10);
        assert.equal(date.getDate(), 4);
        assert.equal(u.parseLocalDate('mañana'), null);

        const now = new Date(2026, 10, 4, 18, 30);
        assert.equal(u.estadoVencimiento('2026-11-04', now), 'por-vencer');
        assert.equal(u.estadoVencimiento('2026-11-03', now), 'vencido');
        assert.equal(u.estadoVencimiento('2026-12-04', now), 'por-vencer');
        assert.equal(u.estadoVencimiento('2026-12-05', now), 'ok');
        assert.equal(u.estadoVencimiento('', now), null);
    });
});

test('rangos de mes y de día en hora local con fin excluido', () => {
    withTimezone('America/Lima', () => {
        const month = u.monthRange('2026-10');
        assert.equal(month.start.toISOString(), '2026-10-01T05:00:00.000Z');
        assert.equal(month.end.toISOString(), '2026-11-01T05:00:00.000Z');
        const day = u.dayRange('2026-12-31');
        assert.equal(day.start.toISOString(), '2026-12-31T05:00:00.000Z');
        assert.equal(day.end.toISOString(), '2027-01-01T05:00:00.000Z');
        assert.equal(u.monthRange('2026-13x'), null);
        assert.equal(u.toMonthInputValue(new Date(2026, 0, 5)), '2026-01');
        assert.equal(u.toDateInputValue(new Date(2026, 0, 5)), '2026-01-05');
    });
});

test('fetchAll trae todas las páginas aunque haya más de 1000 filas', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1 }));
    const ranges = [];
    const buildQuery = () => ({
        range: async (from, to) => {
            ranges.push([from, to]);
            return { data: rows.slice(from, to + 1), error: null };
        }
    });
    const result = await u.fetchAll(buildQuery);
    assert.equal(result.length, 2500);
    assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]]);

    const exact = Array.from({ length: 1000 }, (_, i) => ({ id: i }));
    const exactRanges = [];
    const all = await u.fetchAll(() => ({ range: async (from, to) => { exactRanges.push(from); return { data: exact.slice(from, to + 1), error: null }; } }));
    assert.equal(all.length, 1000);
    assert.equal(exactRanges.length, 2, 'pide una página más para confirmar que no hay más filas');

    await assert.rejects(u.fetchAll(() => ({ range: async () => ({ data: null, error: new Error('sin red') }) })), /sin red/);
});

test('describeError traduce los errores comunes', () => {
    assert.match(u.describeError({ code: 'PGRST202', message: 'Could not find the function public.registrar_venta' }), /actualización de seguridad/);
    assert.match(u.describeError({ message: 'column productos.activo does not exist' }), /actualización de seguridad/);
    assert.match(u.describeError(new TypeError('Failed to fetch')), /conexión/);
    assert.match(u.describeError({ code: '42501', message: 'new row violates row-level security policy for table "productos"' }), /permiso/);
    assert.equal(u.describeError({ code: '42501', message: 'No tienes permiso para vender en LOS PINOS.' }), 'No tienes permiso para vender en LOS PINOS.');
    assert.match(u.describeError({ message: 'violates check constraint "productos_stock_no_negativo"' }), /stock no puede ser negativo/);
    assert.equal(u.describeError({ message: 'Stock insuficiente para Agua. Disponible: 2.' }), 'Stock insuficiente para Agua. Disponible: 2.');
});

test('el stock requerido cuenta los componentes de los combos', () => {
    const combos = new Map([['9', [{ producto_id: '1', cantidad: 2 }, { producto_id: '2', cantidad: 1 }]]]);
    const cart = [{ id: 1, qty: 1 }, { id: 9, qty: 2 }, { id: 3, qty: 4 }];
    assert.deepEqual(plain([...u.stockRequerido(cart, combos)]), [['1', 5], ['2', 2], ['3', 4]]);

    const products = new Map([
        ['1', { id: 1, nombre: 'Agua', stock: 5 }],
        ['2', { id: 2, nombre: 'Galleta', stock: 1 }],
        ['3', { id: 3, nombre: 'Chicle', stock: null }]
    ]);
    assert.deepEqual(plain(u.faltanteDeStock(cart, combos, products)), { nombre: 'Galleta', disponible: 1, requerido: 2 });
    assert.equal(u.faltanteDeStock([{ id: 1, qty: 5 }, { id: 3, qty: 99 }], combos, products), null);
    assert.equal(u.faltanteDeStock([{ id: 7, qty: 1 }], combos, products).nombre, 'un producto del combo');
});

test('resumirVentas separa reembolsos y reparte efectivo/Yape (también ventas antiguas)', () => {
    const r = u.resumirVentas([
        { total: 10, descuento: 1, costo_total: 4, efectivo: 10, yape: 0, metodo_pago: 'Efectivo' },
        { total: 6, descuento: 0, costo_total: 2, efectivo: 2, yape: 4, metodo_pago: 'Ambos' },
        { total: 5, descuento: 0, costo_total: 1, efectivo: null, yape: null, metodo_pago: 'Yape' },
        { total: 3, descuento: 0, costo_total: 1, efectivo: null, yape: null, metodo_pago: 'Efectivo' },
        { total: 8, descuento: 0, costo_total: 3, efectivo: 8, yape: 0, estado: 'reembolsada' }
    ]);
    assert.deepEqual(plain(r), {
        cantidad: 4, ventas: 24, descuentos: 1, costo: 8, efectivo: 15, yape: 9,
        reembolsos: 8, cantidadReembolsos: 1, margen: 16
    });
});

test('ventasPorDia agrupa por día local sin contar reembolsos', () => {
    withTimezone('America/Lima', () => {
        const dias = u.ventasPorDia([
            { fecha: '2026-11-04T04:30:00Z', total: 10, costo_total: 4, descuento: 1 },
            { fecha: '2026-11-04T15:00:00Z', total: 5, costo_total: 2, descuento: 0 },
            { fecha: '2026-11-04T16:00:00Z', total: 50, costo_total: 2, descuento: 0, estado: 'reembolsada' }
        ]);
        assert.deepEqual(plain([...dias]), [
            ['2026-11-03', { cantidad: 1, ventas: 10, margen: 6, descuentos: 1 }],
            ['2026-11-04', { cantidad: 1, ventas: 5, margen: 3, descuentos: 0 }]
        ]);
    });
});

test('puedeReembolsar sigue la misma regla que la base de datos: solo el admin', () => {
    const now = Date.parse('2026-11-04T15:00:00Z');
    const venta = minutos => ({ local: 'LAS BRISAS', fecha: new Date(now - minutos * 60000).toISOString() });
    const cajero = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false };
    const admin = { rol: 'admin', local: null, esAdmin: true };
    assert.equal(u.puedeReembolsar(venta(1), cajero), false, 'la vendedora no reembolsa ni una venta recién cobrada');
    assert.equal(u.puedeReembolsar(venta(60 * 24 * 30), admin), true);
    assert.equal(u.puedeReembolsar({ ...venta(1), local: 'LOS PINOS' }, admin), true);
    assert.equal(u.puedeReembolsar({ ...venta(1), estado: 'reembolsada' }, admin), false);
    assert.equal(u.puedeReembolsar(venta(1), { rol: 'admin', esAdmin: false }), false, 'admin sin 2FA cuando es obligatorio');
    assert.equal(u.puedeReembolsar(venta(1), null), false);
});

test('resumenProductos y nombreCorto', () => {
    assert.equal(u.resumenProductos([{ qty: 2, nombre: 'Agua_Cielo' }, { qty: 1, nombre: 'Galleta' }]), '2x Agua Cielo, 1x Galleta');
    assert.equal(u.resumenProductos(null), 'Sin detalles');
    assert.equal(u.nombreCorto('lasbrisas_kalo@gmail.com'), 'lasbrisas_kalo');
    assert.equal(u.nombreCorto(null), '');
});

test('normalizarCodigoYape: quita espacios, conserva ceros y rechaza lo que no es un código', () => {
    assert.equal(u.normalizarCodigoYape(' 418 '), '418');
    assert.equal(u.normalizarCodigoYape('0012 3456'), '00123456');
    assert.equal(u.normalizarCodigoYape('AB-123'), 'AB-123');
    for (const malo of ['', '12', null, undefined, '4'.repeat(31), '<b>418</b>', '41.8', '418;']) {
        assert.equal(u.normalizarCodigoYape(malo), null, String(malo));
    }
});

test('funcionFaltante reconoce cuando falta un SQL en la base', () => {
    assert.equal(u.funcionFaltante({ code: 'PGRST202', message: '' }), true);
    assert.equal(u.funcionFaltante({ message: 'Could not find the function public.registrar_merma' }), true);
    assert.equal(u.funcionFaltante({ code: '42501', message: 'Solo el administrador' }), false);
    assert.equal(u.funcionFaltante(null), false);
});

test('resumirMovimientos separa compras, mermas (pérdida y consumo), cambios a mano y anulados', () => {
    const r = u.resumirMovimientos([
        { tipo: 'compra', cantidad: 24, costo_unitario: 1.2 },
        { tipo: 'compra', cantidad: 10, costo_unitario: 1, anulado_en: '2026-12-01T10:00:00Z' },
        { tipo: 'merma', cantidad: -3, costo_unitario: 1.2, motivo: 'Vencido' },
        { tipo: 'merma', cantidad: -1, costo_unitario: 2, motivo: 'Vencido' },
        { tipo: 'merma', cantidad: -5, costo_unitario: 0.9, motivo: 'Agua para la cafetera' },
        { tipo: 'ajuste', cantidad: 7, costo_unitario: 1 }
    ]);
    assert.deepEqual([r.compras, r.unidadesCompradas, r.valorCompras], [1, 24, 28.8]);
    assert.deepEqual([r.mermas, r.unidadesMerma, r.valorMermas, r.valorPerdidas, r.valorConsumo], [3, 9, 10.1, 5.6, 4.5]);
    assert.deepEqual([r.ajustes, r.anulados], [1, 1]);
    assert.deepEqual(plain(r.porMotivo), [
        { motivo: 'Vencido', registros: 2, unidades: 4, valor: 5.6, consumo: false },
        { motivo: 'Agua para la cafetera', registros: 1, unidades: 5, valor: 4.5, consumo: true }
    ]);
    assert.equal(u.resumirMovimientos([]).valorCompras, 0);
});

test('detalleMovimiento deja cada registro listo para mostrar', () => {
    const d = u.detalleMovimiento({ id: 3, fecha: '2026-12-03T14:00:00Z', tipo: 'merma', producto_nombre: 'Agua_Cielo', cantidad: -3,
        stock_antes: 26, stock_despues: 23, costo_unitario: 1.2, motivo: 'Vencido', nota: 'Lote de octubre', creado_por_email: 'zzenisx1234@gmail.com' });
    assert.deepEqual(plain({ ...d, fecha: d.fecha.toISOString() }), {
        id: 3, fecha: '2026-12-03T14:00:00.000Z', tipo: 'Merma', producto: 'Agua Cielo', cantidad: -3, antes: 26, despues: 23,
        costoUnit: 1.2, valor: 3.6, detalle: 'Vencido · Lote de octubre', registro: 'zzenisx1234', anulado: false, anulable: true, estado: 'Vigente'
    });
    const ajuste = u.detalleMovimiento({ tipo: 'ajuste', cantidad: 2, stock_antes: null, stock_despues: 2 });
    assert.deepEqual([ajuste.tipo, ajuste.anulable, ajuste.antes], ['Cambio a mano', false, null]);
    const anulado = u.detalleMovimiento({ tipo: 'compra', cantidad: 5, anulado_en: '2026-12-03T15:00:00Z', anulado_por_email: 'nuevohorizonte@gmail.com', motivo_anulacion: 'Eran 2' });
    assert.deepEqual([anulado.anulable, anulado.estado], [false, 'Anulado por nuevohorizonte: Eran 2']);
});

test('resumirPnp: lo entregado a la PNP aparte de los otros descuentos, sin reembolsadas ni ventas normales', () => {
    const item = (producto_id, nombre, cantidad, precio_unitario, costo_unitario) => ({ producto_id, nombre, cantidad, precio_unitario, costo_unitario });
    const ventas = [
        // PNP de diciembre (llega primero pero es la más nueva)
        { id: 5, fecha: '2026-12-02T15:00:00Z', subtotal: 7, descuento: 7, total: 0, costo_total: 3.4, creado_por_email: 'lasbrisas_kalo@gmail.com',
            venta_items: [item(1, 'Agua_Cielo', 2, 2.5, 1.2), item(2, 'Galleta', 1, 2, 1)] },
        // PNP de noviembre, venta antigua: solo tiene detalles
        { id: 3, fecha: '2026-11-03T15:00:00Z', subtotal: null, descuento: 5, total: 0, costo_total: 2.4, creado_por_email: null,
            detalles: [{ id: 1, nombre: 'Agua Cielo', qty: 2, precio_venta: 2.5, precio_compra: 1.2 }] },
        // descuento parcial, de cuando la caja tenía 25 %, 50 %...
        { id: 2, fecha: '2026-11-01T15:00:00Z', subtotal: 10, descuento: 2.5, total: 7.5, costo_total: 4, creado_por_email: 'caja1@kalo.pe',
            venta_items: [item(3, 'Chicle', 20, 0.5, 0.2)] },
        // PNP reembolsada: los productos volvieron al stock
        { id: 4, fecha: '2026-11-20T15:00:00Z', subtotal: 2.5, descuento: 2.5, total: 0, costo_total: 1.2, estado: 'reembolsada',
            venta_items: [item(1, 'Agua Cielo', 1, 2.5, 1.2)] },
        { id: 1, fecha: '2026-11-01T14:00:00Z', subtotal: 5, descuento: 0, total: 5, costo_total: 2, venta_items: [item(1, 'Agua Cielo', 2, 2.5, 1.2)] }
    ];
    const r = u.resumirPnp(ventas);
    assert.deepEqual(plain(r.totales), { entregas: 2, unidades: 5, valor: 12, costo: 5.8 });
    assert.deepEqual(plain(r.entregas.map(e => [e.id, e.productos, e.unidades, e.valor, e.costo, e.vendedora])), [
        [3, '2x Agua Cielo', 2, 5, 2.4, '—'],
        [5, '2x Agua Cielo, 1x Galleta', 3, 7, 3.4, 'lasbrisas_kalo']
    ], 'en orden de fecha');
    assert.deepEqual(plain(r.productos), [
        { producto: 'Agua Cielo', unidades: 4, valor: 10, costo: 4.8 },
        { producto: 'Galleta', unidades: 1, valor: 2, costo: 1 }
    ], 'el mismo producto suma aunque una de las ventas sea antigua');
    assert.deepEqual(plain(r.porMes), [
        { clave: '2026-11', entregas: 1, unidades: 2, valor: 5, costo: 2.4 },
        { clave: '2026-12', entregas: 1, unidades: 3, valor: 7, costo: 3.4 }
    ]);
    assert.deepEqual(plain(r.otros.map(e => [e.id, e.subtotal, e.descuento, e.cobrado, e.vendedora])), [[2, 10, 2.5, 7.5, 'caja1']]);
    assert.deepEqual(plain(r.totalOtros), { ventas: 1, unidades: 20, subtotal: 10, descuento: 2.5, cobrado: 7.5 });

    const nada = u.resumirPnp([]);
    assert.deepEqual(plain(nada.totales), { entregas: 0, unidades: 0, valor: 0, costo: 0 });
    assert.deepEqual([nada.entregas.length, nada.productos.length, nada.porMes.length, nada.otros.length], [0, 0, 0, 0]);
    assert.equal(u.resumirPnp(undefined).totales.entregas, 0);
});

test('coincideBusqueda busca por palabras en nombre o código, sin tildes ni mayúsculas', () => {
    const oreo = { nombre: 'Galleta Oreo 36g', codigo: '7750123' };
    assert.equal(u.coincideBusqueda(oreo, ''), true);
    assert.equal(u.coincideBusqueda(oreo, '   '), true);
    assert.equal(u.coincideBusqueda(oreo, 'oreo GALL'), true);
    assert.equal(u.coincideBusqueda(oreo, '7750'), true);
    assert.equal(u.coincideBusqueda(oreo, 'oreo agua'), false);
    assert.equal(u.coincideBusqueda({ nombre: 'Plátano frito', codigo: null }, 'platano'), true);
    assert.equal(u.coincideBusqueda({ nombre: 'Platano' }, 'plátano'), true);
    assert.equal(u.coincideBusqueda(null, 'x'), false);
});
