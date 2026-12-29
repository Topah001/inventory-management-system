/*
 * Stockroom core logic. No DOM access, so it runs in the browser and in node tests.
 * Money is stored as whole cents (integers). Shillings are typed as text and converted once.
 */
(function (root) {
  'use strict';

  const APP = 'stockroom';
  const SCHEMA = 2;
  const KEY = 'stockroom-v2';
  const LEGACY_KEY = 'stockroom-inventory-v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const TYPES = ['sale', 'restock', 'return', 'damage', 'count'];
  const PAYMENTS = ['', 'cash', 'mpesa'];
  const MAX_UNITS = 1000000;
  const MAX_VARIANTS = 40;
  const PHOTO_PREFIX = 'data:image/jpeg;base64,';
  const PHOTO_MAX = 250000;

  const fail = (message) => { throw new Error(message); };
  const pad = (n) => String(n).padStart(2, '0');
  let counter = 0;

  function newId(prefix) {
    counter += 1;
    return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  // ---------- text, money and numbers ----------

  function cleanText(value) {
    return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function textField(value, label, max, required) {
    const text = cleanText(value);
    if (!text && required) fail(`${label} is required.`);
    if (text.length > max) fail(`${label} must be ${max} characters or fewer.`);
    return text;
  }

  // "250", "1,200", "250.5" and "KES 250.50" are accepted. Returns whole cents, or null when optional and blank.
  function parseKes(input, label, options) {
    const optional = !!(options && options.optional);
    const text = String(input == null ? '' : input).trim().replace(/^kes/i, '').replace(/[,\s]/g, '');
    if (text === '') {
      if (optional) return null;
      fail(`${label} is required.`);
    }
    const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
    if (!match) fail(`${label} must be an amount in shillings, such as 250 or 250.50.`);
    return Number(match[1]) * 100 + (match[2] ? Number(match[2].padEnd(2, '0')) : 0);
  }

  function centsText(cents) {
    if (cents == null) return '';
    return `${Math.floor(cents / 100)}.${pad(cents % 100)}`;
  }

  function formatKes(cents) {
    if (cents == null) return 'Not recorded';
    const n = Math.round(cents);
    const abs = Math.abs(n);
    const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${n < 0 ? '-' : ''}KES ${whole}${abs % 100 ? `.${pad(abs % 100)}` : ''}`;
  }

  function parseWhole(input, label, min) {
    const floor = min === undefined ? 0 : min;
    const text = String(input == null ? '' : input).trim();
    if (!/^\d+$/.test(text)) fail(`${label} must be a whole number.`);
    const value = Number(text);
    if (value < floor || value > MAX_UNITS) fail(`${label} must be ${floor} or more, and no more than ${MAX_UNITS}.`);
    return value;
  }

  function isInt(value, min) { return Number.isInteger(value) && value >= (min || 0); }

  function validIso(value) {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
  }

  function photoOk(value) {
    return typeof value === 'string' && value.length <= PHOTO_MAX && value.startsWith(PHOTO_PREFIX)
      && /^[A-Za-z0-9+/=]+$/.test(value.slice(PHOTO_PREFIX.length));
  }

  function dayKey(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function offsetIso(iso, days) {
    return new Date(Date.parse(iso) - days * DAY_MS).toISOString();
  }

  // ---------- products ----------

  function parseLabels(value) {
    const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
    const labels = [];
    const seen = new Set();
    for (const raw of list) {
      const label = cleanText(raw);
      if (!label) continue;
      if (label.length > 20) fail(`Size or variant "${label.slice(0, 20)}" is too long. Keep it to 20 characters.`);
      if (seen.has(label.toLowerCase())) fail(`${label} is listed twice.`);
      seen.add(label.toLowerCase());
      labels.push(label);
    }
    if (labels.length > MAX_VARIANTS) fail(`Use ${MAX_VARIANTS} sizes or variants or fewer.`);
    return labels;
  }

  function productFields(input) {
    const name = textField(input.name, 'Product name', 70, true);
    const sku = textField(input.sku, 'SKU', 24, true);
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/.test(sku)) fail('SKU can use letters, numbers, spaces, dots, dashes, underscores and slashes.');
    const reorder = input.reorderLevel === undefined || input.reorderLevel === '' ? '0' : input.reorderLevel;
    return {
      name,
      sku,
      category: textField(input.category, 'Category', 40, false),
      priceCents: parseKes(input.price, 'Selling price'),
      costCents: parseKes(input.cost, 'Cost price', { optional: true }),
      reorderLevel: parseWhole(reorder, 'Reorder level'),
      supplier: textField(input.supplier, 'Supplier', 60, false),
      supplierNote: textField(input.supplierNote, 'Supplier note', 200, false),
      labels: parseLabels(input.variants)
    };
  }

  function stockOf(product) {
    return product.variants.reduce((sum, v) => sum + v.stock, 0);
  }

  function findProduct(data, id) {
    const product = data.products.find((p) => p.id === id);
    if (!product) fail('Choose an existing product.');
    return product;
  }

  function findVariant(product, variantId) {
    if (variantId) {
      const variant = product.variants.find((v) => v.id === variantId);
      if (variant) return variant;
      fail('Choose an existing size or variant.');
    }
    if (product.variants.length === 1) return product.variants[0];
    fail(`Choose a size or variant for ${product.name}.`);
  }

  function ensureUniqueSku(data, sku, exceptId) {
    const key = sku.toLowerCase();
    if (data.products.some((p) => p.id !== exceptId && p.sku.toLowerCase() === key)) {
      fail(`SKU ${sku} is already used by another product.`);
    }
  }

  function suggestSku(name, products) {
    const words = cleanText(name).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(' ').filter(Boolean);
    const base = (words[0] || 'ITEM').slice(0, 4);
    const used = new Set((products || []).map((p) => p.sku.toLowerCase()));
    for (let n = 1; n < 1000; n += 1) {
      const sku = `${base}-${pad(n)}`;
      if (!used.has(sku.toLowerCase())) return sku;
    }
    return `${base}-${Date.now().toString(36).toUpperCase()}`;
  }

  function withCreated(data, nowIso) {
    return { ...data.meta, createdAt: data.meta.createdAt || nowIso };
  }

  // Adds a product. Returns { data, product }. Starting stock creates a restock movement.
  function addProduct(data, input, nowIso) {
    const f = productFields(input);
    ensureUniqueSku(data, f.sku, null);
    const startStock = f.labels.length ? 0 : parseWhole(input.stock === undefined || input.stock === '' ? '0' : input.stock, 'Starting stock');
    const variants = f.labels.length
      ? f.labels.map((label) => ({ id: newId('v'), label, stock: 0 }))
      : [{ id: newId('v'), label: '', stock: 0 }];
    const product = {
      id: newId('p'),
      name: f.name,
      sku: f.sku,
      category: f.category,
      priceCents: f.priceCents,
      costCents: f.costCents,
      reorderLevel: f.reorderLevel,
      supplier: f.supplier,
      supplierNote: f.supplierNote,
      photo: photoOk(input.photo) ? input.photo : '',
      archived: false,
      sample: input.sample === true,
      createdAt: nowIso,
      variants
    };
    let next = { ...data, products: [...data.products, product], meta: withCreated(data, nowIso) };
    if (startStock > 0) {
      next = recordMovement(next, { productId: product.id, variantId: variants[0].id, type: 'restock', quantity: startStock, note: 'Opening stock' }, nowIso).data;
    }
    return { data: next, product: next.products.find((p) => p.id === product.id) };
  }

  // Edits a product. Keeps stock per size. Sizes with stock cannot be removed.
  function updateProduct(data, id, input) {
    const old = findProduct(data, id);
    const f = productFields(input);
    ensureUniqueSku(data, f.sku, id);
    const kept = [];
    if (f.labels.length) {
      for (const label of f.labels) {
        const existing = old.variants.find((v) => v.label.toLowerCase() === label.toLowerCase());
        kept.push(existing ? { ...existing, label } : { id: newId('v'), label, stock: 0 });
      }
    } else {
      kept.push(old.variants.find((v) => v.label === '') || { id: newId('v'), label: '', stock: 0 });
    }
    for (const v of old.variants) {
      if (!kept.some((k) => k.id === v.id) && v.stock > 0) {
        fail(`${v.label || 'Stock without a size'} still has ${v.stock} in stock, so it cannot be removed. Count it down to zero first.`);
      }
    }
    const updated = {
      ...old,
      name: f.name,
      sku: f.sku,
      category: f.category,
      priceCents: f.priceCents,
      costCents: f.costCents,
      reorderLevel: f.reorderLevel,
      supplier: f.supplier,
      supplierNote: f.supplierNote,
      photo: input.photo === undefined ? old.photo : (photoOk(input.photo) ? input.photo : ''),
      variants: kept
    };
    return { ...data, products: data.products.map((p) => (p.id === id ? updated : p)) };
  }

  function setArchived(data, id, archived) {
    findProduct(data, id);
    return { ...data, products: data.products.map((p) => (p.id === id ? { ...p, archived: !!archived } : p)) };
  }

  // Deletes a product and its movement history. Callers must confirm with the user first.
  function deleteProduct(data, id) {
    findProduct(data, id);
    return {
      ...data,
      products: data.products.filter((p) => p.id !== id),
      movements: data.movements.filter((m) => m.productId !== id)
    };
  }

  function filterProducts(products, opts) {
    const options = opts || {};
    const query = cleanText(options.query).toLowerCase();
    const status = options.status || 'active';
    const category = options.category || '';
    const list = products.filter((p) => {
      if (status === 'archived') { if (!p.archived) return false; } else if (p.archived) return false;
      const stock = stockOf(p);
      if (status === 'low' && !(stock > 0 && stock <= p.reorderLevel)) return false;
      if (status === 'out' && stock !== 0) return false;
      if (category && p.category !== category) return false;
      if (query) {
        const hay = [p.name, p.sku, p.category, p.supplier, ...p.variants.map((v) => v.label)].join(' ').toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    if (options.sort === 'stock') {
      return list.sort((a, b) => stockOf(a) - stockOf(b) || a.name.localeCompare(b.name));
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  function categoriesOf(products) {
    return [...new Set(products.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  // ---------- movements ----------

  // Types: sale and damage take stock out; restock and return put it back; count sets the stock to a counted number.
  // Returns { data, movement }. Stock never goes below zero.
  function recordMovement(data, input, nowIso) {
    const type = String(input.type || '');
    if (!TYPES.includes(type)) fail('Choose sale, restock, return, damage or count.');
    const product = findProduct(data, input.productId);
    if (product.archived) fail(`${product.name} is archived. Restore it before recording stock.`);
    const variant = findVariant(product, input.variantId);
    const where = variant.label ? `${product.name} (${variant.label})` : product.name;
    const current = variant.stock;
    const note = textField(input.note, 'Note', 200, false);
    let quantity;
    let delta;
    if (type === 'count') {
      const counted = parseWhole(input.counted, 'Counted stock');
      delta = counted - current;
      if (delta === 0) fail('The count matches the stock already recorded. Nothing was changed.');
      quantity = Math.abs(delta);
    } else {
      quantity = parseWhole(input.quantity, 'Quantity', 1);
      delta = type === 'sale' || type === 'damage' ? -quantity : quantity;
      if (delta < 0 && quantity > current) {
        fail(`Only ${current} in stock for ${where}. Stock cannot go below zero.`);
      }
    }
    const movement = {
      id: newId('m'),
      at: nowIso,
      type,
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      variantId: variant.id,
      variantLabel: variant.label,
      quantity,
      delta,
      note,
      paymentType: '',
      unitPriceCents: null,
      unitCostCents: product.costCents,
      legacy: false,
      sample: product.sample === true
    };
    let nextProduct = product;
    if (type === 'sale') {
      const priceText = input.unitPrice === undefined || input.unitPrice === '' ? null : input.unitPrice;
      movement.unitPriceCents = priceText === null ? product.priceCents : parseKes(priceText, 'Price sold at');
      const payment = String(input.payment || '');
      if (!PAYMENTS.includes(payment)) fail('Payment must be cash, M-Pesa or not recorded.');
      movement.paymentType = payment;
    }
    if (type === 'restock' && input.unitCost !== undefined && input.unitCost !== '') {
      const cost = parseKes(input.unitCost, 'Unit cost');
      movement.unitCostCents = cost;
      movement.prevCostCents = product.costCents;
      nextProduct = { ...product, costCents: cost };
    }
    const newStock = current + delta;
    const products = data.products.map((p) => (p.id === product.id
      ? { ...nextProduct, variants: nextProduct.variants.map((v) => (v.id === variant.id ? { ...v, stock: newStock } : v)) }
      : p));
    return {
      data: { ...data, products, movements: [movement, ...data.movements], meta: withCreated(data, nowIso) },
      movement
    };
  }

  // Reverses the most recent movement only. Repeat to undo further back, as long as stock allows it.
  function undoLastMovement(data) {
    const last = data.movements[0];
    if (!last) fail('There is nothing to undo.');
    const rest = data.movements.slice(1);
    const product = data.products.find((p) => p.id === last.productId);
    const variant = product && product.variants.find((v) => v.id === last.variantId);
    if (!product || !variant) return { ...data, movements: rest };
    const stock = variant.stock - last.delta;
    if (stock < 0) fail('This cannot be undone because that stock has already been used. Use a stock count to fix it.');
    const costPatch = last.prevCostCents !== undefined ? { costCents: last.prevCostCents } : {};
    const products = data.products.map((p) => (p.id !== product.id ? p : {
      ...p,
      ...costPatch,
      variants: p.variants.map((v) => (v.id === variant.id ? { ...v, stock } : v))
    }));
    return { ...data, products, movements: rest };
  }

  function filterMovements(movements, opts) {
    const o = opts || {};
    return movements.filter((m) => (!o.productId || m.productId === o.productId)
      && (!o.type || m.type === o.type)
      && (!o.from || dayKey(m.at) >= o.from)
      && (!o.to || dayKey(m.at) <= o.to));
  }

  // ---------- reports and attention ----------

  function stockValueAtCost(data) {
    return data.products.filter((p) => !p.archived)
      .reduce((sum, p) => sum + stockOf(p) * (p.costCents || 0), 0);
  }

  function summary(p) {
    return { id: p.id, name: p.name, sku: p.sku, stock: stockOf(p), reorderLevel: p.reorderLevel };
  }

  function attention(data, nowIso) {
    const today = dayKey(nowIso);
    const active = data.products.filter((p) => !p.archived);
    const todays = data.movements.filter((m) => m.type === 'sale' && dayKey(m.at) === today);
    return {
      outOfStock: active.filter((p) => stockOf(p) === 0).map(summary),
      low: active.filter((p) => stockOf(p) > 0 && stockOf(p) <= p.reorderLevel).map(summary),
      todaySalesCount: todays.length,
      todaySalesCents: todays.reduce((sum, m) => sum + m.quantity * (m.unitPriceCents || 0), 0),
      stockValueCostCents: stockValueAtCost(data)
    };
  }

  // Sales inside [from, to] (YYYY-MM-DD, local days). Gross profit only counts sales with a recorded cost.
  function report(data, from, to) {
    const movements = data.movements.filter((m) => {
      const key = dayKey(m.at);
      return key && key >= from && key <= to;
    });
    let unitsSold = 0;
    let salesCents = 0;
    let costCents = 0;
    let profitCents = 0;
    let salesCount = 0;
    let salesWithoutCost = 0;
    let returnedUnits = 0;
    let damagedUnits = 0;
    const perProduct = new Map();
    for (const m of movements) {
      if (m.type === 'return') returnedUnits += m.quantity;
      if (m.type === 'damage') damagedUnits += m.quantity;
      if (m.type !== 'sale') continue;
      const sales = m.quantity * (m.unitPriceCents || 0);
      salesCount += 1;
      unitsSold += m.quantity;
      salesCents += sales;
      if (m.unitCostCents == null) {
        salesWithoutCost += 1;
      } else {
        costCents += m.quantity * m.unitCostCents;
        profitCents += sales - m.quantity * m.unitCostCents;
      }
      const row = perProduct.get(m.productId) || { productId: m.productId, name: m.productName || 'Removed product', units: 0, salesCents: 0 };
      row.units += m.quantity;
      row.salesCents += sales;
      perProduct.set(m.productId, row);
    }
    const bestSellers = [...perProduct.values()]
      .sort((a, b) => b.units - a.units || b.salesCents - a.salesCents || a.name.localeCompare(b.name))
      .slice(0, 5);
    const soldIds = new Set(movements.filter((m) => m.type === 'sale').map((m) => m.productId));
    const slowStock = data.products
      .filter((p) => !p.archived && stockOf(p) > 0 && !soldIds.has(p.id))
      .map((p) => ({ productId: p.id, name: p.name, stock: stockOf(p) }))
      .sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name));
    return {
      from,
      to,
      unitsSold,
      salesCents,
      costCents,
      profitCents,
      salesCount,
      salesWithoutCost,
      returnedUnits,
      damagedUnits,
      bestSellers,
      slowStock,
      stockValueCostCents: stockValueAtCost(data)
    };
  }

  // Groups low and out-of-stock products by supplier. Suggested order brings stock back to twice the reorder level.
  function reorderGroups(data) {
    const groups = new Map();
    for (const p of data.products) {
      if (p.archived) continue;
      const stock = stockOf(p);
      if (stock > p.reorderLevel) continue;
      const supplier = cleanText(p.supplier);
      const key = supplier.toLowerCase();
      const group = groups.get(key) || { supplier: supplier || 'No supplier', items: [] };
      group.items.push({ productId: p.id, name: p.name, sku: p.sku, stock, reorderLevel: p.reorderLevel, suggestedQty: Math.max(2 * p.reorderLevel - stock, 1) });
      groups.set(key, group);
    }
    const list = [...groups.entries()].sort((a, b) => {
      if (!a[1].supplier || a[1].supplier === 'No supplier') return 1;
      if (!b[1].supplier || b[1].supplier === 'No supplier') return -1;
      return a[1].supplier.localeCompare(b[1].supplier);
    }).map(([, group]) => ({ ...group, items: group.items.sort((a, b) => a.name.localeCompare(b.name)) }));
    return list;
  }

  function reorderText(groups) {
    const lines = ['Stock to reorder'];
    for (const group of groups) {
      lines.push('', group.supplier);
      for (const item of group.items) {
        lines.push(`- ${item.name} (${item.sku}): order ${item.suggestedQty}, in stock ${item.stock}`);
      }
    }
    return lines.join('\n') + '\n';
  }

  // Applies counts for many products at once. counts: [{productId, variantId, counted}]. Unchanged counts are skipped.
  function applyCounts(data, counts, nowIso, note) {
    let next = data;
    let changed = 0;
    for (const c of counts) {
      const product = next.products.find((p) => p.id === c.productId);
      if (!product) continue;
      const variant = findVariant(product, c.variantId);
      if (variant.stock === c.counted) continue;
      next = recordMovement(next, { productId: c.productId, variantId: c.variantId, type: 'count', counted: c.counted, note: note || '' }, nowIso).data;
      changed += 1;
    }
    return { data: next, changed };
  }

  // ---------- storage ----------

  function emptyData() {
    return { app: APP, schema: SCHEMA, products: [], movements: [], meta: { createdAt: null, lastBackupAt: null } };
  }

  function normalizeProduct(p) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.sku !== 'string') return null;
    if (!isInt(p.priceCents)) return null;
    const variants = Array.isArray(p.variants)
      ? p.variants.filter((v) => v && typeof v.id === 'string' && typeof v.label === 'string' && isInt(v.stock))
      : [];
    if (!variants.length) return null;
    return {
      id: p.id,
      name: cleanText(p.name) || 'Unnamed product',
      sku: cleanText(p.sku) || p.id,
      category: cleanText(p.category),
      priceCents: p.priceCents,
      costCents: isInt(p.costCents) ? p.costCents : null,
      reorderLevel: isInt(p.reorderLevel) ? p.reorderLevel : 0,
      supplier: cleanText(p.supplier),
      supplierNote: cleanText(p.supplierNote),
      photo: photoOk(p.photo) ? p.photo : '',
      archived: p.archived === true,
      sample: p.sample === true,
      createdAt: validIso(p.createdAt),
      variants: variants.map((v) => ({ id: v.id, label: cleanText(v.label), stock: v.stock }))
    };
  }

  function normalizeMovement(m) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !TYPES.includes(m.type)) return null;
    if (typeof m.productId !== 'string' || !isInt(m.quantity) || !Number.isInteger(m.delta)) return null;
    let prevCostCents;
    if (m.prevCostCents !== undefined) prevCostCents = isInt(m.prevCostCents) ? m.prevCostCents : null;
    return {
      id: m.id,
      at: validIso(m.at) || new Date(0).toISOString(),
      type: m.type,
      productId: m.productId,
      productName: cleanText(m.productName),
      sku: cleanText(m.sku),
      variantId: typeof m.variantId === 'string' ? m.variantId : '',
      variantLabel: cleanText(m.variantLabel),
      quantity: m.quantity,
      delta: m.delta,
      note: cleanText(m.note),
      paymentType: PAYMENTS.includes(m.paymentType) ? m.paymentType : '',
      unitPriceCents: isInt(m.unitPriceCents) ? m.unitPriceCents : null,
      unitCostCents: isInt(m.unitCostCents) ? m.unitCostCents : null,
      prevCostCents,
      legacy: m.legacy === true,
      sample: m.sample === true
    };
  }

  // Validates saved data. Bad items are dropped and counted in `dropped`. Throws if the shape is wrong.
  function normalizeData(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.products) || !Array.isArray(raw.movements)) {
      fail('This is not Stockroom data.');
    }
    let dropped = 0;
    const products = [];
    const ids = new Set();
    for (const item of raw.products) {
      const p = normalizeProduct(item);
      if (p && !ids.has(p.id)) { products.push(p); ids.add(p.id); } else dropped += 1;
    }
    const movements = [];
    for (const item of raw.movements) {
      const m = normalizeMovement(item);
      if (m) movements.push(m); else dropped += 1;
    }
    const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
    return {
      dropped,
      data: {
        app: APP,
        schema: SCHEMA,
        products,
        movements,
        meta: { createdAt: validIso(meta.createdAt), lastBackupAt: validIso(meta.lastBackupAt) }
      }
    };
  }

  // Converts the version 1 format ({ products: [{id,name,sku,quantity,reorderLevel,price}], transactions: [...] }).
  // Old sales did not record a price or cost, so the current price is used and profit skips those sales.
  function migrateLegacy(raw, nowIso) {
    if (!raw || !Array.isArray(raw.products) || !Array.isArray(raw.transactions)) fail('Old data has an unexpected shape.');
    const now = nowIso || new Date().toISOString();
    const whole = (value) => (Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0);
    const products = [];
    for (const p of raw.products) {
      if (!p || typeof p !== 'object' || p.id == null) continue;
      const id = String(p.id);
      const price = Number(p.price);
      products.push({
        id,
        name: cleanText(p.name) || 'Unnamed product',
        sku: cleanText(p.sku) || id,
        category: '',
        priceCents: Number.isFinite(price) && price >= 0 ? Math.round(price * 100) : 0,
        costCents: null,
        reorderLevel: whole(p.reorderLevel),
        supplier: '',
        supplierNote: '',
        photo: '',
        archived: false,
        sample: false,
        createdAt: now,
        variants: [{ id: `v-legacy-${id}`, label: '', stock: whole(p.quantity) }]
      });
    }
    const byId = new Map(products.map((p) => [p.id, p]));
    const movements = [];
    for (const t of raw.transactions) {
      if (!t || typeof t !== 'object' || t.productId == null) continue;
      const type = t.type === 'delivery' ? 'restock' : (t.type === 'sale' ? 'sale' : null);
      const quantity = Number(t.quantity);
      if (!type || !Number.isInteger(quantity) || quantity < 1) continue;
      const productId = String(t.productId);
      const product = byId.get(productId);
      movements.push({
        id: t.id == null ? newId('m') : String(t.id),
        at: validIso(t.date) || now,
        type,
        productId,
        productName: cleanText(t.productName) || (product ? product.name : 'Removed product'),
        sku: cleanText(t.sku),
        variantId: product ? `v-legacy-${productId}` : '',
        variantLabel: '',
        quantity,
        delta: type === 'sale' ? -quantity : quantity,
        note: '',
        paymentType: '',
        unitPriceCents: type === 'sale' && product ? product.priceCents : null,
        unitCostCents: null,
        legacy: true,
        sample: false
      });
    }
    return {
      app: APP,
      schema: SCHEMA,
      products,
      movements,
      meta: { createdAt: now, lastBackupAt: null, migratedFrom: LEGACY_KEY }
    };
  }

  // Decides what to load. savedText is the version 2 value, legacyText the version 1 value (both raw strings or null).
  // A corrupt saved value is returned as corruptText so the caller can keep a copy before saving over it.
  function loadState(savedText, legacyText, nowIso) {
    if (savedText != null) {
      try {
        const result = normalizeData(JSON.parse(savedText));
        return { data: result.data, source: 'saved', dropped: result.dropped, corruptText: null };
      } catch (error) {
        return { data: emptyData(), source: 'corrupt', dropped: 0, corruptText: savedText };
      }
    }
    if (legacyText != null) {
      try {
        return { data: migrateLegacy(JSON.parse(legacyText), nowIso), source: 'migrated', dropped: 0, corruptText: null };
      } catch (error) {
        return { data: emptyData(), source: 'legacy-corrupt', dropped: 0, corruptText: null };
      }
    }
    return { data: emptyData(), source: 'new', dropped: 0, corruptText: null };
  }

  function serialize(data) { return JSON.stringify(data); }

  function makeBackup(data, nowIso) {
    const copy = { ...data, meta: { ...data.meta, lastBackupAt: nowIso } };
    return JSON.stringify({ app: APP, schema: SCHEMA, exportedAt: nowIso, data: copy }, null, 2);
  }

  function markBackedUp(data, nowIso) {
    return { ...data, meta: { ...data.meta, lastBackupAt: nowIso } };
  }

  // Reads a backup file made by this app, or an old version 1 export. Throws with a plain message if not usable.
  function readBackup(text, nowIso) {
    let parsed;
    try { parsed = JSON.parse(text); } catch (error) { fail('This file is not a valid backup. Choose a file saved from Stockroom.'); }
    if (parsed && parsed.app === APP && parsed.data) return normalizeData(parsed.data);
    if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.transactions)) {
      return { dropped: 0, data: migrateLegacy(parsed, nowIso) };
    }
    fail('This file is not a Stockroom backup.');
  }

  // True when there is data and no backup for 7 days (counted from the last backup, or from when data began).
  function backupReminderDue(data, nowMs) {
    if (!data.products.length && !data.movements.length) return false;
    const since = data.meta.lastBackupAt || data.meta.createdAt;
    if (!since) return true;
    return nowMs - Date.parse(since) >= 7 * DAY_MS;
  }

  // ---------- sample shop ----------

  const SAMPLE_PRODUCTS = [
    { input: { name: 'Sample school shoe', sku: 'S-SCH-01', category: 'Shoes', price: '2800', cost: '1800', reorderLevel: '2', supplier: 'Sample supplier', variants: '38, 39, 40, 41' },
      stock: { '38': 2, '39': 4, '40': 3, '41': 1 }, sales: [{ size: '39', qty: 1, days: 0, payment: 'mpesa' }, { size: '40', qty: 2, days: 2, payment: 'cash' }] },
    { input: { name: 'Sample running shoe', sku: 'S-RUN-01', category: 'Shoes', price: '3500', cost: '2200', reorderLevel: '1', supplier: 'Sample supplier', variants: '40, 41, 42' },
      stock: { '40': 1, '41': 2, '42': 1 }, sales: [{ size: '40', qty: 1, days: 1, payment: 'mpesa' }] },
    { input: { name: 'Sample canvas sneaker', sku: 'S-CAN-01', category: 'Shoes', price: '1500', cost: '900', reorderLevel: '3', stock: '6' },
      stock: {}, sales: [{ size: '', qty: 2, days: 3, payment: 'cash' }] },
    { input: { name: 'Sample shoe polish', sku: 'S-POL-01', category: 'Care', price: '150', cost: '80', reorderLevel: '4', supplier: 'Sample supplier', stock: '2' },
      stock: {}, sales: [{ size: '', qty: 1, days: 5, payment: '' }] },
    { input: { name: 'Sample insole', sku: 'S-INS-01', category: 'Care', price: '250', cost: '120', reorderLevel: '3', stock: '0' },
      stock: {}, sales: [] }
  ];

  function addSampleShop(data, nowIso) {
    if (data.products.some((p) => p.sample)) fail('The sample shop is already added.');
    let next = data;
    const restockAt = offsetIso(nowIso, 12);
    for (const sample of SAMPLE_PRODUCTS) {
      const added = addProduct(next, { ...sample.input, sample: true }, restockAt);
      next = added.data;
      const product = added.product;
      for (const label of Object.keys(sample.stock)) {
        const variant = product.variants.find((v) => v.label === label);
        if (variant) next = recordMovement(next, { productId: product.id, variantId: variant.id, type: 'restock', quantity: sample.stock[label], note: 'Sample stock' }, restockAt).data;
      }
      if (!product.variants[0] || product.variants.length === 0) continue;
      for (const s of sample.sales) {
        const variant = s.size ? product.variants.find((v) => v.label === s.size) : product.variants[0];
        if (!variant) continue;
        next = recordMovement(next, { productId: product.id, variantId: variant.id, type: 'sale', quantity: s.qty, payment: s.payment, note: 'Sample sale' }, offsetIso(nowIso, s.days)).data;
      }
    }
    // Newest first, like real use, and before anything that was already recorded.
    const known = new Set(data.movements);
    const samples = next.movements.filter((m) => !known.has(m)).sort((a, b) => b.at.localeCompare(a.at));
    return { ...next, movements: [...data.movements, ...samples], meta: { ...next.meta, createdAt: data.meta.createdAt || nowIso } };
  }

  // Labels how the newest sale was paid. No money moves.
  function setLastPayment(data, paymentType) {
    const last = data.movements[0];
    if (!last || last.type !== 'sale') fail('The last movement is not a sale.');
    if (paymentType !== 'cash' && paymentType !== 'mpesa') fail('Choose cash or M-Pesa.');
    return { ...data, movements: [{ ...last, paymentType }, ...data.movements.slice(1)] };
  }

  // Removes only products flagged as sample, and their movements. Real products are not changed.
  function removeSampleShop(data) {
    const sampleIds = new Set(data.products.filter((p) => p.sample).map((p) => p.id));
    return {
      ...data,
      products: data.products.filter((p) => !p.sample),
      movements: data.movements.filter((m) => !(m.sample || sampleIds.has(m.productId)))
    };
  }

  // ---------- CSV ----------

  const CSV_HEADER = ['sku', 'name', 'category', 'variant', 'price_kes', 'cost_kes', 'stock', 'reorder_level', 'supplier', 'supplier_note'];

  // Protects against spreadsheet formula injection: cells starting with = + - @ tab or CR get a leading apostrophe.
  function guardCell(value) {
    const s = String(value == null ? '' : value);
    return /^['=+\-@\t\r]/.test(s) ? `'${s}` : s;
  }

  function unguardCell(value) {
    return /^'['=+\-@\t\r]/.test(value) ? value.slice(1) : value;
  }

  function csvCell(value) {
    const s = guardCell(value);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // One line per size or variant. Archived products are left out; use a backup for everything.
  function toCsv(data) {
    const rows = [CSV_HEADER];
    for (const p of data.products) {
      if (p.archived) continue;
      for (const v of p.variants) {
        rows.push([p.sku, p.name, p.category, v.label, centsText(p.priceCents), centsText(p.costCents), v.stock, p.reorderLevel, p.supplier, p.supplierNote]);
      }
    }
    return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  // RFC 4180 style parser: quoted cells may hold commas, quotes ("") and new lines. Blank lines are skipped.
  function parseCsv(input) {
    const text = String(input == null ? '' : input).replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false;
          i += 1;
          continue;
        }
        field += ch;
        i += 1;
        continue;
      }
      if (ch === '"' && field === '') { inQuotes = true; i += 1; continue; }
      if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
      if (ch === '\r' || ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
        continue;
      }
      field += ch;
      i += 1;
    }
    if (inQuotes) fail('A quoted cell is not closed. Check the file for a missing quote mark.');
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => !(r.length === 1 && r[0] === ''));
  }

  function sameDetails(a, b) {
    return a.name === b.name && a.category === b.category && a.priceCents === b.priceCents
      && a.costCents === b.costCents && a.reorderLevel === b.reorderLevel && a.supplier === b.supplier;
  }

  // Checks a CSV file without changing data. Rows with problems are reported with their row number.
  function planCsvImport(text, data) {
    const empty = { ok: false, products: [], errors: [], skipped: [], rowCount: 0, variantCount: 0 };
    let table;
    try { table = parseCsv(text); } catch (error) { return { ...empty, error: error.message }; }
    if (!table.length) return { ...empty, error: 'The file is empty.' };
    const header = table[0].map((h) => cleanText(h).toLowerCase().replace(/\s+/g, '_'));
    const required = ['sku', 'name', 'price_kes'];
    if (required.some((name) => !header.includes(name))) {
      return { ...empty, error: `The first row must include these columns: ${required.join(', ')}.` };
    }
    if (table.length - 1 > 2000) return { ...empty, error: 'Import up to 2000 rows at a time.' };
    const existing = new Set(data.products.map((p) => p.sku.toLowerCase()));
    const groups = new Map();
    const errors = [];
    const skipped = [];
    for (let r = 1; r < table.length; r += 1) {
      const cells = table[r];
      const row = r + 1;
      const cell = (name) => {
        const i = header.indexOf(name);
        return i < 0 ? '' : unguardCell(cleanText(cells[i]));
      };
      try {
        const f = productFields({
          name: cell('name'),
          sku: cell('sku'),
          category: cell('category'),
          price: cell('price_kes'),
          cost: cell('cost_kes'),
          reorderLevel: cell('reorder_level'),
          supplier: cell('supplier'),
          supplierNote: cell('supplier_note'),
          variants: ''
        });
        const key = f.sku.toLowerCase();
        if (existing.has(key)) {
          skipped.push({ row, sku: f.sku, reason: 'A product with this SKU already exists. Skipped.' });
          continue;
        }
        const stock = parseWhole(cell('stock') || '0', 'Stock');
        const label = textField(cell('variant'), 'Variant', 20, false);
        let group = groups.get(key);
        if (!group) {
          group = { fields: f, variants: [], row };
          groups.set(key, group);
        } else {
          if (!sameDetails(group.fields, f)) {
            errors.push({ row, message: `Details differ from the first row for SKU ${f.sku}. The first row is used.` });
          }
          if (group.variants.some((v) => v.label.toLowerCase() === label.toLowerCase())) {
            fail(`Variant "${label}" is listed twice for SKU ${f.sku}.`);
          }
          if ((group.variants[0].label === '') !== (label === '')) {
            fail(`SKU ${f.sku} mixes rows with and without a variant.`);
          }
        }
        group.variants.push({ label, stock });
      } catch (error) {
        errors.push({ row, message: error.message });
      }
    }
    const products = [...groups.values()];
    return {
      ok: true,
      error: '',
      products,
      errors,
      skipped,
      rowCount: table.length - 1,
      variantCount: products.reduce((sum, p) => sum + p.variants.length, 0)
    };
  }

  // Adds the products from a plan. Stock from the file is recorded as opening restock movements.
  function applyCsvImport(data, plan, nowIso) {
    if (!plan.ok) fail(plan.error || 'Nothing to import.');
    let next = data;
    for (const group of plan.products) {
      const f = group.fields;
      const hasLabels = group.variants.some((v) => v.label);
      const added = addProduct(next, {
        name: f.name,
        sku: f.sku,
        category: f.category,
        price: centsText(f.priceCents),
        cost: centsText(f.costCents),
        reorderLevel: String(f.reorderLevel),
        supplier: f.supplier,
        supplierNote: f.supplierNote,
        variants: hasLabels ? group.variants.map((v) => v.label).join(', ') : ''
      }, nowIso);
      next = added.data;
      for (const v of group.variants) {
        if (v.stock <= 0) continue;
        const variant = added.product.variants.find((x) => x.label === v.label);
        next = recordMovement(next, { productId: added.product.id, variantId: variant.id, type: 'restock', quantity: v.stock, note: 'Opening stock from CSV import' }, nowIso).data;
      }
    }
    return next;
  }

  const api = {
    APP, SCHEMA, KEY, LEGACY_KEY, TYPES, PAYMENTS, DAY_MS,
    newId, cleanText, parseKes, centsText, formatKes, parseWhole, dayKey, offsetIso,
    productFields, parseLabels, stockOf, findProduct, findVariant, suggestSku,
    addProduct, updateProduct, setArchived, deleteProduct, filterProducts, categoriesOf,
    recordMovement, undoLastMovement, filterMovements, applyCounts,
    stockValueAtCost, attention, report, reorderGroups, reorderText,
    emptyData, normalizeData, migrateLegacy, loadState, serialize, makeBackup, markBackedUp, readBackup, backupReminderDue,
    addSampleShop, removeSampleShop, setLastPayment, SAMPLE_PRODUCTS,
    guardCell, unguardCell, toCsv, parseCsv, planCsvImport, applyCsvImport,
    photoOk
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Stockroom = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
