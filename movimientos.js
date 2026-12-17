// "Compras y mermas" (solo admin): todo lo que entró al stock y lo que salió sin venderse,
// mes por mes, con quién lo registró. Sirve para comprobar después que lo digitado fue
// correcto (por ejemplo, contra la factura) y anular lo que se registró mal.
// Los datos vienen de la tabla movimientos_stock (09_yape_compras_mermas.sql).
import { supabase } from "./supabase.js";
import { state } from "./state.js";
import { customAlert, customConfirm, customPrompt, showToast } from "./ui.js";
import { localPorId } from "./constants.js";
import { COLOR, NOMBRES_MESES, fechaExcel } from "./reporte.js";
import { escapeHtml, formatMoney, describeError, fetchAll, monthRange, toMonthInputValue, nombreCorto, descargarArchivo, funcionFaltante, resumirMovimientos, detalleMovimiento, COLUMNAS_MOVIMIENTOS } from "./utils.js";

// ExcelJS es pesado: se carga solo al descargar.
const cargarExcel = () => import('exceljs');

const COLUMNAS_TABLA = 9;
const MES_VALIDO = /^\d{4}-(0[1-9]|1[0-2])$/;
const FALTA_09 = 'Falta una actualización de la base de datos (09) para ver las compras y mermas. Avísale al administrador.';
const CLASE_TIPO = { compra: 'is-compra', merma: 'is-merma', ajuste: 'is-ajuste' };

const nombreLocal = local => localPorId(local)?.nombre || local || 'Kalo';
const nombreMes = mes => {
    const [anio, numero] = String(mes).split('-').map(Number);
    return `${NOMBRES_MESES[numero - 1]} ${anio}`;
};
// La tabla todavía no existe en la base (falta ejecutar 09).
const tablaFaltante = error => ['PGRST205', '42P01'].includes(String(error?.code || ''))
    || /schema cache|does not exist/i.test(String(error?.message || ''));
const mensajeError = error => (tablaFaltante(error) || funcionFaltante(error) ? FALTA_09 : describeError(error));

export function nombreArchivoMovimientos(local, mes) {
    return `Kalo_Compras-y-mermas_${nombreLocal(local).replace(/\s+/g, '-')}_${mes}.xlsx`;
}

// ---------------------------------------------------------------------------
// Excel (una hoja: resumen del mes + cada registro)
// ---------------------------------------------------------------------------
const borde = { style: 'thin', color: { argb: COLOR.borde } };
const BORDES = { top: borde, left: borde, bottom: borde, right: borde };
const relleno = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const fuente = (extra = {}) => ({ name: 'Calibri', size: 11, color: { argb: COLOR.texto }, ...extra });
const COLOR_TIPO = { Compra: COLOR.verdeOk, Merma: COLOR.rojo, 'Cambio a mano': 'FF9A5908' };

export function construirExcelMovimientos(ExcelJS, { local, mes, movimientos = [], ahora = new Date() }) {
    const tienda = nombreLocal(local);
    const generado = `${ahora.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' })}, ${ahora.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}`;
    const filas = [...movimientos]
        .sort((a, b) => new Date(a.fecha) - new Date(b.fecha) || (Number(a.id) || 0) - (Number(b.id) || 0))
        .map(detalleMovimiento);
    const r = resumirMovimientos(movimientos);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kalo';
    wb.company = 'Kalo';
    wb.title = `Compras y mermas ${tienda} ${mes}`;
    const titulos = ['Fecha', 'Hora', 'Tipo', 'Producto', 'Cantidad', 'Stock antes', 'Stock después', 'Costo unitario', 'Valor a precio de compra', 'Motivo / nota', 'Registró', 'Estado'];
    const anchos = [11, 8, 14, 36, 10, 10, 10, 12, 14, 34, 15, 30];
    const ws = wb.addWorksheet('Compras y mermas', {
        properties: { tabColor: { argb: COLOR.ambar } },
        views: [{ showGridLines: false }],
        pageSetup: {
            paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
            margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.3, footer: 0.3 }
        },
        headerFooter: { oddFooter: `&L&9Kalo · Compras y mermas · ${tienda} · ${mes}&R&9Página &P de &N` }
    });
    ws.columns = anchos.map(width => ({ width }));
    const n = titulos.length;

    ws.mergeCells(1, 1, 1, n);
    const titulo = ws.getCell(1, 1);
    titulo.value = `Compras y mermas · ${tienda}`;
    titulo.font = fuente({ size: 18, bold: true, color: { argb: COLOR.blanco } });
    titulo.fill = relleno(COLOR.verde);
    titulo.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 36;
    ws.mergeCells(2, 1, 2, n);
    const sub = ws.getCell(2, 1);
    sub.value = `${nombreMes(mes)} · Generado el ${generado}`;
    sub.font = fuente({ color: { argb: COLOR.blanco } });
    sub.fill = relleno(COLOR.teal);
    sub.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(2).height = 22;

    // Resumen: una línea por concepto.
    const perdida = r.porMotivo.filter(f => !f.consumo);
    const consumo = r.porMotivo.filter(f => f.consumo);
    const suma = (lista, clave) => lista.reduce((s, f) => s + f[clave], 0);
    const resumen = [
        ['Compras (mercadería que entró)', `${r.compras} registros · ${r.unidadesCompradas} unidades`, r.valorCompras, COLOR.verdeOk],
        ['Mermas: vencidos, dañados u otros', `${suma(perdida, 'registros')} registros · ${suma(perdida, 'unidades')} unidades`, r.valorPerdidas, COLOR.rojo],
        ['Mermas: agua para la cafetera', `${suma(consumo, 'registros')} registros · ${suma(consumo, 'unidades')} unidades`, r.valorConsumo, COLOR.texto],
        ['Cambios a mano del stock total', `${r.ajustes} registros`, null, COLOR.texto],
        ['Anulados (no suman)', `${r.anulados} registros`, null, COLOR.gris]
    ];
    resumen.forEach(([concepto, detalle, valor, color], i) => {
        const fila = 4 + i;
        ws.mergeCells(fila, 1, fila, 4);
        ws.mergeCells(fila, 5, fila, 8);
        ws.mergeCells(fila, 9, fila, 10);
        const c = ws.getCell(fila, 1);
        c.value = concepto;
        c.font = fuente({ bold: true });
        const d = ws.getCell(fila, 5);
        d.value = detalle;
        d.font = fuente({ color: { argb: COLOR.gris } });
        const v = ws.getCell(fila, 9);
        v.value = valor;
        if (valor !== null) v.numFmt = '"S/" #,##0.00';
        v.font = fuente({ bold: true, color: { argb: color } });
        v.alignment = { horizontal: 'right' };
        for (const celda of [c, d, v]) {
            celda.fill = relleno(COLOR.crema);
            celda.border = BORDES;
        }
    });

    const FILA = 4 + resumen.length + 1;
    const encabezado = ws.getRow(FILA);
    titulos.forEach((texto, i) => {
        const c = encabezado.getCell(i + 1);
        c.value = texto;
        c.font = fuente({ bold: true, color: { argb: COLOR.blanco } });
        c.fill = relleno(COLOR.teal);
        c.border = { ...BORDES, bottom: { style: 'medium', color: { argb: COLOR.ambar } } };
        c.alignment = { vertical: 'middle', horizontal: i >= 4 && i <= 8 ? 'center' : 'left', wrapText: true };
    });
    encabezado.height = 30;
    ws.views = [{ state: 'frozen', ySplit: FILA, showGridLines: false }];

    if (!filas.length) {
        ws.mergeCells(FILA + 1, 1, FILA + 1, n);
        const vacio = ws.getCell(FILA + 1, 1);
        vacio.value = 'No hubo compras ni mermas registradas en este mes.';
        vacio.font = fuente({ italic: true, color: { argb: COLOR.gris } });
        return wb;
    }
    filas.forEach((f, idx) => {
        const row = ws.getRow(FILA + 1 + idx);
        const valores = [fechaExcel(f.fecha), fechaExcel(f.fecha), f.tipo, f.producto, f.cantidad, f.antes, f.despues,
            f.costoUnit, f.valor, f.detalle || '—', f.registro, f.estado];
        const formatos = ['dd/mm/yyyy', 'hh:mm', null, null, '+#,##0;-#,##0;0', '#,##0', '#,##0', '"S/" #,##0.00', '"S/" #,##0.00', null, null, null];
        valores.forEach((valor, i) => {
            const c = row.getCell(i + 1);
            c.value = valor === undefined ? null : valor;
            if (formatos[i]) c.numFmt = formatos[i];
            c.border = BORDES;
            c.alignment = { vertical: 'top', horizontal: formatos[i] ? 'right' : 'left', wrapText: i === 3 || i === 9 || i === 11 };
            const color = f.anulado ? COLOR.grisClaro
                : i === 2 ? COLOR_TIPO[f.tipo] || COLOR.texto
                    : i === 11 ? COLOR.verdeOk : COLOR.texto;
            c.font = fuente({ size: 10, italic: f.anulado, bold: !f.anulado && (i === 2 || i === 4), color: { argb: color } });
            if (idx % 2 === 1) c.fill = relleno(COLOR.cebra);
        });
    });
    ws.autoFilter = { from: { row: FILA, column: 1 }, to: { row: FILA + filas.length, column: n } };
    return wb;
}

// ---------------------------------------------------------------------------
// Pantalla
// ---------------------------------------------------------------------------
export function setupMovimientos({ onStockChanged, loadExcel = cargarExcel, descargar = descargarArchivo, ahora = () => new Date() } = {}) {
    const lista = document.getElementById('movList');
    const resumenEl = document.getElementById('movResumen');
    const monthInput = document.getElementById('movMonth');
    const monthLabel = document.getElementById('movMonthLabel');
    const prevBtn = document.getElementById('movPrevMonthBtn');
    const nextBtn = document.getElementById('movNextMonthBtn');
    const thisBtn = document.getElementById('movThisMonthBtn');
    const refreshBtn = document.getElementById('refreshMovBtn');
    const exportBtn = document.getElementById('exportMovBtn');
    const searchInput = document.getElementById('movSearch');
    const tipoFilters = document.getElementById('movTipoFilters');
    let movimientos = [];   // los del mes que se cargó
    let mesCargado = null;  // null si no se pudieron leer
    let tipo = 'todos';
    let carga = 0;
    let anulando = false;
    let exportando = false;

    const esAdmin = () => Boolean(state.perfil?.esAdmin);
    const mesActual = () => toMonthInputValue(ahora());
    // Vacío, mal escrito o del futuro: se vuelve al mes actual.
    function mesElegido() {
        const valor = monthInput?.value || '';
        return MES_VALIDO.test(valor) && valor <= mesActual() ? valor : mesActual();
    }

    function irAlMes(valor) {
        if (monthInput) monthInput.value = valor;
        return cargar();
    }
    function moverMes(meses) {
        const [anio, mes] = mesElegido().split('-').map(Number);
        return irAlMes(toMonthInputValue(new Date(anio, mes - 1 + meses, 1)));
    }
    if (monthInput) {
        monthInput.value = mesActual();
        monthInput.max = mesActual();
        monthInput.addEventListener('change', () => cargar());
    }
    prevBtn?.addEventListener('click', () => moverMes(-1));
    nextBtn?.addEventListener('click', () => moverMes(1));
    thisBtn?.addEventListener('click', () => irAlMes(mesActual()));
    refreshBtn?.addEventListener('click', () => cargar());
    searchInput?.addEventListener('input', () => render());

    tipoFilters?.addEventListener('click', event => {
        const boton = event.target.closest?.('[data-tipo]');
        if (!boton) return;
        tipo = boton.getAttribute('data-tipo') || 'todos';
        for (const b of tipoFilters.querySelectorAll?.('[data-tipo]') || []) {
            b.classList.toggle('active', b.getAttribute('data-tipo') === tipo);
        }
        render();
    });

    function mostrarMes(mes) {
        const esActual = mes === mesActual();
        if (monthInput) {
            monthInput.value = mes;
            monthInput.max = mesActual();
        }
        if (monthLabel) monthLabel.textContent = `${nombreMes(mes)}${esActual ? ' (mes en curso)' : ''}`;
        if (nextBtn) nextBtn.disabled = esActual;
        if (thisBtn) thisBtn.disabled = esActual;
    }

    async function cargar() {
        if (!lista || !state.currentLocal || !esAdmin()) return;
        const mes = mesElegido();
        const rango = monthRange(mes);
        const local = state.currentLocal;
        const id = ++carga;
        mostrarMes(mes);
        lista.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message">Cargando…</td></tr>`;
        try {
            const filas = await fetchAll(() => supabase.from('movimientos_stock').select(COLUMNAS_MOVIMIENTOS)
                .eq('local', local)
                .gte('fecha', rango.start.toISOString())
                .lt('fecha', rango.end.toISOString())
                .order('fecha', { ascending: false }).order('id', { ascending: false }));
            if (id !== carga) return; // ya se pidió otro mes
            movimientos = filas;
            mesCargado = mes;
            render();
        } catch (error) {
            if (id !== carga) return;
            console.error('Error al leer compras y mermas:', error);
            movimientos = [];
            mesCargado = null;
            if (resumenEl) resumenEl.innerHTML = '';
            lista.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message is-error">No se pudieron cargar las compras y mermas: ${escapeHtml(mensajeError(error))}</td></tr>`;
        }
    }

    function renderResumen(lista) {
        if (!resumenEl) return;
        const r = resumirMovimientos(lista);
        const perdida = r.porMotivo.filter(f => !f.consumo);
        const consumo = r.porMotivo.filter(f => f.consumo);
        const unidades = filas => filas.reduce((s, f) => s + f.unidades, 0);
        const card = (titulo, valor, detalle, clase) => `
            <div class="cash-card ${clase}">
                <span class="cash-card-title">${escapeHtml(titulo)}</span>
                <strong class="cash-card-value">${escapeHtml(valor)}</strong>
                <span class="cash-card-detail">${escapeHtml(detalle)}</span>
            </div>`;
        resumenEl.innerHTML = [
            card('Compras', formatMoney(r.valorCompras), `${r.unidadesCompradas} unidades en ${r.compras} ${r.compras === 1 ? 'ingreso' : 'ingresos'}`, 'is-compra'),
            card('Mermas', formatMoney(r.valorPerdidas), `${unidades(perdida)} unidades vencidas, dañadas u otras`, 'is-merma'),
            // Solo si en este periodo se usó agua para la cafetera: en S/ 0.00 confundía.
            unidades(consumo) > 0 ? card('Agua para la cafetera', formatMoney(r.valorConsumo), `${unidades(consumo)} unidades usadas en el local`, 'is-consumo') : '',
            card('Cambios a mano', String(r.ajustes), 'Veces que se cambió el "Stock total"', 'is-ajuste')
        ].join('');
    }

    function render() {
        if (!lista) return;
        const termino = (searchInput?.value || '').trim().toLowerCase();
        const delProducto = movimientos.filter(m => !termino || String(m.producto_nombre || '').toLowerCase().includes(termino));
        renderResumen(delProducto);
        const visibles = delProducto.filter(m => tipo === 'todos' || m.tipo === tipo);
        lista.innerHTML = '';
        if (!visibles.length) {
            const vacio = movimientos.length
                ? 'No hay registros con ese filtro.'
                : `No hay compras ni mermas registradas en ${nombreMes(mesCargado || mesElegido()).toLowerCase()}.`;
            lista.innerHTML = `<tr><td colspan="${COLUMNAS_TABLA}" class="table-message">${escapeHtml(vacio)}</td></tr>`;
            return;
        }
        for (const mov of visibles) {
            const d = detalleMovimiento(mov);
            const tachado = d.anulado ? ' is-struck' : '';
            const fecha = Number.isNaN(d.fecha.getTime()) ? '—'
                : `${escapeHtml(d.fecha.toLocaleDateString('es-PE', { day: 'numeric', month: 'short' }))}<small>${escapeHtml(d.fecha.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }))}</small>`;
            const cantidad = `${d.cantidad > 0 ? '+' : ''}${d.cantidad}`;
            const stock = d.antes === null && d.despues === null ? '<span class="muted">Sin control</span>'
                : `${escapeHtml(d.antes ?? '—')} → <strong>${escapeHtml(d.despues ?? '—')}</strong>`;
            let accion = '<span class="muted">—</span>';
            if (d.anulado) {
                const quien = nombreCorto(mov.anulado_por_email);
                const cuando = mov.anulado_en ? new Date(mov.anulado_en).toLocaleString('es-PE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                accion = `<span class="status-pill is-refunded" title="${escapeHtml(mov.motivo_anulacion ? `Motivo: ${mov.motivo_anulacion}` : '')}">Anulado</span>`
                    + `<span class="refund-by">${escapeHtml([quien && `por ${quien}`, cuando, mov.motivo_anulacion].filter(Boolean).join(' · '))}</span>`;
            } else if (d.anulable && esAdmin()) {
                accion = `<button type="button" class="secondary-btn btn-anular" data-id="${escapeHtml(mov.id)}">Anular</button>`;
            }
            const row = document.createElement('tr');
            if (d.anulado) row.className = 'is-refunded-row';
            row.innerHTML = `
                <td class="date-cell">${fecha}</td>
                <td><span class="mov-pill ${CLASE_TIPO[mov.tipo] || ''}">${escapeHtml(d.tipo)}</span></td>
                <td class="mov-product${tachado}">${escapeHtml(d.producto)}</td>
                <td class="money-cell"><strong class="mov-qty ${d.cantidad > 0 ? 'is-plus' : 'is-minus'}${tachado}">${escapeHtml(cantidad)}</strong></td>
                <td class="money-cell${tachado}">${stock}</td>
                <td class="money-cell${tachado}">${d.valor > 0 ? escapeHtml(formatMoney(d.valor)) : '<span class="muted">—</span>'}</td>
                <td class="mov-detail">${d.detalle ? escapeHtml(d.detalle) : '<span class="muted">—</span>'}</td>
                <td>${escapeHtml(d.registro)}</td>
                <td>${accion}</td>
            `;
            lista.appendChild(row);
        }
    }

    // --- ANULAR una compra o una merma mal registrada ---
    lista?.addEventListener('click', async event => {
        const boton = event.target.closest?.('.btn-anular');
        if (!boton) return;
        const mov = movimientos.find(m => String(m.id) === boton.getAttribute('data-id'));
        if (mov) await anular(mov);
    });

    async function anular(mov) {
        if (anulando || !esAdmin()) return;
        const d = detalleMovimiento(mov);
        if (!d.anulable) return;
        const unidades = Math.abs(d.cantidad);
        const efecto = mov.tipo === 'compra'
            ? `Se restarán ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'} del stock de "${d.producto}".`
            : `Volverán ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'} al stock de "${d.producto}".`;
        if (!await customConfirm(`${efecto}\nEl registro no se borra: queda tachado, con tu usuario y el motivo.`, `¿Anular esta ${mov.tipo}?`, '↩️')) return;
        const motivo = await customPrompt('Escribe por qué se anula (queda registrado junto con tu usuario).', 'Motivo de la anulación', '✍️', 'Ej. Se digitó 20 y llegaron 2');
        if (motivo === null) return;
        if (motivo.trim().length < 3) {
            await customAlert('Escribe un motivo de al menos 3 letras.', 'Falta el motivo', '⚠️');
            return;
        }
        anulando = true;
        try {
            const { error } = await supabase.rpc('anular_movimiento', { p_id: mov.id, p_motivo: motivo.trim() });
            if (error) throw error;
            showToast('Listo: se anuló y el stock volvió a como estaba.', 'success');
            try {
                if (typeof onStockChanged === 'function') await onStockChanged();
            } catch {
                showToast('Se anuló, pero no se pudo actualizar el inventario en pantalla.', 'warning', 6000);
            }
            await cargar();
        } catch (error) {
            await customAlert('No se pudo anular: ' + mensajeError(error), 'Error', '⚠️');
        } finally {
            anulando = false;
        }
    }

    // --- EXCEL del mes elegido ---
    const exportLabel = exportBtn?.querySelector?.('.export-label');
    async function exportarExcel() {
        const local = state.currentLocal;
        if (exportando || !local || !esAdmin()) return;
        exportando = true;
        if (exportBtn) exportBtn.disabled = true;
        if (exportLabel) exportLabel.textContent = 'Preparando…';
        try {
            const mes = mesElegido();
            await cargar(); // lo más reciente
            if (mesCargado !== mes) {
                await customAlert('No se pudieron leer las compras y mermas. Revisa el internet e inténtalo otra vez.', 'No se pudo preparar el Excel', '⚠️');
                return;
            }
            if (!movimientos.length) {
                await customAlert(`No hay compras ni mermas registradas en ${nombreMes(mes)}.`, 'Sin datos', 'ℹ️');
                return;
            }
            let ExcelJS;
            try {
                const modulo = await loadExcel();
                ExcelJS = modulo.default || modulo;
            } catch (error) {
                console.error('Error al cargar ExcelJS:', error);
                await customAlert('No se pudo preparar el Excel. Revisa el internet e inténtalo otra vez.', 'Error', '⚠️');
                return;
            }
            const libro = construirExcelMovimientos(ExcelJS, { local, mes, movimientos, ahora: ahora() });
            await descargar(await libro.xlsx.writeBuffer(), nombreArchivoMovimientos(local, mes));
        } catch (error) {
            console.error('Error al generar el Excel de compras y mermas:', error);
            await customAlert('No se pudo generar el Excel: ' + describeError(error), 'Error', '⚠️');
        } finally {
            exportando = false;
            if (exportBtn) exportBtn.disabled = false;
            if (exportLabel) exportLabel.textContent = 'Descargar Excel';
        }
    }
    exportBtn?.addEventListener('click', exportarExcel);

    function reset() {
        carga++;
        movimientos = [];
        mesCargado = null;
        if (lista) lista.innerHTML = '';
        if (resumenEl) resumenEl.innerHTML = '';
        if (searchInput) searchInput.value = '';
    }

    return { cargar, anular, exportarExcel, reset };
}
