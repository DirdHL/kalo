process.env.TZ = 'America/Lima';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { loadModule, utils, constants, categorias, element, rendered, fakeDocument, elements, fakeSupabase, plain } = require('./helpers.cjs');

const { exports: reporte } = loadModule('reporte.js', { ...utils(), ...constants(), Date });
const { exports: inventarioExcel } = loadModule('inventario-excel.js', { ...utils(), ...constants(), COLOR: reporte.COLOR, Date });

const INV_IDS = ['productModal', 'productModalTitle', 'openModalBtn', 'closeModalBtn', 'productStatusMsg', 'addProductBtn',
    'comboEditNote', 'productCode', 'productName', 'categoria', 'previewImg', 'precioCompra', 'precioVenta', 'ganancia',
    'stock', 'alertaStock', 'imagePickerModal', 'openImagePickerBtn', 'closeImagePickerBtn', 'imagePickerSearch',
    'imageGrid', 'openComboModalBtn', 'closeComboModalBtn', 'comboModal', 'comboNameInput', 'comboPriceInput',
    'comboPreviewImg', 'openComboImagePickerBtn', 'comboProductList', 'saveComboBtn', 'comboStatusMsg', 'lotesList',
    'loteQtyInput', 'loteExpInput', 'addLoteBtn', 'productList', 'invSearch', 'prevPageBtn', 'nextPageBtn',
    'paginationInfo', 'alertsBadge', 'alertsList', 'comboRealSalePrice', 'comboRealCost', 'comboNetProfit',
    'imageUploadFile', 'imageUploadName', 'imageUploadPreview', 'imageUploadBtn', 'imageUploadMsg', 'exportInvBtn',
    'stockAddGroup', 'stockLlegaron', 'stockLlegaronHint', 'invCategoryFilters', 'comboProductSearch', 'comboNoResults',
    'comboChosenCount', 'comboModalTitle', 'comboReplaceNote', 'categoriaModal', 'categoriaModalTitle',
    'categoriaNombreGroup', 'categoriaNombreInput', 'categoriaEmojiTabs', 'categoriaEmojiGrid', 'categoriaPreview', 'categoriaStatusMsg',
    'categoriaCancelBtn', 'categoriaSaveBtn'];
const XSS = '<img src=x onerror=alert(1)>';

const row = (id, overrides = {}) => ({ id, nombre: `Producto ${id}`, categoria: 'Bebidas', codigo: null, precio_compra: 1, precio_venta: 2, stock: 5, alerta_stock: null, lotes: null, local: 'LAS BRISAS', activo: true, ...overrides });

// Como registrar_compra / registrar_merma de 09: cambian el stock en la base y lo anotan.
const registrarCompra = (params, db) => {
    const p = db.productos.find(x => String(x.id) === String(params.p_producto) && x.local === params.p_local);
    if (!p) throw new Error('No se encontró el producto en este local. Actualiza la pantalla.');
    const antes = p.stock ?? 0;
    p.stock = antes + params.p_cantidad;
    (db.movimientos_stock ||= []).push({ tipo: 'compra', producto_id: p.id, cantidad: params.p_cantidad, stock_antes: antes, stock_despues: p.stock });
    return { id: db.movimientos_stock.length, antes, despues: p.stock };
};
const registrarMerma = (params, db) => {
    for (const { id, cantidad } of params.p_items) {
        const p = db.productos.find(x => String(x.id) === String(id));
        if (p.stock < cantidad) throw new Error(`No hay tanto stock de ${p.nombre}: quedan ${p.stock}.`);
        (db.movimientos_stock ||= []).push({ tipo: 'merma', producto_id: p.id, cantidad: -cantidad, motivo: params.p_motivo, nota: params.p_nota });
        p.stock -= cantidad;
    }
    return { productos: params.p_items.length, unidades: params.p_items.reduce((s, i) => s + i.cantidad, 0), valor: 0 };
};
// Como depurar_lote de 10: quita el lote y, si se botaron unidades, las descuenta como merma. Todo junto.
const depurarLoteRpc = (params, db) => {
    const p = db.productos.find(x => String(x.id) === String(params.p_producto) && x.local === params.p_local);
    if (!p) throw new Error('No se encontró el producto en este local. Actualiza la pantalla.');
    const pos = (p.lotes || []).findIndex(l => JSON.stringify(l) === JSON.stringify(params.p_lote));
    if (pos < 0) throw new Error('Ese lote ya no está en el sistema (quizás ya lo depuraron). Actualiza la pantalla.');
    if (params.p_unidades > 0) {
        if (p.stock < params.p_unidades) throw new Error(`No hay tanto stock de ${p.nombre}: quedan ${p.stock}.`);
        (db.movimientos_stock ||= []).push({ tipo: 'merma', producto_id: p.id, cantidad: -params.p_unidades, motivo: 'Vencido', nota: `Lote que vencía el ${params.p_lote.vencimiento}` });
        p.stock -= params.p_unidades;
    }
    const quedan = p.lotes.filter((_, i) => i !== pos);
    p.lotes = quedan.length ? quedan : null;
    return { unidades: params.p_unidades, stock: p.stock, lotes_restantes: quedan.length };
};

function setupInventory({ products = [], comboItems = [], confirm = () => true, rpc = {}, nube = {}, fail = {}, opciones = {}, perfil = { rol: 'admin', esAdmin: true } } = {}) {
    const ids = elements(INV_IDS);
    ids.productName.value = 'Agua';
    ids.categoria.value = 'Bebidas';
    const supabase = fakeSupabase({ tables: { productos: products, combo_items: comboItems }, rpc: { registrar_compra: registrarCompra, registrar_merma: registrarMerma, depurar_lote: depurarLoteRpc, ...rpc }, fail });
    const state = { globalProducts: [], combos: new Map(), invFilteredProducts: [], invCurrentPage: 1, invItemsPerPage: 999999, currentLocal: 'LAS BRISAS', perfil };
    const alerts = [];
    const toasts = [];
    const loaded = [];
    const document = fakeDocument(ids);
    document.createElement = tag => element(tag, { querySelector: () => element() });
    const { exports } = loadModule('inventory.js', {
        document, state, supabase,
        customAlert: async message => { alerts.push(message); },
        customConfirm: async () => confirm(),
        showToast: (message, type) => toasts.push({ message, type }),
        AVAILABLE_IMAGES: ['AGUA-LOA-3L.svg'], resolveImage: () => './kalo-logo.png', CATEGORIA_COMBOS: 'Combos',
        PREFIJO_NUBE: 'sb:', urlImagenNube: name => `https://x.supabase.co/img/${name}`,
        etiquetaImagen: name => name.replace(/\.[^.]+$/, '').replace(/-/g, ' '),
        nombreArchivoImagen: text => String(text).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-'),
        listarImagenesNube: async () => [], subirImagenNube: async () => { throw new Error('sin stub'); },
        borrarImagenNube: async () => {},
        ...nube,
        ...inventarioExcel,
        ...categorias(),
        customPrompt: async () => null,
        ...nube,
        ...utils()
    });
    const inv = exports.setupInventory({ onProductsLoaded: products => loaded.push(products), ...opciones });
    return { ids, state, supabase, inv, alerts, toasts, loaded, document, save: () => ids.addProductBtn.click(), saveCombo: () => ids.saveComboBtn.click() };
}

const updates = t => t.supabase.calls.filter(call => call.op === 'update');
const clickRow = (t, selector, id) => t.ids.productList.dispatch('click', {
    target: { closest: sel => (sel === selector ? { getAttribute: () => String(id) } : null) }
});

test('guarda ceros explícitos, deja vacíos como null y registra el local', async () => {
    const t = setupInventory();
    for (const id of ['precioCompra', 'precioVenta', 'stock', 'alertaStock']) t.ids[id].value = '0';
    await t.save();
    const saved = t.supabase.db.productos[0];
    assert.deepEqual([saved.stock, saved.alerta_stock, saved.precio_compra, saved.precio_venta, saved.local], [0, 0, 0, 0, 'LAS BRISAS']);
    const empty = setupInventory();
    await empty.save();
    assert.equal(empty.supabase.db.productos[0].stock, null);
});

test('rechaza precios negativos y stock que no sea entero', async () => {
    for (const [field, value] of [['precioCompra', '-1'], ['precioVenta', 'Infinity'], ['stock', '1.5'], ['stock', '-1'], ['alertaStock', '0.5']]) {
        const t = setupInventory();
        t.ids[field].value = value;
        await t.save();
        assert.equal(t.supabase.db.productos.length, 0, `${field}=${value}`);
        assert.match(t.ids.productStatusMsg.textContent, /mayor o igual a cero/);
    }
});

test('un lote escrito con solo la fecha no se guarda en silencio', async () => {
    const t = setupInventory();
    t.ids.loteExpInput.value = '2026-12-01';
    await t.save();
    assert.equal(t.supabase.db.productos.length, 0);
    assert.equal(t.alerts.length, 1);
});

test('editar actualiza solo ese producto de este local', async () => {
    const t = setupInventory({ products: [row(5), row(6, { local: 'LOS PINOS' })] });
    await t.inv.loadProducts();
    t.inv.abrirModalEdicion(t.state.globalProducts[0]);
    t.ids.productName.value = 'Agua grande';
    await t.save();
    const [call] = updates(t);
    assert.deepEqual(plain(call.filters), [['eq', 'id', 5], ['eq', 'local', 'LAS BRISAS']]);
    assert.equal(call.returning, true);
    assert.equal(t.supabase.db.productos[0].nombre, 'Agua grande');
    assert.equal(call.payload.local, undefined, 'no se cambia el local al editar');
});

test('eliminar desactiva el producto (el historial se conserva)', async () => {
    const t = setupInventory({ products: [row(5)] });
    await t.inv.loadProducts();
    await clickRow(t, '.delete-btn', 5);
    const [call] = updates(t);
    assert.deepEqual(plain(call.payload), { activo: false });
    assert.deepEqual(plain(call.filters), [['eq', 'id', 5], ['eq', 'local', 'LAS BRISAS']]);
    assert.equal(t.supabase.calls.some(c => c.op === 'delete'), false);
    assert.equal(t.state.globalProducts.length, 0, 'tras recargar ya no aparece');
});

test('no deja eliminar un producto que forma parte de un combo', async () => {
    const t = setupInventory({
        products: [row(5), row(9, { nombre: 'Combo Lonchera', categoria: 'Combos', stock: null })],
        comboItems: [{ combo_id: 9, producto_id: 5, cantidad: 2 }]
    });
    await t.inv.loadProducts();
    await clickRow(t, '.delete-btn', 5);
    assert.equal(updates(t).length, 0);
    assert.match(t.alerts[0], /es parte de: Combo Lonchera/);
});

test('loadProducts trae solo productos activos del local y arma los combos', async () => {
    const t = setupInventory({
        products: [row(1, { nombre: 'Agua_Cielo' }), row(2, { activo: false }), row(3, { local: 'LOS PINOS' }), row(9, { categoria: 'Combos', stock: null })],
        comboItems: [{ combo_id: 9, producto_id: 1, cantidad: 2 }, { combo_id: 30, producto_id: 3, cantidad: 1 }]
    });
    await t.inv.loadProducts();
    assert.deepEqual(plain(t.state.globalProducts.map(p => p.id)), [9, 1]);
    assert.equal(t.state.globalProducts[1].nombre, 'Agua Cielo');
    assert.deepEqual(plain([...t.state.combos]), [['9', [{ producto_id: '1', cantidad: 2 }]]]);
    const productQuery = t.supabase.calls.find(c => c.table === 'productos');
    assert.deepEqual(plain(productQuery.filters), [['eq', 'local', 'LAS BRISAS'], ['eq', 'activo', true]]);
    assert.deepEqual(plain(productQuery.range), [0, 999], 'pagina para pasar el límite de 1000 filas');
    assert.equal(t.loaded.length, 1);
});

test('los combos se crean con crear_combo y validan las cantidades', async () => {
    const checkboxes = quantities => quantities.map((quantity, index) => ({
        value: String(index + 1),
        parentElement: { nextElementSibling: { querySelector: () => ({ value: quantity }) } }
    }));
    for (const value of ['-1', '0', '1.5', '', 'Infinity']) {
        const t = setupInventory();
        t.ids.comboNameInput.value = 'Combo';
        t.ids.comboPriceInput.value = '12';
        t.ids.comboProductList.querySelectorAll = () => checkboxes([value, '1']);
        await t.saveCombo();
        assert.equal(t.supabase.rpcCalls.length, 0, `cantidad=${value}`);
    }
    const t = setupInventory({ rpc: { crear_combo: () => ({ id: 50 }) } });
    t.ids.comboNameInput.value = 'Combo';
    t.ids.comboPriceInput.value = '12';
    t.ids.comboProductList.querySelectorAll = () => checkboxes(['2', '3']);
    await t.saveCombo();
    assert.deepEqual(plain(t.supabase.rpcCalls[0]), {
        name: 'crear_combo',
        params: { p_local: 'LAS BRISAS', p_nombre: 'Combo', p_precio: 12, p_imagen: null, p_items: [{ id: '1', cantidad: 2 }, { id: '2', cantidad: 3 }] }
    });
    assert.equal(t.ids.comboModal.classList.contains('hidden'), true);
});

test('los nombres con HTML se muestran como texto en la tabla, los combos y las alertas', async () => {
    const t = setupInventory({
        products: [row(1, { nombre: XSS, codigo: '<b>775</b>', categoria: '<i>x</i>', lotes: [{ qty: '<script>1</script>', vencimiento: '2020-01-01' }] })]
    });
    await t.inv.loadProducts();
    await t.ids.openComboModalBtn.click();
    for (const html of [rendered(t.ids.productList), rendered(t.ids.alertsList), rendered(t.ids.comboProductList)]) {
        assert.equal(html.includes('<img src=x'), false);
        assert.equal(html.includes('<b>775'), false);
        assert.equal(html.includes('<script>'), false);
        assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    }
});

test('al crear un combo se buscan los productos por nombre o código, sin tildes', async () => {
    const t = setupInventory({
        products: [row(1, { nombre: 'Galleta Oreo 36g', codigo: '7750' }), row(2, { nombre: 'Agua Cielo' }),
            row(3, { nombre: 'Plátano frito' }), row(9, { nombre: 'Combo', categoria: 'Combos', stock: null })]
    });
    await t.inv.loadProducts();
    t.ids.comboProductSearch.value = 'algo de antes';
    await t.ids.openComboModalBtn.click();
    assert.equal(t.ids.comboProductSearch.value, '', 'el buscador empieza vacío');
    const filas = t.ids.comboProductList.children;
    const visibles = () => filas.filter(f => !f.classList.contains('hidden')).map(f => f.innerHTML.match(/(Galleta|Agua|Plátano)/)[1]);
    assert.deepEqual(visibles(), ['Plátano', 'Agua', 'Galleta']);
    assert.equal(filas.length, 3, 'los combos no se pueden meter dentro de otro combo');

    const buscar = async texto => { t.ids.comboProductSearch.value = texto; await t.ids.comboProductSearch.dispatch('input'); };
    await buscar('OREO gall');
    assert.deepEqual(visibles(), ['Galleta']);
    await buscar('platano');
    assert.deepEqual(visibles(), ['Plátano']);
    await buscar('775');
    assert.deepEqual(visibles(), ['Galleta']);

    // Enter elige el único que quedó, limpia el buscador y se vuelven a ver todos.
    await t.ids.comboProductSearch.dispatch('keydown', { key: 'Enter' });
    const oreo = filas.find(f => f.innerHTML.includes('Galleta'));
    assert.equal(t.ids.comboProductSearch.value, '');
    assert.equal(visibles().length, 3);
    assert.equal(oreo.classList.contains('is-chosen'), true);
    assert.equal(t.ids.comboChosenCount.textContent, '(1 elegido)');

    // Lo elegido sigue a la vista aunque la búsqueda no lo encuentre.
    await buscar('zzz');
    assert.deepEqual(visibles(), ['Galleta']);
    assert.equal(t.ids.comboNoResults.classList.contains('hidden'), false);
    await buscar('agua');
    assert.deepEqual(visibles(), ['Agua', 'Galleta']);
    assert.equal(t.ids.comboNoResults.classList.contains('hidden'), true);

    // Con varios resultados, Enter no elige nada al azar.
    await buscar('a');
    await t.ids.comboProductSearch.dispatch('keydown', { key: 'Enter' });
    assert.equal(t.ids.comboChosenCount.textContent, '(1 elegido)');
});

const conComboSinArmar = (extra = {}) => setupInventory({
    products: [row(1, { nombre: 'Galleta' }), row(2, { nombre: 'Gaseosa' }),
        row(8, { nombre: 'Combo Lonchera', categoria: 'Combos', stock: 4, precio_venta: 5.5, imagen: 'AGUA-LOA-3L.svg' }),
        row(9, { nombre: 'Combo Real', categoria: 'Combos', stock: null })],
    comboItems: [{ combo_id: 9, producto_id: 1, cantidad: 1 }, { combo_id: 9, producto_id: 2, cantidad: 1 }],
    rpc: { crear_combo: () => ({ id: 50 }) },
    ...extra
});
const filaDe = (t, nombre) => t.ids.productList.children.map(f => f.innerHTML).find(h => h.includes(`<td>${nombre}</td>`));
const elegirDos = t => {
    t.ids.comboProductList.querySelectorAll = () => ['1', '2'].map(value => ({
        value, parentElement: { nextElementSibling: { querySelector: () => ({ value: '1' }) } }
    }));
};

test('un combo no tiene "Sumar": el armado muestra —, el que está sin armar se marca y se arma', async () => {
    const t = conComboSinArmar();
    await t.inv.loadProducts();
    assert.match(filaDe(t, 'Combo Real'), /—/);
    assert.doesNotMatch(filaDe(t, 'Combo Real'), /stock-add-btn|armar-combo-btn/);
    const sinArmar = filaDe(t, 'Combo Lonchera');
    assert.match(sinArmar, /Sin armar/);
    assert.match(sinArmar, /armar-combo-btn/);
    assert.doesNotMatch(sinArmar, /stock-add-btn/);
    assert.match(filaDe(t, 'Galleta'), /stock-add-btn/, 'los productos normales siguen con "Sumar"');

    // Aunque llegue un clic de "Sumar", a un combo sin armar no se le suma.
    await clickRow(t, '.stock-add-btn', 8);
    assert.equal(t.supabase.rpcCalls.length, 0);
    assert.deepEqual(t.alerts, []);

    // En Editar tampoco sale "¿Llegó mercadería?".
    await clickRow(t, '.edit-btn', 8);
    assert.equal(t.ids.stockAddGroup.classList.contains('hidden'), true);
    assert.equal(t.ids.categoria.value, 'Combos', 'al editarlo no se le cambia la categoría');

    // La vendedora solo ve el stock (no edita).
    const vendedora = conComboSinArmar({ perfil: { rol: 'vendedora', esAdmin: false } });
    await vendedora.inv.loadProducts();
    assert.doesNotMatch(filaDe(vendedora, 'Combo Lonchera'), /armar-combo-btn|stock-add-btn/);
});

test('"Armar" crea el combo con sus productos y quita el que estaba sin armar', async () => {
    const t = conComboSinArmar();
    await t.inv.loadProducts();
    await clickRow(t, '.armar-combo-btn', 8);
    assert.equal(t.ids.comboModal.classList.contains('hidden'), false);
    assert.equal(t.ids.comboModalTitle.textContent, 'Armar combo 🍔');
    assert.equal(t.ids.comboNameInput.value, 'Combo Lonchera');
    assert.equal(String(t.ids.comboPriceInput.value), '5.5');
    assert.match(t.ids.comboReplaceNote.textContent, /reemplaza a "Combo Lonchera"/);
    assert.equal(t.ids.comboReplaceNote.classList.contains('hidden'), false);
    assert.equal(t.ids.comboProductList.children.length, 2, 'solo Galleta y Gaseosa: un combo no va dentro de otro');

    elegirDos(t);
    await t.saveCombo();
    assert.deepEqual(plain(t.supabase.rpcCalls[0].params), {
        p_local: 'LAS BRISAS', p_nombre: 'Combo Lonchera', p_precio: 5.5, p_imagen: 'AGUA-LOA-3L.svg',
        p_items: [{ id: 1, cantidad: 1 }, { id: 2, cantidad: 1 }]
    });
    const quitar = updates(t).at(-1);
    assert.deepEqual(plain(quitar.payload), { activo: false });
    assert.deepEqual(plain(quitar.filters), [['eq', 'id', 8], ['eq', 'local', 'LAS BRISAS']]);
    assert.equal(t.supabase.db.productos.find(p => p.id === 8).activo, false);
    assert.equal(t.ids.comboModal.classList.contains('hidden'), true);
    assert.match(t.toasts.at(-1).message, /Combo Lonchera" ya está armado/);

    // Después, "Crear combo" vuelve a ser normal (no reemplaza nada).
    await t.ids.openComboModalBtn.click();
    assert.equal(t.ids.comboModalTitle.textContent, 'Crear combo 🍔');
    assert.equal(t.ids.comboNameInput.value, '');
    assert.equal(t.ids.comboReplaceNote.classList.contains('hidden'), true);
});

test('"Armar": si no se puede quitar el de antes, lo avisa; si falla el combo, no quita nada', async () => {
    const noQuita = conComboSinArmar({ fail: { productos: q => (q.op === 'update' ? { data: null, error: { message: 'boom' } } : null) } });
    await noQuita.inv.loadProducts();
    await clickRow(noQuita, '.armar-combo-btn', 8);
    elegirDos(noQuita);
    await noQuita.saveCombo();
    assert.match(noQuita.alerts.at(-1), /El combo se creó, pero no se pudo quitar el anterior "Combo Lonchera"/);

    const sinCombo = conComboSinArmar({ rpc: { crear_combo: () => { throw new Error('Un producto del combo no existe en este local o es otro combo.'); } } });
    await sinCombo.inv.loadProducts();
    await clickRow(sinCombo, '.armar-combo-btn', 8);
    elegirDos(sinCombo);
    await sinCombo.saveCombo();
    assert.equal(updates(sinCombo).length, 0);
    assert.equal(sinCombo.supabase.db.productos.find(p => p.id === 8).activo, true);
    assert.match(sinCombo.ids.comboStatusMsg.textContent, /Error:/);
    assert.equal(sinCombo.ids.comboModal.classList.contains('hidden'), false);
});

test('un producto nuevo no se puede poner en "Combos": los combos se hacen con "Crear combo"', async () => {
    const t = conComboSinArmar();
    await t.inv.loadProducts();
    await t.ids.openModalBtn.click();
    assert.doesNotMatch(t.ids.categoria.innerHTML, /value="Combos"/);
    await clickRow(t, '.edit-btn', 1);
    assert.doesNotMatch(t.ids.categoria.innerHTML, /value="Combos"/);
    await clickRow(t, '.edit-btn', 9);
    assert.match(t.ids.categoria.innerHTML, /value="Combos"/, 'un combo que ya existe sigue en Combos');
    assert.equal(t.ids.categoria.value, 'Combos');
});

test('un lote que vence hoy aparece como próximo a vencer, no como vencido', async () => {
    const hoy = utils().toDateInputValue(new Date());
    const t = setupInventory({ products: [row(1, { lotes: [{ qty: 3, vencimiento: hoy }] })] });
    await t.inv.loadProducts();
    const html = rendered(t.ids.alertsList);
    assert.match(html, /Próximo a vencer/);
    assert.equal(html.includes('>Vencido<'), false);
    assert.equal(t.ids.alertsBadge.textContent, 1);
});

// --- Imágenes subidas por el personal (Supabase Storage) ---
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const gridCells = t => t.ids.imageGrid.children.filter(child => child.className?.startsWith('image-cell'));

test('el selector muestra primero las imágenes subidas y solo esas se pueden borrar', async () => {
    const t = setupInventory({ nube: { listarImagenesNube: async () => ['GALLETA-OREO.webp'] } });
    await t.ids.openImagePickerBtn.click();
    await flush();
    const cells = gridCells(t);
    assert.equal(cells.length, 2);
    assert.match(cells[0].className, /is-uploaded/);
    assert.equal(cells[0].children.length, 2, 'imagen subida: botón elegir + botón borrar');
    assert.equal(cells[1].children.length, 1, 'imagen de la app: sin botón borrar');
    await cells[0].children[0].click();
    assert.equal(t.ids.previewImg.src, 'https://x.supabase.co/img/GALLETA-OREO.webp');
    await t.save();
    assert.equal(t.supabase.db.productos[0].imagen, 'sb:GALLETA-OREO.webp');
});

test('subir una imagen pide foto y nombre, y la deja elegida para el producto', async () => {
    const subidas = [];
    const t = setupInventory({ nube: { subirImagenNube: async (file, nombre) => { subidas.push(nombre); return 'sb:CHIFLES.webp'; } } });
    await t.ids.openImagePickerBtn.click();
    await flush();
    await t.ids.imageUploadBtn.click();
    assert.match(t.ids.imageUploadMsg.textContent, /escoge una foto/);
    t.ids.imageUploadFile.files = [{ name: 'foto.jpg', type: 'image/jpeg' }];
    await t.ids.imageUploadBtn.click();
    assert.match(t.ids.imageUploadMsg.textContent, /Escribe un nombre/);
    t.ids.imageUploadName.value = 'Chifles';
    await t.ids.imageUploadBtn.click();
    assert.deepEqual(subidas, ['Chifles']);
    assert.ok(t.ids.imagePickerModal.classList.contains('hidden'));
    assert.equal(t.ids.previewImg.src, 'https://x.supabase.co/img/CHIFLES.webp');
    assert.equal(t.ids.imageUploadBtn.disabled, false);
});

test('un error al subir se muestra y no cierra el selector', async () => {
    const t = setupInventory({ nube: { subirImagenNube: async () => { throw new Error('Ya existe una imagen llamada "CHIFLES". Usa otro nombre.'); } } });
    await t.ids.openImagePickerBtn.click();
    t.ids.imageUploadFile.files = [{ name: 'foto.jpg', type: 'image/jpeg' }];
    t.ids.imageUploadName.value = 'Chifles';
    await t.ids.imageUploadBtn.click();
    assert.match(t.ids.imageUploadMsg.textContent, /Ya existe/);
    assert.ok(!t.ids.imagePickerModal.classList.contains('hidden'));
});

test('borrar una imagen pide confirmación y quita la que estaba elegida', async () => {
    const borradas = [];
    let confirmar = false;
    const t = setupInventory({
        confirm: () => confirmar,
        nube: { listarImagenesNube: async () => ['CHIFLES.webp'], borrarImagenNube: async name => { borradas.push(name); } }
    });
    await t.ids.openImagePickerBtn.click();
    await flush();
    await gridCells(t)[0].children[0].click();
    await t.ids.openImagePickerBtn.click();
    await flush();
    await gridCells(t)[0].children[1].click();
    assert.deepEqual(borradas, [], 'cancelado: no borra');
    confirmar = true;
    await gridCells(t)[0].children[1].click();
    assert.deepEqual(borradas, ['CHIFLES.webp']);
    assert.equal(gridCells(t).length, 1, 'solo queda la imagen de la app');
    assert.equal(t.ids.previewImg.src, './kalo-logo.png');
});

test('si no cargan las imágenes subidas, avisa y deja usar las de la app', async () => {
    const t = setupInventory({ nube: { listarImagenesNube: async () => { throw new Error('Failed to fetch'); } } });
    await t.ids.openImagePickerBtn.click();
    await flush();
    assert.match(rendered(t.ids.imageGrid), /No se pudieron cargar/);
    assert.equal(gridCells(t).length, 1);
});

test('descargar Excel: solo producto y cantidad del local, con el stock recién leído', async () => {
    const archivos = [];
    const t = setupInventory({
        products: [row(1, { nombre: 'Agua_Cielo', stock: 3 }), row(2, { nombre: 'Chicle', stock: 0 }), row(3, { nombre: 'Galleta', local: 'LOS PINOS' }),
            row(4, { nombre: 'Borrado', activo: false }), row(9, { nombre: 'Combo Lonchera', categoria: 'Combos', stock: null })],
        comboItems: [{ combo_id: 9, producto_id: 1, cantidad: 2 }],
        opciones: { loadExcel: async () => ExcelJS, descargar: async (contenido, nombre) => { archivos.push({ contenido, nombre }); }, ahora: () => new Date(2026, 10, 6, 15, 30) }
    });
    await t.inv.loadProducts();
    t.supabase.db.productos[0].stock = 7; // se vendió/recibió algo después de abrir el inventario
    await t.ids.exportInvBtn.click();

    assert.equal(t.alerts.length, 0, t.alerts.join(' | '));
    assert.equal(archivos.length, 1);
    assert.equal(archivos[0].nombre, 'Kalo_Inventario_Las-Brisas_2026-11-06.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(archivos[0].contenido);
    const ws = wb.getWorksheet('Inventario');
    assert.equal(ws.getCell('A1').value, 'Inventario · Las Brisas');
    const filas = [];
    for (let r = 5; r <= ws.rowCount; r++) filas.push([ws.getCell(r, 1).value, ws.getCell(r, 2).value]);
    assert.deepEqual(filas, [['Agua Cielo', 7], ['Chicle', 0]], 'sin combos, sin otros locales, sin productos borrados');
    assert.equal(t.ids.exportInvBtn.disabled, false);
});

test('descargar Excel avisa si no se pudo leer el inventario o si no hay productos', async () => {
    const descargas = [];
    const opciones = { loadExcel: async () => ExcelJS, descargar: async () => { descargas.push(1); } };
    const sinRed = setupInventory({ products: [row(1)], fail: { productos: () => ({ data: null, error: { message: 'Failed to fetch' } }) }, opciones });
    await sinRed.inv.descargarInventario();
    assert.match(sinRed.alerts[0], /No se pudo leer el inventario/);

    const vacio = setupInventory({ products: [row(9, { categoria: 'Combos', stock: null })], opciones });
    await vacio.inv.descargarInventario();
    assert.match(vacio.alerts[0], /no tiene productos/);

    const sinExcel = setupInventory({ products: [row(1)], opciones: { ...opciones, loadExcel: async () => { throw new Error('chunk'); } } });
    await sinExcel.inv.descargarInventario();
    assert.match(sinExcel.alerts[0], /No se pudo preparar el Excel/);
    assert.equal(descargas.length, 0);
    assert.equal(sinExcel.ids.exportInvBtn.disabled, false);
});

// Simula el cuadrito "Sumar" de una fila de la tabla.
function sumarEnTabla(t, id, valor, { tecla = false } = {}) {
    const input = element('input');
    input.value = valor;
    input.attributes['data-prodid'] = String(id);
    input.classList.add('stock-add-input');
    const boton = element('button');
    boton.attributes['data-prodid'] = String(id);
    const caja = { querySelector: sel => (sel === '.stock-add-input' ? input : sel === '.stock-add-btn' ? boton : null) };
    boton.closest = sel => (sel === '.stock-add' ? caja : null);
    input.closest = sel => (sel === '.stock-add' ? caja : null);
    if (tecla) return t.ids.productList.dispatch('keydown', { key: 'Enter', target: input });
    return t.ids.productList.dispatch('click', { target: { closest: sel => (sel === '.stock-add-btn' ? boton : null) } });
}

test('desde la tabla: tengo 15, llegan 20 y el stock queda en 35 (y la compra queda anotada)', async () => {
    const t = setupInventory({ products: [row(1, { nombre: 'Agua', stock: 15 }), row(2, { stock: 3 })] });
    await t.inv.loadProducts();
    assert.match(t.ids.productList.children[1].innerHTML, /class="stock-add-input" data-prodid="1"/, 'cada fila tiene su cuadrito');
    await sumarEnTabla(t, 1, '20');
    assert.deepEqual(plain(t.supabase.rpcCalls), [{ name: 'registrar_compra', params: { p_local: 'LAS BRISAS', p_producto: 1, p_cantidad: 20 } }],
        'la base suma (sin pisar ventas hechas mientras tanto) y anota quién, cuándo y cuánto');
    assert.equal(updates(t).length, 0, 'el stock ya no se escribe directo desde la app');
    assert.equal(t.supabase.db.productos[0].stock, 35);
    assert.equal(t.supabase.db.productos[1].stock, 3, 'los demás no cambian');
    assert.equal(t.toasts[0].message, 'Agua: 15 + 20 = 35 unidades.');
    assert.equal(t.state.globalProducts.find(p => p.id === 1).stock, 35, 'la tabla se vuelve a cargar');
    assert.equal(t.supabase.db.movimientos_stock.length, 1);

    await sumarEnTabla(t, 1, '5', { tecla: true });
    assert.equal(t.supabase.db.productos[0].stock, 40, 'Enter también suma');
});

test('si la base todavía no tiene registrar_compra (falta 09), avisa y no cambia el stock', async () => {
    const t = setupInventory({ products: [row(1, { stock: 15 })], rpc: { registrar_compra: undefined } });
    await t.inv.loadProducts();
    await sumarEnTabla(t, 1, '20');
    assert.equal(t.supabase.db.productos[0].stock, 15);
    assert.match(t.alerts[0], /No se pudo sumar al stock: Falta una actualización de la base de datos \(09\)/);

    const error = setupInventory({ products: [row(1, { stock: 15 })], rpc: { registrar_compra: () => { throw new Error('Solo el administrador registra compras.'); } } });
    await error.inv.loadProducts();
    await sumarEnTabla(error, 1, '20');
    assert.match(error.alerts[0], /Solo el administrador registra compras/);
});

test('sumar a un producto sin stock registrado, y cantidades inválidas', async () => {
    const t = setupInventory({ products: [row(1, { stock: null }), row(9, { categoria: 'Combos', stock: null })], comboItems: [{ combo_id: 9, producto_id: 1, cantidad: 1 }] });
    await t.inv.loadProducts();
    await sumarEnTabla(t, 1, '12');
    assert.equal(t.supabase.db.productos[0].stock, 12);
    assert.equal(t.toasts[0].message, 'Producto 1: 0 + 12 = 12 unidades.');
    assert.doesNotMatch(t.ids.productList.children[0].innerHTML, /stock-add-input/, 'un combo no tiene cuadrito (su stock es el de sus productos)');

    for (const malo of ['', '0', '-3', '1.5', 'abc', '100001']) {
        const u = setupInventory({ products: [row(1, { stock: 15 })] });
        await u.inv.loadProducts();
        await sumarEnTabla(u, 1, malo);
        assert.equal(u.supabase.rpcCalls.length, 0, `"${malo}" no se suma`);
        assert.match(u.alerts[0], /cuántas unidades llegaron/);
    }
});

test('al editar: "¿llegó mercadería?" suma al stock y muestra cuánto quedará', async () => {
    const t = setupInventory({ products: [row(1, { nombre: 'Agua', stock: 15 })] });
    await t.inv.loadProducts();
    t.inv.abrirModalEdicion(t.state.globalProducts[0]);
    assert.equal(t.ids.stockAddGroup.classList.contains('hidden'), false);
    t.ids.stockLlegaron.value = '20';
    await t.ids.stockLlegaron.dispatch('input');
    assert.equal(t.ids.stockLlegaronHint.textContent, 'Quedará en 35 (15 + 20)');
    await t.save();
    assert.equal(t.supabase.db.productos[0].stock, 35);
    assert.equal(updates(t)[0].payload.stock, undefined, 'el formulario no pisa el stock: se suma aparte');
    assert.deepEqual(plain(t.supabase.rpcCalls.map(c => c.name)), ['registrar_compra']);
    assert.match(t.ids.productStatusMsg.textContent, /Stock: 15 \+ 20 = 35/);
});

test('al editar sin tocar el stock, no se pisan las ventas hechas mientras estaba abierto', async () => {
    const t = setupInventory({ products: [row(1, { stock: 15 })] });
    await t.inv.loadProducts();
    t.inv.abrirModalEdicion(t.state.globalProducts[0]);
    t.supabase.db.productos[0].stock = 12; // se vendieron 3 en otra caja
    t.ids.productName.value = 'Agua grande';
    await t.save();
    assert.equal(t.supabase.db.productos[0].stock, 12);
    assert.equal(t.supabase.db.productos[0].nombre, 'Agua grande');

    // Si cambian el stock a mano y además llegó mercadería: lo escrito + lo que llegó.
    const u = setupInventory({ products: [row(1, { stock: 15 })] });
    await u.inv.loadProducts();
    u.inv.abrirModalEdicion(u.state.globalProducts[0]);
    u.ids.stock.value = '50';
    u.ids.stockLlegaron.value = '5';
    await u.save();
    assert.equal(u.supabase.db.productos[0].stock, 55);

    const malo = setupInventory({ products: [row(1, { stock: 15 })] });
    await malo.inv.loadProducts();
    malo.inv.abrirModalEdicion(malo.state.globalProducts[0]);
    malo.ids.stockLlegaron.value = '2.5';
    await malo.save();
    assert.equal(updates(malo).length, 0);
    assert.match(malo.ids.productStatusMsg.textContent, /entero entre 1 y/);
});

test('el campo de mercadería no aparece al crear un producto ni en un combo', async () => {
    const t = setupInventory({ products: [row(1), row(9, { categoria: 'Combos', stock: null })], comboItems: [{ combo_id: 9, producto_id: 1, cantidad: 1 }] });
    await t.inv.loadProducts();
    await t.ids.openModalBtn.click();
    assert.equal(t.ids.stockAddGroup.classList.contains('hidden'), true, 'al crear, el stock inicial va en "Stock total"');
    t.inv.abrirModalEdicion(t.state.globalProducts.find(p => p.id === 9));
    assert.equal(t.ids.stockAddGroup.classList.contains('hidden'), true);
    assert.equal(t.ids.stockLlegaron.disabled, true);
});

// La ventana de categoría queda abierta hasta que se toca un botón: el cambio del selector
// se espera después de llenarla.
const esperar = () => new Promise(resolve => setImmediate(resolve));
const tocarEmoji = (t, emoji) => t.ids.categoriaEmojiGrid.dispatch('click', {
    target: { closest: sel => (sel === '.emoji-btn' ? { getAttribute: () => emoji } : null) }
});
async function nuevaCategoria(t, nombre, emoji = null) {
    t.ids.categoria.value = '__nueva__';
    const cambio = t.ids.categoria.dispatch('change');
    await esperar();
    assert.equal(t.ids.categoriaModal.classList.contains('hidden'), false, 'se abre la ventana');
    if (nombre === null) {
        await t.ids.categoriaCancelBtn.click();
    } else {
        t.ids.categoriaNombreInput.value = nombre;
        await t.ids.categoriaNombreInput.dispatch('input');
        if (emoji) await tocarEmoji(t, emoji);
        await t.ids.categoriaSaveBtn.click();
    }
    await esperar();
    return cambio;
}

test('crear una categoría nueva desde el formulario y verla en los filtros', async () => {
    const t = setupInventory({ products: [row(1, { categoria: 'Bebidas' })] });
    await t.inv.loadProducts();
    await t.ids.openModalBtn.click();
    assert.match(t.ids.categoria.innerHTML, /value="__nueva__">➕ Nueva categoría…/);

    await nuevaCategoria(t, '  golosinas ');
    assert.equal(t.ids.categoriaModal.classList.contains('hidden'), true);
    assert.equal(t.ids.categoria.value, 'Golosinas', 'se limpia y empieza con mayúscula');
    assert.match(t.ids.categoria.innerHTML, /value="Golosinas">🏷️ Golosinas/, 'sin elegir emoji queda 🏷️');
    assert.equal((t.supabase.db.categorias_iconos || []).length, 0, 'y no se guarda nada');
    t.ids.productName.value = 'Chupetín';
    await t.save();
    const guardado = t.supabase.db.productos.find(p => p.nombre === 'Chupetín');
    assert.equal(guardado.categoria, 'Golosinas');
    guardado.activo = true; // en la base real "activo" vale true por defecto
    await t.inv.loadProducts();
    assert.match(t.ids.invCategoryFilters.innerHTML, /data-cat="Golosinas"[^>]*>🏷️ Golosinas</, 'ya aparece en los filtros');

    await t.ids.invCategoryFilters.dispatch('click', { target: { closest: sel => (sel === '.inv-filter-btn' ? { getAttribute: () => 'Golosinas' } : null) } });
    assert.deepEqual(plain(t.state.invFilteredProducts.map(p => p.nombre)), ['Chupetín']);

    // Escribir una que ya existe (con otras mayúsculas o sin tilde) elige la existente.
    await nuevaCategoria(t, 'lacteos');
    assert.equal(t.ids.categoria.value, 'Lácteos');
});

test('al crear una categoría se elige su emoji: se guarda para todas las cajas', async () => {
    const t = setupInventory({ products: [row(1, { categoria: 'Golosinas' })] });
    await t.inv.loadProducts();
    await t.ids.openModalBtn.click();
    t.ids.categoria.value = '__nueva__';
    const cambio = t.ids.categoria.dispatch('change');
    await esperar();
    assert.equal(t.ids.categoriaModalTitle.textContent, 'Nueva categoría');
    assert.equal(t.ids.categoriaNombreGroup.classList.contains('hidden'), false);
    const emojis = t.ids.categoriaEmojiGrid.innerHTML.match(/data-emoji="[^"]+"/g);
    const c = categorias();
    assert.equal(emojis.length, c.ICONOS_CATEGORIA.length, 'muestra todos los emojis');
    assert.ok(c.ICONOS_CATEGORIA.length >= 250, 'muchos, sobre todo de comida y productos de tienda');
    assert.equal(t.ids.categoriaEmojiTabs.innerHTML.match(/class="emoji-tab"/g).length, c.GRUPOS_ICONOS.length, 'un botón por grupo');
    assert.match(t.ids.categoriaEmojiTabs.innerHTML, /data-grupo="1">🥤 Bebidas</);
    assert.match(t.ids.categoriaEmojiGrid.innerHTML, /<span class="emoji-grupo" data-grupo-titulo="6">Frutas y verduras<\/span><button[^>]*data-emoji="🍎"/);
    t.ids.categoriaNombreInput.value = 'panadería';
    await t.ids.categoriaNombreInput.dispatch('input');
    await tocarEmoji(t, '🍞');
    assert.equal(t.ids.categoriaPreview.textContent, '🍞 Panadería');
    await tocarEmoji(t, '<script>');
    assert.equal(t.ids.categoriaPreview.textContent, '🍞 Panadería', 'solo emojis de la lista');
    await t.ids.categoriaSaveBtn.click();
    await cambio;

    const guardar = t.supabase.calls.find(c => c.table === 'categorias_iconos' && c.op === 'upsert');
    assert.deepEqual(plain(guardar.payload), { clave: 'panaderia', icono: '🍞' });
    assert.equal(guardar.onConflict, 'clave');
    assert.equal(t.ids.categoria.value, 'Panadería');
    assert.match(t.ids.categoria.innerHTML, /value="Panadería">🍞 Panadería/);

    // Escribir una que ya existe sin elegir emoji no le quita el suyo; elegir uno se lo cambia.
    t.supabase.db.categorias_iconos.push({ clave: 'golosinas', icono: '🍭' });
    await t.inv.loadProducts();
    await nuevaCategoria(t, 'GOLOSINAS');
    assert.equal(t.supabase.db.categorias_iconos.find(f => f.clave === 'golosinas').icono, '🍭');
    assert.match(t.ids.categoria.innerHTML, /value="Golosinas">🍭 Golosinas/);
    await nuevaCategoria(t, 'golosinas', '🍬');
    assert.equal(t.supabase.db.categorias_iconos.find(f => f.clave === 'golosinas').icono, '🍬');
    assert.match(t.ids.invCategoryFilters.innerHTML, />🍬 Golosinas</);

    // Las de siempre no cambian de emoji.
    await nuevaCategoria(t, 'bebidas', '🍺');
    assert.equal(t.ids.categoria.value, 'Bebidas');
    assert.equal(t.supabase.db.categorias_iconos.some(f => f.clave === 'bebidas'), false);
});

test('nombres de categoría no válidos se avisan en la ventana; cancelar vuelve a la que estaba', async () => {
    for (const malo of ['x', 'Todos', 'combos', '!!!', 'a'.repeat(31)]) {
        const t = setupInventory({ products: [row(1)] });
        await t.inv.loadProducts();
        t.inv.abrirModalEdicion(t.state.globalProducts[0]);
        t.ids.categoria.value = '__nueva__';
        const cambio = t.ids.categoria.dispatch('change');
        await esperar();
        t.ids.categoriaNombreInput.value = malo;
        await t.ids.categoriaSaveBtn.click();
        assert.match(t.ids.categoriaStatusMsg.textContent, /Escribe un nombre de 2 a 30 letras/, `"${malo}"`);
        assert.equal(t.ids.categoriaModal.classList.contains('hidden'), false, 'la ventana sigue abierta para corregir');
        await t.ids.categoriaCancelBtn.click();
        await cambio;
        assert.equal(t.ids.categoria.value, 'Bebidas', `"${malo}"`);
    }
    const cancela = setupInventory({ products: [row(1, { categoria: 'Snacks' })] });
    await cancela.inv.loadProducts();
    cancela.inv.abrirModalEdicion(cancela.state.globalProducts[0]);
    await nuevaCategoria(cancela, null);
    assert.equal(cancela.ids.categoria.value, 'Snacks');
    assert.equal(cancela.ids.categoriaModal.classList.contains('hidden'), true);
    assert.equal(cancela.alerts.length, 0);
});

test('sin el SQL 11 la categoría se crea igual con 🏷️ y avisa que el emoji no se guardó', async () => {
    const faltaTabla = { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.categorias_iconos' in the schema cache" } };
    const t = setupInventory({ products: [row(1)], fail: { categorias_iconos: () => faltaTabla } });
    assert.equal(await t.inv.loadProducts(), true, 'los productos cargan aunque falte la tabla');
    await t.ids.openModalBtn.click();
    await nuevaCategoria(t, 'Panadería', '🍞');
    assert.equal(t.ids.categoria.value, 'Panadería');
    assert.match(t.ids.categoria.innerHTML, /value="Panadería">🏷️ Panadería/);
    assert.match(t.toasts.at(-1).message, /No se guardó el emoji: falta una actualización de la base de datos \(11_iconos_categorias\.sql\)/);
});

test('✏️ en los filtros cambia el emoji de una categoría creada (solo admin)', async () => {
    const t = setupInventory({ products: [row(1, { categoria: 'Golosinas' }), row(2, { categoria: 'Bebidas' })], comboItems: [] });
    t.supabase.db.categorias_iconos = [{ clave: 'golosinas', icono: '🍭' }, { clave: 'rara', icono: '<b>x</b>' }];
    await t.inv.loadProducts();
    const filtros = t.ids.invCategoryFilters.innerHTML;
    assert.match(filtros, /data-cat="Golosinas"[^>]*>🍭 Golosinas<\/button><button type="button" class="cat-emoji-btn" data-emoji-cat="Golosinas"/);
    assert.doesNotMatch(filtros, /data-emoji-cat="Bebidas"/, 'las de siempre no se cambian');
    assert.equal(t.state.iconosCategoria.has('rara'), false, 'un emoji guardado con HTML no se usa');

    const abrir = t.ids.invCategoryFilters.dispatch('click', { target: { closest: sel => (sel === '.cat-emoji-btn' ? { getAttribute: () => 'Golosinas' } : null) } });
    await esperar();
    assert.equal(t.ids.categoriaModalTitle.textContent, 'Emoji de "Golosinas"');
    assert.equal(t.ids.categoriaNombreGroup.classList.contains('hidden'), true, 'solo el emoji, el nombre no cambia');
    assert.equal(t.ids.categoriaPreview.textContent, '🍭 Golosinas');
    await tocarEmoji(t, '🍬');
    await t.ids.categoriaSaveBtn.click();
    await abrir;
    assert.equal(t.supabase.db.categorias_iconos.find(f => f.clave === 'golosinas').icono, '🍬');
    assert.match(t.ids.invCategoryFilters.innerHTML, />🍬 Golosinas</);
    assert.match(t.toasts.at(-1).message, /Listo: 🍬 Golosinas/);
    assert.deepEqual(plain(t.loaded.at(-1).map(p => p.id)), [2, 1], 'la caja vuelve a pintar sus filtros');

    const vendedora = setupInventory({ products: [row(1, { categoria: 'Golosinas' })], perfil: { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false } });
    await vendedora.inv.loadProducts();
    assert.doesNotMatch(vendedora.ids.invCategoryFilters.innerHTML, /cat-emoji-btn|cat-delete-btn/);
    await vendedora.ids.invCategoryFilters.dispatch('click', { target: { closest: sel => (sel === '.cat-emoji-btn' ? { getAttribute: () => 'Golosinas' } : null) } });
    assert.equal(vendedora.ids.categoriaModalTitle.textContent, '', 'a la vendedora no se le abre la ventana');
});

test('una categoría con HTML se muestra como texto en filtros y selector', async () => {
    const t = setupInventory({ products: [row(1, { categoria: XSS })] });
    await t.inv.loadProducts();
    t.inv.abrirModalEdicion(t.state.globalProducts[0]);
    for (const html of [t.ids.invCategoryFilters.innerHTML, t.ids.categoria.innerHTML]) {
        assert.equal(html.includes('<img src=x'), false);
        assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    }
});

const clickBorrarCategoria = (t, nombre) => t.ids.invCategoryFilters.dispatch('click', {
    target: { closest: sel => (sel === '.cat-delete-btn' ? { getAttribute: () => nombre } : null) }
});

test('eliminar una categoría creada: sus productos pasan a "Otros" y no se borran', async () => {
    const t = setupInventory({ products: [
        row(1, { nombre: 'Chupetín', categoria: 'Golosinas' }), row(2, { nombre: 'Caramelo', categoria: 'golosinas ' }),
        row(3, { nombre: 'Agua', categoria: 'Bebidas' }), row(4, { nombre: 'Gomita', categoria: 'Golosinas', local: 'LOS PINOS' })
    ] });
    await t.inv.loadProducts();
    const filtros = t.ids.invCategoryFilters.innerHTML;
    assert.match(filtros, /<span class="cat-chip"><button[^>]*data-cat="Golosinas"[^>]*>🏷️ Golosinas<\/button><button type="button" class="cat-emoji-btn"[^>]*>✏️<\/button><button type="button" class="cat-delete-btn" data-borrar-cat="Golosinas"/);
    assert.doesNotMatch(filtros, /data-borrar-cat="Bebidas"|data-borrar-cat="Otros"|data-borrar-cat="Combos"/, 'las de siempre no se pueden eliminar');

    await t.ids.invCategoryFilters.dispatch('click', { target: { closest: sel => (sel === '.inv-filter-btn' ? { getAttribute: () => 'Golosinas' } : null) } });
    await clickBorrarCategoria(t, 'Golosinas');
    const [cambio] = updates(t);
    assert.deepEqual(plain(cambio.payload), { categoria: 'Otros' });
    assert.deepEqual(plain(cambio.filters.slice(0, 2)), [['eq', 'local', 'LAS BRISAS'], ['eq', 'activo', true]]);
    assert.deepEqual(plain(cambio.filters[2][2]).sort(), ['Golosinas', 'golosinas '], 'todas las formas en que está escrita');
    assert.deepEqual(plain(t.supabase.db.productos.map(p => p.categoria)), ['Otros', 'Otros', 'Bebidas', 'Golosinas'], 'el otro local no cambia');
    assert.equal(t.supabase.db.productos.every(p => p.activo), true, 'ningún producto se borra');
    assert.doesNotMatch(t.ids.invCategoryFilters.innerHTML, /Golosinas/, 'ya no aparece en los filtros');
    assert.equal(t.state.invFilteredProducts.length, 3, 'el filtro vuelve a "Todos"');
    assert.match(t.toasts[0].message, /Se eliminó la categoría "Golosinas". 2 producto\(s\) pasaron a Otros/);
});

test('eliminar categoría: cancelar no cambia nada y las de siempre no se tocan', async () => {
    const t = setupInventory({ products: [row(1, { categoria: 'Golosinas' })], confirm: () => false });
    await t.inv.loadProducts();
    await clickBorrarCategoria(t, 'Golosinas');
    assert.equal(updates(t).length, 0);
    assert.equal(t.supabase.db.productos[0].categoria, 'Golosinas');

    const base = setupInventory({ products: [row(1, { categoria: 'Bebidas' })] });
    await base.inv.loadProducts();
    await clickBorrarCategoria(base, 'Bebidas');
    assert.equal(updates(base).length, 0, 'aunque llegara el clic, una de siempre no se elimina');
});

const VENDEDORA = { rol: 'cajero', local: 'LAS BRISAS', esAdmin: false };

test('la vendedora ve el inventario pero no puede crear, editar, borrar ni sumar stock', async () => {
    const hoy = new Date();
    const vence = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
    const t = setupInventory({
        perfil: VENDEDORA,
        products: [row(1, { nombre: 'Agua', stock: 15, precio_compra: 1.5, lotes: [{ qty: 3, vencimiento: vence }] }), row(2, { nombre: 'Chupetín', categoria: 'Golosinas' })]
    });
    await t.inv.loadProducts();
    const fila = t.ids.productList.children[1].innerHTML;
    assert.match(fila, /Agua/);
    assert.match(fila, /1\.50/, 've el costo');
    assert.match(fila, /<span class="stock-value">15<\/span>/, 've el stock');
    assert.doesNotMatch(fila, /stock-add|edit-btn|delete-btn|row-actions/, 'sin Sumar, Editar ni Eliminar');
    assert.equal(t.ids.openModalBtn.classList.contains('hidden'), true, 'sin "Nuevo producto"');
    assert.equal(t.ids.openComboModalBtn.classList.contains('hidden'), true, 'sin "Crear combo"');
    assert.doesNotMatch(t.ids.invCategoryFilters.innerHTML, /cat-delete-btn/, 'no elimina categorías');
    assert.match(t.ids.invCategoryFilters.innerHTML, /Golosinas/, 'pero sí filtra por ellas');
    const alerta = t.ids.alertsList.children[0].innerHTML;
    assert.match(alerta, /Agua/, 've las alertas de vencimiento');
    assert.match(alerta, /depurar-btn/, 'sí puede depurar lotes (pedido 2026-12-16)');

    // Aunque alguien fuerce los clics, no se escribe nada.
    t.ids.openModalBtn.click();
    assert.equal(t.ids.productModal.classList.contains('hidden'), true);
    t.ids.openComboModalBtn.click();
    assert.equal(t.ids.comboModal.classList.contains('hidden'), true);
    t.inv.abrirModalEdicion(t.state.globalProducts[0]);
    assert.equal(t.ids.productModal.classList.contains('hidden'), true);
    await t.save();
    await t.saveCombo();
    await clickRow(t, '.delete-btn', 1);
    await sumarEnTabla(t, 1, '20');
    await clickBorrarCategoria(t, 'Golosinas');
    assert.equal(updates(t).length, 0);
    assert.equal(t.supabase.calls.filter(call => call.op === 'insert').length, 0);
    assert.equal(t.supabase.rpcCalls.length, 0);
    assert.equal(t.supabase.db.productos[0].stock, 15);
});

test('el admin sí ve los botones de edición', async () => {
    const t = setupInventory({ products: [row(1, { nombre: 'Agua', stock: 15 })] });
    await t.inv.loadProducts();
    const fila = t.ids.productList.children[0].innerHTML;
    assert.match(fila, /stock-add-btn/);
    assert.match(fila, /edit-btn/);
    assert.match(fila, /delete-btn/);
    assert.equal(t.ids.openModalBtn.classList.contains('hidden'), false);
    assert.equal(t.ids.openComboModalBtn.classList.contains('hidden'), false);
});

// --- Alertas: retirar un lote vencido lo descuenta del stock como merma ---
const clickDepurar = (t, prodId, loteIdx = 0) => t.ids.alertsList.dispatch('click', {
    target: { closest: sel => (sel === '.depurar-btn' ? { getAttribute: n => (n === 'data-prodid' ? String(prodId) : String(loteIdx)) } : null) }
});
const enDias = dias => { const d = new Date(); d.setDate(d.getDate() + dias); return utils().toDateInputValue(d); };

test('depurar un lote vencido pregunta cuántas unidades se botaron y las descuenta como merma', async () => {
    const preguntas = [];
    const t = setupInventory({
        products: [row(1, { nombre: 'Yogurt', stock: 15, lotes: [{ qty: 4, vencimiento: '2020-01-01' }, { qty: 6, vencimiento: enDias(90) }] })],
        nube: { customPrompt: async (mensaje, titulo, icono, placeholder) => { preguntas.push({ mensaje, titulo, placeholder }); return '3'; } }
    });
    await t.inv.loadProducts();
    await clickDepurar(t, 1, 0);
    assert.equal(preguntas.length, 1);
    assert.match(preguntas[0].mensaje, /¿Cuántas unidades vencidas de "Yogurt" retiraste\? Se descuentan del stock como merma/);
    assert.match(preguntas[0].mensaje, /El lote era de 4 y en stock hay 15/);
    assert.equal(preguntas[0].placeholder, 'Ej. 4');
    assert.deepEqual(plain(t.supabase.rpcCalls), [{
        name: 'depurar_lote',
        params: { p_local: 'LAS BRISAS', p_producto: 1, p_lote: { qty: 4, vencimiento: '2020-01-01' }, p_unidades: 3 }
    }]);
    assert.equal(updates(t).length, 0, 'quitar el lote y descontar van juntos en la base de datos');
    assert.deepEqual(plain(t.supabase.db.movimientos_stock), [{ tipo: 'merma', producto_id: 1, cantidad: -3, motivo: 'Vencido', nota: 'Lote que vencía el 2020-01-01' }]);
    assert.equal(t.supabase.db.productos[0].stock, 12);
    assert.deepEqual(plain(t.supabase.db.productos[0].lotes), [{ qty: 6, vencimiento: enDias(90) }], 'el lote vencido sale de las alertas');
    assert.match(t.alerts.at(-1), /Se descontaron 3 unidades del stock como merma \(Vencido\)/);
});

test('depurar: 0 unidades solo quita el lote; cancelar, una cantidad inválida o mayor al stock no hacen nada', async () => {
    const lote = { qty: 4, vencimiento: '2020-01-01' };
    const conRespuesta = respuesta => setupInventory({
        products: [row(1, { nombre: 'Yogurt', stock: 2, lotes: [lote] })],
        nube: { customPrompt: async () => respuesta }
    });
    const cero = conRespuesta('0');
    await cero.inv.loadProducts();
    await clickDepurar(cero, 1);
    assert.equal(cero.supabase.rpcCalls[0].params.p_unidades, 0, 'ya se habían vendido: no es merma');
    assert.equal(cero.supabase.db.movimientos_stock, undefined);
    assert.equal(cero.supabase.db.productos[0].stock, 2);
    assert.equal(cero.supabase.db.productos[0].lotes, null);
    assert.match(cero.alerts.at(-1), /Lote depurado con éxito/);

    for (const respuesta of [null, '', '1.5', '-1', 'abc', '3']) {
        const t = conRespuesta(respuesta);
        await t.inv.loadProducts();
        await clickDepurar(t, 1);
        assert.equal(t.supabase.rpcCalls.length, 0, String(respuesta));
        assert.equal(updates(t).length, 0, String(respuesta));
        assert.deepEqual(plain(t.supabase.db.productos[0].lotes), [lote]);
    }
    const mayor = conRespuesta('3');
    await mayor.inv.loadProducts();
    await clickDepurar(mayor, 1);
    assert.match(mayor.alerts[0], /En stock solo hay 2 de "Yogurt"/);
});

test('depurar un lote que solo está por vencer no descuenta stock; si falta la función 10, nada cambia', async () => {
    let preguntas = 0;
    const porVencer = setupInventory({
        products: [row(1, { stock: 15, lotes: [{ qty: 4, vencimiento: enDias(5) }] })],
        nube: { customPrompt: async () => { preguntas++; return '4'; } }
    });
    await porVencer.inv.loadProducts();
    await clickDepurar(porVencer, 1);
    assert.equal(preguntas, 0, 'solo pide confirmar');
    assert.equal(porVencer.supabase.rpcCalls[0].params.p_unidades, 0);
    assert.equal(porVencer.supabase.db.productos[0].lotes, null);
    assert.equal(porVencer.supabase.db.productos[0].stock, 15);

    const falla = setupInventory({
        products: [row(1, { stock: 15, lotes: [{ qty: 4, vencimiento: '2020-01-01' }] })],
        rpc: { depurar_lote: undefined },
        nube: { customPrompt: async () => '4' }
    });
    await falla.inv.loadProducts();
    await clickDepurar(falla, 1);
    assert.match(falla.alerts[0], /Error al depurar lote: Falta una actualización de la base de datos \(10\)/);
    assert.equal(updates(falla).length, 0);
    assert.deepEqual(plain(falla.supabase.db.productos[0].lotes), [{ qty: 4, vencimiento: '2020-01-01' }], 'el lote se queda');
    assert.equal(falla.supabase.db.productos[0].stock, 15);
});

test('la vendedora depura lotes de su local, pero no retira más unidades de las que tenía el lote', async () => {
    const preguntas = [];
    const conRespuesta = respuesta => setupInventory({
        perfil: VENDEDORA,
        products: [row(1, { nombre: 'Yogurt', stock: 15, lotes: [{ qty: 4, vencimiento: '2020-01-01' }, { qty: 6, vencimiento: enDias(5) }] })],
        nube: { customPrompt: async mensaje => { preguntas.push(mensaje); return respuesta; } }
    });

    const vencido = conRespuesta('4');
    await vencido.inv.loadProducts();
    assert.equal(vencido.ids.alertsList.children.length, 2);
    assert.match(vencido.ids.alertsList.children[0].innerHTML, /depurar-btn/);
    await clickDepurar(vencido, 1, 0);
    assert.doesNotMatch(preguntas[0], /Compras y mermas/, 'esa vista es solo del admin');
    assert.deepEqual(plain(vencido.supabase.rpcCalls), [{
        name: 'depurar_lote',
        params: { p_local: 'LAS BRISAS', p_producto: 1, p_lote: { qty: 4, vencimiento: '2020-01-01' }, p_unidades: 4 }
    }]);
    assert.equal(vencido.supabase.db.productos[0].stock, 11);
    assert.deepEqual(plain(vencido.supabase.db.productos[0].lotes), [{ qty: 6, vencimiento: enDias(5) }]);
    assert.equal(updates(vencido).length, 0, 'no escribe productos directo: lo hace la base de datos');
    assert.match(vencido.alerts.at(-1), /Se descontaron 4 unidades del stock como merma \(Vencido\)/);

    const porVencer = conRespuesta(null);
    await porVencer.inv.loadProducts();
    await clickDepurar(porVencer, 1, 1);
    assert.equal(porVencer.supabase.rpcCalls[0].params.p_unidades, 0, 'por vencer: solo se quita');
    assert.deepEqual(plain(porVencer.supabase.db.productos[0].lotes), [{ qty: 4, vencimiento: '2020-01-01' }]);
    assert.equal(porVencer.supabase.db.productos[0].stock, 15);

    const deMas = conRespuesta('5');
    await deMas.inv.loadProducts();
    await clickDepurar(deMas, 1, 0);
    assert.match(deMas.alerts[0], /El lote era de 4 unidades: no puedes retirar más/);
    assert.equal(deMas.supabase.rpcCalls.length, 0);
    assert.equal(deMas.supabase.db.productos[0].stock, 15);

    const admin = setupInventory({
        products: [row(1, { nombre: 'Yogurt', stock: 15, lotes: [{ qty: 4, vencimiento: '2020-01-01' }] })],
        nube: { customPrompt: async () => '5' }
    });
    await admin.inv.loadProducts();
    await clickDepurar(admin, 1, 0);
    assert.equal(admin.supabase.rpcCalls[0].params.p_unidades, 5, 'el admin sí puede retirar más que el lote');
});

test('la vendedora no ve "Depurado" en otro local ni sin perfil', async () => {
    for (const perfil of [{ ...VENDEDORA, local: 'LOS PINOS' }, null, { rol: 'admin', esAdmin: false }]) {
        const t = setupInventory({ perfil, products: [row(1, { lotes: [{ qty: 4, vencimiento: '2020-01-01' }] })] });
        await t.inv.loadProducts();
        assert.doesNotMatch(t.ids.alertsList.children[0].innerHTML, /depurar-btn/, JSON.stringify(perfil));
        await clickDepurar(t, 1, 0);
        assert.equal(t.supabase.rpcCalls.length, 0, JSON.stringify(perfil));
    }
});

// --- Reglas del SQL 11 ---
test('el SQL 11 guarda los emojis: todos los ven, solo el admin los cambia, y usa la misma clave que la app', () => {
    const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'supabase', '11_iconos_categorias.sql'), 'utf8');
    assert.match(sql, /create table if not exists public\.categorias_iconos \(\s*clave text primary key,/);
    assert.match(sql, /alter table public\.categorias_iconos enable row level security;/);
    assert.match(sql, /revoke all on public\.categorias_iconos from anon;/);
    assert.match(sql, /for select to authenticated\s+using \(\(select public\.kalo_rol\(\)\) in \('admin', 'cajero'\)\);/);
    for (const operacion of ['insert', 'update', 'delete']) {
        const politica = sql.slice(sql.indexOf(`for ${operacion} to authenticated`));
        assert.match(politica.slice(0, politica.indexOf(';')), /kalo_es_admin\(\)/, `${operacion}: solo admin`);
    }
    assert.doesNotMatch(sql, /drop table/i, 'ejecutarlo otra vez no borra los emojis');
    // La app no guarda nada que la base rechazaría.
    const c = categorias();
    for (const icono of c.ICONOS_CATEGORIA) {
        assert.ok(c.iconoValido(icono) && [...icono].length <= 16 && !/[<>&"'`\s]/.test(icono), icono);
    }
    assert.equal(new Set(c.ICONOS_CATEGORIA).size, c.ICONOS_CATEGORIA.length, 'sin repetidos');
    assert.deepEqual(plain(c.ICONOS_CATEGORIA), plain(c.GRUPOS_ICONOS.flatMap(g => g.iconos)));
    // Que se vean como emoji en Windows 10: forma completa (con su FE0F) y solo hasta Emoji 12.
    const emoji12Permitidos = new Set([0x1FA70, 0x1FA71, 0x1FA72, 0x1FA73, 0x1FA78, 0x1FA79, 0x1FA7A, 0x1FA80, 0x1FA81, 0x1FA82,
        0x1FA90, 0x1FA91, 0x1FA92, 0x1FA93, 0x1FA94, 0x1FA95]);
    const emoji13oMas = new Set([0x1F6D6, 0x1F6D7, 0x1F6DC, 0x1F6DD, 0x1F6DE, 0x1F6DF, 0x1F6FB, 0x1F6FC, 0x1F7F0, 0x1F90C, 0x1F972,
        0x1F977, 0x1F978, 0x1F979, 0x1F9A3, 0x1F9A4, 0x1F9AB, 0x1F9AC, 0x1F9AD, 0x1F9CB, 0x1F9CC]);
    for (const icono of c.ICONOS_CATEGORIA) {
        assert.match(icono, /^\p{RGI_Emoji}$/v, `${icono} en su forma completa`);
        for (const char of icono) {
            const cp = char.codePointAt(0);
            assert.ok(!emoji13oMas.has(cp) && (cp < 0x1FA70 || emoji12Permitidos.has(cp)), `${icono} no se ve en Windows 10`);
        }
    }
    assert.equal(c.ICONOS_CATEGORIA[0], c.ICONO_CATEGORIA_NUEVA);
    for (const nombre of ['Panadería', '  Útiles   escolares ', 'NIÑOS']) {
        const clave = c.claveCategoria(nombre);
        assert.equal(clave, clave.trim().toLowerCase(), 'cumple "clave = lower(btrim(clave))"');
    }
    assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'supabase', 'LEEME.md'), 'utf8'), /`11_iconos_categorias\.sql`/);
});
