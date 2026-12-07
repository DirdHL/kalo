// Reporte de las ventas de UN día de un local: qué se vendió (cada producto con su
// cantidad y el stock que queda), el cierre de caja y cada venta. Sale en Excel o en
// PDF; los dos se descargan directo. Solo para el admin, por eso incluye la ganancia.
import { localPorId } from "./constants.js";
import { COLOR } from "./reporte.js";
import { formatMoney, roundMoney, resumirVentas, montosDeVenta, esVentaPNP, nombreCorto, parseLocalDate } from "./utils.js";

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

// Productos de una venta con su costo: de venta_items (guarda el costo de ese momento) o,
// en ventas antiguas sin esa tabla, de detalles (sin costo).
function itemsDeVenta(venta) {
    const limpiarId = id => (id === null || id === undefined ? null : String(id));
    if (Array.isArray(venta.venta_items) && venta.venta_items.length) {
        return venta.venta_items.map(item => ({
            id: limpiarId(item.producto_id), nombre: limpiarNombre(item.nombre), cantidad: Number(item.cantidad) || 0,
            precio: Number(item.precio_unitario) || 0, costo: Number(item.costo_unitario) || 0
        }));
    }
    return (Array.isArray(venta.detalles) ? venta.detalles : []).map(item => ({
        id: limpiarId(item?.id), nombre: limpiarNombre(item?.nombre), cantidad: Number(item?.qty) || 0,
        precio: Number(item?.precio_venta) || 0, costo: Number(item?.precio_compra) || 0
    }));
}

// ventas: las del día con costo_total y venta_items. productos/combos: el inventario actual del local.
export function calcularReporteDia({ ventas = [], productos = [], combos = new Map(), local, dia, ahora = new Date() }) {
    const productosPorId = new Map((productos || []).map(p => [String(p.id), p]));
    const vendidos = new Map();
    for (const venta of ventas) {
        if (venta.estado === 'reembolsada') continue; // se devolvió: no cuenta
        for (const item of itemsDeVenta(venta)) {
            if (item.cantidad <= 0) continue;
            const clave = item.id ? `id:${item.id}` : `nombre:${item.nombre.toLowerCase()}`;
            const fila = vendidos.get(clave) || { id: item.id, producto: item.nombre, cantidad: 0, vendido: 0, costo: 0 };
            fila.cantidad += item.cantidad;
            fila.vendido += item.cantidad * item.precio;
            fila.costo += item.cantidad * item.costo;
            vendidos.set(clave, fila);
        }
    }
    const filasProductos = [...vendidos.values()].map(fila => {
        const actual = fila.id ? productosPorId.get(fila.id) : null;
        return {
            producto: actual ? limpiarNombre(actual.nombre) : fila.producto,
            cantidad: fila.cantidad,
            vendido: roundMoney(fila.vendido),
            ganancia: roundMoney(fila.vendido - fila.costo),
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
                // Código de la operación de Yape / Plin (texto: conserva los ceros de adelante).
                codigoYape: yape > 0 && venta.codigo_yape ? String(venta.codigo_yape) : '',
                total: roundMoney(Number(venta.total) || 0),
                descuento: roundMoney(Number(venta.descuento) || 0),
                // Lo cobrado menos lo que costó la mercadería; una reembolsada no deja ganancia.
                ganancia: reembolsada ? null : roundMoney((Number(venta.total) || 0) - (Number(venta.costo_total) || 0)),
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
        vendidoProductos: roundMoney(filasProductos.reduce((suma, fila) => suma + fila.vendido, 0)),
        gananciaProductos: roundMoney(filasProductos.reduce((suma, fila) => suma + fila.ganancia, 0)),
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
        ['Ganancia', formatMoney(r.margen), 'Cobrado menos costo'],
        ['Descuentos', formatMoney(r.descuentos), ''],
        ['Reembolsos', String(r.cantidadReembolsos), formatMoney(r.reembolsos)]
    ];
}

// ---------------------------------------------------------------------------
// PDF (jsPDF + jspdf-autotable), A4 vertical, se descarga directo
// ---------------------------------------------------------------------------
export const RGB = {
    verde: [35, 62, 58], teal: [6, 97, 91], tealClaro: [216, 232, 228], ambar: [242, 182, 95], crema: [249, 244, 233],
    cebra: [244, 247, 243], gris: [91, 107, 100], borde: [201, 211, 201], rojo: [180, 35, 24], rojoClaro: [253, 236, 236],
    verdeOk: [8, 127, 102], verdeOkClaro: [230, 244, 239], texto: [24, 44, 41], blanco: [255, 255, 255]
};
// Las fuentes del PDF no traen los espacios especiales que usa la hora ("p. m.").
export const pdfTexto = valor => String(valor ?? '').replace(/[\u00a0\u202f\u2007]/g, ' ');
const montoORaya = valor => (valor > 0 ? formatMoney(valor) : '—');

export function nombrePdfDia(m) {
    return nombreArchivoDia(m).replace(/\.xlsx$/, '.pdf');
}

export function construirPdfDia(jsPDF, autoTable, m) {
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    doc.setProperties({ title: `Ventas del día ${m.tienda} ${m.dia}`, creator: 'Kalo' });
    const ancho = doc.internal.pageSize.getWidth();
    const alto = doc.internal.pageSize.getHeight();
    const M = 12; // margen
    const util = ancho - M * 2;
    const fuente = (estilo, tamano, color) => {
        doc.setFont('helvetica', estilo);
        doc.setFontSize(tamano);
        doc.setTextColor(...color);
    };

    // Encabezado
    doc.setFillColor(...RGB.verde);
    doc.roundedRect(M, M, util, 19, 2, 2, 'F');
    fuente('bold', 16, RGB.blanco);
    doc.text(pdfTexto(`Ventas del día · ${m.tienda}`), M + 5, M + 8.5);
    fuente('normal', 10, RGB.tealClaro);
    doc.text(pdfTexto(m.diaTexto), M + 5, M + 15);

    // Cierre de caja: 6 tarjetas en una fila
    const tarjetas = tarjetasCierre(m.resumen);
    const gap = 2;
    const colorTarjeta = (titulo, valor) => (titulo === 'Ganancia' && valor.includes('-') ? RGB.rojo
        : titulo === 'Total cobrado' || titulo === 'Ganancia' ? RGB.verdeOk : RGB.texto);
    const anchoTarjeta = (util - gap * (tarjetas.length - 1)) / tarjetas.length;
    const yT = M + 23;
    tarjetas.forEach(([titulo, valor, detalle], i) => {
        const x = M + i * (anchoTarjeta + gap);
        const total = titulo === 'Total cobrado' || titulo === 'Ganancia';
        doc.setFillColor(...(total ? RGB.verdeOkClaro : RGB.crema));
        doc.setDrawColor(...RGB.borde);
        doc.setLineWidth(0.2);
        doc.roundedRect(x, yT, anchoTarjeta, 19, 1.5, 1.5, 'FD');
        fuente('normal', 7.5, RGB.gris);
        doc.text(pdfTexto(titulo), x + 2.5, yT + 4.5);
        // El monto se achica si no entra en la tarjeta.
        let tamano = 11.5;
        fuente('bold', tamano, colorTarjeta(titulo, valor));
        while (tamano > 7 && doc.getTextWidth(pdfTexto(valor)) > anchoTarjeta - 4) doc.setFontSize(tamano -= 0.5);
        doc.text(pdfTexto(valor), x + 2.5, yT + 10.5);
        if (detalle) {
            fuente('normal', 6.5, RGB.gris);
            doc.text(doc.splitTextToSize(pdfTexto(detalle), anchoTarjeta - 4).slice(0, 2), x + 2.5, yT + 14.5);
        }
    });

    const titulo = (texto, y, extra = '') => {
        fuente('bold', 12.5, RGB.teal);
        doc.text(pdfTexto(texto), M, y);
        if (extra) {
            const w = doc.getTextWidth(pdfTexto(texto));
            fuente('normal', 9.5, RGB.gris);
            doc.text(pdfTexto(extra), M + w + 2.5, y);
        }
        doc.setDrawColor(...RGB.ambar);
        doc.setLineWidth(0.6);
        doc.line(M, y + 1.8, ancho - M, y + 1.8);
        doc.setLineWidth(0.2);
    };
    const derecha = { halign: 'right' };
    const vacio = (texto, columnas) => [[{ content: texto, colSpan: columnas, styles: { halign: 'center', textColor: RGB.gris, fontStyle: 'italic' } }]];
    const estiloTabla = {
        theme: 'grid',
        rowPageBreak: 'avoid', // una venta no se parte entre dos páginas
        margin: { left: M, right: M, top: M, bottom: 14 },
        styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.8, textColor: RGB.texto, lineColor: RGB.borde, lineWidth: 0.15, valign: 'middle' },
        headStyles: { fillColor: RGB.teal, textColor: RGB.blanco, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: RGB.cebra }
    };

    // Productos vendidos
    let y = yT + 19 + 9;
    titulo('Productos vendidos', y, `${m.unidades} ${m.unidades === 1 ? 'unidad' : 'unidades'}`);
    autoTable(doc, {
        ...estiloTabla,
        startY: y + 4,
        head: [['Producto', { content: 'Cantidad', styles: derecha }, { content: 'Vendido', styles: derecha },
            { content: 'Ganancia', styles: derecha }, { content: 'Stock ahora', styles: derecha }]],
        body: m.productos.length
            ? m.productos.map(p => [pdfTexto(p.producto), String(p.cantidad), formatMoney(p.vendido), formatMoney(p.ganancia), p.stock === null ? '—' : String(p.stock)])
            : vacio('No se vendió ningún producto este día.', 5),
        foot: m.productos.length
            ? [['Total', String(m.unidades), formatMoney(m.vendidoProductos), formatMoney(m.gananciaProductos), '']]
            : undefined,
        footStyles: { fillColor: RGB.tealClaro, textColor: RGB.texto, fontStyle: 'bold' },
        showFoot: 'lastPage',
        columnStyles: {
            1: { halign: 'right', cellWidth: 22, fontStyle: 'bold' }, 2: { halign: 'right', cellWidth: 26 },
            3: { halign: 'right', cellWidth: 26, textColor: RGB.verdeOk }, 4: { halign: 'right', cellWidth: 24 }
        },
        didParseCell(data) {
            if (data.section === 'foot' && data.column.index > 0) data.cell.styles.halign = 'right';
            const producto = data.section === 'body' ? m.productos[data.row.index] : null;
            if (!producto) return;
            if ((data.column.index === 4 && producto.stock === 0) || (data.column.index === 3 && producto.ganancia < 0)) {
                data.cell.styles.textColor = RGB.rojo;
                data.cell.styles.fontStyle = 'bold';
            }
        }
    });
    y = doc.lastAutoTable.finalY + 4;
    fuente('normal', 7.5, RGB.gris);
    doc.text('Vendido y Ganancia por producto: a precio de lista, antes de descuentos. "Stock ahora": lo que quedaba al descargar este PDF.', M, y);

    // Detalle de cada venta
    y += 10;
    if (y > alto - 40) {
        doc.addPage();
        y = M + 6;
    }
    titulo('Detalle de cada venta', y);
    autoTable(doc, {
        ...estiloTabla,
        startY: y + 4,
        styles: { ...estiloTabla.styles, fontSize: 7.5, cellPadding: 1.4 },
        head: [['Hora', 'Método', 'Productos', { content: 'Yape / Plin', styles: derecha }, { content: 'Efectivo', styles: derecha },
            { content: 'Total', styles: derecha }, { content: 'Desc.', styles: derecha }, { content: 'Ganancia', styles: derecha }, 'Atendió', 'Estado']],
        body: m.ventas.length
            ? m.ventas.map(v => [pdfTexto(v.hora), pdfTexto(v.metodo), pdfTexto(v.productos),
                v.codigoYape ? pdfTexto(`${formatMoney(v.yape)}\nCód. ${v.codigoYape}`) : montoORaya(v.yape), montoORaya(v.efectivo),
                formatMoney(v.total), montoORaya(v.descuento), v.ganancia === null ? '—' : formatMoney(v.ganancia),
                pdfTexto(v.atendio), pdfTexto(v.motivo ? `${v.estado}\n${v.motivo}` : v.estado)])
            : vacio('No hubo ventas este día.', 10),
        columnStyles: {
            0: { cellWidth: 17, overflow: 'visible' }, 1: { cellWidth: 19 }, 3: { halign: 'right', cellWidth: 19 }, 4: { halign: 'right', cellWidth: 15 },
            5: { halign: 'right', cellWidth: 15, fontStyle: 'bold' }, 6: { halign: 'right', cellWidth: 12 },
            7: { halign: 'right', cellWidth: 15, textColor: RGB.verdeOk }, 8: { cellWidth: 20 }, 9: { cellWidth: 20 }
        },
        didParseCell(data) {
            const venta = data.section === 'body' ? m.ventas[data.row.index] : null;
            if (!venta) return;
            if (venta.reembolsada) {
                data.cell.styles.fillColor = RGB.rojoClaro;
                data.cell.styles.textColor = data.column.index === 9 ? RGB.rojo : RGB.gris;
            } else if (data.column.index === 9) {
                data.cell.styles.textColor = RGB.verdeOk;
            } else if (data.column.index === 7 && venta.ganancia < 0) {
                data.cell.styles.textColor = RGB.rojo;
                data.cell.styles.fontStyle = 'bold';
            }
        }
    });

    // Pie en cada página
    const paginas = doc.getNumberOfPages();
    for (let i = 1; i <= paginas; i++) {
        doc.setPage(i);
        fuente('normal', 7.5, RGB.gris);
        doc.text(pdfTexto(`Kalo · ${m.tienda} · Generado el ${m.generado}`), M, alto - 7);
        doc.text(`Página ${i} de ${paginas}`, ancho - M, alto - 7, { align: 'right' });
    }
    return doc;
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
const COLOR_YAPE = 'FF742F96'; // el morado de Yape / Plin en Historial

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
    const ws = hoja(wb, 'Resumen del día', m, [44, 14, 16, 16, 14], FILA_PRODUCTOS, false);
    ws.getRow(3).height = 8;
    tarjetas.forEach(([titulo, valor, detalle], i) => {
        const fila = 4 + i;
        const total = titulo === 'Total cobrado' || titulo === 'Ganancia';
        const fondo = total ? COLOR.verdeOkClaro : COLOR.crema;
        const t = ws.getCell(fila, 1);
        t.value = titulo;
        t.font = fuente({ bold: total });
        t.alignment = { vertical: 'middle', indent: 1 };
        const v = ws.getCell(fila, 2);
        v.value = valor;
        v.font = fuente({ size: 13, bold: true, color: { argb: valor.includes('-') ? COLOR.rojo : total ? COLOR.verdeOk : COLOR.texto } });
        v.alignment = { vertical: 'middle', horizontal: 'right' };
        ws.mergeCells(fila, 3, fila, 5);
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
    encabezado(ws, FILA_PRODUCTOS, ['Producto vendido', 'Cantidad', 'Vendido', 'Ganancia', 'Stock ahora'], [1, 2, 3, 4]);
    if (!m.productos.length) {
        ws.mergeCells(FILA_PRODUCTOS + 1, 1, FILA_PRODUCTOS + 1, 5);
        celda(ws.getCell(FILA_PRODUCTOS + 1, 1), 'No se vendió ningún producto este día.', { color: COLOR.gris });
    }
    m.productos.forEach((p, idx) => {
        const r = ws.getRow(FILA_PRODUCTOS + 1 + idx);
        r.height = 20;
        const fondo = idx % 2 === 1 ? COLOR.cebra : null;
        celda(r.getCell(1), p.producto, { fondo });
        celda(r.getCell(2), p.cantidad, { numFmt: '#,##0', negrita: true, centro: true, fondo });
        celda(r.getCell(3), p.vendido, { numFmt: MONEDA, fondo });
        celda(r.getCell(4), p.ganancia, { numFmt: MONEDA, fondo, negrita: p.ganancia < 0, color: p.ganancia < 0 ? COLOR.rojo : COLOR.verdeOk });
        celda(r.getCell(5), p.stock === null ? '—' : p.stock, {
            numFmt: p.stock === null ? undefined : '#,##0', centro: true, negrita: p.stock === 0,
            fondo: p.stock === 0 ? COLOR.rojoClaro : fondo, color: p.stock === 0 ? COLOR.rojo : p.stock === null ? COLOR.grisClaro : null
        });
    });
    if (m.productos.length) {
        const fin = FILA_PRODUCTOS + m.productos.length;
        const total = ws.getRow(fin + 1);
        celda(total.getCell(1), 'Total', { negrita: true, fondo: COLOR.tealClaro });
        celda(total.getCell(2), m.unidades, { numFmt: '#,##0', negrita: true, centro: true, fondo: COLOR.tealClaro });
        celda(total.getCell(3), m.vendidoProductos, { numFmt: MONEDA, negrita: true, fondo: COLOR.tealClaro });
        celda(total.getCell(4), m.gananciaProductos, { numFmt: MONEDA, negrita: true, fondo: COLOR.tealClaro });
        celda(total.getCell(5), '', { fondo: COLOR.tealClaro });
        total.height = 22;
        ws.mergeCells(fin + 3, 1, fin + 3, 5);
        const nota = ws.getCell(fin + 3, 1);
        nota.value = 'Vendido y Ganancia por producto: a precio de lista, antes de descuentos. "Stock ahora": lo que quedaba al descargar este archivo.';
        nota.font = fuente({ size: 9, italic: true, color: { argb: COLOR.gris } });
        nota.alignment = { wrapText: true };
        ws.getRow(fin + 3).height = 28;
    }

    // Hoja 2: cada venta (con el código de Yape / Plin al lado de su monto).
    const FILA_VENTAS = 4;
    const COLUMNAS = 11;
    const wv = hoja(wb, 'Cada venta', m, [12, 22, 52, 13, 14, 13, 13, 12, 13, 16, 18], FILA_VENTAS, true);
    wv.getRow(3).height = 8;
    encabezado(wv, FILA_VENTAS, ['Hora', 'Método', 'Productos', 'Yape / Plin', 'Código Yape / Plin', 'Efectivo', 'Total', 'Descuento', 'Ganancia', 'Atendió', 'Estado'], [0, 3, 4, 5, 6, 7, 8]);
    if (!m.ventas.length) {
        wv.mergeCells(FILA_VENTAS + 1, 1, FILA_VENTAS + 1, COLUMNAS);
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
        celda(r.getCell(5), v.codigoYape || '—', { centro: true, fondo, color: gris || (v.codigoYape ? COLOR_YAPE : COLOR.grisClaro), negrita: Boolean(v.codigoYape) });
        celda(r.getCell(6), v.efectivo, { numFmt: MONEDA_O_RAYA, fondo, color: gris });
        celda(r.getCell(7), v.total, { numFmt: MONEDA, negrita: true, fondo, color: gris });
        celda(r.getCell(8), v.descuento, { numFmt: MONEDA_O_RAYA, fondo, color: gris });
        celda(r.getCell(9), v.ganancia === null ? '—' : v.ganancia, {
            numFmt: v.ganancia === null ? undefined : MONEDA, centro: v.ganancia === null, fondo,
            negrita: v.ganancia < 0, color: gris || (v.ganancia < 0 ? COLOR.rojo : COLOR.verdeOk)
        });
        celda(r.getCell(10), v.atendio, { fondo, color: gris });
        celda(r.getCell(11), v.motivo ? `${v.estado}: ${v.motivo}` : v.estado, { fondo, color: v.reembolsada ? COLOR.rojo : COLOR.verdeOk, ajustar: true });
    });
    if (m.ventas.length) {
        wv.autoFilter = { from: { row: FILA_VENTAS, column: 1 }, to: { row: FILA_VENTAS + m.ventas.length, column: COLUMNAS } };
    }
    return wb;
}
