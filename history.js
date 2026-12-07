import { supabase } from "./supabase.js";
import { state } from "./state.js";
import { customAlert, customConfirm, customPrompt, showToast } from "./ui.js";
import { escapeHtml, formatMoney, roundMoney, describeError, fetchAll, resumirVentas, montosDeVenta, esVentaPNP, puedeReembolsar, resumenProductos, nombreCorto, dayRange, toDateInputValue, parseLocalDate, descargarArchivo, funcionFaltante } from "./utils.js";
import { calcularReporteDia, construirExcelDia, construirPdfDia, nombreArchivoDia, nombrePdfDia } from "./reporte-dia.js";

// Una sola consulta por día: la tabla y el cierre de caja salen de las mismas ventas.
const COLUMNAS_TABLA = 10;
const NOMBRE_METODO = { Efectivo: 'Efectivo', Yape: 'Yape / Plin', Ambos: 'Efectivo + Yape / Plin' };
// El reporte del día (solo admin) necesita además el costo de cada venta y de cada producto.
const COLUMNAS_REPORTE_DIA = 'id, fecha, local, total, descuento, costo_total, efectivo, yape, metodo_pago, estado, detalles, creado_por_email, motivo_reembolso, codigo_yape, venta_items(producto_id, nombre, cantidad, precio_unitario, costo_unitario)';
// Las mismas columnas que devuelve ventas_del_dia (09_yape_compras_mermas.sql).
const COLUMNAS_HISTORIAL = 'id, fecha, local, total, descuento, efectivo, yape, metodo_pago, estado, detalles, creado_por_email, reembolsado_por_email, reembolsado_en, motivo_reembolso, codigo_yape';

const cargarExcel = () => import('exceljs');

// jsPDF y su tabla se cargan solo al pedir el PDF.
const cargarPdf = () => Promise.all([import('jspdf'), import('jspdf-autotable')])
    .then(([pdf, tabla]) => ({ jsPDF: pdf.jsPDF || pdf.default, autoTable: tabla.autoTable || tabla.default }));

export function setupHistory({ onStockChanged, loadExcel = cargarExcel, descargar = descargarArchivo, ahora = () => new Date(), loadPdf = cargarPdf } = {}) {
    const ventasList = document.getElementById('ventasList');
    const cierreFecha = document.getElementById('cierreFecha');
    const cierreFechaWrap = document.getElementById('cierreFechaWrap');
    const cierreResumen = document.getElementById('cierreResumen');
    const historySubtitle = document.getElementById('historySubtitle');
    const historyDayLabel = document.getElementById('historyDayLabel');
    const prevDayBtn = document.getElementById('prevDayBtn');
    const nextDayBtn = document.getElementById('nextDayBtn');
    const todayBtn = document.getElementById('todayBtn');
    const refreshHistoryBtn = document.getElementById('refreshHistoryBtn');
    const pdfDayBtn = document.getElementById('pdfDayBtn');
    const excelDayBtn = document.getElementById('excelDayBtn');
    let ventasCargadas = [];
    let refundInProgress = false;
    let cargaActual = 0;

    // La vendedora lee directo de la tabla solo las ventas de hoy; las de un día anterior de
    // su local se las da la función ventas_del_dia (06 en Supabase). Si esa función todavía
    // no está, ve solo el cierre de ese día (cierre_de_caja). El admin lee cualquier día.
    const esVendedora = () => !state.perfil?.esAdmin;

    function diaElegido() {
        const hoy = toDateInputValue();
        const valor = cierreFecha?.value || '';
        // No hay ventas en el futuro: un día posterior a hoy vuelve a hoy.
        return parseLocalDate(valor) && valor <= hoy ? valor : hoy;
    }

    function moverDia(dias) {
        const actual = parseLocalDate(diaElegido());
        actual.setDate(actual.getDate() + dias);
        if (cierreFecha) cierreFecha.value = toDateInputValue(actual);
        loadHistory();
    }

    if (cierreFecha) {
        cierreFecha.value = toDateInputValue();
        cierreFecha.max = toDateInputValue();
        cierreFecha.addEventListener('change', () => loadHistory());
    }
    prevDayBtn?.addEventListener('click', () => moverDia(-1));
    nextDayBtn?.addEventListener('click', () => moverDia(1));
    todayBtn?.addEventListener('click', () => {
        if (cierreFecha) cierreFecha.value = toDateInputValue();
        loadHistory();
    });

    function nombreDelDia(dia) {
        const texto = parseLocalDate(dia).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' });
        return dia === toDateInputValue() ? `Hoy, ${texto}` : texto.charAt(0).toUpperCase() + texto.slice(1);
    }

    function aplicarModo(dia) {
        const esHoy = dia === toDateInputValue();
        cierreFechaWrap?.classList.remove('hidden');
        if (cierreFecha) {
            cierreFecha.value = dia;
            cierreFecha.max = toDateInputValue();
        }
        // El reporte del día (PDF y Excel) es solo para el admin.
        for (const boton of [pdfDayBtn, excelDayBtn]) boton?.classList.toggle('hidden', esVendedora());
        if (nextDayBtn) nextDayBtn.disabled = esHoy;
        if (todayBtn) todayBtn.disabled = esHoy;
        if (historyDayLabel) historyDayLabel.textContent = nombreDelDia(dia);
        if (historySubtitle) historySubtitle.textContent = 'Cierre de caja y todas las ventas del día elegido';
    }

    // --- CIERRE DE CAJA ---
    // r: resumen de resumirVentas, o el que devuelve cierre_de_caja en Supabase
    function renderCierre(r) {
        if (!cierreResumen) return;
        const card = (titulo, valor, detalle = '', clase = '') => `
            <div class="cash-card${clase ? ` ${clase}` : ''}">
                <span class="cash-card-title">${escapeHtml(titulo)}</span>
                <strong class="cash-card-value">${escapeHtml(valor)}</strong>
                ${detalle ? `<span class="cash-card-detail">${escapeHtml(detalle)}</span>` : ''}
            </div>`;
        cierreResumen.innerHTML = [
            card('Ventas', String(r.cantidad), `${formatMoney(r.ventas)} cobrados`),
            card('Efectivo en caja', formatMoney(r.efectivo), 'Debe coincidir con el conteo', 'is-efectivo'),
            card('Yape / Plin', formatMoney(r.yape), '', 'is-yape'),
            card('Efectivo + Yape / Plin', formatMoney(roundMoney(r.efectivo + r.yape)), 'Todo lo cobrado del día', 'is-total'),
            card('Descuentos', formatMoney(r.descuentos), '', 'is-descuento'),
            card('Reembolsos', String(r.cantidadReembolsos), formatMoney(r.reembolsos))
        ].join('');
    }

    // --- HISTORIAL ---
    function estadoHtml(venta) {
        if (venta.estado !== 'reembolsada') return '<span class="status-pill is-ok">Completada</span>';
        const detalle = [];
        if (venta.reembolsado_por_email) detalle.push(`por ${nombreCorto(venta.reembolsado_por_email)}`);
        if (venta.reembolsado_en) detalle.push(new Date(venta.reembolsado_en).toLocaleString('es-PE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }));
        const titulo = venta.motivo_reembolso ? `Motivo: ${venta.motivo_reembolso}` : '';
        return `<span class="status-pill is-refunded" title="${escapeHtml(titulo)}">Reembolsada</span>`
            + (detalle.length ? `<span class="refund-by">${escapeHtml(detalle.join(' · '))}</span>` : '');
    }

    function renderVentas(dia) {
        ventasList.innerHTML = '';
        if (ventasCargadas.length === 0) {
            const vacio = dia === toDateInputValue() ? 'Todavía no hay ventas hoy.' : 'No hubo ventas ese día.';
            ventasList.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message">${vacio}</td></tr>`;
            return;
        }
        // Yape/Plin y efectivo de cada venta; en 0 se ve "—" para que se lea rápido.
        const monto = (valor, clase, tachado) => (valor > 0
            ? `<td class="money-cell ${clase}${tachado}"><strong>${escapeHtml(formatMoney(valor))}</strong></td>`
            : `<td class="money-cell ${clase} is-empty"><span class="muted">—</span></td>`);
        for (const venta of ventasCargadas) {
            const fecha = new Date(venta.fecha);
            const productos = resumenProductos(venta.detalles);
            const reembolsada = venta.estado === 'reembolsada';
            const tachado = reembolsada ? ' is-struck' : '';
            const accion = puedeReembolsar(venta, state.perfil)
                ? `<button type="button" class="secondary-btn btn-refund" data-id="${escapeHtml(venta.id)}">Reembolsar</button>`
                : '<span class="muted">—</span>';
            const { efectivo, yape } = montosDeVenta(venta);
            const metodo = esVentaPNP(venta)
                ? '<span class="pnp-pill">PNP</span>'
                : escapeHtml(NOMBRE_METODO[venta.metodo_pago] || venta.metodo_pago || 'Efectivo');
            // Debajo del monto de Yape / Plin, el código de la operación (para compararlo con el celular).
            const celdaYape = yape > 0 && venta.codigo_yape
                ? `<td class="money-cell yape-cell${tachado}"><strong>${escapeHtml(formatMoney(yape))}</strong> <small class="yape-code">Cód. ${escapeHtml(venta.codigo_yape)}</small></td>`
                : monto(yape, 'yape-cell', tachado);
            const row = document.createElement('tr');
            if (reembolsada) row.className = 'is-refunded-row';
            row.innerHTML = `
                <td class="date-cell"><strong>${escapeHtml(fecha.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }))}</strong></td>
                <td class="method-cell">${metodo}</td>
                <td class="products-cell">${escapeHtml(productos)}</td>
                ${celdaYape}
                ${monto(efectivo, 'cash-cell', tachado)}
                <td class="money-cell total-cell${tachado}"><strong>${escapeHtml(formatMoney(venta.total))}</strong></td>
                ${monto(Number(venta.descuento) || 0, 'discount-cell', tachado)}
                <td>${escapeHtml(nombreCorto(venta.creado_por_email) || '—')}</td>
                <td>${estadoHtml(venta)}</td>
                <td>${accion}</td>
            `;
            ventasList.appendChild(row);
        }
    }

    async function loadHistory() {
        if (!ventasList || !state.currentLocal) return;
        const dia = diaElegido();
        const range = dayRange(dia);
        const carga = ++cargaActual;
        aplicarModo(dia);
        ventasList.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message">Cargando...</td></tr>`;
        if (cierreResumen) cierreResumen.innerHTML = '<p class="muted">Calculando…</p>';
        try {
            let ventas;
            if (esVendedora() && dia !== toDateInputValue()) {
                const { data, error } = await supabase.rpc('ventas_del_dia', { p_local: state.currentLocal, p_dia: dia });
                if (carga !== cargaActual) return;
                if (error && funcionFaltante(error)) {
                    await cargarCierreAnterior(dia, carga);
                    return;
                }
                if (error) throw error;
                ventas = Array.isArray(data) ? data : [];
            } else {
                ventas = await fetchAll(() => supabase.from('ventas').select(COLUMNAS_HISTORIAL)
                    .eq('local', state.currentLocal)
                    .gte('fecha', range.start.toISOString())
                    .lt('fecha', range.end.toISOString())
                    .order('fecha', { ascending: false }).order('id', { ascending: false }));
            }
            if (carga !== cargaActual) return; // ya se pidió otro día
            ventasCargadas = ventas;
            renderCierre(resumirVentas(ventas));
            renderVentas(dia);
        } catch (error) {
            if (carga !== cargaActual) return;
            console.error(error);
            const mensaje = escapeHtml(describeError(error));
            ventasList.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message is-error">No se pudo cargar el historial: ${mensaje}</td></tr>`;
            if (cierreResumen) cierreResumen.innerHTML = `<p class="table-message is-error">No se pudo calcular el cierre: ${mensaje}</p>`;
        }
    }

    // Vendedora en un día anterior sin la función ventas_del_dia: solo el cierre (totales).
    async function cargarCierreAnterior(dia, carga) {
        ventasCargadas = [];
        const { data, error } = await supabase.rpc('cierre_de_caja', { p_local: state.currentLocal, p_dia: dia });
        if (carga !== cargaActual) return;
        if (error) throw error;
        const r = data || {};
        renderCierre({
            cantidad: Number(r.cantidad) || 0,
            ventas: Number(r.ventas) || 0,
            efectivo: Number(r.efectivo) || 0,
            yape: Number(r.yape) || 0,
            descuentos: Number(r.descuentos) || 0,
            cantidadReembolsos: Number(r.cantidad_reembolsos) || 0,
            reembolsos: Number(r.reembolsos) || 0
        });
        ventasList.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message">Para ver las ventas de días anteriores falta una actualización de la base de datos (avísale al administrador). Arriba tienes el cierre de caja de ese día.</td></tr>`;
    }

    refreshHistoryBtn?.addEventListener('click', () => loadHistory());

    // --- REPORTE DEL DÍA (PDF y Excel, solo admin) ---
    // Lee las ventas del día elegido con sus costos y vuelve a leer el inventario (stock de ahora).
    let preparando = false;
    async function prepararReporteDia(boton, textoListo) {
        if (preparando || !state.currentLocal || esVendedora()) return null;
        preparando = true;
        const etiqueta = boton?.querySelector?.('.export-label');
        if (boton) boton.disabled = true;
        if (etiqueta) etiqueta.textContent = 'Preparando…';
        try {
            const dia = diaElegido();
            const local = state.currentLocal;
            const range = dayRange(dia);
            let ventas;
            try {
                ventas = await fetchAll(() => supabase.from('ventas').select(COLUMNAS_REPORTE_DIA)
                    .eq('local', local)
                    .gte('fecha', range.start.toISOString())
                    .lt('fecha', range.end.toISOString())
                    .order('fecha').order('id'));
            } catch (error) {
                console.error('Error al leer las ventas del reporte:', error);
                await customAlert('No se pudieron leer las ventas de ese día: ' + describeError(error), 'No se pudo preparar el reporte', '⚠️');
                return null;
            }
            let stockAlDia = true;
            try {
                if (typeof onStockChanged === 'function') stockAlDia = (await onStockChanged()) !== false;
            } catch {
                stockAlDia = false;
            }
            if (!stockAlDia) showToast('No se pudo actualizar el stock; el reporte usa el último que se cargó.', 'warning', 6000);
            return calcularReporteDia({
                ventas, productos: state.globalProducts, combos: state.combos,
                local, dia, ahora: ahora()
            });
        } finally {
            preparando = false;
            if (boton) boton.disabled = false;
            if (etiqueta) etiqueta.textContent = textoListo;
        }
    }

    async function pdfDia() {
        try {
            const reporte = await prepararReporteDia(pdfDayBtn, 'PDF del día');
            if (!reporte) return;
            let libreria;
            try {
                libreria = await loadPdf();
            } catch (error) {
                console.error('Error al cargar jsPDF:', error);
                await customAlert('No se pudo preparar el PDF. Revisa el internet e inténtalo otra vez.', 'Error', '⚠️');
                return;
            }
            const doc = construirPdfDia(libreria.jsPDF, libreria.autoTable, reporte);
            await descargar(doc.output('arraybuffer'), nombrePdfDia(reporte), 'application/pdf');
        } catch (error) {
            console.error('Error al generar el PDF del día:', error);
            await customAlert('No se pudo generar el PDF: ' + describeError(error), 'Error', '⚠️');
        }
    }

    async function excelDia() {
        try {
            const reporte = await prepararReporteDia(excelDayBtn, 'Excel del día');
            if (!reporte) return;
            let ExcelJS;
            try {
                const modulo = await loadExcel();
                ExcelJS = modulo.default || modulo;
            } catch (error) {
                console.error('Error al cargar ExcelJS:', error);
                await customAlert('No se pudo preparar el Excel. Revisa el internet e inténtalo otra vez.', 'Error', '⚠️');
                return;
            }
            const libro = construirExcelDia(ExcelJS, reporte);
            await descargar(await libro.xlsx.writeBuffer(), nombreArchivoDia(reporte));
        } catch (error) {
            console.error('Error al generar el Excel del día:', error);
            await customAlert('No se pudo generar el Excel: ' + describeError(error), 'Error', '⚠️');
        }
    }

    pdfDayBtn?.addEventListener('click', pdfDia);
    excelDayBtn?.addEventListener('click', excelDia);

    ventasList?.addEventListener('click', async event => {
        const button = event.target.closest?.('.btn-refund');
        if (!button) return;
        const venta = ventasCargadas.find(v => String(v.id) === button.getAttribute('data-id'));
        if (venta) await refundSale(venta);
    });

    async function refundSale(venta) {
        if (refundInProgress) return;
        refundInProgress = true;
        try {
            if (!puedeReembolsar(venta, state.perfil)) {
                await customAlert('Solo administración puede anular o reembolsar ventas. Si una venta se registró mal, avisa a la oficina.', 'Reembolso no permitido', '🔒');
                return;
            }
            const ok = await customConfirm(
                `Se devolverá ${formatMoney(venta.total)} y el stock de los productos volverá al inventario.`,
                '¿Reembolsar esta venta?', '↩️');
            if (!ok) return;
            const motivo = await customPrompt('Escribe el motivo (queda registrado junto con tu usuario).', 'Motivo del reembolso', '✍️', 'Ej. Cobro duplicado');
            if (motivo === null) return;
            if (motivo.trim().length < 3) {
                await customAlert('Escribe un motivo de al menos 3 letras.', 'Falta el motivo', '⚠️');
                return;
            }
            const { error } = await supabase.rpc('reembolsar_venta', { p_venta_id: venta.id, p_motivo: motivo.trim() });
            if (error) throw error;
            showToast('Venta reembolsada. El stock volvió al inventario.', 'success');
            try {
                if (typeof onStockChanged === 'function') await onStockChanged();
            } catch {
                showToast('El reembolso se registró, pero no se pudo actualizar el inventario en pantalla.', 'warning', 6000);
            }
            await loadHistory();
        } catch (error) {
            await customAlert('No se pudo completar el reembolso: ' + describeError(error), 'Error', '⚠️');
        } finally {
            refundInProgress = false;
        }
    }

    return { loadHistory, loadCierre: loadHistory, refundSale, pdfDia, excelDia };
}
