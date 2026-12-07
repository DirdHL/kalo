// Lo entregado a la PNP (botón PNP: 100% de descuento) en un local, entre dos fechas.
// Sale en PDF (para entregar a la jefatura) y en Excel. Es de Estadísticas: solo el admin.
import { localPorId } from "./constants.js";
import { NOMBRES_MESES, agregarHojaPnp } from "./reporte.js";
import { RGB, pdfTexto } from "./reporte-dia.js";
import { formatMoney, resumirPnp, parseLocalDate } from "./utils.js";

const nombreLocal = local => localPorId(local)?.nombre || local || 'Kalo';
const fechaLarga = fecha => fecha.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' });
const dos = n => String(n).padStart(2, '0');
const fechaCorta = fecha => `${dos(fecha.getDate())}/${dos(fecha.getMonth() + 1)}/${fecha.getFullYear()}`;
const hora = fecha => fecha.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
const nombreMes = clave => {
    const [anio, mes] = clave.split('-').map(Number);
    return `${NOMBRES_MESES[mes - 1]} ${anio}`;
};
// Un costo en 0 es un producto sin precio de compra registrado: se ve "—", no S/ 0.00.
const costoTexto = valor => (valor > 0 ? formatMoney(valor) : '—');

// desde y hasta: "AAAA-MM-DD" (los dos días se incluyen).
// ventas: las del local en esas fechas, con descuento, venta_items y costo_total.
export function calcularReportePnp({ ventas = [], local, desde, hasta, ahora = new Date() }) {
    const inicio = parseLocalDate(desde) || ahora;
    const fin = parseLocalDate(hasta) || ahora;
    return {
        local, tienda: nombreLocal(local), desde, hasta,
        periodoTexto: desde === hasta ? `El ${fechaLarga(inicio)}` : `Del ${fechaLarga(inicio)} al ${fechaLarga(fin)}`,
        generado: `${fechaLarga(ahora)}, ${hora(ahora)}`,
        ...resumirPnp(ventas)
    };
}

export function nombreArchivoPnp(m, extension = 'xlsx') {
    return `Kalo_PNP_${m.tienda.replace(/\s+/g, '-')}_${m.desde}_al_${m.hasta}.${extension}`;
}

// ---------------------------------------------------------------------------
// Excel: la misma hoja "PNP" que trae el reporte del mes
// ---------------------------------------------------------------------------
export function construirExcelPnp(ExcelJS, m) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kalo';
    wb.company = 'Kalo';
    wb.title = `Entregado a la PNP · ${m.tienda} · ${m.desde} al ${m.hasta}`;
    agregarHojaPnp(wb, m, {
        subtitulo: `${m.tienda} · ${m.periodoTexto} · Generado el ${m.generado}`,
        pie: `${m.tienda} · PNP del ${m.desde} al ${m.hasta}`
    });
    return wb;
}

// ---------------------------------------------------------------------------
// PDF (jsPDF + jspdf-autotable), A4 vertical, se descarga directo
// ---------------------------------------------------------------------------
const AMARILLO = [255, 216, 77]; // el botón PNP de la caja
const AMARILLO_CLARO = [255, 246, 209];
const TEXTO_PNP = [92, 71, 0];

export function construirPdfPnp(jsPDF, autoTable, m) {
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    doc.setProperties({ title: `Entregado a la PNP ${m.tienda} ${m.desde} al ${m.hasta}`, creator: 'Kalo' });
    const ancho = doc.internal.pageSize.getWidth();
    const alto = doc.internal.pageSize.getHeight();
    const M = 12; // margen
    const util = ancho - M * 2;
    const t = m.totales;
    const o = m.totalOtros;
    const fuente = (estilo, tamano, color) => {
        doc.setFont('helvetica', estilo);
        doc.setFontSize(tamano);
        doc.setTextColor(...color);
    };

    // Encabezado, con la etiqueta amarilla "PNP" como el botón de la caja
    doc.setFillColor(...RGB.verde);
    doc.roundedRect(M, M, util, 19, 2, 2, 'F');
    fuente('bold', 16, RGB.blanco);
    doc.text(pdfTexto(`Entregado a la PNP · ${m.tienda}`), M + 5, M + 8.5);
    fuente('normal', 10, RGB.tealClaro);
    doc.text(pdfTexto(m.periodoTexto), M + 5, M + 15);
    doc.setFillColor(...AMARILLO);
    doc.roundedRect(ancho - M - 22, M + 5.5, 17, 8, 1.5, 1.5, 'F');
    fuente('bold', 11, [46, 36, 0]);
    doc.text('PNP', ancho - M - 13.5, M + 11, { align: 'center' });

    // Tarjetas
    const tarjetas = [
        ['Entregas a la PNP', String(t.entregas), t.entregas === 1 ? 'venta' : 'ventas'],
        ['Unidades entregadas', String(t.unidades), 'productos'],
        ['Valor a precio de venta', formatMoney(t.valor), 'Lo que no se cobró', true],
        ['Costo para la tienda', costoTexto(t.costo), 'A precio de compra'],
        ...(o.ventas ? [['Otros descuentos', formatMoney(o.descuento), `${o.ventas} ${o.ventas === 1 ? 'venta cobrada' : 'ventas cobradas'} en parte`]] : [])
    ];
    const gap = 3;
    const anchoTarjeta = (util - gap * (tarjetas.length - 1)) / tarjetas.length;
    const yT = M + 23;
    tarjetas.forEach(([titulo, valor, detalle, destacada], i) => {
        const x = M + i * (anchoTarjeta + gap);
        doc.setFillColor(...(destacada ? AMARILLO_CLARO : RGB.crema));
        doc.setDrawColor(...(destacada ? [224, 176, 0] : RGB.borde));
        doc.setLineWidth(destacada ? 0.4 : 0.2);
        doc.roundedRect(x, yT, anchoTarjeta, 19, 1.5, 1.5, 'FD');
        fuente('normal', 8, RGB.gris);
        doc.text(pdfTexto(titulo), x + 3, yT + 4.8);
        let tamano = 14;
        fuente('bold', tamano, destacada ? TEXTO_PNP : RGB.texto);
        while (tamano > 8 && doc.getTextWidth(pdfTexto(valor)) > anchoTarjeta - 5) doc.setFontSize(tamano -= 0.5);
        doc.text(pdfTexto(valor), x + 3, yT + 11.5);
        fuente('normal', 7, RGB.gris);
        doc.text(doc.splitTextToSize(pdfTexto(detalle), anchoTarjeta - 5).slice(0, 1), x + 3, yT + 16);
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
    // Un título no queda solo al final de una página.
    const lugarPara = (y, espacio = 40) => {
        if (y <= alto - espacio) return y;
        doc.addPage();
        return M + 6;
    };
    const vacio =(texto, columnas) => [[{ content: texto, colSpan: columnas, styles: { halign: 'center', textColor: RGB.gris, fontStyle: 'italic' } }]];
    const estiloTabla = {
        theme: 'grid',
        rowPageBreak: 'avoid', // una entrega no se parte entre dos páginas
        margin: { left: M, right: M, top: M, bottom: 14 },
        styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.8, textColor: RGB.texto, lineColor: RGB.borde, lineWidth: 0.15, valign: 'middle' },
        headStyles: { fillColor: RGB.teal, textColor: RGB.blanco, fontStyle: 'bold' },
        footStyles: { fillColor: RGB.tealClaro, textColor: RGB.texto, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: RGB.cebra },
        showFoot: 'lastPage'
    };
    // Las columnas de montos van a la derecha también en el encabezado y el total.
    const alinear = indices => data => {
        if (data.section !== 'body' && indices.includes(data.column.index)) data.cell.styles.halign = 'right';
    };
    let y = yT + 19 + 10;

    // Por mes (solo si hay más de un mes)
    if (m.porMes.length > 1) {
        titulo('Por mes', y);
        autoTable(doc, {
            ...estiloTabla,
            startY: y + 4,
            head: [['Mes', 'Entregas', 'Unidades', 'Valor', 'Costo']],
            body: m.porMes.map(mes => [nombreMes(mes.clave), String(mes.entregas), String(mes.unidades), formatMoney(mes.valor), costoTexto(mes.costo)]),
            foot: [['Total', String(t.entregas), String(t.unidades), formatMoney(t.valor), costoTexto(t.costo)]],
            columnStyles: { 1: { halign: 'right', cellWidth: 22 }, 2: { halign: 'right', cellWidth: 22 }, 3: { halign: 'right', cellWidth: 28, fontStyle: 'bold' }, 4: { halign: 'right', cellWidth: 26 } },
            didParseCell: alinear([1, 2, 3, 4])
        });
        y = lugarPara(doc.lastAutoTable.finalY + 10);
    }

    // Productos entregados
    titulo('Productos entregados', y, `${t.unidades} ${t.unidades === 1 ? 'unidad' : 'unidades'}`);
    const sumaValor = m.productos.reduce((s, p) => s + p.valor, 0);
    const sumaCosto = m.productos.reduce((s, p) => s + p.costo, 0);
    autoTable(doc, {
        ...estiloTabla,
        startY: y + 4,
        head: [['Producto', 'Unidades', 'Valor', 'Costo']],
        body: m.productos.length
            ? m.productos.map(p => [pdfTexto(p.producto), String(p.unidades), formatMoney(p.valor), costoTexto(p.costo)])
            : vacio('No se entregó nada a la PNP en estas fechas.', 4),
        foot: m.productos.length ? [['Total', String(t.unidades), formatMoney(sumaValor), costoTexto(sumaCosto)]] : undefined,
        columnStyles: { 1: { halign: 'right', cellWidth: 22, fontStyle: 'bold' }, 2: { halign: 'right', cellWidth: 28 }, 3: { halign: 'right', cellWidth: 26 } },
        didParseCell: alinear([1, 2, 3])
    });
    y = doc.lastAutoTable.finalY + 4;
    fuente('normal', 7.5, RGB.gris);
    doc.text('Valor: a precio de venta (lo que no se cobró). Costo: a precio de compra; "—" = producto sin precio de compra registrado.', M, y);

    // Cada entrega
    y = lugarPara(y + 10);
    titulo('Cada entrega', y, `${t.entregas} ${t.entregas === 1 ? 'entrega' : 'entregas'}`);
    autoTable(doc, {
        ...estiloTabla,
        startY: y + 4,
        styles: { ...estiloTabla.styles, fontSize: 8, cellPadding: 1.5 },
        head: [['Fecha', 'Hora', 'Productos', 'Valor', 'Costo', 'Atendió']],
        body: m.entregas.length
            ? m.entregas.map(e => [fechaCorta(e.fecha), pdfTexto(hora(e.fecha)), pdfTexto(e.productos), formatMoney(e.valor), costoTexto(e.costo), pdfTexto(e.vendedora)])
            : vacio('No hubo entregas a la PNP en estas fechas.', 6),
        foot: m.entregas.length ? [['Total', '', `${t.unidades} ${t.unidades === 1 ? 'unidad' : 'unidades'}`, formatMoney(t.valor), costoTexto(t.costo), '']] : undefined,
        columnStyles: {
            0: { cellWidth: 19 }, 1: { cellWidth: 18 }, 3: { halign: 'right', cellWidth: 20, fontStyle: 'bold' },
            4: { halign: 'right', cellWidth: 18 }, 5: { cellWidth: 26 }
        },
        didParseCell: alinear([3, 4])
    });

    // Otros descuentos (de cuando la caja tenía 25%, 50%... o un monto)
    if (m.otros.length) {
        y = lugarPara(doc.lastAutoTable.finalY + 10);
        titulo('Otros descuentos', y, 'ventas cobradas solo en parte');
        autoTable(doc, {
            ...estiloTabla,
            startY: y + 4,
            styles: { ...estiloTabla.styles, fontSize: 8, cellPadding: 1.5 },
            head: [['Fecha', 'Hora', 'Productos', 'Precio normal', 'Descuento', 'Cobrado', 'Atendió']],
            body: m.otros.map(e => [fechaCorta(e.fecha), pdfTexto(hora(e.fecha)), pdfTexto(e.productos), formatMoney(e.subtotal), formatMoney(e.descuento), formatMoney(e.cobrado), pdfTexto(e.vendedora)]),
            foot: [['Total', '', `${o.ventas} ${o.ventas === 1 ? 'venta' : 'ventas'}`, formatMoney(o.subtotal), formatMoney(o.descuento), formatMoney(o.cobrado), '']],
            columnStyles: {
                0: { cellWidth: 19 }, 1: { cellWidth: 18 }, 3: { halign: 'right', cellWidth: 20 },
                4: { halign: 'right', cellWidth: 19, fontStyle: 'bold' }, 5: { halign: 'right', cellWidth: 18 }, 6: { cellWidth: 24 }
            },
            didParseCell: alinear([3, 4, 5])
        });
    }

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
