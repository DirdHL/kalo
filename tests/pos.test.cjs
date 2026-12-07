const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule, utils, constants, categorias, element, rendered, fakeDocument, elements, fakeSupabase, plain } = require('./helpers.cjs');

const POS_IDS = ['posGrid', 'posSearch', 'cartItems', 'cartTotalValue', 'cartItemCount', 'mobileCartTotal', 'catalogCount',
    'posCategoryFilters', 'paymentMethod', 'splitPaymentSection', 'splitEfectivo', 'splitYape', 'cobrarBtn', 'pnpBtn', 'pnpDetail', 'paymentField',
    'posPrevPageBtn', 'posNextPageBtn', 'posPaginationInfo', 'receiptModal', 'receiptLocalName', 'receiptSaleNumber',
    'receiptDate', 'receiptItems', 'receiptSubtotal', 'receiptDiscountRow', 'receiptDiscount', 'receiptTotal',
    'receiptPaymentMethod', 'closeReceiptBtn', 'printReceiptBtn', 'saleSuccessTotal', 'saleSuccessDetail',
    'yapeCodeField', 'yapeCode', 'mermaBtn', 'mermaDetail', 'mermaField', 'mermaMotivo', 'mermaNota', 'cartTotalLabel'];
const XSS = '<img src=x onerror=alert(1)>';
const VENDEDORA = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false };
const ADMIN = { rol: 'admin', local: null, esAdmin: true };

const product = (id = 1, overrides = {}) => ({ id, nombre: `Producto ${id}`, categoria: 'Bebidas', stock: 10, precio_compra: 4, precio_venta: 10, local: 'LAS BRISAS', ...overrides });

function setupPos({ products = [product()], cart = [], combos = new Map(), rpc, merma, onSaleCompleted, onPricesChanged, perfil = VENDEDORA, confirm = true } = {}) {
    const ids = elements(POS_IDS);
    ids.paymentMethod.value = 'Efectivo';
    ids.splitPaymentSection.classList.add('hidden');
    ids.receiptModal.classList.add('hidden');
    ids.yapeCodeField.classList.add('hidden');
    ids.mermaBtn.classList.add('hidden');
    ids.mermaField.classList.add('hidden');
    ids.cobrarBtn.innerHTML = 'Cobrar <svg class="icon"></svg>';
    const state = { cart: cart.map(item => ({ ...item })), globalProducts: products.map(p => ({ ...p })), combos, currentLocal: 'LAS BRISAS', perfil };
    const alerts = [];
    const toasts = [];
    const confirms = [];
    const timers = new Map();
    const prints = [];
    // Respuesta como la de registrar_venta (precios desde "la base")
    const servidor = params => {
        const items = params.p_items.map(({ id, cantidad }) => {
            const p = products.find(x => String(x.id) === String(id));
            return { nombre: p.nombre, cantidad, precio_unitario: Math.round(p.precio_venta * 100) / 100 };
        });
        const subtotal = items.reduce((sum, item) => sum + item.cantidad * item.precio_unitario, 0);
        const total = subtotal - params.p_descuento;
        const yape = params.p_metodo === 'Ambos' ? params.p_yape : params.p_metodo === 'Yape' ? total : 0;
        return {
            id: 77, local: params.p_local, subtotal, descuento: params.p_descuento, total, metodo_pago: params.p_metodo,
            efectivo: params.p_metodo === 'Ambos' ? params.p_efectivo : params.p_metodo === 'Efectivo' ? total : 0,
            yape, codigo_yape: yape > 0 ? params.p_codigo_yape ?? null : null,
            items
        };
    };
    // Como registrar_merma: devuelve unidades y valor a precio de compra.
    const servidorMerma = params => ({
        productos: params.p_items.length,
        unidades: params.p_items.reduce((s, i) => s + i.cantidad, 0),
        valor: params.p_items.reduce((s, i) => s + i.cantidad * (products.find(p => String(p.id) === String(i.id))?.precio_compra || 0), 0)
    });
    const supabase = fakeSupabase({ rpc: { registrar_venta: rpc || servidor, registrar_merma: merma || servidorMerma } });
    const { exports } = loadModule('pos.js', {
        document: fakeDocument(ids),
        window: { addEventListener() {}, removeEventListener() {}, print() { prints.push(1); } },
        state, supabase,
        setTimeout(callback) { const id = timers.size + 1; timers.set(id, callback); return id; },
        clearTimeout(id) { timers.delete(id); },
        customAlert: async message => { alerts.push(message); },
        customConfirm: async message => { confirms.push(message); return typeof confirm === 'function' ? confirm(message) : confirm; },
        showToast: (message, type) => toasts.push({ message, type }),
        resolveImage: () => './kalo-logo.png',
        localPorId: constants().localPorId,
        ...categorias(),
        ...utils()
    });
    const pos = exports.setupPOS({ onSaleCompleted, onPricesChanged });
    const elegirCategoria = cat => ids.posCategoryFilters.dispatch('click', {
        target: { closest: sel => (sel === '.cat-filter-btn' ? { getAttribute: () => cat } : null) }
    });
    const pagarCon = async metodo => {
        ids.paymentMethod.value = metodo;
        await ids.paymentMethod.dispatch('change');
    };
    return { ids, state, supabase, pos, alerts, toasts, confirms, timers, prints, elegirCategoria, pagarCon };
}

const clickQty = (t, index, delta) => t.ids.cartItems.dispatch('click', {
    target: { closest: () => ({ dataset: { index: String(index), qtyDelta: String(delta) } }) }
});

test('el botón PNP deja el ticket en S/ 0.00, sigue la cantidad y se quita al tocarlo otra vez', async () => {
    const t = setupPos({ cart: [{ ...product(), qty: 1 }] });
    await t.ids.pnpBtn.click();
    assert.equal(t.ids.cartTotalValue.textContent, 'S/ 0.00');
    assert.equal(t.ids.pnpBtn.classList.contains('is-active'), true);
    assert.equal(t.ids.pnpBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(t.ids.pnpDetail.textContent, '- S/ 10.00 · toca para quitar');
    assert.equal(t.ids.paymentField.classList.contains('hidden'), true, 'sin método de pago: no se cobra nada');
    t.pos.addToCart(product());
    assert.equal(t.ids.cartTotalValue.textContent, 'S/ 0.00');
    assert.equal(t.ids.pnpDetail.textContent, '- S/ 20.00 · toca para quitar');

    await t.ids.pnpBtn.click();
    assert.equal(t.ids.cartTotalValue.textContent, 'S/ 20.00');
    assert.equal(t.ids.pnpBtn.classList.contains('is-active'), false);
    assert.equal(t.ids.pnpDetail.textContent, '100% de descuento');
    assert.equal(t.ids.paymentField.classList.contains('hidden'), false);

    const vacio = setupPos();
    await vacio.ids.pnpBtn.click();
    assert.equal(vacio.ids.pnpBtn.classList.contains('is-active'), false, 'con el ticket vacío no se activa');
    assert.match(vacio.toasts[0].message, /agrega los productos/);
});

test('una venta PNP se registra con 100% de descuento, en efectivo S/ 0.00', async () => {
    const t = setupPos({ cart: [{ ...product(), qty: 2 }] });
    t.ids.paymentMethod.value = 'Ambos';
    await t.ids.paymentMethod.dispatch('change');
    await t.ids.pnpBtn.click();
    assert.equal(t.ids.splitPaymentSection.classList.contains('hidden'), true);
    await t.pos.checkout();

    assert.equal(t.alerts.length, 0, t.alerts.join(' | '));
    assert.deepEqual(plain(t.supabase.rpcCalls[0].params), {
        p_local: 'LAS BRISAS', p_items: [{ id: 1, cantidad: 2 }],
        p_descuento: 20, p_metodo: 'Efectivo', p_efectivo: null, p_yape: null, p_total_esperado: 0
    });
    assert.equal(t.ids.receiptPaymentMethod.textContent, 'PNP: 100% de descuento');
    assert.equal(t.ids.saleSuccessDetail.textContent, 'Venta PNP (100% de descuento) · Venta N° 77');
    assert.equal(t.ids.pnpBtn.classList.contains('is-active'), false, 'la siguiente venta empieza sin PNP');
    assert.equal(t.ids.paymentField.classList.contains('hidden'), false);
});

test('cobrar valida el pago dividido antes de llamar a la base', async () => {
    const negative = setupPos({ cart: [{ ...product(), qty: 1 }] });
    negative.ids.paymentMethod.value = 'Ambos';
    negative.ids.splitEfectivo.value = '-5';
    negative.ids.splitYape.value = '15';
    await negative.pos.checkout();
    assert.equal(negative.supabase.rpcCalls.length, 0);
    assert.match(negative.alerts[0], /mayores o iguales a cero/);

    const short = setupPos({ cart: [{ ...product(), qty: 1 }] });
    short.ids.paymentMethod.value = 'Ambos';
    short.ids.splitEfectivo.value = '0';
    short.ids.splitYape.value = '9.99';
    await short.pos.checkout();
    assert.equal(short.supabase.rpcCalls.length, 0);
    assert.match(short.alerts[0], /no coinciden/);

    const empty = setupPos();
    await empty.pos.checkout();
    assert.match(empty.alerts[0], /vacío/);
});

test('efectivo + Yape/Plin: se reparte mitad y mitad y el otro cuadro completa el total', async () => {
    const agua = product(1, { precio_venta: 4 });
    const t = setupPos({ products: [agua], cart: [{ ...agua, qty: 1 }] });
    const escribir = async (campo, valor, evento = 'input') => { t.ids[campo].value = valor; await t.ids[campo].dispatch(evento); };

    t.ids.paymentMethod.value = 'Ambos';
    await t.ids.paymentMethod.dispatch('change');
    assert.equal(t.ids.splitPaymentSection.classList.contains('hidden'), false);
    assert.deepEqual([t.ids.splitEfectivo.value, t.ids.splitYape.value], ['2.00', '2.00'], 'mitad y mitad');

    await escribir('splitEfectivo', '3');
    assert.equal(t.ids.splitYape.value, '1.00', 'total 4, efectivo 3 → Yape 1');
    assert.equal(t.ids.splitEfectivo.value, '3', 'no se toca lo que están escribiendo');
    await escribir('splitYape', '0.5');
    assert.equal(t.ids.splitEfectivo.value, '3.50');
    await escribir('splitEfectivo', '');
    assert.equal(t.ids.splitYape.value, '4.00', 'si borran un cuadro, el otro lleva todo');

    await escribir('splitEfectivo', '3.5');
    t.ids.yapeCode.value = '418';
    await t.pos.checkout();
    assert.equal(t.alerts.length, 0, t.alerts.join(' | '));
    const params = t.supabase.rpcCalls[0].params;
    assert.deepEqual([params.p_metodo, params.p_efectivo, params.p_yape, params.p_total_esperado, params.p_codigo_yape], ['Ambos', 3.5, 0.5, 4, '418']);
});

test('pago dividido: si cambia el total se respeta lo escrito, sin pasarse del total', async () => {
    const agua = product(1, { precio_venta: 4 });
    const t = setupPos({ products: [agua], cart: [{ ...agua, qty: 1 }] });
    t.ids.paymentMethod.value = 'Ambos';
    await t.ids.paymentMethod.dispatch('change');
    t.ids.splitEfectivo.value = '3';
    await t.ids.splitEfectivo.dispatch('input');

    t.pos.addToCart(agua);
    assert.deepEqual([t.ids.splitEfectivo.value, t.ids.splitYape.value], ['3', '5.00'], 'total 8: el efectivo escrito se queda');
    t.ids.splitEfectivo.value = '6';
    await t.ids.splitEfectivo.dispatch('input');
    await clickQty(t, 0, -1);
    assert.deepEqual([t.ids.splitEfectivo.value, t.ids.splitYape.value], ['4.00', '0.00'], 'total 4: el efectivo no puede pasar del total');

    t.ids.splitYape.value = '10';
    await t.ids.splitYape.dispatch('input');
    assert.equal(t.ids.splitEfectivo.value, '0.00');
    await t.ids.splitYape.dispatch('change');
    assert.equal(t.ids.splitYape.value, '4.00', 'al salir del cuadro se ajusta al total');

    // Volver a elegir el pago dividido reparte de nuevo; con céntimos impares igual suma el total.
    const galleta = product(2, { precio_venta: 4.25 });
    const u = setupPos({ products: [galleta], cart: [{ ...galleta, qty: 1 }] });
    u.ids.paymentMethod.value = 'Ambos';
    await u.ids.paymentMethod.dispatch('change');
    const [ef, yp] = [Number(u.ids.splitEfectivo.value), Number(u.ids.splitYape.value)];
    assert.equal(Math.round((ef + yp) * 100), 425);
    assert.ok(Math.abs(ef - yp) <= 0.011);
    u.ids.paymentMethod.value = 'Efectivo';
    await u.ids.paymentMethod.dispatch('change');
    u.pos.addToCart(galleta);
    u.ids.paymentMethod.value = 'Ambos';
    await u.ids.paymentMethod.dispatch('change');
    assert.deepEqual([u.ids.splitEfectivo.value, u.ids.splitYape.value], ['4.25', '4.25']);
});

test('una venta usa registrar_venta con el total esperado y muestra la boleta que devuelve la base', async () => {
    let completed = 0;
    const products = [product(1), product(2, { precio_venta: 3.333 })];
    const t = setupPos({ products, cart: [{ ...products[0], qty: 2 }, { ...products[1], qty: 3 }], onSaleCompleted: async () => { completed++; } });
    t.ids.paymentMethod.value = 'Ambos';
    t.ids.splitEfectivo.value = '20';
    t.ids.splitYape.value = '9.99';
    t.ids.yapeCode.value = ' 0012 3456 ';
    await t.pos.checkout();

    assert.equal(t.supabase.rpcCalls.length, 1);
    assert.deepEqual(plain(t.supabase.rpcCalls[0]), {
        name: 'registrar_venta',
        params: {
            p_local: 'LAS BRISAS', p_items: [{ id: 1, cantidad: 2 }, { id: 2, cantidad: 3 }],
            p_descuento: 0, p_metodo: 'Ambos', p_efectivo: 20, p_yape: 9.99, p_total_esperado: 29.99,
            p_codigo_yape: '00123456'
        }
    });
    assert.equal(t.state.cart.length, 0);
    assert.equal(t.ids.paymentMethod.value, 'Efectivo');
    assert.equal(t.ids.yapeCode.value, '', 'el código se borra para la siguiente venta');
    assert.equal(t.ids.yapeCodeField.classList.contains('hidden'), true);
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), false);
    assert.equal(t.ids.receiptSaleNumber.textContent, 'Venta N° 77');
    assert.equal(t.ids.receiptLocalName.textContent, 'Local: Las Brisas');
    assert.equal(t.ids.receiptPaymentMethod.textContent, 'S/ 20.00 Efvo | S/ 9.99 Yape · Cód. 00123456');
    assert.equal(t.ids.receiptItems.children.length, 2);
    assert.equal(t.ids.cobrarBtn.innerHTML, 'Cobrar <svg class="icon"></svg>', 'el botón recupera su ícono');
    assert.equal(t.ids.cobrarBtn.disabled, false);
    assert.equal(completed, 1);

    // Aviso de venta exitosa, sin imprimir solo.
    assert.equal(t.ids.saleSuccessTotal.textContent, 'S/ 29.99');
    assert.equal(t.ids.saleSuccessDetail.textContent, 'Cobrado con Efectivo + Yape · Cód. 00123456 · Venta N° 77');
    assert.equal(t.prints.length, 0, 'la boleta no se imprime automáticamente');
    assert.equal(t.timers.size, 0);

    await t.ids.printReceiptBtn.onclick();
    assert.equal(t.prints.length, 1, 'se imprime solo al tocar "Imprimir boleta"');
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), false);

    t.ids.closeReceiptBtn.onclick();
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), true);
    t.pos.addToCart(products[0]);
    assert.equal(t.state.cart.length, 1, 'cerrar el aviso no borra el siguiente ticket');
});

test('escanear el siguiente producto con el aviso abierto lo cierra y sigue vendiendo', async () => {
    const products = [product(1)];
    const t = setupPos({ products, cart: [{ ...products[0], qty: 1 }] });
    await t.pos.checkout();
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), false);
    assert.equal(t.ids.saleSuccessDetail.textContent, 'Cobrado con Efectivo · Venta N° 77');
    t.pos.addToCart(products[0]);
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), true);
    assert.equal(t.state.cart.length, 1);
    await t.ids.receiptModal.onkeydown?.({ key: 'Escape' });
});

test('si la base rechaza la venta, el ticket se conserva y no se abre la boleta', async () => {
    const t = setupPos({ cart: [{ ...product(), qty: 1 }], rpc: () => { throw new Error('Stock insuficiente para Producto 1. Disponible: 0.'); } });
    await t.pos.checkout();
    assert.equal(t.state.cart.length, 1);
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), true);
    assert.equal(t.ids.cobrarBtn.disabled, false);
    assert.match(t.alerts[0], /Stock insuficiente para Producto 1/);
});

test('si los precios cambiaron (KL001) se recargan los productos y se avisa', async () => {
    let reloads = 0;
    const t = setupPos({
        cart: [{ ...product(), qty: 1 }],
        rpc: () => { const e = new Error('Los precios cambiaron: el total correcto es S/ 12.00.'); e.code = 'KL001'; throw e; },
        onPricesChanged: () => { reloads++; }
    });
    await t.pos.checkout();
    assert.equal(reloads, 1);
    assert.match(t.alerts[0], /precios cambiaron/);
    assert.equal(t.state.cart.length, 1);
});

test('si la base no tiene la actualización, el mensaje lo explica', async () => {
    const t = setupPos({ cart: [{ ...product(), qty: 1 }] });
    t.supabase.rpc = async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.registrar_venta' } });
    await t.pos.checkout();
    assert.match(t.alerts[0], /actualización de seguridad/);
});

test('no se puede agregar más de lo que hay en stock, contando los combos', async () => {
    const combos = new Map([['9', [{ producto_id: '1', cantidad: 1 }, { producto_id: '2', cantidad: 1 }]]]);
    const products = [product(1, { stock: 2 }), product(2, { stock: 1 }), product(9, { stock: null, categoria: 'Combos' })];
    const t = setupPos({ products, combos });
    assert.equal(t.pos.addToCart(products[0]), true);
    assert.equal(t.pos.addToCart(products[0]), true);
    assert.equal(t.pos.addToCart(products[0]), false);
    assert.match(t.toasts.at(-1).message, /Sin stock suficiente de Producto 1: disponible 2/);
    assert.equal(t.pos.addToCart(products[2]), false, 'el combo necesita otra unidad de Producto 1');
    await clickQty(t, 0, -1);
    assert.equal(t.pos.addToCart(products[2]), true);
    await clickQty(t, 1, 1);
    assert.equal(t.state.cart[1].qty, 1, 'un segundo combo ya no alcanza');
    await clickQty(t, 0, 1);
    assert.equal(t.state.cart[0].qty, 1);
    assert.equal(t.toasts.length, 4);
    assert.ok(t.toasts.every(toast => toast.type === 'warning'));
});

test('mientras se cobra, el ticket queda bloqueado y no hay doble cobro', async () => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const t = setupPos({ products: [product(1), product(2)], cart: [{ ...product(1), qty: 1 }], rpc: async () => { await pending; return { id: 1, items: [], subtotal: 10, descuento: 0, total: 10, metodo_pago: 'Efectivo', efectivo: 10, yape: 0 }; } });
    const first = t.pos.checkout();
    assert.equal(t.pos.addToCart(product(2)), false);
    await clickQty(t, 0, 1);
    await t.pos.checkout();
    assert.equal(t.state.cart[0].qty, 1);
    release();
    await first;
    assert.equal(t.supabase.rpcCalls.length, 1);
});

test('al recargar productos el ticket toma los precios nuevos y quita lo que ya no existe', () => {
    const t = setupPos({ products: [product(1), product(2)], cart: [{ ...product(1), qty: 2 }, { ...product(2), qty: 1 }] });
    t.pos.onProductsLoaded([product(1, { precio_venta: 12 })]);
    assert.equal(t.state.cart.length, 1);
    assert.equal(t.state.cart[0].precio_venta, 12);
    assert.equal(t.state.cart[0].qty, 2);
    assert.equal(t.ids.cartTotalValue.textContent, 'S/ 24.00');
    assert.match(t.toasts[0].message, /Producto 2/);
});

test('la recarga de productos conserva filtros y ajusta la página', async () => {
    const products = Array.from({ length: 30 }, (_, index) => product(index + 1, { categoria: 'Bebidas' }));
    const t = setupPos({ products });
    t.pos.renderPosGrid(products);
    await t.ids.posNextPageBtn.dispatch('click');
    assert.equal(t.ids.posPaginationInfo.textContent, 'Página 2 de 2');
    t.pos.renderPosGrid([products[0]]);
    assert.equal(t.ids.posPaginationInfo.textContent, 'Página 1 de 1');
    assert.equal(t.ids.posGrid.children.length, 1);
    await t.elegirCategoria('Snacks');
    t.pos.renderPosGrid([...products, product(99, { categoria: 'Snacks' })]);
    assert.equal(t.ids.posGrid.children.length, 1);
    assert.match(t.ids.posGrid.children[0].innerHTML, /Producto 99/);
});

test('un nombre con HTML no se ejecuta en el catálogo, el ticket ni la boleta', async () => {
    const malicious = product(1, { nombre: XSS, imagen: '"><script>alert(1)</script>' });
    const t = setupPos({ products: [malicious] });
    t.pos.renderPosGrid([malicious]);
    t.pos.addToCart(malicious);
    for (const html of [rendered(t.ids.posGrid), rendered(t.ids.cartItems)]) {
        assert.equal(html.includes('<img src=x'), false);
        assert.equal(html.includes('<script>'), false);
        assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    }
    await t.pos.checkout();
    const row = t.ids.receiptItems.children[0];
    assert.equal(row.children[0].textContent, `1x ${XSS}`, 'la boleta usa textContent');
    assert.equal(t.ids.receiptItems.innerHTML, '');
});

test('los filtros de la caja muestran las categorías nuevas que usan los productos del local', async () => {
    const products = [product(1, { categoria: 'Bebidas' }), product(2, { categoria: 'Golosinas' }), product(3, { categoria: 'golosinas ' }), product(4, { categoria: 'Panadería' })];
    const t = setupPos({ products });
    t.pos.onProductsLoaded(products);
    const html = t.ids.posCategoryFilters.innerHTML;
    for (const texto of ['🥤 Bebidas', '📦 Otros', '🏷️ Golosinas', '🏷️ Panadería', '🍔 Combos']) assert.ok(html.includes(texto), texto);
    assert.equal(html.match(/Golosinas/gi).length, 2, 'una sola vez (data-cat y texto), aunque esté escrita distinto');
    assert.ok(html.indexOf('Otros') < html.indexOf('Golosinas') && html.indexOf('Panadería') < html.indexOf('Combos'), 'las de siempre, luego las nuevas, Combos al final');
    assert.doesNotMatch(html, /cat-delete-btn/, 'en la caja no se eliminan categorías');

    await t.elegirCategoria('Golosinas');
    assert.equal(t.ids.posGrid.children.length, 2, '"Golosinas" y "golosinas " son la misma');
    assert.match(t.ids.posCategoryFilters.innerHTML, /class="cat-filter-btn active" data-cat="Golosinas"/);

    // Si ya ningún producto usa esa categoría, el filtro vuelve a "Todos".
    t.state.globalProducts = [products[0]]; // el inventario actualiza la lista antes de avisar a la caja
    t.pos.onProductsLoaded([products[0]]);
    assert.doesNotMatch(t.ids.posCategoryFilters.innerHTML, /Golosinas/);
    assert.equal(t.ids.posGrid.children.length, 1);
});

// --- Código de Yape / Plin (pedido de la jefa, 2026-12-07) ---

test('el cuadro del código de Yape aparece solo al cobrar por Yape o mitad y mitad (no en PNP)', async () => {
    const t = setupPos({ cart: [{ ...product(), qty: 1 }] });
    const visible = () => !t.ids.yapeCodeField.classList.contains('hidden');
    assert.equal(visible(), false, 'en efectivo no se pide');
    await t.pagarCon('Yape');
    assert.equal(visible(), true);
    await t.pagarCon('Ambos');
    assert.equal(visible(), true);
    await t.ids.pnpBtn.click();
    assert.equal(visible(), false, 'con PNP no se cobra nada');
    await t.ids.pnpBtn.click();
    assert.equal(visible(), true);
    await t.pagarCon('Efectivo');
    assert.equal(visible(), false);
});

test('cobrar por Yape pide el código: sin código o con uno inválido no se registra la venta', async () => {
    const sinCodigo = setupPos({ cart: [{ ...product(), qty: 1 }] });
    await sinCodigo.pagarCon('Yape');
    await sinCodigo.pos.checkout();
    assert.equal(sinCodigo.supabase.rpcCalls.length, 0);
    assert.match(sinCodigo.alerts[0], /Escribe el código de la operación de Yape/);
    assert.equal(sinCodigo.state.cart.length, 1, 'el ticket se conserva');

    for (const malo of ['12', '<b>418</b>', '4'.repeat(31)]) {
        const t = setupPos({ cart: [{ ...product(), qty: 1 }] });
        await t.pagarCon('Yape');
        t.ids.yapeCode.value = malo;
        await t.pos.checkout();
        assert.equal(t.supabase.rpcCalls.length, 0, malo);
        assert.match(t.alerts[0], /no es válido/);
    }

    const bien = setupPos({ cart: [{ ...product(), qty: 1 }] });
    await bien.pagarCon('Yape');
    bien.ids.yapeCode.value = '418';
    await bien.pos.checkout();
    assert.equal(bien.supabase.rpcCalls[0].params.p_codigo_yape, '418');
    assert.equal(bien.ids.receiptPaymentMethod.textContent, 'Pago: Yape / Plin · Cód. 418');
    assert.equal(bien.ids.saleSuccessDetail.textContent, 'Cobrado con Yape / Plin · Cód. 418 · Venta N° 77');
});

test('en efectivo, PNP o mitad y mitad sin Yape no se pide ni se manda código', async () => {
    const efectivo = setupPos({ cart: [{ ...product(), qty: 1 }] });
    efectivo.ids.yapeCode.value = '999'; // quedó escrito, pero se paga en efectivo
    await efectivo.pos.checkout();
    assert.equal('p_codigo_yape' in efectivo.supabase.rpcCalls[0].params, false);
    assert.equal(efectivo.ids.receiptPaymentMethod.textContent, 'Pago: Efectivo');

    const ambos = setupPos({ cart: [{ ...product(), qty: 1 }] });
    await ambos.pagarCon('Ambos');
    ambos.ids.splitEfectivo.value = '10';
    await ambos.ids.splitEfectivo.dispatch('input');
    await ambos.pos.checkout();
    assert.equal(ambos.alerts.length, 0, 'todo en efectivo: Yape 0, no hace falta código');
    assert.equal('p_codigo_yape' in ambos.supabase.rpcCalls[0].params, false);

    const pnp = setupPos({ cart: [{ ...product(), qty: 1 }] });
    await pnp.pagarCon('Yape');
    await pnp.ids.pnpBtn.click();
    await pnp.pos.checkout();
    assert.equal(pnp.alerts.length, 0);
    assert.equal('p_codigo_yape' in pnp.supabase.rpcCalls[0].params, false);
});

test('si la base todavía no acepta el código (falta 09), la venta igual se registra y se avisa', async () => {
    const t = setupPos({
        cart: [{ ...product(), qty: 1 }],
        rpc: params => {
            if ('p_codigo_yape' in params) { const e = new Error('Could not find the function public.registrar_venta(p_codigo_yape, ...)'); e.code = 'PGRST202'; throw e; }
            return { id: 78, subtotal: 10, descuento: 0, total: 10, metodo_pago: 'Yape', efectivo: 0, yape: 10, items: [] };
        }
    });
    await t.pagarCon('Yape');
    t.ids.yapeCode.value = '418';
    await t.pos.checkout();
    assert.equal(t.supabase.rpcCalls.length, 2, 'lo intenta otra vez sin el código');
    assert.equal('p_codigo_yape' in t.supabase.rpcCalls[1].params, false);
    assert.equal(t.alerts.length, 0);
    assert.equal(t.state.cart.length, 0, 'la venta se registró');
    assert.match(t.toasts.at(-1).message, /sin el código de Yape/);

    // Cualquier otro error no se reintenta.
    const otro = setupPos({ cart: [{ ...product(), qty: 1 }], rpc: () => { throw new Error('Stock insuficiente'); } });
    await otro.pagarCon('Yape');
    otro.ids.yapeCode.value = '418';
    await otro.pos.checkout();
    assert.equal(otro.supabase.rpcCalls.length, 1);
    assert.match(otro.alerts[0], /Stock insuficiente/);
});

// --- Merma (solo admin): como la PNP, pero solo descuenta stock ---

test('solo el admin ve el botón Merma; para la vendedora no existe', async () => {
    const vendedora = setupPos({ cart: [{ ...product(), qty: 1 }] });
    assert.equal(vendedora.ids.mermaBtn.classList.contains('hidden'), true);
    await vendedora.ids.mermaBtn.click();
    assert.equal(vendedora.ids.mermaField.classList.contains('hidden'), true, 'aunque fuerce el clic');
    await vendedora.pos.registrarMerma();
    assert.equal(vendedora.supabase.rpcCalls.length, 0);

    const admin = setupPos({ perfil: ADMIN, cart: [{ ...product(), qty: 1 }] });
    assert.equal(admin.ids.mermaBtn.classList.contains('hidden'), false);
    assert.match(admin.ids.mermaMotivo.innerHTML, /<option value="">Elige el motivo…<\/option>/);
    for (const motivo of ['Vencido', 'Dañado o roto', 'Agua para la cafetera', 'Otro']) {
        assert.match(admin.ids.mermaMotivo.innerHTML, new RegExp(`<option value="${motivo}">`), motivo);
    }
});

test('Merma: el ticket no se cobra, muestra lo que vale a precio de compra y es excluyente con PNP', async () => {
    const t = setupPos({ perfil: ADMIN, cart: [{ ...product(1, { precio_compra: 1.2, precio_venta: 2.5 }), qty: 3 }] });
    await t.ids.mermaBtn.click();
    assert.equal(t.ids.mermaBtn.classList.contains('is-active'), true);
    assert.equal(t.ids.mermaBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(t.ids.mermaField.classList.contains('hidden'), false);
    assert.equal(t.ids.paymentField.classList.contains('hidden'), true, 'no se pide método de pago');
    assert.equal(t.ids.cartTotalLabel.textContent, 'Merma · precio de compra');
    assert.equal(t.ids.cartTotalValue.textContent, 'S/ 3.60', '3 × S/ 1.20');
    assert.equal(t.ids.cobrarBtn.innerHTML, 'Registrar merma');
    assert.equal(t.ids.cobrarBtn.classList.contains('is-merma'), true);

    await t.ids.pnpBtn.click();
    assert.equal(t.ids.mermaBtn.classList.contains('is-active'), false, 'PNP apaga la merma');
    assert.equal(t.ids.cartTotalLabel.textContent, 'Total a pagar');
    assert.equal(t.ids.cobrarBtn.innerHTML, 'Cobrar <svg class="icon"></svg>');
    await t.ids.mermaBtn.click();
    assert.equal(t.ids.pnpBtn.classList.contains('is-active'), false, 'la merma apaga la PNP');

    const vacio = setupPos({ perfil: ADMIN });
    await vacio.ids.mermaBtn.click();
    assert.equal(vacio.ids.mermaBtn.classList.contains('is-active'), false, 'con el ticket vacío no se activa');
    assert.match(vacio.toasts[0].message, /productos que se van a descontar/);
});

test('Merma: pide motivo (y detalle si es "Otro"), confirma y registra con registrar_merma', async () => {
    let recargas = 0;
    const agua = product(1, { nombre: 'Agua San Luis', precio_compra: 1.2 });
    const t = setupPos({ perfil: ADMIN, products: [agua, product(2)], cart: [{ ...agua, qty: 2 }, { ...product(2), qty: 1 }], onSaleCompleted: async () => { recargas++; } });
    await t.ids.mermaBtn.click();

    await t.ids.cobrarBtn.click();
    assert.equal(t.supabase.rpcCalls.length, 0);
    assert.match(t.alerts.at(-1), /Elige el motivo/);

    t.ids.mermaMotivo.value = 'Otro';
    await t.ids.mermaMotivo.dispatch('change');
    assert.equal(t.ids.mermaNota.placeholder, '¿Qué pasó? (obligatorio)');
    await t.pos.checkout();
    assert.equal(t.supabase.rpcCalls.length, 0);
    assert.match(t.alerts.at(-1), /escribe en el detalle qué pasó/);

    t.ids.mermaMotivo.value = 'Agua para la cafetera';
    t.ids.mermaNota.value = '  cafetera grande ';
    await t.pos.checkout();
    assert.match(t.confirms.at(-1), /Se descontará del stock: 2x Agua San Luis, 1x Producto 2\.\nMotivo: Agua para la cafetera \(cafetera grande\)\./);
    assert.match(t.confirms.at(-1), /No es una venta/);
    assert.deepEqual(plain(t.supabase.rpcCalls), [{
        name: 'registrar_merma',
        params: { p_local: 'LAS BRISAS', p_items: [{ id: 1, cantidad: 2 }, { id: 2, cantidad: 1 }], p_motivo: 'Agua para la cafetera', p_nota: 'cafetera grande' }
    }]);
    assert.equal(t.state.cart.length, 0);
    assert.equal(recargas, 1, 'se vuelve a leer el stock');
    assert.match(t.toasts.at(-1).message, /Merma registrada: 3 unidades \(S\/ 6\.40 a precio de compra\)/);
    assert.equal(t.ids.mermaBtn.classList.contains('is-active'), false, 'la siguiente venta empieza normal');
    assert.equal(t.ids.mermaMotivo.value, '');
    assert.equal(t.ids.cobrarBtn.innerHTML, 'Cobrar <svg class="icon"></svg>');
    assert.equal(t.ids.cobrarBtn.disabled, false);
    assert.equal(t.ids.receiptModal.classList.contains('hidden'), true, 'no hay boleta: no es una venta');
});

test('Merma: cancelar, un combo o un error de la base no descuentan nada y el ticket se conserva', async () => {
    const cancela = setupPos({ perfil: ADMIN, cart: [{ ...product(), qty: 1 }], confirm: false });
    await cancela.ids.mermaBtn.click();
    cancela.ids.mermaMotivo.value = 'Vencido';
    await cancela.pos.checkout();
    assert.equal(cancela.supabase.rpcCalls.length, 0);
    assert.equal(cancela.state.cart.length, 1);

    const combos = new Map([['9', [{ producto_id: '1', cantidad: 1 }]]]);
    const combo = setupPos({ perfil: ADMIN, combos, products: [product(1), product(9, { stock: null })], cart: [{ ...product(9, { nombre: 'Combo Lonchera' }), qty: 1 }] });
    await combo.ids.mermaBtn.click();
    combo.ids.mermaMotivo.value = 'Vencido';
    await combo.pos.checkout();
    assert.equal(combo.supabase.rpcCalls.length, 0);
    assert.match(combo.alerts[0], /combos no se registran como merma.*Combo Lonchera/);

    const falla = setupPos({ perfil: ADMIN, cart: [{ ...product(), qty: 1 }], merma: () => { throw new Error('No hay tanto stock de Producto 1: quedan 0.'); } });
    await falla.ids.mermaBtn.click();
    falla.ids.mermaMotivo.value = 'Dañado o roto';
    await falla.pos.checkout();
    assert.match(falla.alerts[0], /No se pudo registrar la merma: No hay tanto stock/);
    assert.equal(falla.state.cart.length, 1);
    assert.equal(falla.ids.cobrarBtn.innerHTML, 'Registrar merma', 'sigue en modo merma para corregir');
    assert.equal(falla.ids.cobrarBtn.disabled, false);

    const sin09 = setupPos({ perfil: ADMIN, cart: [{ ...product(), qty: 1 }], merma: () => { const e = new Error('Could not find the function public.registrar_merma'); e.code = 'PGRST202'; throw e; } });
    await sin09.ids.mermaBtn.click();
    sin09.ids.mermaMotivo.value = 'Vencido';
    await sin09.pos.checkout();
    assert.match(sin09.alerts[0], /Falta una actualización de la base de datos \(09\)/);
});

test('Merma: un nombre con HTML no se ejecuta en la confirmación (es texto)', async () => {
    const malo = product(1, { nombre: XSS });
    const t = setupPos({ perfil: ADMIN, products: [malo], cart: [{ ...malo, qty: 1 }] });
    await t.ids.mermaBtn.click();
    t.ids.mermaMotivo.value = 'Vencido';
    await t.pos.checkout();
    assert.ok(t.confirms[0].includes(XSS), 'customConfirm muestra el texto con textContent');
    assert.equal(t.supabase.rpcCalls.length, 1);
});
