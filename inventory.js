import { supabase } from "./supabase.js";
import { state } from "./state.js";
import { AVAILABLE_IMAGES, resolveImage, CATEGORIA_COMBOS, PREFIJO_NUBE, urlImagenNube, etiquetaImagen } from "./constants.js";
import { listarImagenesNube, subirImagenNube, borrarImagenNube, nombreArchivoImagen } from "./imagenes.js";
import { customAlert, customConfirm, customPrompt, showToast } from "./ui.js";
import { listaCategorias, mismaCategoria, categoriaVigente, htmlFiltrosCategoria, normalizarCategoria, esCategoriaBase, MAX_LARGO_CATEGORIA, CATEGORIA_POR_DEFECTO, GRUPOS_ICONOS, ICONOS_CATEGORIA, ICONO_CATEGORIA_NUEVA, iconoValido, iconoDeCategoria, claveCategoria } from "./categorias.js";
import { escapeHtml, formatMoney, describeError, fetchAll, estadoVencimiento, parseLocalDate, descargarArchivo, funcionFaltante, tablaFaltante, coincideBusqueda } from "./utils.js";
import { filasInventario, construirExcelInventario, nombreArchivoInventario } from "./inventario-excel.js";

// ExcelJS es pesado: se carga solo al descargar.
const cargarExcel = () => import('exceljs');

let editingProductId = null;
let stockAlAbrir = '';  // lo que decía "Stock total" al abrir Editar: si no lo tocan, no se pisa el stock
let selectedImageName = '';
let currentLotes = [];
let comboSelectedImage = '';

const COLOR_VENCIMIENTO = { vencido: '#b42318', 'por-vencer': '#9a5908' };

// Solo el admin crea, edita o borra productos, combos, categorías, imágenes y
// stock. Las vendedoras ven el inventario pero no lo cambian (pedido de la
// jefa, 2026-11-30). La base de datos aplica la misma regla (07_*.sql).
const puedeEditar = () => Boolean(state.perfil?.esAdmin);
// "Depurado" en Alertas de vencimiento: también la vendedora, solo en su local
// (pedido de la jefatura, 2026-12-16). Poner lotes y fechas sigue siendo del admin.
const puedeDepurar = () => puedeEditar()
    || (state.perfil?.rol === 'cajero' && Boolean(state.perfil.local) && state.perfil.local === state.currentLocal);

export function setupInventory({ onProductsLoaded, loadExcel = cargarExcel, descargar = descargarArchivo, ahora = () => new Date() } = {}) {
    // Modal de producto
    const productModal = document.getElementById('productModal');
    const productModalTitle = document.getElementById('productModalTitle');
    const openModalBtn = document.getElementById('openModalBtn');
    const closeModalBtn = document.getElementById('closeModalBtn');
    const productStatusMsg = document.getElementById('productStatusMsg');
    const addProductBtn = document.getElementById('addProductBtn');
    const comboEditNote = document.getElementById('comboEditNote');

    const productCodeInput = document.getElementById('productCode');
    const productNameInput = document.getElementById('productName');
    const categoriaInput = document.getElementById('categoria');
    const previewImg = document.getElementById('previewImg');
    const precioCompraInput = document.getElementById('precioCompra');
    const precioVentaInput = document.getElementById('precioVenta');
    const gananciaInput = document.getElementById('ganancia');
    const stockInput = document.getElementById('stock');
    const alertaStockInput = document.getElementById('alertaStock');
    const stockAddGroup = document.getElementById('stockAddGroup');
    const stockLlegaronInput = document.getElementById('stockLlegaron');
    const stockLlegaronHint = document.getElementById('stockLlegaronHint');

    // Selector de imagen
    const imagePickerModal = document.getElementById('imagePickerModal');
    const openImagePickerBtn = document.getElementById('openImagePickerBtn');
    const closeImagePickerBtn = document.getElementById('closeImagePickerBtn');
    const imagePickerSearch = document.getElementById('imagePickerSearch');
    const imageGrid = document.getElementById('imageGrid');
    const imageUploadFile = document.getElementById('imageUploadFile');
    const imageUploadName = document.getElementById('imageUploadName');
    const imageUploadPreview = document.getElementById('imageUploadPreview');
    const imageUploadBtn = document.getElementById('imageUploadBtn');
    const imageUploadMsg = document.getElementById('imageUploadMsg');
    let isPickingComboImage = false;
    let imagenesNube = [];          // nombres en Supabase Storage (ej. GALLETA-OREO.webp)
    let nubeEstado = 'sin-cargar';  // 'sin-cargar' | 'cargando' | 'ok' | 'error'

    // Combos
    const openComboModalBtn = document.getElementById('openComboModalBtn');
    const closeComboModalBtn = document.getElementById('closeComboModalBtn');
    const comboModal = document.getElementById('comboModal');
    const comboNameInput = document.getElementById('comboNameInput');
    const comboPriceInput = document.getElementById('comboPriceInput');
    const comboPreviewImg = document.getElementById('comboPreviewImg');
    const openComboImagePickerBtn = document.getElementById('openComboImagePickerBtn');
    const comboProductList = document.getElementById('comboProductList');
    const saveComboBtn = document.getElementById('saveComboBtn');
    const comboStatusMsg = document.getElementById('comboStatusMsg');
    const comboProductSearch = document.getElementById('comboProductSearch');
    const comboNoResults = document.getElementById('comboNoResults');
    const comboChosenCount = document.getElementById('comboChosenCount');
    const comboModalTitle = document.getElementById('comboModalTitle');
    const comboReplaceNote = document.getElementById('comboReplaceNote');
    let comboReemplaza = null;  // combo sin armar que se reemplaza al guardar ("Armar")
    let comboRows = [];  // { row, prod, checkbox, alCambiar } de cada producto de la lista del combo

    // Lotes
    const lotesList = document.getElementById('lotesList');
    const loteQtyInput = document.getElementById('loteQtyInput');
    const loteExpInput = document.getElementById('loteExpInput');
    const addLoteBtn = document.getElementById('addLoteBtn');
    const loteFields = [loteQtyInput, loteExpInput, addLoteBtn];

    // Tabla
    const productList = document.getElementById('productList');
    const invSearch = document.getElementById('invSearch');
    const prevPageBtn = document.getElementById('prevPageBtn');
    const nextPageBtn = document.getElementById('nextPageBtn');
    const paginationInfo = document.getElementById('paginationInfo');
    const invCategoryFilters = document.getElementById('invCategoryFilters');
    let invCategoria = 'Todos';
    let categoriasCreadas = [];   // creadas en esta sesión y aún sin producto guardado
    let categoriaPrevia = 'Bebidas';
    const exportInvBtn = document.getElementById('exportInvBtn');

    const isCombo = product => state.combos.has(String(product?.id));
    // Está en "Combos" pero no tiene productos adentro (se hizo como producto normal):
    // al venderlo descuenta su propio stock y no el de lo que lleva.
    const comboSinArmar = product => Boolean(product) && !isCombo(product) && mismaCategoria(product.categoria, CATEGORIA_COMBOS);
    const productById = id => state.globalProducts.find(p => String(p.id) === String(id));

    function describirCombo(product) {
        return (state.combos.get(String(product.id)) || [])
            .map(c => `${c.cantidad}x ${productById(c.producto_id)?.nombre || 'producto eliminado'}`)
            .join(' + ');
    }

    // --- IMÁGENES ---
    // En el selector van primero las fotos subidas por el personal (se pueden borrar) y luego las de la app.
    function imagenesDelSelector() {
        const nube = imagenesNube.map(name => ({
            valor: PREFIJO_NUBE + name, archivo: name, src: urlImagenNube(name), label: etiquetaImagen(name), nube: true
        }));
        const app = AVAILABLE_IMAGES.map(name => ({
            valor: name, archivo: name, src: `./img/${encodeURI(name)}`, label: etiquetaImagen(name), nube: false
        }));
        return nube.concat(app);
    }

    function elegirImagen(valor, src) {
        if (isPickingComboImage) {
            comboSelectedImage = valor;
            if (comboPreviewImg) comboPreviewImg.src = src;
        } else {
            selectedImageName = valor;
            if (previewImg) previewImg.src = src;
        }
        imagePickerModal?.classList.add('hidden');
    }

    function renderImageGrid(filterText = imagePickerSearch?.value || '') {
        if (!imageGrid) return;
        imageGrid.innerHTML = '';
        const term = (filterText || '').toLowerCase().trim();
        const filtered = imagenesDelSelector().filter(img => !term || img.label.toLowerCase().includes(term));

        if (nubeEstado === 'cargando' || nubeEstado === 'error') {
            const aviso = document.createElement('p');
            aviso.className = 'image-grid-note';
            aviso.textContent = nubeEstado === 'cargando'
                ? 'Cargando imágenes subidas...'
                : 'No se pudieron cargar las imágenes subidas. Revisa el internet y vuelve a abrir.';
            imageGrid.appendChild(aviso);
        }

        if (filtered.length === 0) {
            const vacio = document.createElement('div');
            vacio.className = 'image-grid-empty';
            vacio.innerHTML = `
                <p>🔍 Sin resultados</p>
                <p>No encontramos ninguna imagen que coincida con "${escapeHtml(filterText)}".</p>
            `;
            imageGrid.appendChild(vacio);
            return;
        }

        filtered.forEach(img => {
            const cell = document.createElement('div');
            cell.className = img.nube ? 'image-cell is-uploaded' : 'image-cell';
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'image-item';
            item.innerHTML = `
                <img src="${escapeHtml(img.src)}" alt="" loading="lazy">
                <span>${escapeHtml(img.label)}</span>
            `;
            item.addEventListener('click', () => elegirImagen(img.valor, img.src));
            cell.appendChild(item);
            if (img.nube) {
                const del = document.createElement('button');
                del.type = 'button';
                del.className = 'image-delete-btn';
                del.title = `Eliminar imagen ${img.label}`;
                del.setAttribute('aria-label', `Eliminar imagen ${img.label}`);
                del.textContent = '🗑️';
                del.addEventListener('click', () => eliminarImagen(img));
                cell.appendChild(del);
            }
            imageGrid.appendChild(cell);
        });
    }

    async function cargarImagenesNube() {
        nubeEstado = 'cargando';
        renderImageGrid();
        try {
            imagenesNube = await listarImagenesNube();
            nubeEstado = 'ok';
        } catch (error) {
            console.error('Error al listar imágenes subidas:', error);
            nubeEstado = 'error';
        }
        renderImageGrid();
    }

    function setUploadStatus(text, ok = false) {
        if (!imageUploadMsg) return;
        imageUploadMsg.style.color = ok ? '#147556' : '#b42318';
        imageUploadMsg.textContent = text;
    }

    function quitarVistaPrevia() {
        if (!imageUploadPreview) return;
        if (String(imageUploadPreview.src || '').startsWith('blob:')) URL.revokeObjectURL(imageUploadPreview.src);
        imageUploadPreview.removeAttribute('src');
        imageUploadPreview.classList.add('hidden');
    }

    function limpiarSubida() {
        if (imageUploadFile) imageUploadFile.value = '';
        if (imageUploadName) imageUploadName.value = '';
        quitarVistaPrevia();
        setUploadStatus('');
    }

    imageUploadFile?.addEventListener('change', () => {
        const file = imageUploadFile.files?.[0];
        setUploadStatus('');
        quitarVistaPrevia();
        if (!file) return;
        if (imageUploadPreview) {
            imageUploadPreview.src = URL.createObjectURL(file);
            imageUploadPreview.classList.remove('hidden');
        }
        // Sugerir un nombre a partir del archivo si todavía no escribieron uno
        if (imageUploadName && !imageUploadName.value.trim()) {
            imageUploadName.value = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 80);
        }
        imageUploadName?.focus();
    });

    async function subirImagen() {
        if (!puedeEditar() || !imageUploadBtn || imageUploadBtn.disabled) return;
        const file = imageUploadFile?.files?.[0];
        const nombre = imageUploadName ? imageUploadName.value.trim() : '';
        if (!file) return setUploadStatus('Primero escoge una foto.');
        if (!nombreArchivoImagen(nombre)) return setUploadStatus('Escribe un nombre para la imagen (ej. Galleta Oreo 36g).');
        imageUploadBtn.disabled = true;
        imageUploadBtn.textContent = 'Subiendo...';
        setUploadStatus('');
        try {
            const valor = await subirImagenNube(file, nombre);
            const archivo = valor.slice(PREFIJO_NUBE.length);
            if (!imagenesNube.includes(archivo)) imagenesNube = [...imagenesNube, archivo].sort();
            limpiarSubida();
            renderImageGrid();
            // La foto recién subida queda elegida para el producto o combo
            elegirImagen(valor, urlImagenNube(archivo));
        } catch (error) {
            console.error('Error al subir imagen:', error);
            setUploadStatus(describeError(error));
        } finally {
            imageUploadBtn.disabled = false;
            imageUploadBtn.textContent = 'Subir imagen';
        }
    }

    async function eliminarImagen(img) {
        if (!puedeEditar()) return;
        const enUso = state.globalProducts.filter(p => p.imagen === img.valor).length;
        const aviso = enUso > 0
            ? `\n\n${enUso} producto(s) de este local la usan y se mostrarán con el logo de Kalo.`
            : '';
        const ok = await customConfirm(`¿Eliminar la imagen "${img.label}"? Se borra para los 3 locales.${aviso}`, 'Eliminar imagen', '🗑️');
        if (!ok) return;
        try {
            await borrarImagenNube(img.archivo);
            imagenesNube = imagenesNube.filter(name => name !== img.archivo);
            if (selectedImageName === img.valor) {
                selectedImageName = '';
                if (previewImg) previewImg.src = './kalo-logo.png';
            }
            if (comboSelectedImage === img.valor) {
                comboSelectedImage = '';
                if (comboPreviewImg) comboPreviewImg.src = './kalo-logo.png';
            }
            renderImageGrid();
        } catch (error) {
            console.error('Error al eliminar imagen:', error);
            await customAlert(describeError(error), 'No se pudo eliminar', '❌');
        }
    }

    function openImagePicker(forCombo) {
        isPickingComboImage = forCombo;
        if (imagePickerSearch) imagePickerSearch.value = '';
        limpiarSubida();
        imagePickerModal?.classList.remove('hidden');
        renderImageGrid('');
        cargarImagenesNube();
        setTimeout(() => imagePickerSearch?.focus(), 100);
    }

    imagePickerSearch?.addEventListener('input', event => renderImageGrid(event.target.value));
    imageUploadBtn?.addEventListener('click', subirImagen);
    openImagePickerBtn?.addEventListener('click', () => openImagePicker(false));
    openComboImagePickerBtn?.addEventListener('click', () => openImagePicker(true));
    closeImagePickerBtn?.addEventListener('click', () => imagePickerModal?.classList.add('hidden'));

    // --- LOTES ---
    function renderLotes() {
        if (!lotesList) return;
        lotesList.innerHTML = '';
        if (currentLotes.length === 0) {
            lotesList.innerHTML = '<span class="muted">Sin lotes (informativo).</span>';
            return;
        }
        currentLotes.sort((a, b) => (parseLocalDate(a.vencimiento) || 0) - (parseLocalDate(b.vencimiento) || 0));
        currentLotes.forEach((lote, index) => {
            const row = document.createElement('div');
            row.className = 'lote-row';
            const color = COLOR_VENCIMIENTO[estadoVencimiento(lote.vencimiento)] || 'var(--text-primary)';
            row.innerHTML = `
                <span style="color: ${color}">Cant: ${escapeHtml(lote.qty)} | Vence: ${escapeHtml(lote.vencimiento)}</span>
                <button type="button" class="secondary-btn btn-remove-lote" data-index="${index}" aria-label="Quitar lote">x</button>
            `;
            lotesList.appendChild(row);
        });
    }

    lotesList?.addEventListener('click', event => {
        const button = event.target.closest?.('.btn-remove-lote');
        if (!button) return;
        currentLotes.splice(parseInt(button.getAttribute('data-index'), 10), 1);
        renderLotes();
    });

    addLoteBtn?.addEventListener('click', () => {
        const qty = Number(loteQtyInput.value);
        const exp = loteExpInput.value;
        if (!Number.isSafeInteger(qty) || qty <= 0 || !parseLocalDate(exp)) {
            customAlert('Ingresa cantidad válida y fecha de vencimiento.', 'Datos inválidos', '⚠️');
            return;
        }
        currentLotes.push({ qty, vencimiento: exp });
        loteQtyInput.value = '';
        loteExpInput.value = '';
        renderLotes();
    });

    // --- FORMULARIO DE PRODUCTO ---
    function calcularGanancia() {
        if (!precioCompraInput || !precioVentaInput || !gananciaInput) return;
        const ganancia = (parseFloat(precioVentaInput.value) || 0) - (parseFloat(precioCompraInput.value) || 0);
        gananciaInput.value = ganancia > 0 ? `+ ${formatMoney(ganancia)}` : formatMoney(ganancia);
    }
    precioCompraInput?.addEventListener('input', calcularGanancia);
    precioVentaInput?.addEventListener('input', calcularGanancia);

    function setComboMode(enabled) {
        for (const input of [precioCompraInput, stockInput, alertaStockInput, stockLlegaronInput, ...loteFields]) {
            if (input) input.disabled = enabled;
        }
        comboEditNote?.classList.toggle('hidden', !enabled);
    }

    // --- MERCADERÍA QUE LLEGÓ: se suma al stock ---
    const MAX_LLEGADA = 100000;
    const cantidadLlegada = texto => {
        const valor = Number(String(texto ?? '').trim());
        return String(texto ?? '').trim() !== '' && Number.isSafeInteger(valor) && valor > 0 && valor <= MAX_LLEGADA ? valor : null;
    };

    // La base suma (registrar_compra, 09) sin pisar las ventas hechas mientras tanto y deja
    // anotado el producto, cuánto llegó, el stock antes y después, quién y cuándo
    // (se ve en "Compras y mermas").
    const FALTA_09 = 'Falta una actualización de la base de datos (09). Avísale al administrador.';
    async function sumarAlStock(prod, cantidad) {
        const { data, error } = await supabase.rpc('registrar_compra', {
            p_local: state.currentLocal, p_producto: prod.id, p_cantidad: cantidad
        });
        if (error) throw funcionFaltante(error) ? new Error(FALTA_09) : error;
        return { antes: Number(data?.antes) || 0, nuevo: Number(data?.despues) || 0 };
    }

    function mostrarLlegada() {
        if (!stockLlegaronHint) return;
        const cantidad = cantidadLlegada(stockLlegaronInput?.value);
        const base = Number(stockInput?.value) || 0;
        stockLlegaronHint.textContent = cantidad ? `Quedará en ${base + cantidad} (${base} + ${cantidad})` : '';
    }
    stockLlegaronInput?.addEventListener('input', mostrarLlegada);
    stockInput?.addEventListener('input', mostrarLlegada);

    function limpiarFormulario() {
        editingProductId = null;
        stockAlAbrir = '';
        if (stockLlegaronInput) stockLlegaronInput.value = '';
        if (stockLlegaronHint) stockLlegaronHint.textContent = '';
        stockAddGroup?.classList.add('hidden');
        if (productModalTitle) productModalTitle.textContent = 'Registrar producto';
        if (addProductBtn) addProductBtn.textContent = 'Guardar producto';
        for (const input of [productCodeInput, productNameInput, precioCompraInput, precioVentaInput, gananciaInput, stockInput, alertaStockInput, loteQtyInput, loteExpInput]) {
            if (input) input.value = '';
        }
        renderSelectCategorias('Bebidas');
        if (productStatusMsg) {
            productStatusMsg.textContent = '';
            productStatusMsg.style.color = '';
        }
        selectedImageName = '';
        if (previewImg) previewImg.src = './kalo-logo.png';
        currentLotes = [];
        setComboMode(false);
        renderLotes();
    }

    function abrirModalEdicion(prod) {
        if (!puedeEditar()) return;
        limpiarFormulario();
        editingProductId = prod.id;
        if (productModalTitle) productModalTitle.textContent = 'Editar producto';
        if (addProductBtn) addProductBtn.textContent = 'Actualizar producto';
        if (productCodeInput) productCodeInput.value = prod.codigo || '';
        if (productNameInput) productNameInput.value = prod.nombre || '';
        renderSelectCategorias(prod.categoria || 'Bebidas');
        if (precioCompraInput) precioCompraInput.value = prod.precio_compra ?? '';
        if (precioVentaInput) precioVentaInput.value = prod.precio_venta ?? '';
        if (stockInput) stockInput.value = prod.stock ?? '';
        stockAlAbrir = stockInput ? String(stockInput.value).trim() : '';
        if (alertaStockInput) alertaStockInput.value = prod.alerta_stock ?? '';
        currentLotes = Array.isArray(prod.lotes) ? prod.lotes.map(lote => ({ ...lote })) : [];
        setComboMode(isCombo(prod));
        stockAddGroup?.classList.toggle('hidden', isCombo(prod) || comboSinArmar(prod));
        renderLotes();
        selectedImageName = prod.imagen || '';
        if (previewImg) previewImg.src = resolveImage(selectedImageName);
        calcularGanancia();
        productModal?.classList.remove('hidden');
    }

    openModalBtn?.addEventListener('click', () => {
        if (!puedeEditar()) return;
        limpiarFormulario();
        productModal?.classList.remove('hidden');
        productCodeInput?.focus();
    });

    closeModalBtn?.addEventListener('click', () => {
        productModal?.classList.add('hidden');
        limpiarFormulario();
    });

    function setProductStatus(text, ok = false) {
        if (!productStatusMsg) return;
        productStatusMsg.style.color = ok ? '#147556' : '#b42318';
        productStatusMsg.textContent = text;
    }

    async function guardarProducto() {
        if (!puedeEditar() || !addProductBtn || addProductBtn.disabled) return;
        const editing = editingProductId !== null ? productById(editingProductId) : null;
        const comboEnEdicion = editing && isCombo(editing);

        // Lote escrito pero sin presionar "+ Lote"
        const pendingQty = loteQtyInput ? loteQtyInput.value.trim() : '';
        const pendingExp = loteExpInput ? loteExpInput.value.trim() : '';
        if (!comboEnEdicion && (pendingQty || pendingExp)) {
            const addPending = await customConfirm(
                'Escribiste datos en un lote pero olvidaste presionar "+ Lote".\n\n¿Quieres que lo agreguemos automáticamente y luego guardemos el producto?',
                'Lote sin agregar detectado', '💡');
            if (addPending) {
                addLoteBtn?.click();
                if ((loteQtyInput && loteQtyInput.value.trim() !== '') || (loteExpInput && loteExpInput.value.trim() !== '')) return;
            } else {
                const forceSave = await customConfirm('Entonces, ¿deseas guardar el producto ignorando y borrando los datos de ese lote incompleto?', 'Guardar sin lote', '❓');
                if (!forceSave) return;
                if (loteQtyInput) loteQtyInput.value = '';
                if (loteExpInput) loteExpInput.value = '';
            }
        }

        const productCode = productCodeInput ? productCodeInput.value.trim() : '';
        const productName = productNameInput ? productNameInput.value.trim() : '';
        const numericFields = [
            [precioCompraInput, 'El precio de compra', false],
            [precioVentaInput, 'El precio de venta', false],
            [stockInput, 'El stock', true],
            [alertaStockInput, 'La alerta de stock', true]
        ];
        const numericValues = [];
        for (const [input, label, integerOnly] of numericFields) {
            const raw = input ? String(input.value).trim() : '';
            const value = raw === '' ? null : Number(raw);
            if (value !== null && (!Number.isFinite(value) || value < 0 || (integerOnly && !Number.isSafeInteger(value)))) {
                setProductStatus(`${label} debe ser ${integerOnly ? 'un número entero' : 'un número'} mayor o igual a cero.`);
                return;
            }
            numericValues.push(value);
        }
        const [pCompra, pVenta, stock, alerta] = numericValues;
        if (!productName) {
            setProductStatus('El nombre del producto es obligatorio.');
            return;
        }
        if (productName.length > 120) {
            setProductStatus('El nombre es demasiado largo (máximo 120 caracteres).');
            return;
        }
        // Mercadería que llegó (solo al editar): se suma después de guardar lo demás.
        const llegadaTexto = editing && !comboEnEdicion && stockLlegaronInput ? String(stockLlegaronInput.value).trim() : '';
        const llegada = llegadaTexto ? cantidadLlegada(llegadaTexto) : null;
        if (llegadaTexto && !llegada) {
            setProductStatus(`Lo que llegó debe ser un número entero entre 1 y ${MAX_LLEGADA.toLocaleString('es-PE')}.`);
            return;
        }

        const payload = {
            codigo: productCode || null,
            nombre: productName,
            categoria: categoriaInput && categoriaInput.value && categoriaInput.value !== OPCION_NUEVA ? categoriaInput.value : 'Bebidas',
            imagen: selectedImageName || null,
            precio_venta: pVenta
        };
        if (!comboEnEdicion) {
            Object.assign(payload, {
                precio_compra: pCompra,
                alerta_stock: alerta,
                lotes: currentLotes.length > 0 ? currentLotes : null
            });
            // Al editar, el stock solo se escribe si lo cambiaron a mano: así no se pisan
            // las ventas que se hicieron mientras el formulario estaba abierto. La base lo anota
            // como "Cambio a mano" (y un producto nuevo con stock, como compra) en Compras y mermas.
            const stockTocado = !editing || (stockInput ? String(stockInput.value).trim() : '') !== stockAlAbrir;
            if (stockTocado) payload.stock = stock;
        }

        try {
            addProductBtn.disabled = true;
            addProductBtn.textContent = 'Guardando...';
            let result;
            if (editing) {
                result = await supabase.from('productos').update(payload)
                    .eq('id', editing.id).eq('local', state.currentLocal).select('id');
                if (!result.error && (!result.data || result.data.length !== 1)) {
                    throw new Error('No se encontró el producto en este local. Actualiza la pantalla.');
                }
            } else {
                result = await supabase.from('productos').insert([{ ...payload, local: state.currentLocal }]);
            }
            if (result.error) throw result.error;
            let mensaje = editing ? '¡Producto actualizado!' : '¡Producto guardado!';
            if (llegada) {
                try {
                    const suma = await sumarAlStock(editing, llegada);
                    mensaje = `¡Producto actualizado! Stock: ${suma.antes} + ${llegada} = ${suma.nuevo}`;
                    if (stockLlegaronInput) stockLlegaronInput.value = '';
                } catch (error) {
                    setProductStatus('Se guardaron los demás cambios, pero no se pudo sumar lo que llegó: ' + describeError(error));
                    await loadProducts();
                    return;
                }
            }
            setProductStatus(mensaje, true);
            await loadProducts();
            setTimeout(() => {
                productModal?.classList.add('hidden');
                limpiarFormulario();
            }, 800);
        } catch (error) {
            setProductStatus('Error: ' + describeError(error));
        } finally {
            addProductBtn.disabled = false;
            addProductBtn.textContent = editingProductId !== null ? 'Actualizar producto' : 'Guardar producto';
        }
    }

    addProductBtn?.addEventListener('click', guardarProducto);

    // --- COMBOS ---
    function updateComboSummary() {
        const comboRealSalePrice = document.getElementById('comboRealSalePrice');
        const comboRealCost = document.getElementById('comboRealCost');
        const comboNetProfit = document.getElementById('comboNetProfit');
        if (!comboRealSalePrice || !comboRealCost || !comboNetProfit || !comboPriceInput || !comboProductList) return;

        let totalSalePrice = 0;
        let totalCost = 0;
        comboProductList.querySelectorAll('.combo-checkbox:checked').forEach(checkbox => {
            const prod = productById(checkbox.value);
            if (!prod) return;
            const qtyInput = checkbox.parentElement.nextElementSibling.querySelector('.combo-qty-input');
            const enteredQty = Number(qtyInput.value);
            const qty = Number.isSafeInteger(enteredQty) && enteredQty > 0 ? enteredQty : 0;
            totalSalePrice += (Number(prod.precio_venta) || 0) * qty;
            totalCost += (Number(prod.precio_compra) || 0) * qty;
        });
        const profit = (parseFloat(comboPriceInput.value) || 0) - totalCost;
        comboRealSalePrice.textContent = formatMoney(totalSalePrice);
        comboRealCost.textContent = formatMoney(totalCost);
        comboNetProfit.textContent = formatMoney(profit);
        comboNetProfit.style.color = profit < 0 ? '#b42318' : profit > 0 ? '#147556' : 'var(--text-primary)';
        const elegidos = comboRows.filter(r => r.checkbox.checked).length;
        if (comboChosenCount) comboChosenCount.textContent = elegidos ? `(${elegidos} elegido${elegidos === 1 ? '' : 's'})` : '';
    }

    // Muestra solo los productos que coinciden con el buscador. Los ya elegidos
    // siempre se ven, para poder cambiar su cantidad o quitarlos.
    function filtrarProductosCombo() {
        const termino = comboProductSearch ? comboProductSearch.value : '';
        let coinciden = 0;
        for (const { row, prod, checkbox } of comboRows) {
            const coincide = coincideBusqueda(prod, termino);
            if (coincide) coinciden++;
            row.classList.toggle('hidden', !coincide && !checkbox.checked);
            row.classList.toggle('is-chosen', checkbox.checked);
        }
        comboNoResults?.classList.toggle('hidden', !termino.trim() || coinciden > 0);
    }

    comboProductSearch?.addEventListener('input', filtrarProductosCombo);
    // Enter (o el lector de código de barras) elige el producto si la búsqueda dejó uno solo.
    comboProductSearch?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const termino = comboProductSearch.value;
        const candidatos = comboRows.filter(r => !r.checkbox.checked && coincideBusqueda(r.prod, termino));
        if (!termino.trim() || candidatos.length !== 1) return;
        const elegido = candidatos[0];
        elegido.checkbox.checked = true;
        elegido.alCambiar();
        comboProductSearch.value = '';
        filtrarProductosCombo();
        elegido.row.scrollIntoView?.({ block: 'nearest' });
        comboProductSearch.focus();
    });

    comboPriceInput?.addEventListener('input', updateComboSummary);

    // Con "reemplaza" (botón "Armar" de un combo sin armar) se llena con sus datos
    // y, al guardar, el combo nuevo ocupa su lugar.
    function abrirCrearCombo(reemplaza = null) {
        if (!puedeEditar()) return;
        comboReemplaza = reemplaza;
        comboModal?.classList.remove('hidden');
        if (comboModalTitle) comboModalTitle.textContent = reemplaza ? 'Armar combo 🍔' : 'Crear combo 🍔';
        if (comboReplaceNote) {
            comboReplaceNote.textContent = reemplaza ? `Elige lo que lleva. Al guardar, reemplaza a "${reemplaza.nombre}".` : '';
            comboReplaceNote.classList.toggle('hidden', !reemplaza);
        }
        if (comboNameInput) comboNameInput.value = reemplaza?.nombre || '';
        if (comboPriceInput) comboPriceInput.value = reemplaza?.precio_venta ?? '';
        comboSelectedImage = reemplaza?.imagen || '';
        if (comboPreviewImg) comboPreviewImg.src = comboSelectedImage ? resolveImage(comboSelectedImage) : './kalo-logo.png';
        if (comboStatusMsg) comboStatusMsg.textContent = '';
        if (comboProductSearch) comboProductSearch.value = '';
        comboRows = [];
        if (comboProductList) {
            comboProductList.innerHTML = '';
            state.globalProducts.filter(p => !isCombo(p) && p.categoria !== CATEGORIA_COMBOS).forEach(prod => {
                const row = document.createElement('div');
                row.className = 'combo-row';
                row.innerHTML = `
                    <label class="combo-row-label">
                        <input type="checkbox" class="combo-checkbox" value="${escapeHtml(prod.id)}">
                        ${escapeHtml(prod.nombre)} (Stock: ${escapeHtml(prod.stock ?? '—')})
                    </label>
                    <div class="combo-row-qty">
                        <span>Cant:</span>
                        <input type="number" class="combo-qty-input styled-input" min="1" value="1" disabled aria-label="Cantidad de ${escapeHtml(prod.nombre)}">
                    </div>
                `;
                const checkbox = row.querySelector('.combo-checkbox');
                const qtyInput = row.querySelector('.combo-qty-input');
                const alCambiar = () => {
                    qtyInput.disabled = !checkbox.checked;
                    row.classList.toggle('is-chosen', checkbox.checked);
                    updateComboSummary();
                };
                checkbox.addEventListener('change', alCambiar);
                qtyInput.addEventListener('input', updateComboSummary);
                comboProductList.appendChild(row);
                comboRows.push({ row, prod, checkbox, alCambiar });
            });
        }
        filtrarProductosCombo();
        updateComboSummary();
        setTimeout(() => comboProductSearch?.focus(), 100);
    }

    openComboModalBtn?.addEventListener('click', () => abrirCrearCombo());

    closeComboModalBtn?.addEventListener('click', () => comboModal?.classList.add('hidden'));

    async function guardarCombo() {
        if (!puedeEditar() || !saveComboBtn || saveComboBtn.disabled) return;
        const nombre = comboNameInput ? comboNameInput.value.trim() : '';
        const precio = Number(comboPriceInput ? comboPriceInput.value : NaN);
        const setStatus = text => { if (comboStatusMsg) comboStatusMsg.textContent = text; };
        if (!nombre || !Number.isFinite(precio) || precio <= 0) {
            setStatus('Ingresa un nombre y precio válido.');
            return;
        }
        const checkboxes = comboProductList ? [...comboProductList.querySelectorAll('.combo-checkbox:checked')] : [];
        if (checkboxes.length < 2) {
            setStatus('Selecciona al menos 2 productos para armar el combo.');
            return;
        }
        const items = [];
        for (const checkbox of checkboxes) {
            const qtyInput = checkbox.parentElement.nextElementSibling.querySelector('.combo-qty-input');
            const cantidad = Number(qtyInput.value);
            if (!Number.isSafeInteger(cantidad) || cantidad <= 0) {
                setStatus('Las cantidades del combo deben ser números enteros mayores a cero.');
                return;
            }
            items.push({ id: productById(checkbox.value)?.id ?? checkbox.value, cantidad });
        }

        const anterior = comboReemplaza;
        if (anterior && anterior.local && anterior.local !== state.currentLocal) {
            setStatus('Cambiaste de local. Cierra esta ventana y vuelve a tocar "Armar".');
            return;
        }

        saveComboBtn.disabled = true;
        saveComboBtn.textContent = 'Guardando...';
        try {
            const { error } = await supabase.rpc('crear_combo', {
                p_local: state.currentLocal,
                p_nombre: nombre,
                p_precio: precio,
                p_imagen: comboSelectedImage || null,
                p_items: items
            });
            if (error) throw error;
            comboModal?.classList.add('hidden');
            comboReemplaza = null;
            if (anterior) {
                // El de antes se quita igual que con 🗑️ (el historial de ventas se conserva).
                let quitado = false;
                try {
                    const { data, error: errorQuitar } = await supabase.from('productos').update({ activo: false })
                        .eq('id', anterior.id).eq('local', state.currentLocal).select('id');
                    quitado = !errorQuitar && Array.isArray(data) && data.length === 1;
                } catch {
                    quitado = false;
                }
                await loadProducts();
                if (quitado) {
                    showToast(`"${nombre}" ya está armado: al venderlo se descuentan sus productos.`, 'success');
                } else {
                    await customAlert(`El combo se creó, pero no se pudo quitar el anterior "${anterior.nombre}". Elimínalo con 🗑️.`, 'Falta un paso', '⚠️');
                }
                return;
            }
            await loadProducts();
        } catch (error) {
            setStatus('Error: ' + describeError(error));
        } finally {
            saveComboBtn.disabled = false;
            saveComboBtn.textContent = 'Guardar combo';
        }
    }

    saveComboBtn?.addEventListener('click', guardarCombo);

    // Emojis de las categorías creadas (SQL 11). Sin esa tabla quedan con 🏷️;
    // si falla la red, se mantienen los que ya había (null).
    async function leerIconosCategorias() {
        try {
            const { data, error } = await supabase.from('categorias_iconos').select('clave, icono');
            if (error) return tablaFaltante(error) ? new Map() : null;
            return new Map((data || []).filter(f => f?.clave && iconoValido(f.icono)).map(f => [String(f.clave), f.icono]));
        } catch {
            return null;
        }
    }

    // --- CARGA DE PRODUCTOS ---
    // Devuelve true si quedaron cargados los productos del local actual.
    async function loadProducts() {
        const local = state.currentLocal;
        if (!local) return false;
        try {
            const [rows, comboRows, iconos] = await Promise.all([
                fetchAll(() => supabase.from('productos').select('*')
                    .eq('local', local).eq('activo', true).order('id', { ascending: false })),
                fetchAll(() => supabase.from('combo_items').select('combo_id, producto_id, cantidad')
                    .order('combo_id').order('producto_id')),
                leerIconosCategorias()
            ]);
            if (local !== state.currentLocal) return false; // se cambió de local mientras cargaba

            const products = rows.map(p => ({ ...p, nombre: p.nombre ? p.nombre.replace(/_/g, ' ') : p.nombre }));
            const ids = new Set(products.map(p => String(p.id)));
            const combos = new Map();
            for (const row of comboRows) {
                const comboId = String(row.combo_id);
                if (!ids.has(comboId)) continue;
                if (!combos.has(comboId)) combos.set(comboId, []);
                combos.get(comboId).push({ producto_id: String(row.producto_id), cantidad: Number(row.cantidad) });
            }

            state.globalProducts = products;
            state.combos = combos;
            if (iconos) state.iconosCategoria = iconos;
            renderFiltrosInventario();
            filterInventoryProducts();
            checkAlerts();
            if (typeof onProductsLoaded === 'function') onProductsLoaded(products);
            return true;
        } catch (error) {
            if (productList) {
                productList.innerHTML = `<tr><td colspan="8" class="table-message is-error">Error al cargar: ${escapeHtml(describeError(error))}</td></tr>`;
            }
            return false;
        }
    }

    // --- EXCEL DEL INVENTARIO (solo producto y cantidad, del local actual) ---
    let exportando = false;
    const exportLabel = exportInvBtn?.querySelector?.('.export-label');

    async function descargarInventario() {
        const local = state.currentLocal;
        if (exportando || !local) return;
        exportando = true;
        if (exportInvBtn) exportInvBtn.disabled = true;
        if (exportLabel) exportLabel.textContent = 'Preparando…';
        try {
            // Se vuelve a leer para que la cantidad sea la de este momento.
            if (!await loadProducts()) {
                await customAlert('No se pudo leer el inventario. Revisa el internet e inténtalo otra vez.', 'Sin conexión', '⚠️');
                return;
            }
            const filas = filasInventario(state.globalProducts, isCombo);
            if (filas.length === 0) {
                await customAlert('Este local todavía no tiene productos registrados.', 'Sin productos', 'ℹ️');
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
            const momento = ahora();
            const libro = construirExcelInventario(ExcelJS, { local, filas, ahora: momento });
            const contenido = await libro.xlsx.writeBuffer();
            await descargar(contenido, nombreArchivoInventario(local, momento));
        } catch (error) {
            console.error('Error al descargar el inventario:', error);
            await customAlert('No se pudo generar el Excel: ' + describeError(error), 'Error', '⚠️');
        } finally {
            exportando = false;
            if (exportInvBtn) exportInvBtn.disabled = false;
            if (exportLabel) exportLabel.textContent = 'Descargar Excel';
        }
    }

    exportInvBtn?.addEventListener('click', descargarInventario);

    function clear() {
        if (productList) productList.innerHTML = '';
        const alertsList = document.getElementById('alertsList');
        if (alertsList) alertsList.innerHTML = '';
        const alertsBadge = document.getElementById('alertsBadge');
        if (alertsBadge) alertsBadge.style.display = 'none';
    }

    // --- TABLA DE INVENTARIO ---
    // Vendedoras: sin "Nuevo producto", "Crear combo" ni la columna Acciones.
    function mostrarBotonesDeEdicion(editable) {
        openModalBtn?.classList.toggle('hidden', !editable);
        openComboModalBtn?.classList.toggle('hidden', !editable);
        productList?.closest?.('table')?.classList.toggle('solo-lectura', !editable);
        if (!editable) {
            productModal?.classList.add('hidden');
            comboModal?.classList.add('hidden');
            imagePickerModal?.classList.add('hidden');
        }
    }

    function renderInventoryTable() {
        if (!productList) return;
        const editable = puedeEditar();
        mostrarBotonesDeEdicion(editable);
        productList.innerHTML = '';
        if (state.invFilteredProducts.length === 0) {
            productList.innerHTML = '<tr><td colspan="8" class="table-message">No hay productos registrados.</td></tr>';
            if (paginationInfo) paginationInfo.textContent = 'Mostrando 0 productos';
            if (prevPageBtn) prevPageBtn.disabled = true;
            if (nextPageBtn) nextPageBtn.disabled = true;
            return;
        }

        const totalPages = Math.ceil(state.invFilteredProducts.length / state.invItemsPerPage) || 1;
        state.invCurrentPage = Math.min(Math.max(1, state.invCurrentPage), totalPages);
        const startIndex = (state.invCurrentPage - 1) * state.invItemsPerPage;
        const endIndex = startIndex + state.invItemsPerPage;

        state.invFilteredProducts.slice(startIndex, endIndex).forEach(prod => {
            const row = document.createElement('tr');
            const combo = isCombo(prod);
            let stockWarning = '';
            if (!combo && prod.stock != null && prod.alerta_stock != null && Number(prod.stock) <= Number(prod.alerta_stock)) {
                row.classList.add('warning-row');
                stockWarning = ' <span title="¡Inventario bajo!" class="stock-warning">⚠️</span>';
            }
            const sinArmar = editable && comboSinArmar(prod);
            const codigo = combo
                ? `<span class="combo-badge" title="${escapeHtml(describirCombo(prod))}">Combo</span>`
                : sinArmar
                    ? '<span class="combo-badge is-sin-armar" title="No tiene productos adentro: al venderlo no descuenta lo que lleva">Sin armar</span>'
                    : `<code>${escapeHtml(prod.codigo || '')}</code>`;
            const nombre = escapeHtml(prod.nombre);
            const id = escapeHtml(prod.id);
            // Al lado del stock, un cuadrito para sumar lo que llegó (Enter o "Sumar").
            // Un combo no se suma: su stock sale de sus productos. Al que está sin armar se le arma.
            const stock = combo ? '<span class="muted" title="Se descuenta de sus componentes">—</span>' : sinArmar ? `
                <div class="stock-cell">
                    <span class="stock-value">${escapeHtml(prod.stock ?? '—')}</span>
                    <button type="button" class="armar-combo-btn" data-prodid="${id}" title="Elegir los productos que lleva" aria-label="Armar el combo ${nombre}">🍔 Armar</button>
                </div>` : !editable
                ? `<span class="stock-value">${escapeHtml(prod.stock ?? '—')}${stockWarning}</span>` : `
                <div class="stock-cell">
                    <span class="stock-value">${escapeHtml(prod.stock ?? '—')}${stockWarning}</span>
                    <span class="stock-add">
                        <input type="number" class="stock-add-input" data-prodid="${id}" min="1" step="1" inputmode="numeric" placeholder="+0" aria-label="Unidades que llegaron de ${nombre}">
                        <button type="button" class="stock-add-btn" data-prodid="${id}" title="Sumar al stock" aria-label="Sumar al stock de ${nombre}">Sumar</button>
                    </span>
                </div>`;
            row.innerHTML = `
                <td><img src="${escapeHtml(resolveImage(prod.imagen))}" class="inventory-thumb" alt=""></td>
                <td>${codigo}</td>
                <td>${escapeHtml(prod.nombre)}</td>
                <td>${escapeHtml(prod.categoria || '')}</td>
                <td>${prod.precio_compra ? escapeHtml(formatMoney(prod.precio_compra)) : ''}</td>
                <td><strong class="price-cell">${prod.precio_venta ? escapeHtml(formatMoney(prod.precio_venta)) : ''}</strong></td>
                <td>${stock}</td>
                ${editable ? `<td class="row-actions">
                    <button type="button" class="edit-btn" data-prodid="${escapeHtml(prod.id)}" title="Editar" aria-label="Editar ${escapeHtml(prod.nombre)}">✏️</button>
                    <button type="button" class="delete-btn" data-prodid="${escapeHtml(prod.id)}" title="Eliminar" aria-label="Eliminar ${escapeHtml(prod.nombre)}">🗑️</button>
                </td>` : ''}
            `;
            productList.appendChild(row);
        });

        if (paginationInfo) {
            paginationInfo.textContent = `Mostrando ${startIndex + 1} - ${Math.min(endIndex, state.invFilteredProducts.length)} de ${state.invFilteredProducts.length} productos`;
        }
        if (prevPageBtn) prevPageBtn.disabled = state.invCurrentPage === 1;
        if (nextPageBtn) nextPageBtn.disabled = state.invCurrentPage === totalPages;
    }

    async function eliminarProducto(prod, button) {
        if (!puedeEditar()) return;
        const usadoEn = [...state.combos]
            .filter(([, componentes]) => componentes.some(c => c.producto_id === String(prod.id)))
            .map(([comboId]) => productById(comboId)?.nombre || 'un combo');
        if (usadoEn.length) {
            await customAlert(`"${prod.nombre}" es parte de: ${usadoEn.join(', ')}. Elimina primero esos combos.`, 'No se puede eliminar', '🍔');
            return;
        }
        if (!await customConfirm(`¿Seguro que deseas eliminar "${prod.nombre}"? Dejará de aparecer en la caja; el historial de ventas se conserva.`, 'Eliminar', '🗑️')) return;
        try {
            if (button) button.disabled = true;
            const { data, error } = await supabase.from('productos').update({ activo: false })
                .eq('id', prod.id).eq('local', state.currentLocal).select('id');
            if (error) throw error;
            if (!data || data.length !== 1) throw new Error('No se encontró el producto en este local.');
            await loadProducts();
        } catch (error) {
            if (button) button.disabled = false;
            await customAlert('Error: ' + describeError(error), 'Error', '⚠️');
        }
    }

    // --- SUMAR AL STOCK DESDE LA TABLA ---
    const sumandoAhora = new Set();

    async function sumarDesdeTabla(prodId, input, button) {
        const prod = productById(prodId);
        if (!puedeEditar() || !prod || isCombo(prod) || comboSinArmar(prod) || sumandoAhora.has(String(prod.id))) return;
        const cantidad = cantidadLlegada(input?.value);
        if (!cantidad) {
            await customAlert(`Escribe cuántas unidades llegaron de "${prod.nombre}" (un número entero entre 1 y ${MAX_LLEGADA.toLocaleString('es-PE')}).`, 'Cantidad inválida', '⚠️');
            input?.focus?.();
            return;
        }
        sumandoAhora.add(String(prod.id));
        if (input) input.disabled = true;
        if (button) {
            button.disabled = true;
            button.textContent = '...';
        }
        try {
            const { antes, nuevo } = await sumarAlStock(prod, cantidad);
            showToast(`${prod.nombre}: ${antes} + ${cantidad} = ${nuevo} unidades.`, 'success');
            await loadProducts();
        } catch (error) {
            if (input) input.disabled = false;
            if (button) {
                button.disabled = false;
                button.textContent = 'Sumar';
            }
            await customAlert('No se pudo sumar al stock: ' + describeError(error), 'Error', '⚠️');
        } finally {
            sumandoAhora.delete(String(prod.id));
        }
    }

    productList?.addEventListener('keydown', event => {
        const input = event.target;
        if (event.key !== 'Enter' || !input?.classList?.contains('stock-add-input')) return;
        event.preventDefault?.();
        const button = input.closest?.('.stock-add')?.querySelector?.('.stock-add-btn') || null;
        return sumarDesdeTabla(input.getAttribute('data-prodid'), input, button);
    });

    productList?.addEventListener('click', event => {
        const armarBtn = event.target.closest?.('.armar-combo-btn');
        if (armarBtn) {
            const prod = productById(armarBtn.getAttribute('data-prodid'));
            if (comboSinArmar(prod)) abrirCrearCombo(prod);
            return undefined;
        }
        const addBtn = event.target.closest?.('.stock-add-btn');
        if (addBtn) {
            const input = addBtn.closest?.('.stock-add')?.querySelector?.('.stock-add-input') || null;
            return sumarDesdeTabla(addBtn.getAttribute('data-prodid'), input, addBtn);
        }
        const editBtn = event.target.closest?.('.edit-btn');
        if (editBtn) {
            const prod = productById(editBtn.getAttribute('data-prodid'));
            if (prod) abrirModalEdicion(prod);
            return;
        }
        const deleteBtn = event.target.closest?.('.delete-btn');
        if (deleteBtn) {
            const prod = productById(deleteBtn.getAttribute('data-prodid'));
            if (prod) return eliminarProducto(prod, deleteBtn);
        }
        return undefined;
    });

    function filterInventoryProducts() {
        const term = invSearch ? invSearch.value.toLowerCase() : '';
        let filtered = state.globalProducts;
        if (invCategoria !== 'Todos') filtered = filtered.filter(p => mismaCategoria(p.categoria, invCategoria));
        if (term) {
            filtered = filtered.filter(p =>
                (p.nombre || '').toLowerCase().includes(term) ||
                (p.codigo && p.codigo.toLowerCase().includes(term)) ||
                (p.categoria && p.categoria.toLowerCase().includes(term)));
        }
        state.invFilteredProducts = filtered;
        state.invCurrentPage = 1;
        renderInventoryTable();
    }

    invSearch?.addEventListener('input', filterInventoryProducts);

    // --- CATEGORÍAS ---
    // Filtros: las de siempre + las que usan los productos de este local.
    function renderFiltrosInventario() {
        if (!invCategoryFilters) return;
        const categorias = listaCategorias(state.globalProducts, [], state.iconosCategoria);
        invCategoria = categoriaVigente(invCategoria, categorias);
        invCategoryFilters.innerHTML = htmlFiltrosCategoria(categorias, 'inv-filter-btn', invCategoria, { borrar: puedeEditar() });
    }

    // Eliminar una categoría creada por las vendedoras: sus productos NO se borran, pasan a "Otros".
    let eliminandoCategoria = false;
    async function eliminarCategoria(nombre) {
        if (!puedeEditar() || !nombre || esCategoriaBase(nombre) || eliminandoCategoria) return;
        const productos = state.globalProducts.filter(p => mismaCategoria(p.categoria, nombre));
        const variantes = [...new Set(productos.map(p => p.categoria))];
        const cuantos = productos.length === 1 ? 'Su producto no se borra: pasa' : `Sus ${productos.length} productos no se borran: pasan`;
        const ok = await customConfirm(`¿Eliminar la categoría "${nombre}"?\n\n${cuantos} a "📦 ${CATEGORIA_POR_DEFECTO}".`, 'Eliminar categoría', '🗑️');
        if (!ok) return;
        eliminandoCategoria = true;
        try {
            if (variantes.length) {
                const { error } = await supabase.from('productos').update({ categoria: CATEGORIA_POR_DEFECTO })
                    .eq('local', state.currentLocal).eq('activo', true).in('categoria', variantes).select('id');
                if (error) throw error;
            }
            categoriasCreadas = categoriasCreadas.filter(c => !mismaCategoria(c, nombre));
            if (mismaCategoria(invCategoria, nombre)) invCategoria = 'Todos';
            showToast(`Se eliminó la categoría "${nombre}". ${productos.length} producto(s) pasaron a ${CATEGORIA_POR_DEFECTO}.`, 'success');
            await loadProducts();
        } catch (error) {
            await customAlert('No se pudo eliminar la categoría: ' + describeError(error), 'Error', '⚠️');
        } finally {
            eliminandoCategoria = false;
        }
    }

    invCategoryFilters?.addEventListener('click', event => {
        const emoji = event.target.closest?.('.cat-emoji-btn');
        if (emoji) return cambiarEmojiCategoria(emoji.getAttribute('data-emoji-cat'));
        const borrar = event.target.closest?.('.cat-delete-btn');
        if (borrar) return eliminarCategoria(borrar.getAttribute('data-borrar-cat'));
        const boton = event.target.closest?.('.inv-filter-btn');
        if (!boton) return;
        invCategoria = boton.getAttribute('data-cat') || 'Todos';
        renderFiltrosInventario();
        filterInventoryProducts();
        return undefined;
    });

    // Selector del formulario: las categorías + "Nueva categoría…". "Combos" solo sale al editar
    // algo que ya está en Combos: un combo se hace con "Crear combo", para que descuente lo que lleva.
    const OPCION_NUEVA = '__nueva__';
    function renderSelectCategorias(valor) {
        if (!categoriaInput) return;
        const categorias = listaCategorias(state.globalProducts, [...categoriasCreadas, valor], state.iconosCategoria);
        const opcion = (v, texto) => `<option value="${escapeHtml(v)}">${escapeHtml(texto)}</option>`;
        const conCombos = mismaCategoria(valor, CATEGORIA_COMBOS);
        categoriaInput.innerHTML = [
            ...categorias.map(c => opcion(c.nombre, `${c.icono} ${c.nombre}`)),
            ...(conCombos ? [opcion(CATEGORIA_COMBOS, `🍔 ${CATEGORIA_COMBOS}`)] : []),
            opcion(OPCION_NUEVA, '➕ Nueva categoría…')
        ].join('');
        const elegida = [...categorias.map(c => c.nombre), ...(conCombos ? [CATEGORIA_COMBOS] : [])].find(nombre => mismaCategoria(nombre, valor));
        categoriaInput.value = elegida || 'Bebidas';
        categoriaPrevia = categoriaInput.value;
    }

    // --- VENTANA DE CATEGORÍA: nombre y emoji (crear) o solo el emoji (✏️ en los filtros) ---
    const categoriaModal = document.getElementById('categoriaModal');
    const categoriaModalTitle = document.getElementById('categoriaModalTitle');
    const categoriaNombreGroup = document.getElementById('categoriaNombreGroup');
    const categoriaNombreInput = document.getElementById('categoriaNombreInput');
    const categoriaEmojiTabs = document.getElementById('categoriaEmojiTabs');
    const categoriaEmojiGrid = document.getElementById('categoriaEmojiGrid');
    const categoriaPreview = document.getElementById('categoriaPreview');
    const categoriaStatusMsg = document.getElementById('categoriaStatusMsg');
    const categoriaCancelBtn = document.getElementById('categoriaCancelBtn');
    const categoriaSaveBtn = document.getElementById('categoriaSaveBtn');
    // Mientras está abierta: { editar: nombre o null, icono, elegido: si tocaron un emoji, resolver }
    let ventanaCategoria = null;

    // Devuelve { nombre, icono } o null si se canceló. Al crear, icono es null si no eligieron
    // ninguno (así, escribir una que ya existe no le quita su emoji).
    function abrirVentanaCategoria(editar = null) {
        return new Promise(resolve => {
            ventanaCategoria?.resolver(null);
            const icono = editar ? iconoDeCategoria(editar, state.iconosCategoria) : ICONO_CATEGORIA_NUEVA;
            ventanaCategoria = { editar, icono, elegido: false, resolver: resolve };
            if (categoriaModalTitle) categoriaModalTitle.textContent = editar ? `Emoji de "${editar}"` : 'Nueva categoría';
            categoriaNombreGroup?.classList.toggle('hidden', Boolean(editar));
            if (categoriaNombreInput) categoriaNombreInput.value = '';
            if (categoriaSaveBtn) categoriaSaveBtn.textContent = editar ? 'Guardar' : 'Crear categoría';
            if (categoriaStatusMsg) categoriaStatusMsg.textContent = '';
            // Arriba, un botón por grupo para saltar a él; abajo, todos los emojis con el título de su grupo.
            if (categoriaEmojiTabs) {
                categoriaEmojiTabs.innerHTML = GRUPOS_ICONOS.map((grupo, i) =>
                    `<button type="button" class="emoji-tab" data-grupo="${i}">${escapeHtml(grupo.iconos[0])} ${escapeHtml(grupo.nombre)}</button>`).join('');
            }
            if (categoriaEmojiGrid) {
                categoriaEmojiGrid.innerHTML = GRUPOS_ICONOS.map((grupo, i) =>
                    `<span class="emoji-grupo" data-grupo-titulo="${i}">${escapeHtml(grupo.nombre)}</span>`
                    + grupo.iconos.map(e => `<button type="button" class="emoji-btn" data-emoji="${escapeHtml(e)}" aria-pressed="false" aria-label="Emoji ${escapeHtml(e)}">${escapeHtml(e)}</button>`).join('')
                ).join('');
                categoriaEmojiGrid.scrollTop = 0;
            }
            marcarEmojiElegido();
            categoriaModal?.classList.remove('hidden');
            setTimeout(() => (editar ? categoriaSaveBtn : categoriaNombreInput)?.focus?.(), 50);
        });
    }

    function cerrarVentanaCategoria(resultado) {
        const abierta = ventanaCategoria;
        ventanaCategoria = null;
        categoriaModal?.classList.add('hidden');
        abierta?.resolver(resultado);
    }

    // Marca el emoji elegido y muestra cómo quedará (si escriben una que ya existe, con el suyo).
    function marcarEmojiElegido() {
        if (!ventanaCategoria) return;
        const { editar, elegido } = ventanaCategoria;
        const escrito = editar || normalizarCategoria(categoriaNombreInput?.value);
        const existente = escrito && listaCategorias(state.globalProducts, categoriasCreadas, state.iconosCategoria)
            .find(c => mismaCategoria(c.nombre, escrito));
        // Las de siempre (Bebidas, Snacks…) no cambian de emoji.
        const fija = existente && !existente.propia;
        const icono = fija || (existente && !elegido && !editar) ? existente.icono : ventanaCategoria.icono;
        for (const boton of categoriaEmojiGrid?.querySelectorAll?.('.emoji-btn') || []) {
            const marcado = boton.getAttribute('data-emoji') === icono;
            boton.classList.toggle('is-selected', marcado);
            boton.setAttribute('aria-pressed', String(marcado));
        }
        if (categoriaPreview) categoriaPreview.textContent = `${icono} ${existente ? existente.nombre : escrito || 'Nueva categoría'}`;
    }

    function confirmarVentanaCategoria() {
        if (!ventanaCategoria) return;
        const { editar, icono, elegido } = ventanaCategoria;
        if (editar) {
            cerrarVentanaCategoria({ nombre: editar, icono });
            return;
        }
        const nombre = normalizarCategoria(categoriaNombreInput?.value);
        if (!nombre) {
            if (categoriaStatusMsg) categoriaStatusMsg.textContent = `Escribe un nombre de 2 a ${MAX_LARGO_CATEGORIA} letras (no puede ser "Todos" ni "Combos").`;
            categoriaNombreInput?.focus?.();
            return;
        }
        cerrarVentanaCategoria({ nombre, icono: elegido ? icono : null });
    }

    categoriaEmojiGrid?.addEventListener('click', event => {
        const boton = event.target.closest?.('.emoji-btn');
        const icono = boton?.getAttribute('data-emoji');
        if (!ventanaCategoria || !ICONOS_CATEGORIA.includes(icono)) return;
        ventanaCategoria.icono = icono;
        ventanaCategoria.elegido = true;
        marcarEmojiElegido();
    });
    categoriaEmojiTabs?.addEventListener('click', event => {
        const tab = event.target.closest?.('.emoji-tab');
        if (!tab || !categoriaEmojiGrid) return;
        const titulo = categoriaEmojiGrid.querySelector?.(`[data-grupo-titulo="${Number(tab.getAttribute('data-grupo'))}"]`);
        if (titulo) categoriaEmojiGrid.scrollTo?.({ top: titulo.offsetTop, behavior: 'smooth' });
    });
    categoriaNombreInput?.addEventListener('input', marcarEmojiElegido);
    categoriaNombreInput?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault?.();
        confirmarVentanaCategoria();
    });
    categoriaSaveBtn?.addEventListener('click', confirmarVentanaCategoria);
    categoriaCancelBtn?.addEventListener('click', () => cerrarVentanaCategoria(null));
    categoriaModal?.addEventListener('keydown', event => {
        if (event.key === 'Escape') cerrarVentanaCategoria(null);
    });

    // Guarda el emoji de una categoría creada: lo ven todas las cajas. true si quedó guardado.
    async function guardarIconoCategoria(nombre, icono) {
        if (!puedeEditar() || esCategoriaBase(nombre) || !iconoValido(icono)) return false;
        if (iconoDeCategoria(nombre, state.iconosCategoria) === icono) return true;
        const clave = claveCategoria(nombre);
        try {
            const { error } = await supabase.from('categorias_iconos').upsert({ clave, icono }, { onConflict: 'clave' });
            if (error) throw error;
        } catch (error) {
            const motivo = tablaFaltante(error)
                ? 'falta una actualización de la base de datos (11_iconos_categorias.sql).'
                : describeError(error);
            showToast(`No se guardó el emoji: ${motivo}`, 'warning', 7000);
            return false;
        }
        const iconos = new Map(state.iconosCategoria || []);
        iconos.set(clave, icono);
        state.iconosCategoria = iconos;
        return true;
    }

    async function crearCategoria() {
        const elegida = await abrirVentanaCategoria();
        if (!elegida) {
            renderSelectCategorias(categoriaPrevia);
            return;
        }
        // Si ya existe (aunque esté escrita distinto), se usa esa.
        const existente = listaCategorias(state.globalProducts, categoriasCreadas, state.iconosCategoria)
            .find(c => mismaCategoria(c.nombre, elegida.nombre));
        const nombre = existente ? existente.nombre : elegida.nombre;
        if (!existente) categoriasCreadas = [...categoriasCreadas, nombre];
        if (elegida.icono && await guardarIconoCategoria(nombre, elegida.icono) && existente) renderFiltrosInventario();
        renderSelectCategorias(nombre);
    }

    // ✏️ en los filtros (admin): cambiar el emoji de una categoría creada.
    let cambiandoEmoji = false;
    async function cambiarEmojiCategoria(nombre) {
        if (!puedeEditar() || !nombre || esCategoriaBase(nombre) || cambiandoEmoji) return;
        cambiandoEmoji = true;
        try {
            const elegida = await abrirVentanaCategoria(nombre);
            if (!elegida || iconoDeCategoria(nombre, state.iconosCategoria) === elegida.icono) return;
            if (await guardarIconoCategoria(nombre, elegida.icono)) {
                showToast(`Listo: ${elegida.icono} ${nombre}`, 'success');
                await loadProducts();   // filtros de Inventario y de la caja con el emoji nuevo
            }
        } finally {
            cambiandoEmoji = false;
        }
    }

    categoriaInput?.addEventListener('change', () => {
        if (categoriaInput.value === OPCION_NUEVA) return crearCategoria();
        categoriaPrevia = categoriaInput.value;
        return undefined;
    });

    prevPageBtn?.addEventListener('click', () => {
        if (state.invCurrentPage > 1) {
            state.invCurrentPage--;
            renderInventoryTable();
        }
    });

    nextPageBtn?.addEventListener('click', () => {
        const totalPages = Math.ceil(state.invFilteredProducts.length / state.invItemsPerPage);
        if (state.invCurrentPage < totalPages) {
            state.invCurrentPage++;
            renderInventoryTable();
        }
    });

    // --- ALERTAS DE VENCIMIENTO ---
    const alertsList = document.getElementById('alertsList');

    function checkAlerts() {
        const alertsBadge = document.getElementById('alertsBadge');
        if (!alertsBadge || !alertsList) return;
        alertsList.innerHTML = '';
        const editable = puedeDepurar();
        let alertCount = 0;

        state.globalProducts.forEach(prod => {
            if (!Array.isArray(prod.lotes)) return;
            prod.lotes.forEach((lote, index) => {
                const estado = estadoVencimiento(lote?.vencimiento);
                if (estado !== 'vencido' && estado !== 'por-vencer') return;
                alertCount++;
                const color = COLOR_VENCIMIENTO[estado];
                const row = document.createElement('tr');
                row.innerHTML = `
                    <td>${escapeHtml(prod.nombre)}</td>
                    <td>${escapeHtml(lote.qty)} unidades</td>
                    <td style="color: ${color}; font-weight: bold;">${escapeHtml(lote.vencimiento)}</td>
                    <td style="color: ${color};">${estado === 'vencido' ? 'Vencido' : 'Próximo a vencer'}</td>
                    <td>${editable ? `<button type="button" class="secondary-btn depurar-btn" data-prodid="${escapeHtml(prod.id)}" data-loteidx="${index}">Depurado</button>` : '<span class="muted">—</span>'}</td>
                `;
                alertsList.appendChild(row);
            });
        });

        if (alertCount > 0) {
            alertsBadge.textContent = alertCount;
            alertsBadge.style.display = 'block';
        } else {
            alertsBadge.style.display = 'none';
            alertsList.innerHTML = '<tr><td colspan="5" class="table-message">Todo en orden. No hay productos por vencer.</td></tr>';
        }
    }

    alertsList?.addEventListener('click', async event => {
        const button = event.target.closest?.('.depurar-btn');
        if (!button) return;
        await depurarLote(button.getAttribute('data-prodid'), parseInt(button.getAttribute('data-loteidx'), 10));
    });

    // Un lote VENCIDO que se retira es una merma: se pregunta cuántas unidades se botaron y
    // se descuentan del stock (motivo "Vencido"). Uno por vencer solo se quita. depurar_lote (10_*.sql)
    // hace las dos cosas juntas; la vendedora no puede descontar más de lo que tenía el lote.
    const FALTA_10 = 'Falta una actualización de la base de datos (10). Avísale al administrador.';
    async function depurarLote(prodId, loteIndex) {
        const prod = productById(prodId);
        if (!puedeDepurar() || !prod || !Array.isArray(prod.lotes) || !prod.lotes[loteIndex]) return;
        const lote = prod.lotes[loteIndex];
        let unidades = 0;
        if (estadoVencimiento(lote.vencimiento) === 'vencido' && !isCombo(prod)) {
            const stock = prod.stock == null || !Number.isFinite(Number(prod.stock)) ? null : Number(prod.stock);
            const qty = Number(lote.qty);
            const tope = !puedeEditar() && Number.isFinite(qty) ? qty : Infinity;
            const sugerido = Math.min(Number.isFinite(qty) ? qty : 0, stock ?? Infinity);
            const texto = await customPrompt(
                `¿Cuántas unidades vencidas de "${prod.nombre}" retiraste? Se descuentan del stock como merma (Vencido)${puedeEditar() ? ' y quedan en "Compras y mermas"' : ''}.\n\nEl lote era de ${lote.qty}${stock === null ? '' : ` y en stock hay ${stock}`}. Escribe 0 si ya se habían vendido.`,
                'Retirar lote vencido', '🗑️', Number.isFinite(sugerido) ? `Ej. ${sugerido}` : 'Ej. 3');
            if (texto === null) return;
            unidades = String(texto).trim() === '' ? NaN : Number(texto);
            if (!Number.isSafeInteger(unidades) || unidades < 0 || unidades > 9999) {
                await customAlert('Escribe cuántas unidades retiraste: un número entero (0 si ya se habían vendido).', 'Cantidad inválida', '⚠️');
                return;
            }
            if (unidades > tope) {
                await customAlert(`El lote era de ${lote.qty} unidades: no puedes retirar más. Si hay más vencidos, avisa al administrador.`, 'Cantidad inválida', '⚠️');
                return;
            }
            if (stock !== null && unidades > stock) {
                await customAlert(`En stock solo hay ${stock} de "${prod.nombre}". Revisa la cantidad.`, 'Cantidad inválida', '⚠️');
                return;
            }
        } else if (!await customConfirm('¿Confirmas que ya retiraste este lote de los estantes? Se quitará del sistema y de las alertas.', 'Confirmar depuración', '⚠️')) {
            return;
        }
        try {
            const { error } = await supabase.rpc('depurar_lote', {
                p_local: state.currentLocal,
                p_producto: prod.id,
                p_lote: lote,
                p_unidades: unidades
            });
            if (error) throw funcionFaltante(error) ? new Error(FALTA_10) : error;
        } catch (error) {
            await customAlert('Error al depurar lote: ' + describeError(error), 'Error', '⚠️');
            return;
        }
        await loadProducts();
        await customAlert(unidades > 0
            ? `Lote depurado. Se descontaron ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'} del stock como merma (Vencido).`
            : 'Lote depurado con éxito.', 'Depurado', '✅');
    }

    return {
        loadProducts,
        renderInventoryTable,
        checkAlerts,
        abrirModalEdicion,
        descargarInventario,
        clear
    };
}
