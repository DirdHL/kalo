import { supabase } from "./supabase.js";
import { state } from "./state.js";
import { customAlert, customConfirm, showToast } from "./ui.js";
import { resolveImage, localPorId } from "./constants.js";
import { escapeHtml, roundMoney, formatMoney, describeError, faltanteDeStock, esVentaPNP, normalizarCodigoYape, funcionFaltante, MOTIVOS_MERMA } from "./utils.js";
import { listaCategorias, mismaCategoria, categoriaVigente, htmlFiltrosCategoria } from "./categorias.js";

// Si entra dinero por Yape / Plin, la vendedora escribe el código de la operación
// (pedido de la jefa, 2026-12-07). Con false se vuelve opcional.
const CODIGO_YAPE_OBLIGATORIO = true;
const TEXTO_MERMA = 'Registrar merma';

export function setupPOS({ onSaleCompleted, onPricesChanged } = {}) {
    const posGrid = document.getElementById('posGrid');
    const posSearch = document.getElementById('posSearch');
    const cartItemsContainer = document.getElementById('cartItems');
    const cartTotalValue = document.getElementById('cartTotalValue');
    const cartItemCount = document.getElementById('cartItemCount');
    const mobileCartTotal = document.getElementById('mobileCartTotal');
    const catalogCount = document.getElementById('catalogCount');
    const paymentMethod = document.getElementById('paymentMethod');
    const splitPaymentSection = document.getElementById('splitPaymentSection');
    const splitEfectivo = document.getElementById('splitEfectivo');
    const splitYape = document.getElementById('splitYape');
    const cobrarBtn = document.getElementById('cobrarBtn');
    const cobrarHtml = cobrarBtn ? cobrarBtn.innerHTML : 'Cobrar';
    const pnpBtn = document.getElementById('pnpBtn');
    const pnpDetail = document.getElementById('pnpDetail');
    const paymentField = document.getElementById('paymentField');
    const yapeCodeField = document.getElementById('yapeCodeField');
    const yapeCodeInput = document.getElementById('yapeCode');
    const mermaBtn = document.getElementById('mermaBtn');
    const mermaDetail = document.getElementById('mermaDetail');
    const mermaField = document.getElementById('mermaField');
    const mermaMotivo = document.getElementById('mermaMotivo');
    const mermaNota = document.getElementById('mermaNota');
    const cartTotalLabel = document.getElementById('cartTotalLabel');
    const posCategoryFilters = document.getElementById('posCategoryFilters');

    const posPrevPageBtn = document.getElementById('posPrevPageBtn');
    const posNextPageBtn = document.getElementById('posNextPageBtn');
    const posPaginationInfo = document.getElementById('posPaginationInfo');

    let posCurrentPage = 1;
    const posItemsPerPage = 25;
    let posFilteredProducts = [];
    let posCurrentCategory = 'Todos';
    let pnpActivo = false; // PNP (policía): el único descuento, 100% del ticket
    let mermaActivo = false; // Merma (solo admin): el ticket solo baja el stock, no se cobra
    let isProcessingSale = false;
    let totalTicket = 0;
    let splitAncla = null; // 'efectivo' | 'yape': el cuadro que escribió la vendedora (se respeta si cambia el total)

    const productsById = () => new Map(state.globalProducts.map(product => [String(product.id), product]));
    // Igual que la base de datos: cada precio se redondea a céntimos antes de multiplicar.
    const lineTotal = item => roundMoney(Number(item.precio_venta) || 0) * item.qty;
    const cartSubtotal = items => roundMoney(items.reduce((sum, item) => sum + lineTotal(item), 0));
    // Lo que vale el ticket a precio de compra (lo que se pierde en una merma).
    const cartCosto = items => roundMoney(items.reduce((sum, item) => sum + (Number(item.precio_compra) || 0) * item.qty, 0));
    const esAdmin = () => Boolean(state.perfil?.esAdmin);

    if (mermaMotivo) {
        mermaMotivo.innerHTML = ['<option value="">Elige el motivo…</option>',
            ...MOTIVOS_MERMA.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m === 'Otro' ? 'Otro (escribe qué pasó)' : m)}</option>`)].join('');
    }

    // --- CATÁLOGO ---
    function renderPosGrid(productsToRender, resetPage = false) {
        if (!posGrid) return;
        if (resetPage) posCurrentPage = 1;
        const term = posSearch ? posSearch.value.toLowerCase().trim() : '';
        posFilteredProducts = (productsToRender || state.globalProducts).filter(product =>
            (posCurrentCategory === 'Todos' || mismaCategoria(product.categoria, posCurrentCategory)) &&
            ((product.nombre || '').toLowerCase().includes(term) || (product.codigo || '').toLowerCase().includes(term))
        );

        posGrid.innerHTML = '';
        const totalPages = Math.ceil(posFilteredProducts.length / posItemsPerPage) || 1;
        posCurrentPage = Math.min(Math.max(1, posCurrentPage), totalPages);
        const startIndex = (posCurrentPage - 1) * posItemsPerPage;
        const paginatedItems = posFilteredProducts.slice(startIndex, startIndex + posItemsPerPage);
        if (catalogCount) {
            const count = posFilteredProducts.length;
            catalogCount.textContent = `${count} ${count === 1 ? 'producto' : 'productos'}`;
        }

        if (paginatedItems.length === 0) {
            posGrid.innerHTML = `
                <div class="catalog-empty">
                    <span class="empty-state-icon" aria-hidden="true">⌕</span>
                    <h3>No encontramos productos</h3>
                    <p>Prueba con otro nombre, código o categoría.</p>
                </div>
            `;
        }

        paginatedItems.forEach(prod => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'product-card';
            card.title = prod.nombre || '';
            const precio = formatMoney(prod.precio_venta);
            card.setAttribute?.('aria-label', `Agregar ${prod.nombre} al ticket, ${precio}`);
            const stock = prod.stock == null ? null : Number(prod.stock);
            const stockLabel = stock !== null && Number.isFinite(stock)
                ? `<span class="product-stock${stock === 0 ? ' is-empty' : ''}">${stock === 0 ? 'Sin stock' : `${stock} disponibles`}</span>`
                : '';
            card.innerHTML = `
                <img class="product-image" src="${escapeHtml(resolveImage(prod.imagen))}" alt="${escapeHtml(prod.nombre)}" loading="lazy">
                <h3>${escapeHtml(prod.nombre)}</h3>
                <p class="product-price">${escapeHtml(precio)}</p>
                ${stockLabel}
            `;
            card.addEventListener('click', () => addToCart(prod));
            posGrid.appendChild(card);
        });

        if (posPaginationInfo) posPaginationInfo.textContent = `Página ${posCurrentPage} de ${totalPages}`;
        if (posPrevPageBtn) posPrevPageBtn.disabled = posCurrentPage === 1;
        if (posNextPageBtn) posNextPageBtn.disabled = posCurrentPage === totalPages;
    }

    posPrevPageBtn?.addEventListener('click', () => {
        if (posCurrentPage > 1) {
            posCurrentPage--;
            renderPosGrid(posFilteredProducts);
        }
    });

    posNextPageBtn?.addEventListener('click', () => {
        const totalPages = Math.ceil(posFilteredProducts.length / posItemsPerPage) || 1;
        if (posCurrentPage < totalPages) {
            posCurrentPage++;
            renderPosGrid(posFilteredProducts);
        }
    });

    function filterPosProducts() {
        renderPosGrid(state.globalProducts, true);
    }

    if (posSearch) {
        posSearch.addEventListener('input', filterPosProducts);
        posSearch.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            const term = event.target.value.trim().toLowerCase();
            if (!term) return;
            const exactMatch = state.globalProducts.find(p => p.codigo && p.codigo.toLowerCase() === term);
            const filtered = exactMatch ? [exactMatch] : state.globalProducts.filter(p =>
                (p.nombre || '').toLowerCase().includes(term) || (p.codigo && p.codigo.toLowerCase().includes(term)));
            if (filtered.length === 1) {
                addToCart(filtered[0]);
                event.target.value = '';
                renderPosGrid(state.globalProducts, true);
            }
        });
    }

    // Filtros de categoría: las de siempre + las que crearon las vendedoras en este local.
    function renderCategorias() {
        if (!posCategoryFilters) return;
        const categorias = listaCategorias(state.globalProducts, [], state.iconosCategoria);
        posCurrentCategory = categoriaVigente(posCurrentCategory, categorias);
        posCategoryFilters.innerHTML = htmlFiltrosCategoria(categorias, 'cat-filter-btn', posCurrentCategory);
    }

    posCategoryFilters?.addEventListener('click', event => {
        const boton = event.target.closest?.('.cat-filter-btn');
        if (!boton) return;
        posCurrentCategory = boton.getAttribute('data-cat') || 'Todos';
        renderCategorias();
        filterPosProducts();
    });

    // --- TICKET ---
    function avisarFaltante(faltante) {
        showToast(`Sin stock suficiente de ${faltante.nombre}: disponible ${faltante.disponible}.`, 'warning');
    }

    function addToCart(prod) {
        if (isProcessingSale || !prod) return false;
        // Escanear el siguiente producto con el aviso de venta abierto empieza la nueva venta.
        cerrarAvisoDeVenta();
        const existing =state.cart.find(item => String(item.id) === String(prod.id));
        const nextCart = existing
            ? state.cart.map(item => (item === existing ? { ...item, qty: item.qty + 1 } : item))
            : [...state.cart, { ...prod, qty: 1 }];
        const faltante = faltanteDeStock(nextCart, state.combos, productsById());
        if (faltante) {
            avisarFaltante(faltante);
            return false;
        }
        if (existing) existing.qty++;
        else state.cart.push({ ...prod, qty: 1 });
        renderCart();
        return true;
    }

    function updateQty(index, delta) {
        if (isProcessingSale || !state.cart[index] || !Number.isInteger(delta)) return;
        if (delta > 0) {
            const nextCart = state.cart.map((item, i) => (i === index ? { ...item, qty: item.qty + delta } : item));
            const faltante = faltanteDeStock(nextCart, state.combos, productsById());
            if (faltante) {
                avisarFaltante(faltante);
                return;
            }
        }
        state.cart[index].qty += delta;
        if (state.cart[index].qty <= 0) state.cart.splice(index, 1);
        renderCart();
    }

    cartItemsContainer?.addEventListener('click', event => {
        const button = event.target.closest?.('[data-qty-delta]');
        if (button) updateQty(Number(button.dataset.index), Number(button.dataset.qtyDelta));
    });

    function renderCart() {
        if (!cartItemsContainer || !cartTotalValue) return;
        cartItemsContainer.innerHTML = '';

        if (state.cart.length === 0) {
            cartItemsContainer.innerHTML = `
                <div class="cart-empty">
                    <span class="empty-state-icon" aria-hidden="true">＋</span>
                    <h3>Tu ticket está vacío</h3>
                    <p>Selecciona un producto para comenzar.</p>
                </div>
            `;
        }

        state.cart.forEach((item, index) => {
            const row = document.createElement('div');
            row.className = 'cart-item';
            const nombre = escapeHtml(item.nombre);
            row.innerHTML = `
                <div class="cart-item-info">
                    <p class="cart-item-title">${nombre}</p>
                    <p class="cart-item-price">${escapeHtml(formatMoney(item.precio_venta))} x ${item.qty}</p>
                </div>
                <div class="cart-item-qty">
                    <button type="button" class="qty-btn" aria-label="Quitar una unidad de ${nombre}" data-index="${index}" data-qty-delta="-1">−</button>
                    <span>${item.qty}</span>
                    <button type="button" class="qty-btn" aria-label="Añadir una unidad de ${nombre}" data-index="${index}" data-qty-delta="1">+</button>
                </div>
            `;
            cartItemsContainer.appendChild(row);
        });

        if (state.cart.length === 0) {
            pnpActivo = false;
            mermaActivo = false;
        }
        if (!esAdmin()) mermaActivo = false;
        const subtotal = cartSubtotal(state.cart);
        const total = roundMoney(subtotal - descuentoDe(subtotal));
        mostrarModos(subtotal);
        // En una merma no se cobra: se muestra lo que vale a precio de compra.
        cartTotalValue.textContent = formatMoney(mermaActivo ? cartCosto(state.cart) : total);
        ajustarPagoDividido(total);
        if (mobileCartTotal) mobileCartTotal.textContent = cartTotalValue.textContent;
        if (cartItemCount) {
            const count = state.cart.reduce((sum, item) => sum + item.qty, 0);
            cartItemCount.textContent = `${count} ${count === 1 ? 'producto' : 'productos'}`;
        }
    }

    function resetPaymentControls() {
        pnpActivo = false;
        mermaActivo = false;
        if (paymentMethod) paymentMethod.value = 'Efectivo';
        if (splitEfectivo) splitEfectivo.value = '';
        if (splitYape) splitYape.value = '';
        if (yapeCodeInput) yapeCodeInput.value = '';
        if (mermaMotivo) mermaMotivo.value = '';
        if (mermaNota) mermaNota.value = '';
        splitAncla = null;
        mostrarModos(0);
    }

    // --- PAGO DIVIDIDO (Efectivo + Yape/Plin) ---
    // Al elegirlo se reparte mitad y mitad. Si escriben en un cuadro, el otro se completa
    // para que los dos sumen siempre el total (total 4, efectivo 3 → Yape/Plin 1).
    const montoEscrito = input => {
        const valor = Number(input?.value);
        return input && String(input.value).trim() !== '' && Number.isFinite(valor) && valor > 0 ? roundMoney(valor) : 0;
    };
    const campoDe = nombre => (nombre === 'yape' ? splitYape : splitEfectivo);
    const otroCampo = nombre => (nombre === 'yape' ? splitEfectivo : splitYape);

    function completarPago(nombre, total = totalTicket) {
        const otro = otroCampo(nombre);
        if (otro) otro.value = Math.max(0, roundMoney(total - montoEscrito(campoDe(nombre)))).toFixed(2);
    }

    function repartirMitad(total = totalTicket) {
        if (!splitEfectivo || !splitYape) return;
        const mitad = roundMoney(total / 2);
        splitEfectivo.value = mitad.toFixed(2);
        splitYape.value = roundMoney(total - mitad).toFixed(2);
    }

    function ajustarPagoDividido(total) {
        totalTicket = total;
        if (paymentMethod?.value !== 'Ambos') return;
        if (!splitAncla) {
            repartirMitad(total);
            return;
        }
        const campo = campoDe(splitAncla);
        if (campo && montoEscrito(campo) > total) campo.value = total.toFixed(2);
        completarPago(splitAncla, total);
    }

    for (const nombre of ['efectivo', 'yape']) {
        const campo = campoDe(nombre);
        // Mientras escriben solo se toca el otro cuadro (no se les mueve lo que están escribiendo).
        campo?.addEventListener('input', () => {
            splitAncla = nombre;
            completarPago(nombre);
        });
        // Al salir del cuadro: no puede pasar del total y queda con dos decimales.
        campo?.addEventListener('change', () => {
            const valor = Number(campo.value);
            if (String(campo.value).trim() !== '' && Number.isFinite(valor) && valor >= 0) {
                campo.value = Math.min(roundMoney(valor), totalTicket).toFixed(2);
            }
            completarPago(nombre);
        });
    }

    function clearCart() {
        state.cart = [];
        resetPaymentControls();
        renderCart();
    }

    // Tras recargar productos: el ticket toma los precios y el stock actuales.
    function onProductsLoaded(products) {
        const byId = new Map(products.map(product => [String(product.id), product]));
        const quitados = [];
        state.cart = state.cart.filter(item => {
            const fresh = byId.get(String(item.id));
            if (!fresh) {
                quitados.push(item.nombre);
                return false;
            }
            Object.assign(item, fresh, { qty: item.qty });
            return true;
        });
        if (quitados.length) showToast(`Se quitó del ticket porque ya no está disponible: ${quitados.join(', ')}.`, 'warning', 6000);
        renderCategorias();
        renderPosGrid(products);
        renderCart();
    }

    // --- DESCUENTO PNP Y MERMA ---
    // Con PNP activo el ticket queda en S/ 0.00 y no se pide método de pago.
    // Con Merma (solo admin) tampoco se cobra: los productos solo se descuentan del stock.
    const descuentoDe = subtotal => (pnpActivo ? subtotal : 0);

    function mostrarModos(subtotal) {
        if (pnpBtn) {
            pnpBtn.classList.toggle('is-active', pnpActivo);
            pnpBtn.setAttribute('aria-pressed', String(pnpActivo));
        }
        if (pnpDetail) pnpDetail.textContent = pnpActivo ? `- ${formatMoney(subtotal)} · toca para quitar` : '100% de descuento';
        if (mermaBtn) {
            mermaBtn.classList.toggle('hidden', !esAdmin());
            mermaBtn.classList.toggle('is-active', mermaActivo);
            mermaBtn.setAttribute('aria-pressed', String(mermaActivo));
        }
        if (mermaDetail) mermaDetail.textContent = mermaActivo ? 'No se cobra · toca para quitar' : 'Vencidos, cafetera: solo stock';
        mermaField?.classList.toggle('hidden', !mermaActivo);
        const sinPago = pnpActivo || mermaActivo;
        paymentField?.classList.toggle('hidden', sinPago);
        splitPaymentSection?.classList.toggle('hidden', sinPago || paymentMethod?.value !== 'Ambos');
        // El código de Yape / Plin se pide solo si se cobra por Yape (o mitad y mitad).
        yapeCodeField?.classList.toggle('hidden', sinPago || !['Yape', 'Ambos'].includes(paymentMethod?.value));
        if (cartTotalLabel) cartTotalLabel.textContent = mermaActivo ? 'Merma · precio de compra' : 'Total a pagar';
        ponerTextoCobrar();
    }

    // El botón grande dice "Cobrar" o, en una merma, "Registrar merma".
    function ponerTextoCobrar() {
        if (!cobrarBtn || isProcessingSale) return;
        cobrarBtn.classList.toggle('is-merma', mermaActivo);
        const texto = mermaActivo ? TEXTO_MERMA : cobrarHtml;
        if (cobrarBtn.innerHTML !== texto) cobrarBtn.innerHTML = texto;
    }

    pnpBtn?.addEventListener('click', () => {
        if (isProcessingSale) return;
        if (!pnpActivo && state.cart.length === 0) {
            showToast('Primero agrega los productos al ticket.', 'warning');
            return;
        }
        pnpActivo = !pnpActivo;
        if (pnpActivo) mermaActivo = false;
        renderCart();
    });

    mermaBtn?.addEventListener('click', () => {
        if (isProcessingSale || !esAdmin()) return;
        if (!mermaActivo && state.cart.length === 0) {
            showToast('Primero agrega al ticket los productos que se van a descontar.', 'warning');
            return;
        }
        mermaActivo = !mermaActivo;
        if (mermaActivo) pnpActivo = false;
        renderCart();
        if (mermaActivo) mermaMotivo?.focus?.();
    });

    mermaMotivo?.addEventListener('change', () => {
        if (mermaNota) mermaNota.placeholder = mermaMotivo.value === 'Otro' ? '¿Qué pasó? (obligatorio)' : 'Detalle (opcional)';
    });

    paymentMethod?.addEventListener('change', event => {
        const split = event.target.value === 'Ambos';
        splitAncla = null;
        if (split) repartirMitad();
        mostrarModos(cartSubtotal(state.cart));
    });

    // --- BOLETA ---
    function setText(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function showReceipt(venta) {
        const receiptModal = document.getElementById('receiptModal');
        if (!receiptModal) return;
        const local = localPorId(venta.local || state.currentLocal);
        const numero = venta.id == null ? '' : String(venta.id);
        setText('receiptLocalName', `Local: ${local ? local.nombre : state.currentLocal}`);
        setText('receiptSaleNumber', numero ? `Venta N° ${numero.length > 12 ? numero.slice(0, 8).toUpperCase() : numero}` : '');
        const now = new Date();
        setText('receiptDate', `${now.toLocaleDateString('es-PE')} ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}`);

        const tbody = document.getElementById('receiptItems');
        if (tbody) {
            tbody.innerHTML = '';
            for (const item of venta.items || []) {
                const row = document.createElement('tr');
                const description = document.createElement('td');
                description.textContent = `${item.cantidad}x ${item.nombre}`;
                const amount = document.createElement('td');
                amount.className = 'receipt-amount';
                amount.textContent = formatMoney(roundMoney(Number(item.precio_unitario) * item.cantidad));
                row.appendChild(description);
                row.appendChild(amount);
                tbody.appendChild(row);
            }
        }

        setText('receiptSubtotal', formatMoney(venta.subtotal));
        const discountRow = document.getElementById('receiptDiscountRow');
        const descuento = Number(venta.descuento) || 0;
        if (discountRow) discountRow.classList.toggle('hidden', descuento <= 0);
        setText('receiptDiscount', `- ${formatMoney(descuento)}`);
        setText('receiptTotal', formatMoney(venta.total));
        const pnp = esVentaPNP(venta);
        // El código de Yape / Plin que guardó la base (para comparar con el celular).
        const codigo = venta.codigo_yape ? ` · Cód. ${venta.codigo_yape}` : '';
        setText('receiptPaymentMethod', pnp ? 'PNP: 100% de descuento'
            : (venta.metodo_pago === 'Ambos'
                ? `${formatMoney(venta.efectivo)} Efvo | ${formatMoney(venta.yape)} Yape`
                : `Pago: ${venta.metodo_pago === 'Yape' ? 'Yape / Plin' : venta.metodo_pago}`) + codigo);

        // Aviso de venta exitosa. La boleta ya no se imprime sola (no todos los locales tienen
        // impresora): solo si la vendedora toca "Imprimir boleta".
        const pago = venta.metodo_pago === 'Ambos' ? 'Efectivo + Yape'
            : venta.metodo_pago === 'Yape' ? 'Yape / Plin' : (venta.metodo_pago || 'Efectivo');
        setText('saleSuccessTotal', formatMoney(venta.total));
        const textoPago = pnp ? 'Venta PNP (100% de descuento)' : `Cobrado con ${pago}${codigo}`;
        setText('saleSuccessDetail', `${textoPago}${numero ? ` · Venta N° ${numero.length > 12 ? numero.slice(0, 8).toUpperCase() : numero}` : ''}`);

        receiptModal.classList.remove('hidden');
        const closeBtn = document.getElementById('closeReceiptBtn');
        const printBtn = document.getElementById('printReceiptBtn');
        if (closeBtn) closeBtn.onclick = cerrarAvisoDeVenta;
        if (printBtn) printBtn.onclick = () => window.print();
        receiptModal.onkeydown = event => {
            if (event.key === 'Escape') cerrarAvisoDeVenta();
        };
        closeBtn?.focus?.();
    }

    function cerrarAvisoDeVenta() {
        const receiptModal = document.getElementById('receiptModal');
        if (!receiptModal) return;
        receiptModal.classList.add('hidden');
        receiptModal.onkeydown = null;
    }

    // --- COBRAR ---
    async function checkout() {
        if (isProcessingSale) return;
        if (mermaActivo) return registrarMerma();
        if (state.cart.length === 0) {
            await customAlert('El ticket está vacío.', 'Aviso', '⚠️');
            return;
        }
        const saleItems = state.cart.map(item => ({ ...item }));
        if (saleItems.some(item => !Number.isSafeInteger(item.qty) || item.qty <= 0 ||
            !Number.isFinite(Number(item.precio_venta ?? 0)) || Number(item.precio_venta ?? 0) < 0)) {
            await customAlert('Revisa los precios y cantidades del ticket.', 'Datos inválidos', '⚠️');
            return;
        }
        const subtotal = cartSubtotal(saleItems);
        const discount = descuentoDe(subtotal);
        const total = roundMoney(subtotal - discount);
        // Venta PNP: no entra dinero, se registra como efectivo S/ 0.00.
        const metodo = pnpActivo ? 'Efectivo' : (paymentMethod ? paymentMethod.value : 'Efectivo');
        if (!['Efectivo', 'Yape', 'Ambos'].includes(metodo)) {
            await customAlert('Selecciona un método de pago válido.', 'Pago inválido', '⚠️');
            return;
        }

        let efectivo = null;
        let yape = null;
        if (metodo === 'Ambos') {
            const ef = Number(splitEfectivo ? splitEfectivo.value : NaN);
            const yp = Number(splitYape ? splitYape.value : NaN);
            if (!Number.isFinite(ef) || !Number.isFinite(yp) || ef < 0 || yp < 0) {
                await customAlert('Los montos de efectivo y Yape deben ser números mayores o iguales a cero.', 'Montos incorrectos', '⚠️');
                return;
            }
            efectivo = roundMoney(ef);
            yape = roundMoney(yp);
            if (roundMoney(efectivo + yape) !== total) {
                await customAlert(`Los montos divididos (${formatMoney(ef + yp)}) no coinciden con el total a pagar (${formatMoney(total)}).`, 'Montos incorrectos', '⚠️');
                return;
            }
        }

        // Código de la operación de Yape / Plin: solo si entró algo por Yape.
        const montoYape = metodo === 'Yape' ? total : metodo === 'Ambos' ? yape : 0;
        let codigoYape = null;
        if (montoYape > 0) {
            const escrito = yapeCodeInput ? String(yapeCodeInput.value).trim() : '';
            codigoYape = normalizarCodigoYape(escrito);
            if (escrito && !codigoYape) {
                await customAlert('El código de Yape / Plin no es válido. Escribe solo los números de la operación (de 3 a 30).', 'Código de Yape', '⚠️');
                yapeCodeInput?.focus?.();
                return;
            }
            if (!codigoYape && CODIGO_YAPE_OBLIGATORIO) {
                await customAlert('Escribe el código de la operación de Yape / Plin antes de cobrar. Sale en el Yape del cliente y en el del local.', 'Falta el código de Yape', '📱');
                yapeCodeInput?.focus?.();
                return;
            }
        }

        try {
            isProcessingSale = true;
            if (cobrarBtn) {
                cobrarBtn.disabled = true;
                cobrarBtn.textContent = 'Procesando...';
            }
            const params = {
                p_local: state.currentLocal,
                p_items: saleItems.map(item => ({ id: item.id, cantidad: item.qty })),
                p_descuento: roundMoney(discount),
                p_metodo: metodo,
                p_efectivo: efectivo,
                p_yape: yape,
                p_total_esperado: total
            };
            if (codigoYape) params.p_codigo_yape = codigoYape;
            let { data, error } = await supabase.rpc('registrar_venta', params);
            let codigoPerdido = false;
            // Si la base todavía no acepta el código (falta 09 en Supabase), no se pierde la venta:
            // no se registró nada, así que se vuelve a intentar sin el código y se avisa.
            if (error && codigoYape && funcionFaltante(error)) {
                delete params.p_codigo_yape;
                ({ data, error } = await supabase.rpc('registrar_venta', params));
                codigoPerdido = !error;
            }
            if (error) throw error;

            clearCart();
            showReceipt(data || {});
            if (codigoPerdido) showToast('La venta se registró, pero sin el código de Yape: falta una actualización de la base de datos (avísale al administrador).', 'warning', 8000);
            try {
                if (typeof onSaleCompleted === 'function') await onSaleCompleted();
            } catch {
                showToast('La venta se registró, pero no se pudo actualizar el inventario en pantalla.', 'warning', 6000);
            }
        } catch (err) {
            if (err?.code === 'KL001' && typeof onPricesChanged === 'function') onPricesChanged();
            await customAlert(`No se pudo registrar la venta: ${describeError(err)}`, 'Error', '⚠️');
        } finally {
            isProcessingSale = false;
            if (cobrarBtn) {
                cobrarBtn.disabled = false;
                cobrarBtn.innerHTML = cobrarHtml;
            }
        }
    }

    // --- MERMA (solo admin) ---
    // Como la PNP, pero no es una venta: los productos del ticket solo se descuentan
    // del stock y quedan en "Compras y mermas" con el motivo.
    async function registrarMerma() {
        if (isProcessingSale) return;
        if (!esAdmin()) {
            mermaActivo = false;
            renderCart();
            return;
        }
        if (state.cart.length === 0) {
            await customAlert('El ticket está vacío.', 'Aviso', '⚠️');
            return;
        }
        const items = state.cart.map(item => ({ ...item }));
        const combo = items.find(item => state.combos?.has?.(String(item.id)));
        if (combo) {
            await customAlert(`Los combos no se registran como merma. Quita "${combo.nombre}" y agrega sus productos sueltos.`, 'Merma', '🍔');
            return;
        }
        if (items.some(item => !Number.isSafeInteger(item.qty) || item.qty <= 0)) {
            await customAlert('Revisa las cantidades del ticket.', 'Datos inválidos', '⚠️');
            return;
        }
        const motivo = mermaMotivo ? mermaMotivo.value : '';
        if (!MOTIVOS_MERMA.includes(motivo)) {
            await customAlert('Elige el motivo de la merma (por ejemplo, Vencido o Agua para la cafetera).', 'Falta el motivo', '⚠️');
            mermaMotivo?.focus?.();
            return;
        }
        const nota = mermaNota ? String(mermaNota.value).trim() : '';
        if (motivo === 'Otro' && nota.length < 3) {
            await customAlert('Con el motivo "Otro", escribe en el detalle qué pasó.', 'Falta el detalle', '⚠️');
            mermaNota?.focus?.();
            return;
        }
        const lista = items.map(item => `${item.qty}x ${item.nombre}`).join(', ');
        const ok = await customConfirm(
            `Se descontará del stock: ${lista}.\nMotivo: ${motivo}${nota ? ` (${nota})` : ''}.\n\nNo es una venta: no entra a la caja.`,
            '¿Registrar la merma?', '📦');
        if (!ok) return;

        try {
            isProcessingSale = true;
            if (cobrarBtn) {
                cobrarBtn.disabled = true;
                cobrarBtn.textContent = 'Registrando...';
            }
            const { data, error } = await supabase.rpc('registrar_merma', {
                p_local: state.currentLocal,
                p_items: items.map(item => ({ id: item.id, cantidad: item.qty })),
                p_motivo: motivo,
                p_nota: nota || null
            });
            if (error) throw error;
            clearCart();
            const unidades = Number(data?.unidades) || items.reduce((suma, item) => suma + item.qty, 0);
            showToast(`Merma registrada: ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'} (${formatMoney(data?.valor)} a precio de compra). Ya se descontó del stock.`, 'success', 6000);
            try {
                if (typeof onSaleCompleted === 'function') await onSaleCompleted();
            } catch {
                showToast('La merma se registró, pero no se pudo actualizar el inventario en pantalla.', 'warning', 6000);
            }
        } catch (err) {
            const mensaje = funcionFaltante(err) ? 'Falta una actualización de la base de datos (09). Avísale al administrador.' : describeError(err);
            await customAlert(`No se pudo registrar la merma: ${mensaje}`, 'Error', '⚠️');
        } finally {
            isProcessingSale = false;
            if (cobrarBtn) cobrarBtn.disabled = false;
            ponerTextoCobrar();
        }
    }

    cobrarBtn?.addEventListener('click', checkout);

    renderCart();

    return {
        renderPosGrid,
        addToCart,
        renderCart,
        clearCart,
        onProductsLoaded,
        checkout,
        registrarMerma
    };
}
