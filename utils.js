// Utilidades puras (sin pantalla ni base de datos), fáciles de probar.

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Todo texto que venga de la base de datos o del usuario pasa por aquí antes de ir a innerHTML.
export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => HTML_ESCAPES[character]);
}

export function roundMoney(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function formatMoney(value) {
    const amount = Number(value);
    return `S/ ${(Number.isFinite(amount) ? amount : 0).toFixed(2)}`;
}

// "2026-11-04" → 4 de noviembre a las 00:00 en hora local.
// (new Date('2026-11-04') usa UTC y en Perú cae el día anterior.)
export function parseLocalDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
}

function pad(value) {
    return String(value).padStart(2, '0');
}

export function toDateInputValue(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toMonthInputValue(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

// Inicio (incluido) y fin (excluido) de un mes "AAAA-MM" en hora local.
export function monthRange(monthValue) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(monthValue ?? ''));
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    return { start: new Date(year, month - 1, 1), end: new Date(year, month, 1) };
}

// Inicio (incluido) y fin (excluido) de un día "AAAA-MM-DD" en hora local.
export function dayRange(dateValue) {
    const start = parseLocalDate(dateValue);
    if (!start) return null;
    return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) };
}

// 'vencido' | 'por-vencer' | 'ok' según la fecha de vencimiento de un lote. Vence al final del día indicado.
export function estadoVencimiento(fecha, now = new Date(), diasAviso = 30) {
    const vence = parseLocalDate(fecha);
    if (!vence) return null;
    const hoy = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (vence < hoy) return 'vencido';
    const limite = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + diasAviso);
    return vence <= limite ? 'por-vencer' : 'ok';
}

// Supabase devuelve como máximo 1000 filas por consulta: pide páginas hasta traer todo.
// buildQuery debe crear la consulta desde cero y ordenarla de forma estable (por ejemplo, fecha e id).
export async function fetchAll(buildQuery, pageSize = 1000) {
    const rows = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await buildQuery().range(from, from + pageSize - 1);
        if (error) throw error;
        const page = data || [];
        rows.push(...page);
        if (page.length < pageSize) return rows;
    }
}

// Mensaje entendible para errores de Supabase, de la red o de la base de datos.
export function describeError(error) {
    if (!error) return 'Ocurrió un error inesperado.';
    const code = String(error.code || '');
    const message = String(error.message || error);
    if (code === 'PGRST202' || /Could not find the function|schema cache/i.test(message)
        || (/does not exist/i.test(message) && /activo|venta_items|combo_items|mi_perfil|registrar_venta/i.test(message))) {
        return 'La base de datos todavía no tiene la actualización de seguridad. Avísale al administrador.';
    }
    if (/Failed to fetch|NetworkError|fetch failed|Load failed|network/i.test(message)) {
        return 'No hay conexión a internet. Revisa la red e inténtalo de nuevo.';
    }
    if (/JWT expired|refresh token/i.test(message)) return 'Tu sesión expiró. Vuelve a iniciar sesión.';
    if (/row-level security|permission denied/i.test(message)) return 'No tienes permiso para hacer esto.';
    if (/productos_stock_no_negativo/.test(message)) return 'El stock no puede ser negativo.';
    if (/productos_precios_no_negativos/.test(message)) return 'Los precios no pueden ser negativos.';
    if (code === '23505') return 'Ya existe un registro con esos datos.';
    return message;
}

// La base de datos no tiene esa función (falta ejecutar un SQL en Supabase).
// La tabla todavía no existe en la base (falta ejecutar su SQL).
export function tablaFaltante(error) {
    return ['PGRST205', '42P01'].includes(String(error?.code || ''))
        || /schema cache|does not exist/i.test(String(error?.message || ''));
}

export function funcionFaltante(error) {
    return String(error?.code || '') === 'PGRST202' || /Could not find the function/i.test(String(error?.message || ''));
}

// Para buscar productos: sin tildes, sin mayúsculas y con espacios simples.
export function textoBusqueda(texto) {
    return String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// ¿El producto coincide con lo escrito? Cada palabra tiene que aparecer en el nombre o en el código,
// en cualquier orden ("oreo gall" encuentra "Galleta Oreo 36g"). Vacío = todos.
export function coincideBusqueda(producto, termino) {
    const palabras = textoBusqueda(termino).split(' ').filter(Boolean);
    if (!palabras.length) return true;
    const texto = textoBusqueda(`${producto?.nombre ?? ''} ${producto?.codigo ?? ''}`);
    return palabras.every(palabra => texto.includes(palabra));
}

// Código de la operación de Yape / Plin, sin espacios: de 3 a 30 números (se aceptan letras y guiones).
// Devuelve null si no es válido.
export function normalizarCodigoYape(texto) {
    const codigo = String(texto ?? '').replace(/\s+/g, '');
    return /^[0-9A-Za-z-]{3,30}$/.test(codigo) ? codigo : null;
}

// Unidades que el carrito necesita de cada producto (los combos se cuentan por sus componentes).
export function stockRequerido(cart, combos) {
    const requerido = new Map();
    const sumar = (id, cantidad) => requerido.set(String(id), (requerido.get(String(id)) || 0) + cantidad);
    for (const item of cart) {
        const componentes = combos.get(String(item.id));
        if (componentes && componentes.length) {
            for (const componente of componentes) sumar(componente.producto_id, componente.cantidad * item.qty);
        } else {
            sumar(item.id, item.qty);
        }
    }
    return requerido;
}

// Primer producto cuyo stock no alcanza para el carrito, o null si todo alcanza.
export function faltanteDeStock(cart, combos, productsById) {
    for (const [id, requerido] of stockRequerido(cart, combos)) {
        const producto = productsById.get(id);
        if (!producto) return { nombre: 'un producto del combo', disponible: 0, requerido };
        if (producto.stock == null) continue;
        const disponible = Number(producto.stock);
        if (!Number.isFinite(disponible) || requerido > disponible) {
            return { nombre: producto.nombre, disponible: Number.isFinite(disponible) ? disponible : 0, requerido };
        }
    }
    return null;
}

// Totales de un conjunto de ventas. Las reembolsadas se cuentan aparte.
// Cuánto de una venta entró en efectivo y cuánto por Yape/Plin.
// Las ventas antiguas no guardaban el reparto: se toma el total según el método.
export function montosDeVenta(venta) {
    const total = Number(venta?.total) || 0;
    if (venta?.efectivo == null && venta?.yape == null) {
        return venta?.metodo_pago === 'Yape' ? { efectivo: 0, yape: total } : { efectivo: total, yape: 0 };
    }
    return { efectivo: Number(venta.efectivo) || 0, yape: Number(venta.yape) || 0 };
}

// Descuento de la PNP (policía): es el único descuento y cubre todo el ticket (total S/ 0.00).
export function esVentaPNP(venta) {
    return (Number(venta?.descuento) || 0) > 0 && roundMoney(Number(venta?.total) || 0) === 0;
}

export function resumirVentas(ventas) {
    const resumen = { cantidad: 0, ventas: 0, descuentos: 0, costo: 0, efectivo: 0, yape: 0, reembolsos: 0, cantidadReembolsos: 0 };
    for (const venta of ventas) {
        const total = Number(venta.total) || 0;
        if (venta.estado === 'reembolsada') {
            resumen.reembolsos += total;
            resumen.cantidadReembolsos++;
            continue;
        }
        resumen.cantidad++;
        resumen.ventas += total;
        resumen.descuentos += Number(venta.descuento) || 0;
        resumen.costo += Number(venta.costo_total) || 0;
        const montos = montosDeVenta(venta);
        resumen.efectivo += montos.efectivo;
        resumen.yape += montos.yape;
    }
    for (const key of ['ventas', 'descuentos', 'costo', 'efectivo', 'yape', 'reembolsos']) resumen[key] = roundMoney(resumen[key]);
    resumen.margen = roundMoney(resumen.ventas - resumen.costo);
    return resumen;
}

// Productos de una venta: de venta_items (con el costo de ese momento) o, en ventas
// antiguas, de detalles.
function lineasDeVenta(venta) {
    const limpio = nombre => String(nombre ?? '').replace(/_/g, ' ').trim() || 'Producto';
    if (Array.isArray(venta?.venta_items) && venta.venta_items.length) {
        return venta.venta_items.map(item => ({
            id: item.producto_id ?? null, nombre: limpio(item.nombre), cantidad: Number(item.cantidad) || 0,
            precio: Number(item.precio_unitario) || 0, costo: Number(item.costo_unitario) || 0
        }));
    }
    return (Array.isArray(venta?.detalles) ? venta.detalles : []).map(item => ({
        id: item?.id ?? null, nombre: limpio(item?.nombre), cantidad: Number(item?.qty) || 0,
        precio: Number(item?.precio_venta) || 0, costo: Number(item?.precio_compra) || 0
    }));
}

// Lo que se entregó a la PNP (ventas con el botón PNP: 100% de descuento) y los demás
// descuentos (ventas cobradas en parte, de antes del botón PNP). Las reembolsadas no
// cuentan: los productos volvieron al stock.
// valor = lo que no se cobró (precio de venta); costo = lo que pagó la tienda (precio de compra).
export function resumirPnp(ventas) {
    const entregas = [];
    const otros = [];
    const productos = new Map();
    const meses = new Map();
    const totales = { entregas: 0, unidades: 0, valor: 0, costo: 0 };
    const totalOtros = { ventas: 0, unidades: 0, subtotal: 0, descuento: 0, cobrado: 0 };
    const ordenadas = [...(ventas || [])].sort((a, b) => new Date(a.fecha) - new Date(b.fecha) || (Number(a.id) || 0) - (Number(b.id) || 0));
    for (const venta of ordenadas) {
        const descuento = roundMoney(Number(venta?.descuento) || 0);
        if (venta?.estado === 'reembolsada' || !(descuento > 0)) continue;
        const lineas = lineasDeVenta(venta);
        const unidades = lineas.reduce((suma, linea) => suma + linea.cantidad, 0);
        const fecha = new Date(venta.fecha);
        const comun = {
            id: venta.id, fecha, local: venta.local, unidades,
            vendedora: nombreCorto(venta.creado_por_email) || '—',
            productos: lineas.length ? lineas.map(l => `${l.cantidad}x ${l.nombre}`).join(', ') : 'Sin detalle'
        };
        if (!esVentaPNP(venta)) {
            const cobrado = roundMoney(Number(venta.total) || 0);
            const subtotal = roundMoney(venta.subtotal == null ? cobrado + descuento : Number(venta.subtotal) || 0);
            otros.push({ ...comun, subtotal, descuento, cobrado });
            totalOtros.ventas++;
            totalOtros.unidades += unidades;
            totalOtros.subtotal += subtotal;
            totalOtros.descuento += descuento;
            totalOtros.cobrado += cobrado;
            continue;
        }
        const costo = roundMoney(Number(venta.costo_total) || 0);
        entregas.push({ ...comun, valor: descuento, costo });
        totales.entregas++;
        totales.unidades += unidades;
        totales.valor += descuento;
        totales.costo += costo;
        for (const linea of lineas) {
            const clave = linea.id != null ? `id:${linea.id}` : `nombre:${linea.nombre.toLowerCase()}`;
            const fila = productos.get(clave) || { producto: linea.nombre, unidades: 0, valor: 0, costo: 0 };
            fila.producto = linea.nombre; // el nombre de la entrega más reciente
            fila.unidades += linea.cantidad;
            fila.valor += linea.cantidad * linea.precio;
            fila.costo += linea.cantidad * linea.costo;
            productos.set(clave, fila);
        }
        if (Number.isNaN(fecha.getTime())) continue;
        const clave = toMonthInputValue(fecha); // "AAAA-MM"
        const mes = meses.get(clave) || { clave, entregas: 0, unidades: 0, valor: 0, costo: 0 };
        mes.entregas++;
        mes.unidades += unidades;
        mes.valor += descuento;
        mes.costo += costo;
        meses.set(clave, mes);
    }
    const redondear = (obj, claves) => {
        for (const k of claves) obj[k] = roundMoney(obj[k]);
        return obj;
    };
    redondear(totales, ['valor', 'costo']);
    redondear(totalOtros, ['subtotal', 'descuento', 'cobrado']);
    return {
        entregas, totales, otros, totalOtros,
        productos: [...productos.values()].map(p => redondear(p, ['valor', 'costo']))
            .sort((a, b) => b.valor - a.valor || b.unidades - a.unidades || a.producto.localeCompare(b.producto)),
        porMes: [...meses.values()].map(mes => redondear(mes, ['valor', 'costo'])).sort((a, b) => a.clave.localeCompare(b.clave))
    };
}

// Ventas, margen y descuentos por día ("AAAA-MM-DD" en hora local), sin reembolsadas.
export function ventasPorDia(ventas) {
    const dias = new Map();
    for (const venta of ventas) {
        if (venta.estado === 'reembolsada') continue;
        const fecha = new Date(venta.fecha);
        if (Number.isNaN(fecha.getTime())) continue;
        const key = toDateInputValue(fecha);
        const dia = dias.get(key) || { cantidad: 0, ventas: 0, margen: 0, descuentos: 0 };
        const total = Number(venta.total) || 0;
        dia.cantidad++;
        dia.ventas += total;
        dia.margen += total - (Number(venta.costo_total) || 0);
        dia.descuentos += Number(venta.descuento) || 0;
        dias.set(key, dia);
    }
    return dias;
}

// --- Compras y mermas (tabla movimientos_stock, 09_yape_compras_mermas.sql) ---
// Merma: lo que sale del stock sin venderse. Solo el admin la registra.
export const MOTIVOS_MERMA = ['Vencido', 'Dañado o roto', 'Agua para la cafetera', 'Otro'];
// El agua de la cafetera se usa en el local: es consumo, no una pérdida.
export const MOTIVO_CONSUMO = 'Agua para la cafetera';
export const TIPOS_MOVIMIENTO = { compra: 'Compra', merma: 'Merma', ajuste: 'Cambio a mano' };
export const COLUMNAS_MOVIMIENTOS = 'id, fecha, local, producto_id, producto_nombre, tipo, cantidad, stock_antes, stock_despues, costo_unitario, motivo, nota, creado_por_email, anulado_en, anulado_por_email, motivo_anulacion';

// Valor a precio de compra de un movimiento (siempre positivo).
export function valorMovimiento(movimiento) {
    return roundMoney(Math.abs(Number(movimiento?.cantidad) || 0) * (Number(movimiento?.costo_unitario) || 0));
}

// Un movimiento listo para mostrar (pantalla y Excel). Se pueden anular compras y mermas.
export function detalleMovimiento(mv) {
    const numero = valor => (valor === null || valor === undefined || valor === '' ? null : Number(valor));
    const anulado = Boolean(mv?.anulado_en);
    return {
        id: mv?.id,
        fecha: new Date(mv?.fecha),
        tipo: TIPOS_MOVIMIENTO[mv?.tipo] || mv?.tipo || '—',
        producto: String(mv?.producto_nombre ?? '').replace(/_/g, ' ').trim() || 'Producto',
        cantidad: Number(mv?.cantidad) || 0,
        antes: numero(mv?.stock_antes),
        despues: numero(mv?.stock_despues),
        costoUnit: Number(mv?.costo_unitario) || 0,
        valor: valorMovimiento(mv),
        detalle: [mv?.motivo, mv?.nota].filter(Boolean).join(' · '),
        registro: nombreCorto(mv?.creado_por_email) || '—',
        anulado,
        anulable: !anulado && (mv?.tipo === 'compra' || mv?.tipo === 'merma'),
        estado: anulado
            ? `Anulado por ${nombreCorto(mv.anulado_por_email) || '—'}${mv.motivo_anulacion ? `: ${mv.motivo_anulacion}` : ''}`
            : 'Vigente'
    };
}

// Totales de un conjunto de movimientos. Los anulados se cuentan aparte.
export function resumirMovimientos(movimientos) {
    const r = {
        compras: 0, unidadesCompradas: 0, valorCompras: 0,
        mermas: 0, unidadesMerma: 0, valorMermas: 0, valorPerdidas: 0, valorConsumo: 0,
        ajustes: 0, anulados: 0, porMotivo: []
    };
    const motivos = new Map();
    for (const m of movimientos || []) {
        if (m.anulado_en) {
            r.anulados++;
            continue;
        }
        const unidades = Math.abs(Number(m.cantidad) || 0);
        const valor = valorMovimiento(m);
        if (m.tipo === 'compra') {
            r.compras++;
            r.unidadesCompradas += unidades;
            r.valorCompras += valor;
        } else if (m.tipo === 'merma') {
            r.mermas++;
            r.unidadesMerma += unidades;
            r.valorMermas += valor;
            if (m.motivo === MOTIVO_CONSUMO) r.valorConsumo += valor;
            else r.valorPerdidas += valor;
            const motivo = m.motivo || 'Sin motivo';
            const fila = motivos.get(motivo) || { motivo, registros: 0, unidades: 0, valor: 0, consumo: motivo === MOTIVO_CONSUMO };
            fila.registros++;
            fila.unidades += unidades;
            fila.valor += valor;
            motivos.set(motivo, fila);
        } else if (m.tipo === 'ajuste') {
            r.ajustes++;
        }
    }
    for (const key of ['valorCompras', 'valorMermas', 'valorPerdidas', 'valorConsumo']) r[key] = roundMoney(r[key]);
    r.porMotivo = [...motivos.values()].map(f => ({ ...f, valor: roundMoney(f.valor) })).sort((a, b) => b.valor - a.valor);
    return r;
}

// Misma regla que la base de datos (08_solo_admin_reembolsa.sql): solo el admin reembolsa.
export function puedeReembolsar(venta, perfil) {
    if (!venta || !perfil || venta.estado === 'reembolsada') return false;
    return perfil.esAdmin === true;
}

// Texto corto de los productos de una venta, a partir del detalle guardado.
export function resumenProductos(detalles) {
    if (!Array.isArray(detalles) || detalles.length === 0) return 'Sin detalles';
    return detalles.map(item => `${Number(item.qty) || 0}x ${String(item.nombre ?? 'Producto').replace(/_/g, ' ')}`).join(', ');
}

// Parte visible de un correo ("caja1@kalo.pe" → "caja1").
export function nombreCorto(email) {
    const text = String(email ?? '');
    return text.includes('@') ? text.slice(0, text.indexOf('@')) : text;
}

// Descarga un Excel generado en el navegador (no sale a ningún servidor).
const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export function descargarArchivo(contenido, nombre, tipo = TIPO_XLSX) {
    const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombre;
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}
