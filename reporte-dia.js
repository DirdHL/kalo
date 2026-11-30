// Reporte de las ventas de UN día de un local: qué se vendió (cada producto con su
// cantidad y el stock que queda), el cierre de caja y cada venta. Sale en Excel o en
// una hoja lista para imprimir / guardar como PDF. No lleva costos ni ganancias.
import { localPorId } from "./constants.js";
import { COLOR } from "./reporte.js";
import { escapeHtml, formatMoney, roundMoney, resumirVentas, montosDeVenta, esVentaPNP, nombreCorto, parseLocalDate } from "./utils.js";

const compararNombres = new Intl.Collator('es', { sensitivity: 'base', numeric: true }).compare;
const NOMBRE_METODO = { Efectivo: 'Efectivo', Yape: 'Yape / Plin', Ambos: 'Efectivo + Yape / Plin' };
const limpiarNombre = nombre => String(nombre ?? '').replace(/_/g, ' ').trim() || 'Sin nombre';
const nombreLocal = local => localPorId(local)?.nombre || local || 'Kalo';
const hora = fecha => new Date(fecha).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });

function numeroStock(valor) {
    if (valor === null || valor === undefined || valor === '') return null;
    const n = Number(valor);
    return Number.isFinite(n) ? n : null;
}

// Stock de un producto. Un combo no tiene stock propio: son los combos que alcanzan
// con lo que queda de sus productos (null si ninguno lleva control de stock).
export function stockActual(producto, productosPorId, combos) {
    if (!producto) return null;
    const componentes = combos?.get?.(String(producto.id));
    if (!componentes?.length) return numeroStock(producto.stock);
    let alcanza = null;
    for (const { producto_id: id, cantidad } of componentes) {
        const stock = numeroStock(productosPorId.get(String(id))?.stock);
        if (stock === null || !(Number(cantidad) > 0)) continue;
        const posibles = Math.max(0, Math.floor(stock / Number(cantidad)));
        alcanza = alcanza === null ? posibles : Math.min(alcanza, posibles);
    }
    return alcanza;
}

// ventas: las del día (como las carga Historial). productos/combos: el inventario actual del local.
export function calcularReporteDia({ ventas = [], productos = [], combos = new Map(), local, dia, ahora = new Date() }) {
    const productosPorId = new Map((productos || []).map(p => [String(p.id), p]));
    const vendidos = new Map();
    for (const venta of ventas) {
        if (venta.estado === 'reembolsada' || !Array.isArray(venta.detalles)) continue; // se devolvió: no cuenta
        for (const item of venta.detalles) {
            const qty = Number(item?.qty) || 0;
            if (qty <= 0) continue;
            const id = item.id === null || item.id === undefined ? null : String(item.id);
            const clave = id ? `id:${id}` : `nombre:${limpiarNombre(item.nombre).toLowerCase()}`;
            const fila = vendidos.get(clave) || { id, producto: limpiarNombre(item.nombre), cantidad: 0, vendido: 0 };
            fila.cantidad += qty;
            fila.vendido += qty * (Number(item.precio_venta) || 0);
            vendidos.set(clave, fila);
        }
    }
    const filasProductos = [...vendidos.values()].map(fila => {
        const actual = fila.id ? productosPorId.get(fila.id) : null;
        return {
            producto: actual ? limpiarNombre(actual.nombre) : fila.producto,
            cantidad: fila.cantidad,
            vendido: roundMoney(fila.vendido),
            stock: stockActual(actual, productosPorId, combos)
        };
    }).sort((a, b) => b.cantidad - a.cantidad || compararNombres(a.producto, b.producto));

    const filasVentas = [...ventas]
        .sort((a, b) => new Date(a.fecha) - new Date(b.fecha) || (Number(a.id) || 0) - (Number(b.id) || 0))
        .map(venta => {
            const { efectivo, yape } = montosDeVenta(venta);
            const reembolsada = venta.estado === 'reembolsada';
            return {
                hora: hora(venta.fecha),
                metodo: esVentaPNP(venta) ? 'PNP' : NOMBRE_METODO[venta.metodo_pago] || venta.metodo_pago || 'Efectivo',
                productos: (Array.isArray(venta.detalles) ? venta.detalles : [])
                    .map(item => `${Number(item.qty) || 0}x ${limpiarNombre(item.nombre)}`).join(', ') || 'Sin detalles',
                yape, efectivo,
                total: roundMoney(Number(venta.total) || 0),
                descuento: roundMoney(Number(venta.descuento) || 0),
                atendio: nombreCorto(venta.creado_por_email) || '—',
                estado: reembolsada ? 'Reembolsada' : 'Completada',
                reembolsada,
                motivo: reembolsada ? String(venta.motivo_reembolso || '') : ''
            };
        });

    const fecha = parseLocalDate(dia) || ahora;
    const textoDia = fecha.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return {
        local, tienda: nombreLocal(local), dia,
        diaTexto: textoDia.charAt(0).toUpperCase() + textoDia.slice(1),
        generado: `${ahora.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' })}, ${hora(ahora)}`,
        resumen: resumirVentas(ventas),
        unidades: filasProductos.reduce((suma, fila) => suma + fila.cantidad, 0),
        productos: filasProductos,
        ventas: filasVentas
    };
}

export function nombreArchivoDia(m) {
    return `Kalo_Ventas_${m.tienda.replace(/\s+/g, '-')}_${m.dia}.xlsx`;
}

// Las tarjetas del cierre de caja, iguales en el Excel y en el PDF.
function tarjetasCierre(r) {
    return [
        ['Ventas', String(r.cantidad), `${formatMoney(r.ventas)} cobrados`],
        ['Efectivo', formatMoney(r.efectivo), 'Debe coincidir con la caja'],
        ['Yape / Plin', formatMoney(r.yape), ''],
        ['Total cobrado', formatMoney(roundMoney(r.efectivo + r.yape)), 'Efectivo + Yape / Plin'],
        ['Descuentos', formatMoney(r.descuentos), ''],
        ['Reembolsos', String(r.cantidadReembolsos), formatMoney(r.reembolsos)]
    ];
}

const textoStock = stock => (stock === null ? '—' : String(stock));

// ---------------------------------------------------------------------------
// Hoja para imprimir o guardar como PDF
// ---------------------------------------------------------------------------
export function htmlReporteDia(m) {
    const e = escapeHtml;
    const tarjetas = tarjetasCierre(m.resumen).map(([titulo, valor, detalle]) => `
        <div class="rd-card"><span>${e(titulo)}</span><strong>${e(valor)}</strong>${detalle ? `<small>${e(detalle)}</small>` : ''}</div>`).join('');
    const productos = m.productos.length
        ? m.productos.map(p => `<tr>
            <td>${e(p.producto)}</td>
            <td class="rd-num"><strong>${e(String(p.cantidad))}</strong></td>
            <td class="rd-num">${e(formatMoney(p.vendido))}</td>
            <td class="rd-num${p.stock === 0 ? ' rd-agotado' : ''}">${e(textoStock(p.stock))}</td>
        </tr>`).join('')
        + `<tr class="rd-total"><td>Total</td><td class="rd-num">${e(String(m.unidades))}</td><td class="rd-num">${e(formatMoney(roundMoney(m.productos.reduce((s, p) => s + p.vendido, 0))))}</td><td></td></tr>`
        : '<tr><td colspan="4" class="rd-vacio">No se vendió ningún producto este día.</td></tr>';
    const monto = valor => (valor > 0 ? e(formatMoney(valor)) : '—');
    const ventas = m.ventas.length
        ? m.ventas.map(v => `<tr${v.reembolsada ? ' class="rd-reembolsada"' : ''}>
            <td>${e(v.hora)}</td>
            <td>${e(v.metodo)}</td>
            <td>${e(v.productos)}</td>
            <td class="rd-num">${monto(v.yape)}</td>
            <td class="rd-num">${monto(v.efectivo)}</td>
            <td class="rd-num"><strong>${e(formatMoney(v.total))}</strong></td>
            <td class="rd-num">${monto(v.descuento)}</td>
            <td>${e(v.atendio)}</td>
            <td>${e(v.estado)}${v.motivo ? `<br><small>${e(v.motivo)}</small>` : ''}</td>
        </tr>`).join('')
        : '<tr><td colspan="9" class="rd-vacio">No hubo ventas este día.</td></tr>';
    return `
        <header class="rd-header">
            <h1>Ventas del día · ${e(m.tienda)}</h1>
            <p>${e(m.diaTexto)}</p>
        </header>
        <section class="rd-cards">${tarjetas}</section>
        <h2>Productos vendidos <small>${e(String(m.unidades))} ${m.unidades === 1 ? 'unidad' : 'unidades'}</small></h2>
        <table class="rd-table rd-productos">
            <thead><tr><th>Producto</th><th class="rd-num">Cantidad</th><th class="rd-num">Vendido</th><th class="rd-num">Stock ahora</th></tr></thead>
            <tbody>${productos}</tbody>
        </table>
        <p class="rd-nota">"Vendido" es el precio de lista, antes de descuentos. "Stock ahora" es lo que queda al imprimir.</p>
        <h2>Detalle de cada venta</h2>
        <table class="rd-table rd-ventas">
            <thead><tr><th>Hora</th><th>Método</th><th>Productos</th><th class="rd-num">Yape / Plin</th><th class="rd-num">Efectivo</th><th class="rd-num">Total</th><th class="rd-num">Desc.</th><th>Atendió</th><th>Estado</th></tr></thead>
            <tbody>${ventas}</tbody>
        </table>
        <footer class="rd-footer">Kalo · ${e(m.tienda)} · Generado el ${e(m.generado)}</footer>`;
}

// ---------------------------------------------------------------------------
// Excel (ExcelJS)
// ---------------------------------------------------------------------------
const borde = { style: 'thin', color: { argb: COLOR.borde } };
const BORDES = { top: borde, left: borde, bottom: borde, right: borde };
const relleno = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const fuente = (extra = {}) => ({ name: 'Calibri', size: 11, color: { argb: COLOR.texto }, ...extra });
const MONEDA = '"S/" #,##0.00';
const MONEDA_O_RAYA = '"S/" #,##0.00;-"S/" #,##0.00;"—"'; // un 0 se ve "—", como en Historial

function hoja(wb, nombre, m, anchos, filaEncabezado, horizontal) {
    const ws = wb.addWorksheet(nombre, {
        properties: { tabColor: { argb: COLOR.teal } },
        views: [{ state: 'frozen', ySplit: filaEncabezado, showGridLines: false }],
        pageSetup: {
            paperSize: 9, orientation: horizontal ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
            horizontalCentered: true, printTitlesRow: `${filaEncabezado}:${filaEncabezado}`,
            margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.3, footer: 0.3 }
        },
        headerFooter: { oddFooter: `&L&9Kalo · ${m.tienda} · ${m.dia}&R&9Página &P de &N` }
    });
    ws.columns = anchos.map(width => ({ width }));
    const ultima = anchos.length;
    ws.mergeCells(1, 1, 1, ultima);
    const titulo = ws.getCell(1, 1);
    titulo.value = `Ventas del día · ${m.tienda}`;
    titulo.font = fuente({ size: 18, bold: true, color: { argb: COLOR.blanco } });
    titulo.fill = relleno(COLOR.verde);
    titulo.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 36;
    ws.mergeCells(2, 1, 2, ultima);
    const sub = ws.getCell(2, 1);
    sub.value = `${m.diaTexto} · Generado el ${m.generado}`;
    sub.font = fuente({ color: { argb: COLOR.blanco } });
    sub.fill = relleno(COLOR.teal);
    sub.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(2).height = 22;
    return ws;
}

function encabezado(ws, fila, textos, numericas) {
    const row = ws.getRow(fila);
    textos.forEach((texto, i) => {
        const c = row.getCell(i + 1);
        c.value = texto;
        c.font = fuente({ bold: true, color: { argb: COLOR.blanco } });
        c.fill = relleno(COLOR.teal);
        c.border = { ...BORDES, bottom: { style: 'medium', color: { argb: COLOR.ambar } } };
        c.alignment = { vertical: 'middle', horizontal: numericas.includes(i) ? 'center' : 'left', indent: numericas.includes(i) ? 0 : 1, wrapText: true };
    });
    row.height = 26;
}

function celda(c, valor, { numFmt, negrita = false, centro = false, fondo = null, color = null, ajustar = false } = {}) {
    c.value = valor;
    if (numFmt) c.numFmt = numFmt;
    c.font = fuente({ bold: negrita, ...(color ? { color: { argb: color } } : {}) });
    c.alignment = { vertical: 'middle', horizontal: centro ? 'center' : numFmt ? 'right' : 'left', indent: centro || numFmt ? 0 : 1, wrapText: ajustar };
    c.border = BORDES;
    if (fondo) c.fill = relleno(fondo);
}

export function construirExcelDia(ExcelJS, m) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kalo';
    wb.company = 'Kalo';
    wb.title = `Ventas del día ${m.tienda} ${m.dia}`;

    // Hoja 1: cierre de caja (un dato por fila) + productos vendidos con su stock.
    const tarjetas = tarjetasCierre(m.resumen);
    const FILA_PRODUCTOS = 4 + tarjetas.length + 1;
    const ws = hoja(wb, 'Resumen del día', m, [44, 16, 16, 16], FILA_PRODUCTOS, false);
    ws.getRow(3).height = 8;
    tarjetas.forEach(([titulo, valor, detalle], i) => {
        const fila = 4 + i;
        const total = titulo === 'Total cobrado';
        const fondo = total ? COLOR.verdeOkClaro : COLOR.crema;
        const t = ws.getCell(fila, 1);
        t.value = titulo;
        t.font = fuente({ bold: total });
        t.alignment = { vertical: 'middle', indent: 1 };
        const v = ws.getCell(fila, 2);
        v.value = valor;
        v.font = fuente({ size: 13, bold: true, color: { argb: total ? COLOR.verdeOk : COLOR.texto } });
        v.alignment = { vertical: 'middle', horizontal: 'right' };
        ws.mergeCells(fila, 3, fila, 4);
        const d = ws.getCell(fila, 3);
        d.value = detalle;
        d.font = fuente({ size: 9, italic: true, color: { argb: COLOR.gris } });
        d.alignment = { vertical: 'middle', indent: 1 };
        for (const c of [t, v, d]) {
            c.fill = relleno(fondo);
            c.border = BORDES;
        }
        ws.getRow(fila).height = 22;
    });
    ws.getRow(FILA_PRODUCTOS - 1).height = 12;
    encabezado(ws, FILA_PRODUCTOS, ['Producto vendido', 'Cantidad', 'Vendido', 'Stock ahora'], [1, 2, 3]);
    if (!m.productos.length) {
        ws.mergeCells(FILA_PRODUCTOS + 1, 1, FILA_PRODUCTOS + 1, 4);
        celda(ws.getCell(FILA_PRODUCTOS + 1, 1), 'No se vendió ningún producto este día.', { color: COLOR.gris });
    }
    m.productos.forEach((p, idx) => {
        const r = ws.getRow(FILA_PRODUCTOS + 1 + idx);
        r.height = 20;
        const fondo = idx % 2 === 1 ? COLOR.cebra : null;
        celda(r.getCell(1), p.producto, { fondo });
        celda(r.getCell(2), p.cantidad, { numFmt: '#,##0', negrita: true, centro: true, fondo });
        celda(r.getCell(3), p.vendido, { numFmt: MONEDA, fondo });
        celda(r.getCell(4), p.stock === null ? '—' : p.stock, {
            numFmt: p.stock === null ? undefined : '#,##0', centro: true, negrita: p.stock === 0,
            fondo: p.stock === 0 ? COLOR.rojoClaro : fondo, color: p.stock === 0 ? COLOR.rojo : p.stock === null ? COLOR.grisClaro : null
        });
    });
    if (m.productos.length) {
        const fin = FILA_PRODUCTOS + m.productos.length;
        const total = ws.getRow(fin + 1);
        celda(total.getCell(1), 'Total', { negrita: true, fondo: COLOR.tealClaro });
        celda(total.getCell(2), m.unidades, { numFmt: '#,##0', negrita: true, centro: true, fondo: COLOR.tealClaro });
        celda(total.getCell(3), roundMoney(m.productos.reduce((s, p) => s + p.vendido, 0)), { numFmt: MONEDA, negrita: true, fondo: COLOR.tealClaro });
        celda(total.getCell(4), '', { fondo: COLOR.tealClaro });
        total.height = 22;
        ws.mergeCells(fin + 3, 1, fin + 3, 4);
        const nota = ws.getCell(fin + 3, 1);
        nota.value = '"Vendido" es el precio de lista, antes de descuentos. "Stock ahora" es lo que quedaba al descargar este archivo.';
        nota.font = fuente({ size: 9, italic: true, color: { argb: COLOR.gris } });
        nota.alignment = { wrapText: true };
        ws.getRow(fin + 3).height = 28;
    }

    // Hoja 2: cada venta.
    const FILA_VENTAS = 4;
    const wv = hoja(wb, 'Cada venta', m, [12, 22, 52, 13, 13, 13, 12, 16, 18], FILA_VENTAS, true);
    wv.getRow(3).height = 8;
    encabezado(wv, FILA_VENTAS, ['Hora', 'Método', 'Productos', 'Yape / Plin', 'Efectivo', 'Total', 'Descuento', 'Atendió', 'Estado'], [0, 3, 4, 5, 6]);
    if (!m.ventas.length) {
        wv.mergeCells(FILA_VENTAS + 1, 1, FILA_VENTAS + 1, 9);
        celda(wv.getCell(FILA_VENTAS + 1, 1), 'No hubo ventas este día.', { color: COLOR.gris });
    }
    m.ventas.forEach((v, idx) => {
        const r = wv.getRow(FILA_VENTAS + 1 + idx);
        const fondo = v.reembolsada ? COLOR.rojoClaro : idx % 2 === 1 ? COLOR.cebra : null;
        const gris = v.reembolsada ? COLOR.gris : null;
        celda(r.getCell(1), v.hora, { centro: true, fondo, color: gris });
        celda(r.getCell(2), v.metodo, { fondo, color: gris });
        celda(r.getCell(3), v.productos, { fondo, color: gris, ajustar: true });
        celda(r.getCell(4), v.yape, { numFmt: MONEDA_O_RAYA, fondo, color: gris });
        celda(r.getCell(5), v.efectivo, { numFmt: MONEDA_O_RAYA, fondo, color: gris });
        celda(r.getCell(6), v.total, { numFmt: MONEDA, negrita: true, fondo, color: gris });
        celda(r.getCell(7), v.descuento, { numFmt: MONEDA_O_RAYA, fondo, color: gris });
        celda(r.getCell(8), v.atendio, { fondo, color: gris });
        celda(r.getCell(9), v.motivo ? `${v.estado}: ${v.motivo}` : v.estado, { fondo, color: v.reembolsada ? COLOR.rojo : COLOR.verdeOk, ajustar: true });
    });
    if (m.ventas.length) {
        wv.autoFilter = { from: { row: FILA_VENTAS, column: 1 }, to: { row: FILA_VENTAS + m.ventas.length, column: 9 } };
    }
    return wb;
}
