(function () {
  'use strict';

  const S = window.Stockroom;
  const app = document.getElementById('app');
  const live = document.getElementById('live');
  const THEME_KEY = 'stockroom-theme';
  const TYPE_LABEL = { sale: 'Sale', restock: 'Restock', return: 'Return', damage: 'Damage or loss', count: 'Stock count' };
  const DAY_KEYS = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  let data = S.emptyData();
  let storeWarning = '';
  let flashMsg = null;
  let pendingImport = null;
  let shownFlash = null;
  let shownAt = 0;
  let lastPath = null;
  const wide = window.matchMedia('(min-width: 700px)');

  // ---------- helpers ----------

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const enc = (value) => encodeURIComponent(String(value));
  const now = () => new Date().toISOString();
  const todayKey = () => S.dayKey(now());
  const money = (cents) => esc(S.formatKes(cents));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const safeDecode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };

  function when(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function dayLabel(key) {
    if (!key) return '';
    const d = new Date(`${key}T12:00:00`);
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function storageMessage(error) {
    const full = error && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22 || error.code === 1014);
    return full
      ? 'Browser storage is full, so this change was not saved. Save a backup, then remove old photos or products.'
      : 'This browser would not save the change, so it was not saved. Check that site data is allowed.';
  }

  function storeData(next) {
    try { localStorage.setItem(S.KEY, S.serialize(next)); return ''; } catch (error) { return storageMessage(error); }
  }

  // Runs a change. On success the new data is stored and a message is set. On failure the message is shown
  // in msgEl (a form's own message) or in the flash banner, and the data stays as it was.
  function attempt(compute, okText, msgEl, undoable) {
    let next = null;
    let problem = '';
    try { next = compute(data); } catch (error) { problem = error.message; }
    if (!problem) problem = storeData(next);
    if (problem) {
      if (msgEl) msgEl.textContent = problem;
      else flashMsg = { text: problem, error: true };
      return false;
    }
    data = next;
    flashMsg = okText ? { text: okText, undo: !!undoable } : null;
    live.textContent = okText || '';
    return true;
  }

  function loadStore() {
    let saved = null;
    let legacy = null;
    try {
      saved = localStorage.getItem(S.KEY);
      legacy = localStorage.getItem(S.LEGACY_KEY);
    } catch (error) {
      data = S.emptyData();
      storeWarning = 'This browser is blocking saved data. Changes will not be kept after you close this page.';
      return;
    }
    const loaded = S.loadState(saved, legacy, now());
    data = loaded.data;
    if (loaded.corruptText != null) {
      try { localStorage.setItem(`${S.KEY}-unreadable-${Date.now()}`, loaded.corruptText); } catch (error) { /* keep the page working */ }
      storeWarning = 'The saved data could not be read. A copy was kept in this browser, and the shop starts empty.';
    } else if (loaded.source === 'migrated') {
      storeData(data);
    }
    if (loaded.dropped > 0) storeWarning = `${plural(loaded.dropped, 'saved item')} could not be read and was left out.`;
  }

  // ---------- theme ----------

  function applyStoredTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    } catch (error) { /* theme follows the system */ }
  }

  function isDark() {
    const t = document.documentElement.dataset.theme;
    if (t) return t === 'dark';
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function updateThemeButton() {
    const btn = document.getElementById('theme-btn');
    if (!btn) return;
    const dark = isDark();
    btn.setAttribute('aria-pressed', String(dark));
    btn.textContent = dark ? 'Light mode' : 'Dark mode';
  }

  // ---------- routing and shared pieces ----------

  function parseRoute() {
    const raw = location.hash.replace(/^#/, '');
    const q = raw.indexOf('?');
    const path = q >= 0 ? raw.slice(0, q) : raw;
    const params = {};
    if (q >= 0) for (const [k, v] of new URLSearchParams(raw.slice(q + 1))) params[k] = v;
    return { parts: path.split('/').filter(Boolean).map(safeDecode), params };
  }

  function flashHtml(f) {
    const last = data.movements[0];
    const pay = f.undo && !f.error && last && last.type === 'sale' && !last.paymentType
      ? '<button type="button" class="btn btn-sell" data-action="pay" data-kind="cash">Cash</button><button type="button" class="btn btn-sell" data-action="pay" data-kind="mpesa">M-Pesa</button>' : '';
    const undo = f.undo && data.movements.length ? '<button type="button" class="btn btn-ghost" data-action="undo">Undo</button>' : '';
    return `<div class="flash${f.error ? ' is-error' : ''}" role="${f.error ? 'alert' : 'status'}"><p>${esc(f.text)}</p><div class="flash-actions">${pay}${undo}<button type="button" class="btn btn-ghost flash-close" data-action="dismiss" aria-label="Close this message">&#215;</button></div></div>`;
  }

  function pageHead(title, back, extra) {
    const backLink = back ? `<a class="back" href="${esc(back.href)}">${esc(back.text)}</a>` : '';
    return `<div class="page-head">${backLink}<div class="page-title"><h1>${esc(title)}</h1>${extra || ''}</div></div>`;
  }

  function thumb(p) {
    if (p.photo) return `<img class="thumb" src="${esc(p.photo)}" alt="" width="56" height="56" loading="lazy">`;
    const letters = esc(p.name.trim().slice(0, 2).toUpperCase() || '?');
    return `<span class="thumb thumb-empty" aria-hidden="true">${letters}</span>`;
  }

  function statusOf(p) {
    const stock = S.stockOf(p);
    if (stock === 0) return { key: 'out', label: 'Out of stock' };
    if (stock <= p.reorderLevel) return { key: 'low', label: 'Low stock' };
    return { key: 'ok', label: 'In stock' };
  }

  function notFound(message) {
    return `${pageHead('Not found', { href: '#/', text: 'Home' })}<p class="empty">${esc(message || 'That page does not exist.')}</p>`;
  }

  function sizeLabel(p, v) { return v.label ? v.label : (p.variants.length === 1 ? '' : 'Standard'); }

  // ---------- home ----------

  function homePage() {
    const a = S.attention(data, now());
    const active = data.products.filter((p) => !p.archived);
    const hasAny = data.products.length > 0;
    const attentionRows = [
      ...a.outOfStock.map((p) => ({ p, kind: 'out', text: 'Out of stock' })),
      ...a.low.map((p) => ({ p, kind: 'low', text: `${p.stock} left, reorder at ${p.reorderLevel}` }))
    ];
    const list = attentionRows.length
      ? `<ul class="attention-list">${attentionRows.map((r) => `<li class="attn attn-${r.kind}">
          <a class="attn-main" href="#/products/${enc(r.p.id)}"><span class="attn-name">${esc(r.p.name)}</span><span class="attn-meta">${esc(r.p.sku)} · ${esc(r.text)}</span></a>
          <a class="btn btn-restock btn-small" href="#/record?product=${enc(r.p.id)}&amp;type=restock">Restock</a></li>`).join('')}</ul>`
      : `<p class="all-clear">${hasAny ? 'Nothing needs attention right now.' : 'No products yet.'}</p>`;
    const reminder = S.backupReminderDue(data, Date.now())
      ? `<a class="notice notice-link" href="#/data">No backup for over a week. Save a backup file from Data.</a>` : '';
    const empty = !hasAny ? `<section class="empty-shop"><h2>Your shop is empty</h2><p>Add a product, bring in a spreadsheet, or add a sample shop to try the app first.</p>
      <div class="actions-row"><a class="btn btn-primary" href="#/products/new">Add a product</a><a class="btn btn-ghost" href="#/data">Import or sample shop</a></div></section>` : '';
    return `${pageHead('Today', null, `<p class="date-line">${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>`)}
      ${reminder}
      <section class="board" aria-label="Key numbers">
        <div class="figure"><span class="figure-label">Sales today</span><strong class="figure-value">${money(a.todaySalesCents)}</strong><span class="figure-sub">${plural(a.todaySalesCount, 'sale')}</span></div>
        <div class="figure"><span class="figure-label">Stock value at cost</span><strong class="figure-value">${money(a.stockValueCostCents)}</strong><span class="figure-sub">${plural(active.length, 'product')} in the shop</span></div>
      </section>
      <section class="block" aria-labelledby="attn-h"><h2 id="attn-h">Needs attention</h2>${list}</section>
      ${empty}
      <section class="block" aria-labelledby="quick-h"><h2 id="quick-h">Quick actions</h2>
        <div class="actions-row"><a class="btn btn-sell" href="#/record?type=sale">Record a sale</a><a class="btn btn-restock" href="#/record?type=restock">Record a restock</a><a class="btn btn-ghost" href="#/reorder">Reorder list</a><a class="btn btn-ghost" href="#/count">Count stock</a></div></section>
      <section class="block" aria-labelledby="recent-h"><h2 id="recent-h">Latest movements</h2>${movementList(data.movements.slice(0, 5), true)}
        ${data.movements.length ? '<p><a href="#/record">See all movements</a></p>' : ''}</section>
      <p class="privacy-note">Your data stays in this browser. <a href="#/data">Save a backup</a> from time to time.</p>`;
  }

  // ---------- products ----------

  function productRow(p) {
    const st = statusOf(p);
    const id = esc(p.id);
    const sized = p.variants.length > 1 || (p.variants.length === 1 && p.variants[0].label);
    const firstInStock = p.variants.find((v) => v.stock > 0);
    const picker = sized
      ? `<label class="size-pick"><span>Size</span><select id="var-${id}" class="pick">${p.variants.map((v) => `<option value="${esc(v.id)}"${v === firstInStock ? ' selected' : ''}>${esc(v.label || 'Standard')} (${v.stock} left)</option>`).join('')}</select></label>`
      : '';
    return `<li class="stock-row is-${st.key}">
      <a class="stock-main" href="#/products/${enc(p.id)}">
        ${thumb(p)}
        <span class="stock-text"><span class="stock-name">${esc(p.name)}</span><span class="stock-meta">${esc(p.sku)}${p.category ? ` · ${esc(p.category)}` : ''}</span><span class="price-tag">${money(p.priceCents)}</span></span>
        <span class="stock-count"><strong>${S.stockOf(p)}</strong><span class="tag tag-${st.key}">${st.label}</span></span>
      </a>
      <div class="quick">
        ${picker}
        <div class="stepper">
          <button type="button" class="step-btn" data-action="step" data-target="qty-${id}" data-delta="-1" aria-label="One fewer for ${esc(p.name)}">-</button>
          <input id="qty-${id}" class="step-input" type="number" inputmode="numeric" min="1" step="1" value="1" aria-label="Quantity for ${esc(p.name)}">
          <button type="button" class="step-btn" data-action="step" data-target="qty-${id}" data-delta="1" aria-label="One more for ${esc(p.name)}">+</button>
        </div>
        <button type="button" class="btn btn-sell" data-action="quick" data-kind="sale" data-id="${id}">Sell</button>
        <button type="button" class="btn btn-restock" data-action="quick" data-kind="restock" data-id="${id}">Restock</button>
      </div>
    </li>`;
  }

  function productResults(f) {
    const list = S.filterProducts(data.products, f);
    if (!data.products.length) return '<p class="empty">No products yet. <a href="#/products/new">Add the first one</a>.</p>';
    if (!list.length) return '<p class="empty">No products match these filters.</p>';
    return `<p class="count-line">${plural(list.length, 'product')}</p><ul class="stock-list">${list.map(productRow).join('')}</ul>`;
  }

  function productsPage(params) {
    const f = { query: params.q || '', status: params.status || 'active', sort: params.sort || 'name', category: params.cat || '' };
    const cats = S.categoriesOf(data.products);
    const filtered = f.status !== 'active' || f.sort !== 'name' || f.category;
    return `<div class="title-row"><h1>Products</h1><a class="btn btn-primary" href="#/products/new">Add product</a></div>
      <form class="filters" data-form="filters" role="search">
        <label class="field-inline"><span>Search</span><input type="search" name="q" value="${esc(f.query)}" data-filter-search placeholder="Name, SKU, size or supplier"></label>
        <details class="more-filters"${wide.matches || filtered ? ' open' : ''}><summary>Filter and sort</summary><div class="filters">
        <label class="field-inline"><span>Show</span><select name="status" data-filter>
          <option value="active"${f.status === 'active' ? ' selected' : ''}>All in shop</option>
          <option value="low"${f.status === 'low' ? ' selected' : ''}>Low stock</option>
          <option value="out"${f.status === 'out' ? ' selected' : ''}>Out of stock</option>
          <option value="archived"${f.status === 'archived' ? ' selected' : ''}>Archived</option></select></label>
        <label class="field-inline"><span>Sort</span><select name="sort" data-filter>
          <option value="name"${f.sort === 'name' ? ' selected' : ''}>Name</option>
          <option value="stock"${f.sort === 'stock' ? ' selected' : ''}>Stock, lowest first</option></select></label>
        ${cats.length ? `<label class="field-inline"><span>Category</span><select name="cat" data-filter><option value="">All categories</option>${cats.map((c) => `<option value="${esc(c)}"${f.category === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : ''}
        </div></details>
      </form>
      <div id="results" aria-live="polite">${productResults(f)}</div>`;
  }

  function productDetailPage(id) {
    const p = data.products.find((x) => x.id === id);
    if (!p) return notFound('This product is not in the shop any more.');
    const st = statusOf(p);
    const cost = p.costCents;
    const perUnit = cost == null ? 'Not recorded' : S.formatKes(p.priceCents - cost);
    const moves = S.filterMovements(data.movements, { productId: p.id }).slice(0, 10);
    const sizes = p.variants.length === 1 && !p.variants[0].label ? '' : `<table class="sizes"><thead><tr><th scope="col">Size or variant</th><th scope="col">In stock</th></tr></thead><tbody>${p.variants.map((v) => `<tr><th scope="row">${esc(v.label || 'Standard')}</th><td>${v.stock}</td></tr>`).join('')}</tbody></table>`;
    return `${pageHead(p.name, { href: '#/products', text: 'All products' }, `<p class="page-sub">${esc(p.sku)}${p.category ? ` · ${esc(p.category)}` : ''}${p.archived ? ' · Archived' : ''}</p>`)}
      <section class="detail">
        <div class="detail-photo">${p.photo ? `<img src="${esc(p.photo)}" alt="Photo of ${esc(p.name)}" width="320" height="320">` : `<span class="thumb thumb-empty thumb-big" aria-hidden="true">${esc(p.name.slice(0, 2).toUpperCase())}</span>`}</div>
        <div class="detail-main">
          <p class="big-stock"><strong>${S.stockOf(p)}</strong> in stock <span class="tag tag-${st.key}">${st.label}</span></p>
          <p class="hint">Reorder when stock is at or below ${p.reorderLevel}.</p>
          ${sizes}
          <dl class="facts">
            <dt>Selling price</dt><dd>${money(p.priceCents)}</dd>
            <dt>Cost price</dt><dd>${money(cost)}</dd>
            <dt>Profit per unit</dt><dd>${esc(perUnit)}</dd>
            <dt>Supplier</dt><dd>${esc(p.supplier || 'Not set')}</dd>
            ${p.supplierNote ? `<dt>Supplier note</dt><dd>${esc(p.supplierNote)}</dd>` : ''}
          </dl>
          <div class="actions-row">
            <a class="btn btn-sell" href="#/record?product=${enc(p.id)}&amp;type=sale">Record a sale</a>
            <a class="btn btn-restock" href="#/record?product=${enc(p.id)}&amp;type=restock">Record a restock</a>
            <a class="btn btn-ghost" href="#/products/${enc(p.id)}/edit">Edit</a>
            <button type="button" class="btn btn-ghost" data-action="archive" data-id="${esc(p.id)}" data-flag="${p.archived ? '' : 'yes'}">${p.archived ? 'Restore to shop' : 'Archive'}</button>
            <button type="button" class="btn btn-danger" data-action="delete-product" data-id="${esc(p.id)}">Delete</button>
          </div>
        </div>
      </section>
      <section class="block" aria-labelledby="hist-h"><h2 id="hist-h">Recent movements</h2>${movementList(moves, false)}</section>`;
  }

  function productFormPage(id) {
    const p = id ? data.products.find((x) => x.id === id) : null;
    if (id && !p) return notFound('This product is not in the shop any more.');
    const sizes = p ? p.variants.filter((v) => v.label).map((v) => v.label).join(', ') : '';
    const categories = [...new Set(data.products.map((x) => x.category).filter(Boolean))].sort();
    const suppliers = [...new Set(data.products.map((x) => x.supplier).filter(Boolean))].sort();
    const hasPhoto = !!(p && p.photo);
    return `${pageHead(p ? 'Edit product' : 'Add product', p ? { href: `#/products/${enc(p.id)}`, text: 'Back' } : { href: '#/products', text: 'Back' })}
      <form class="form" data-form="product" ${p ? `data-id="${esc(p.id)}"` : ''} novalidate>
        <div class="field"><label for="f-name">Product name</label><input id="f-name" name="name" maxlength="70" autocomplete="off" value="${esc(p ? p.name : '')}" required></div>
        <div class="field-row">
          <div class="field"><label for="f-sku">SKU (unique code)</label><input id="f-sku" name="sku" maxlength="24" autocomplete="off" value="${esc(p ? p.sku : '')}" required>
            <button type="button" class="link-btn" data-action="suggest-sku">Suggest a SKU from the name</button></div>
          <div class="field"><label for="f-cat">Category</label><input id="f-cat" name="category" maxlength="40" list="cat-list" autocomplete="off" value="${esc(p ? p.category : '')}">
            <datalist id="cat-list">${categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="f-price">Selling price (KES)</label><input id="f-price" name="price" inputmode="decimal" autocomplete="off" value="${esc(p ? S.centsText(p.priceCents) : '')}" required></div>
          <div class="field"><label for="f-cost">Cost price (KES)</label><input id="f-cost" name="cost" inputmode="decimal" autocomplete="off" value="${esc(p ? S.centsText(p.costCents) : '')}"><small>Used for profit. Leave blank if not known.</small></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="f-reorder">Reorder when stock is at or below</label><input id="f-reorder" name="reorderLevel" inputmode="numeric" autocomplete="off" value="${p ? p.reorderLevel : 3}"></div>
          ${p ? '' : '<div class="field"><label for="f-stock">Starting stock</label><input id="f-stock" name="stock" inputmode="numeric" autocomplete="off" value="0"><small>For products without sizes.</small></div>'}
        </div>
        <div class="field"><label for="f-variants">Sizes or variants (optional)</label><input id="f-variants" name="variants" autocomplete="off" value="${esc(sizes)}" placeholder="For example: 38, 39, 40, 41">
          <small>Separate with commas. Each size keeps its own stock. Record stock per size from Record or a count.</small></div>
        <div class="field-row">
          <div class="field"><label for="f-supplier">Supplier</label><input id="f-supplier" name="supplier" maxlength="60" list="sup-list" autocomplete="off" value="${esc(p ? p.supplier : '')}">
            <datalist id="sup-list">${suppliers.map((s) => `<option value="${esc(s)}">`).join('')}</datalist></div>
          <div class="field"><label for="f-snote">Supplier note</label><input id="f-snote" name="supplierNote" maxlength="200" autocomplete="off" value="${esc(p ? p.supplierNote : '')}"></div>
        </div>
        <fieldset class="photo-field"><legend>Photo (optional)</legend>
          <div class="photo-row">
            <img id="photo-preview" class="photo-preview" alt="Chosen photo" width="120" height="120" src="${hasPhoto ? esc(p.photo) : ''}" ${hasPhoto ? '' : 'hidden'}>
            <div>
              <input id="f-photo" type="file" accept="image/*" data-file="photo">
              <label class="check"><input type="checkbox" name="clearPhoto" value="yes"> Remove the current photo</label>
              <p id="photo-msg" class="hint" aria-live="polite">The photo is made smaller in this browser before it is saved.</p>
            </div>
          </div>
          <input type="hidden" name="photo" id="photo-data" value="">
        </fieldset>
        <p class="form-error" data-msg role="alert"></p>
        <div class="actions-row"><button type="submit" class="btn btn-primary">${p ? 'Save changes' : 'Add product'}</button><a class="btn btn-ghost" href="${p ? `#/products/${enc(p.id)}` : '#/products'}">Cancel</a></div>
      </form>`;
  }

  // ---------- movements ----------

  function movementList(list, compact) {
    if (!list.length) return '<p class="empty">No movements yet.</p>';
    return `<ul class="moves">${list.map((m) => {
      const detail = [];
      if (m.type === 'sale') {
        detail.push(`Sold at ${S.formatKes(m.unitPriceCents)} each`);
        detail.push(m.paymentType ? (m.paymentType === 'mpesa' ? 'M-Pesa' : 'Cash') : 'Payment not recorded');
        detail.push(m.unitCostCents == null ? 'Cost not known' : `Cost ${S.formatKes(m.unitCostCents)} each`);
      }
      if (m.type === 'restock' && m.unitCostCents != null) detail.push(`Cost ${S.formatKes(m.unitCostCents)} each`);
      if (m.legacy) detail.push('From the old version of the app');
      if (m.note) detail.push(m.note);
      const sign = m.delta > 0 ? '+' : '';
      const name = `${m.productName || 'Removed product'}${m.variantLabel ? ` (${m.variantLabel})` : ''}`;
      return `<li class="move move-${esc(m.type)}"><div class="move-main"><span class="tag tag-${esc(m.type)}">${esc(TYPE_LABEL[m.type] || m.type)}</span><span class="move-name">${esc(name)}</span></div>
        <strong class="move-qty">${sign}${m.delta}</strong>
        <span class="move-time">${esc(when(m.at))}</span>
        ${!compact && detail.length ? `<span class="move-detail">${detail.map(esc).join(' · ')}</span>` : ''}</li>`;
    }).join('')}</ul>`;
  }

  function recordPage(params) {
    const pairs = [];
    for (const p of data.products.filter((x) => !x.archived)) {
      for (const v of p.variants) {
        const label = `${p.name}${v.label ? ` (${v.label})` : ''}, ${v.stock} in stock`;
        pairs.push({ value: `${p.id}|${v.id}`, label, productId: p.id });
      }
    }
    const preset = params.product ? pairs.find((x) => x.productId === params.product) : null;
    const type = TYPE_LABEL[params.type] ? params.type : 'sale';
    const hasProducts = pairs.length > 0;
    const typeOptions = ['sale', 'restock', 'return', 'damage', 'count'].map((t) => `<option value="${t}"${t === type ? ' selected' : ''}>${esc(TYPE_LABEL[t])}</option>`).join('');
    const undo = data.movements.length ? (() => {
      const m = data.movements[0];
      return `<div class="undo-box"><p>Last movement: ${esc(TYPE_LABEL[m.type])}, ${esc(m.productName)}${m.variantLabel ? ` (${esc(m.variantLabel)})` : ''}, ${m.delta > 0 ? '+' : ''}${m.delta}.</p><button type="button" class="btn btn-ghost" data-action="undo">Undo this</button></div>`;
    })() : '';
    const filters = {
      productId: params.h_product || '',
      type: TYPE_LABEL[params.h_type] ? params.h_type : '',
      from: /^\d{4}-\d{2}-\d{2}$/.test(params.h_from || '') ? params.h_from : '',
      to: /^\d{4}-\d{2}-\d{2}$/.test(params.h_to || '') ? params.h_to : ''
    };
    const all = S.filterMovements(data.movements, filters);
    const productOptions = data.products.map((p) => `<option value="${esc(p.id)}"${p.id === filters.productId ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    return `${pageHead('Record', null, '')}
      ${hasProducts ? '' : '<p class="empty">Add a product first. <a href="#/products/new">Add a product</a>.</p>'}
      <section class="block" aria-labelledby="rec-h"><h2 id="rec-h">Record a movement</h2>
        <form class="form" data-form="record" data-type="${type}" novalidate>
          <div class="field"><label for="r-pair">Product</label><select id="r-pair" name="pair" required>${pairs.map((x) => `<option value="${esc(x.value)}"${preset && preset.value === x.value ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
          <div class="field-row">
            <div class="field"><label for="r-type">What happened</label><select id="r-type" name="type">${typeOptions}</select></div>
            <div class="field" data-for="sale restock return damage"><label for="r-qty">Quantity</label><input id="r-qty" name="quantity" inputmode="numeric" value="1" autocomplete="off"></div>
            <div class="field" data-for="count"><label for="r-counted">Counted on the shelf</label><input id="r-counted" name="counted" inputmode="numeric" autocomplete="off"></div>
          </div>
          <div class="field-row">
            <div class="field" data-for="sale"><label for="r-price">Price sold at, each (KES)</label><input id="r-price" name="unitPrice" inputmode="decimal" autocomplete="off"><small>Leave blank for the usual price.</small></div>
            <div class="field" data-for="sale"><label for="r-pay">How they paid</label><select id="r-pay" name="payment"><option value="">Not recorded</option><option value="cash">Cash</option><option value="mpesa">M-Pesa</option></select><small>A label only. No money moves through this app.</small></div>
            <div class="field" data-for="restock"><label for="r-cost">Cost for each one (KES)</label><input id="r-cost" name="unitCost" inputmode="decimal" autocomplete="off"><small>Leave blank to keep the current cost.</small></div>
          </div>
          <div class="field"><label for="r-note">Note (optional)</label><input id="r-note" name="note" maxlength="200" autocomplete="off"></div>
          <p class="form-error" data-msg role="alert"></p>
          <button type="submit" class="btn btn-primary" ${hasProducts ? '' : 'disabled'}>Save movement</button>
        </form>
      </section>
      ${undo}
      <section class="block" aria-labelledby="hist2-h"><h2 id="hist2-h">Movement history</h2>
        <form class="filters" data-form="history" role="search">
          <label class="field-inline"><span>Product</span><select name="h_product"><option value="">All products</option>${productOptions}</select></label>
          <label class="field-inline"><span>Type</span><select name="h_type"><option value="">All types</option>${['sale', 'restock', 'return', 'damage', 'count'].map((t) => `<option value="${t}"${filters.type === t ? ' selected' : ''}>${esc(TYPE_LABEL[t])}</option>`).join('')}</select></label>
          <label class="field-inline"><span>From</span><input type="date" name="h_from" value="${esc(filters.from)}"></label>
          <label class="field-inline"><span>To</span><input type="date" name="h_to" value="${esc(filters.to)}"></label>
          <button type="submit" class="btn btn-ghost">Show</button>
        </form>
        <p class="count-line">${all.length ? `Showing ${Math.min(all.length, 200)} of ${all.length}` : 'No movements match.'}</p>
        ${movementList(all.slice(0, 200), false)}
      </section>`;
  }

  // ---------- reports ----------

  function barChart(rows) {
    if (!rows.length) return '<p class="empty">No sales in this period.</p>';
    const W = 360;
    const ROW = 58;
    const max = Math.max(...rows.map((r) => r.salesCents), 1);
    const bars = [...rows].sort((a, b) => b.salesCents - a.salesCents).map((r, i) => {
      const y = i * ROW + 4;
      const w = Math.max(3, Math.round((W * r.salesCents) / max));
      return `<text x="0" y="${y + 16}" class="chart-label">${esc(r.name)}</text>
        <rect x="0" y="${y + 24}" width="${w}" height="18" class="chart-bar"/>
        <text x="${W}" y="${y + 16}" text-anchor="end" class="chart-value">${esc(S.formatKes(r.salesCents))}</text>`;
    }).join('');
    const H = rows.length * ROW + 8;
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="chart-t chart-d" preserveAspectRatio="xMinYMin meet">
      <title id="chart-t">Sales by product</title><desc id="chart-d">Bars show sales in shillings for each best seller. The table below has the same numbers.</desc>${bars}</svg>`;
  }

  function reportsPage(params) {
    const first = `${todayKey().slice(0, 8)}01`;
    const from = /^\d{4}-\d{2}-\d{2}$/.test(params.from || '') ? params.from : first;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(params.to || '') ? params.to : todayKey();
    const bad = from > to ? 'The start date is after the end date. Change the dates.' : '';
    const r = bad ? null : S.report(data, from, to);
    const presets = [
      ['Today', todayKey(), todayKey()],
      ['Last 7 days', S.dayKey(S.offsetIso(now(), 6)), todayKey()],
      ['This month', first, todayKey()]
    ];
    const taken = { cash: 0, mpesa: 0, '': 0 };
    if (r) for (const m of S.filterMovements(data.movements, { type: 'sale', from, to })) taken[m.paymentType || ''] += (m.unitPriceCents || 0) * m.quantity;
    const out = r ? `
      <section class="board" aria-label="Report totals">
        <div class="figure"><span class="figure-label">Units sold</span><strong class="figure-value">${r.unitsSold}</strong><span class="figure-sub">${plural(r.salesCount, 'sale')}</span></div>
        <div class="figure"><span class="figure-label">Sales</span><strong class="figure-value">${money(r.salesCents)}</strong><span class="figure-sub">Money taken for these units</span></div>
        <div class="figure"><span class="figure-label">Gross profit</span><strong class="figure-value">${money(r.profitCents)}</strong><span class="figure-sub">${r.salesWithoutCost ? `${plural(r.salesWithoutCost, 'sale')} had no cost, so not counted` : 'Sales minus cost at the time of sale'}</span></div>
        <div class="figure"><span class="figure-label">Stock value at cost</span><strong class="figure-value">${money(r.stockValueCostCents)}</strong><span class="figure-sub">Right now</span></div>
      </section>
      ${r.salesCents ? `<dl class="facts paid"><dt>Cash</dt><dd>${money(taken.cash)}</dd><dt>M-Pesa</dt><dd>${money(taken.mpesa)}</dd>${taken[''] ? `<dt>Payment not recorded</dt><dd>${money(taken[''])}</dd>` : ''}</dl>` : ''}
      <p class="hint">Returned: ${r.returnedUnits} units. Damaged or lost: ${r.damagedUnits} units.</p>
      <section class="block" aria-labelledby="best-h"><h2 id="best-h">Best sellers</h2>
        ${barChart(r.bestSellers)}
        ${r.bestSellers.length ? `<table class="data-table"><caption class="visually-hidden">Best sellers in this period</caption><thead><tr><th scope="col">Product</th><th scope="col">Units</th><th scope="col">Sales</th></tr></thead><tbody>${r.bestSellers.map((b) => `<tr><th scope="row">${esc(b.name)}</th><td>${b.units}</td><td>${money(b.salesCents)}</td></tr>`).join('')}</tbody></table>` : ''}
      </section>
      <section class="block" aria-labelledby="slow-h"><h2 id="slow-h">Slow stock</h2>
        <p class="hint">Products with stock that did not sell in this period.</p>
        ${r.slowStock.length ? `<ul class="plain-list">${r.slowStock.map((s) => `<li><a href="#/products/${enc(s.productId)}">${esc(s.name)}</a>: ${s.stock} in stock</li>`).join('')}</ul>` : '<p class="empty">No slow stock in this period.</p>'}
      </section>` : `<p class="form-error" role="alert">${esc(bad)}</p>`;
    return `${pageHead('Reports', null, '')}
      <form class="filters" data-form="report" role="search">
        <label class="field-inline"><span>From</span><input type="date" name="from" value="${esc(from)}"></label>
        <label class="field-inline"><span>To</span><input type="date" name="to" value="${esc(to)}"></label>
        <button type="submit" class="btn btn-primary">Show report</button>
      </form>
      <p class="presets">${presets.map(([label, f, t]) => `<a class="chip" href="#/reports?from=${f}&amp;to=${t}">${esc(label)}</a>`).join('')}</p>
      <p class="hint">Showing ${esc(dayLabel(from))} to ${esc(dayLabel(to))}.</p>
      ${out}`;
  }

  // ---------- reorder, count, more ----------

  function reorderPage() {
    const groups = S.reorderGroups(data);
    if (!groups.length) return `${pageHead('Reorder list', { href: '#/more', text: 'More' })}<p class="empty">Nothing is at or below its reorder level.</p>`;
    return `${pageHead('Reorder list', { href: '#/more', text: 'More' })}
      <div class="toolbar"><button type="button" class="btn btn-primary" data-action="copy-reorder">Copy as text</button></div>
      <p class="hint">Grouped by supplier. "Order" brings stock back to twice the reorder level.</p>
      ${groups.map((g) => `<section class="block"><h2>${esc(g.supplier)}</h2><ul class="plain-list">${g.items.map((i) => `<li><a href="#/products/${enc(i.productId)}">${esc(i.name)}</a> (${esc(i.sku)}): in stock ${i.stock}, order <strong>${i.suggestedQty}</strong></li>`).join('')}</ul></section>`).join('')}`;
  }

  function countPage() {
    const rows = [];
    for (const p of data.products.filter((x) => !x.archived)) {
      for (const v of p.variants) rows.push({ p, v });
    }
    if (!rows.length) return `${pageHead('Stock count', { href: '#/more', text: 'More' })}<p class="empty">No products to count yet.</p>`;
    return `${pageHead('Stock count', { href: '#/more', text: 'More' })}
      <p class="hint">Type what you counted on the shelf. Only numbers that changed are saved.</p>
      <form class="form" data-form="count" novalidate>
        <ul class="count-list">${rows.map(({ p, v }) => `<li class="count-row"><label for="c-${esc(v.id)}"><span class="count-name">${esc(p.name)}${v.label ? ` (${esc(v.label)})` : ''}</span><span class="hint">${esc(p.sku)}, in stock now ${v.stock}</span></label>
          <input id="c-${esc(v.id)}" class="count-input" name="c|${esc(p.id)}|${esc(v.id)}" inputmode="numeric" value="${v.stock}"></li>`).join('')}</ul>
        <div class="field"><label for="c-note">Note (optional)</label><input id="c-note" name="note" maxlength="200" autocomplete="off" placeholder="For example: Monday count"></div>
        <p class="form-error" data-msg role="alert"></p>
        <button type="submit" class="btn btn-primary">Save count</button>
      </form>`;
  }

  function morePage() {
    return `${pageHead('More', null, '')}
      <ul class="menu">
        <li><a href="#/reorder">Reorder list<span>Low and out-of-stock items, grouped by supplier</span></a></li>
        <li><a href="#/count">Stock count<span>Enter what is on the shelf</span></a></li>
        <li><a href="#/data">Backup, spreadsheet and sample shop<span>Save or restore your data, import or export products</span></a></li>
        <li><button type="button" class="menu-btn" data-action="toggle-theme" aria-pressed="${isDark()}">Dark mode<span>${isDark() ? 'On' : 'Off'}</span></button></li>
      </ul>
      <p class="privacy-note">Your data stays in this browser. Nothing is sent anywhere.</p>`;
  }

  // ---------- data ----------

  function dataPage() {
    const samples = data.products.some((p) => p.sample);
    const lastBackup = data.meta.lastBackupAt ? when(data.meta.lastBackupAt) : 'No backup yet';
    const reminder = S.backupReminderDue(data, Date.now()) ? '<p class="notice">It has been more than a week since your last backup. Save one now.</p>' : '';
    const preview = pendingImport ? importPreview(pendingImport) : '';
    return `${pageHead('Data', { href: '#/more', text: 'More' })}
      <section class="block"><h2>Where your data lives</h2>
        <p>Your shop is saved only in this browser on this device. Clearing site data, or using another browser or phone, starts with an empty shop.</p>
        <p>Last backup: ${esc(lastBackup)}</p>${reminder}</section>
      <section class="block" aria-labelledby="bk-h"><h2 id="bk-h">Backup file</h2>
        <p class="hint">A backup file holds every product, size, movement and photo.</p>
        <div class="actions-row"><button type="button" class="btn btn-primary" data-action="backup">Save backup file</button></div>
        <div class="field"><label for="restore-file">Restore from a backup file</label><input id="restore-file" type="file" accept="application/json,.json" data-file="restore"><small>This replaces the data in this browser after you confirm.</small></div>
      </section>
      <section class="block" aria-labelledby="csv-h"><h2 id="csv-h">Spreadsheet (CSV)</h2>
        <p class="hint">One line per size or variant. Columns: sku, name, category, variant, price_kes, cost_kes, stock, reorder_level, supplier, supplier_note.</p>
        <div class="actions-row"><button type="button" class="btn btn-ghost" data-action="export-csv">Export products</button></div>
        <div class="field"><label for="csv-file">Import products from a CSV file</label><input id="csv-file" type="file" accept=".csv,text/csv" data-file="csv"><small>You will see a preview before anything is added. Existing SKUs are skipped.</small></div>
        ${preview}
      </section>
      <section class="block" aria-labelledby="sample-h"><h2 id="sample-h">Sample shop</h2>
        <p class="hint">Sample products are named "Sample" and marked as samples. Removing them does not touch your own products.</p>
        ${samples ? '<button type="button" class="btn btn-danger" data-action="remove-sample">Remove sample shop</button>' : '<button type="button" class="btn btn-ghost" data-action="add-sample">Add sample shop</button>'}
      </section>
      <p class="privacy-note">Stockroom works offline and sends nothing anywhere.</p>`;
  }

  function importPreview(plan) {
    if (!plan.ok) return `<p class="form-error" role="alert">${esc(plan.error)}</p>`;
    const addable = plan.products.length;
    const errors = plan.errors.length ? `<h3>Rows with problems (not imported)</h3><ul class="plain-list">${plan.errors.map((e) => `<li>Row ${e.row}: ${esc(e.message)}</li>`).join('')}</ul>` : '';
    const skipped = plan.skipped.length ? `<h3>Skipped</h3><ul class="plain-list">${plan.skipped.map((s) => `<li>Row ${s.row}, ${esc(s.sku)}: ${esc(s.reason)}</li>`).join('')}</ul>` : '';
    return `<div class="preview"><h3>Preview</h3>
      <p>${plural(plan.rowCount, 'row')} read. ${plural(addable, 'new product')} with ${plural(plan.variantCount, 'size or variant')} ready to add.</p>
      ${errors}${skipped}
      <div class="actions-row"><button type="button" class="btn btn-primary" data-action="confirm-import" ${addable ? '' : 'disabled'}>Add ${plural(addable, 'product')}</button><button type="button" class="btn btn-ghost" data-action="cancel-import">Cancel</button></div></div>`;
  }

  // ---------- render ----------

  function pageFor(parts, params) {
    const [a, b, c] = parts;
    if (!a) return homePage();
    if (a === 'products' && !b) return productsPage(params);
    if (a === 'products' && b === 'new') return productFormPage(null);
    if (a === 'products' && b && c === 'edit') return productFormPage(b);
    if (a === 'products' && b) return productDetailPage(b);
    if (a === 'record') return recordPage(params);
    if (a === 'reports') return reportsPage(params);
    if (a === 'reorder') return reorderPage();
    if (a === 'count') return countPage();
    if (a === 'more') return morePage();
    if (a === 'data') return dataPage();
    return notFound();
  }

  function updateNav(head) {
    const tab = { '': 'home', products: 'products', record: 'record', reports: 'reports', more: 'more', reorder: 'more', count: 'more', data: 'more' }[head] || '';
    document.querySelectorAll('[data-tab]').forEach((el) => {
      if (el.dataset.tab === tab) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  }

  function render() {
    const route = parseRoute();
    let html;
    try {
      html = pageFor(route.parts, route.params);
    } catch (error) {
      html = `<p class="form-error" role="alert">Something went wrong showing this page: ${esc(error.message)}</p>`;
    }
    const warning = storeWarning ? `<div class="notice" role="status">${esc(storeWarning)}</div>` : '';
    const flash = flashMsg ? flashHtml(flashMsg) : '';
    if (flashMsg !== shownFlash) { shownFlash = flashMsg; shownAt = Date.now(); }
    app.innerHTML = `${warning}${html}${flash}`;
    showRecordFields();
    updateNav(route.parts[0] || '');
    updateThemeButton();
  }

  // Shows only the fields that fit what happened.
  function showRecordFields() {
    const form = app.querySelector('[data-form="record"]');
    if (!form) return;
    const type = form.elements.type.value;
    form.querySelectorAll('[data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(type); });
  }

  // Redraws after a tap and puts focus back on the same control.
  function refresh(selector) {
    render();
    const el = (selector && app.querySelector(selector)) || app.querySelector('.flash button');
    if (el) el.focus({ preventScroll: true });
    else app.focus({ preventScroll: true });
  }

  // ---------- actions (event delegation) ----------

  function quantityOf(id) {
    const el = document.getElementById(`qty-${id}`);
    return el ? el.value : '1';
  }

  function download(name, type, text) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function readFile(file) {
    if (file.text) return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('The file could not be read.'));
      reader.readAsText(file);
    });
  }

  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        } catch (error) {
          reject(error);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo could not be read.')); };
      img.src = url;
    });
  }

  function readProductForm(form) {
    const fields = {};
    for (const [key, value] of new FormData(form).entries()) fields[key] = String(value);
    const input = { ...fields };
    const chosen = fields.photo || '';
    delete input.photo;
    delete input.clearPhoto;
    input.photo = fields.clearPhoto === 'yes' ? '' : (chosen || undefined);
    return input;
  }

  const handlers = {
    dismiss() { flashMsg = null; refresh(); },

    pay(el) {
      const kind = el.dataset.kind;
      attempt((d) => S.setLastPayment(d, kind), kind === 'mpesa' ? 'Marked as paid by M-Pesa.' : 'Marked as paid in cash.', null, true);
      refresh();
    },

    step(el) {
      const input = document.getElementById(el.dataset.target);
      if (!input) return;
      const current = parseInt(input.value, 10);
      input.value = String(Math.max(1, (Number.isNaN(current) ? 1 : current) + Number(el.dataset.delta)));
    },

    quick(el) {
      const id = el.dataset.id;
      const kind = el.dataset.kind;
      const product = data.products.find((p) => p.id === id);
      if (!product) return;
      const picker = document.getElementById(`var-${id}`);
      const variantId = picker ? picker.value : product.variants[0].id;
      const quantity = quantityOf(id);
      const text = kind === 'sale' ? `Sold ${quantity} of ${product.name}.` : `Restocked ${quantity} of ${product.name}.`;
      attempt((d) => S.recordMovement(d, { productId: id, variantId, type: kind, quantity }, now()).data, text, null, true);
      refresh(`[data-action="quick"][data-kind="${kind}"][data-id="${CSS.escape(id)}"]`);
      const again = document.getElementById(`var-${id}`);
      if (again) again.value = variantId;
    },

    undo() {
      attempt((d) => S.undoLastMovement(d), 'Undid the last movement.', null, false);
      refresh();
    },

    archive(el) {
      attempt((d) => S.setArchived(d, el.dataset.id, el.dataset.flag === 'yes'), el.dataset.flag === 'yes' ? 'Product archived. It is hidden from the shop lists.' : 'Product restored to the shop.', null, false);
      render();
    },

    'delete-product'(el) {
      const product = data.products.find((p) => p.id === el.dataset.id);
      if (!product) return;
      if (!window.confirm(`Delete ${product.name} and its movement history? This cannot be undone.`)) return;
      if (attempt((d) => S.deleteProduct(d, product.id), `Deleted ${product.name}.`, null, false)) {
        location.hash = '#/products';
      }
      render();
    },

    'suggest-sku'() {
      const name = document.getElementById('f-name');
      const sku = document.getElementById('f-sku');
      if (name && sku) sku.value = S.suggestSku(name.value, data.products);
    },

    'copy-reorder'() {
      const text = S.reorderText(S.reorderGroups(data));
      const done = () => attempt((d) => d, 'Copied the reorder list.', null, false) && render();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => { fallbackCopy(text); done(); });
      } else {
        fallbackCopy(text);
        done();
      }
    },

    backup() {
      const stamp = now();
      download(`stockroom-backup-${todayKey()}.json`, 'application/json', S.makeBackup(data, stamp));
      attempt((d) => S.markBackedUp(d, stamp), 'Backup file saved to your downloads. Keep it somewhere safe.', null, false);
      render();
    },

    'export-csv'() {
      download(`stockroom-products-${todayKey()}.csv`, 'text/csv', '\uFEFF' + S.toCsv(data));
      flashMsg = { text: 'Products exported as a CSV file.' };
      render();
    },

    'confirm-import'() {
      if (!pendingImport) return;
      const plan = pendingImport;
      const count = plan.products.length;
      if (attempt((d) => S.applyCsvImport(d, plan, now()), `Added ${plural(count, 'product')} from the spreadsheet.`, null, false)) pendingImport = null;
      render();
    },

    'cancel-import'() { pendingImport = null; render(); },

    'add-sample'() {
      attempt((d) => S.addSampleShop(d, now()), 'Sample shop added. Sample products are marked Sample.', null, false);
      render();
    },

    'remove-sample'() {
      if (!window.confirm('Remove the sample shop? Your own products will not be changed.')) return;
      attempt((d) => S.removeSampleShop(d), 'Sample shop removed. Your own products were not changed.', null, false);
      render();
    },

    'toggle-theme'() {
      const next = isDark() ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem(THEME_KEY, next); } catch (error) { /* theme still applies for this visit */ }
      render();
    }
  };

  function fallbackCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (error) { /* nothing more to do */ }
    area.remove();
  }

  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el || !handlers[el.dataset.action]) return;
    if (el.tagName === 'A') return;
    handlers[el.dataset.action](el, event);
  });

  document.addEventListener('focusout', (event) => {
    if (event.target.id !== 'f-name') return;
    const sku = document.getElementById('f-sku');
    if (sku && !sku.value.trim() && event.target.value.trim()) {
      sku.value = S.suggestSku(event.target.value, data.products);
    }
  });

  document.addEventListener('input', (event) => {
    if (!event.target.matches('[data-filter-search]')) return;
    const form = event.target.closest('form');
    const f = filterValues(form);
    history.replaceState(null, '', `#/products?${new URLSearchParams(f).toString()}`);
    document.getElementById('results').innerHTML = productResults(toFilter(f));
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'r-type') { showRecordFields(); return; }
    if (target.matches('[data-filter]')) {
      const form = target.closest('form');
      const f = filterValues(form);
      history.replaceState(null, '', `#/products?${new URLSearchParams(f).toString()}`);
      document.getElementById('results').innerHTML = productResults(toFilter(f));
      return;
    }
    if (target.dataset.file === 'photo') return handlePhoto(target);
    if (target.dataset.file === 'restore') return handleRestore(target);
    if (target.dataset.file === 'csv') return handleCsv(target);
  });

  function filterValues(form) {
    const out = {};
    const fd = new FormData(form);
    for (const key of ['q', 'status', 'sort', 'cat']) {
      const v = fd.get(key);
      if (v) out[key] = String(v);
    }
    return out;
  }

  function toFilter(f) {
    return { query: f.q || '', status: f.status || 'active', sort: f.sort || 'name', category: f.cat || '' };
  }

  async function handlePhoto(input) {
    const msg = document.getElementById('photo-msg');
    const hidden = document.getElementById('photo-data');
    const preview = document.getElementById('photo-preview');
    const file = input.files && input.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { msg.textContent = 'Choose a photo file, such as a JPEG or PNG.'; return; }
    msg.textContent = 'Making the photo smaller...';
    try {
      const dataUrl = await shrinkPhoto(file);
      hidden.value = dataUrl;
      preview.src = dataUrl;
      preview.hidden = false;
      msg.textContent = 'Photo ready. It will be saved with the product.';
    } catch (error) {
      hidden.value = '';
      msg.textContent = 'This photo could not be read. Try a different picture.';
    }
  }

  async function handleRestore(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const result = S.readBackup(await readFile(file), now());
      const d = result.data;
      const text = `Replace the data in this browser with this backup? It has ${plural(d.products.length, 'product')} and ${plural(d.movements.length, 'movement')}. Your current data will be replaced.`;
      if (!window.confirm(text)) { input.value = ''; return; }
      attempt(() => d, 'Backup restored.', null, false);
    } catch (error) {
      flashMsg = { text: error.message, error: true };
    }
    render();
  }

  async function handleCsv(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      pendingImport = S.planCsvImport(await readFile(file), data);
    } catch (error) {
      pendingImport = { ok: false, error: 'The file could not be read.', products: [], errors: [], skipped: [], rowCount: 0, variantCount: 0 };
    }
    render();
  }

  document.addEventListener('submit', (event) => {
    const form = event.target;
    const kind = form.dataset.form;
    if (!kind) return;
    event.preventDefault();
    const msg = form.querySelector('[data-msg]');
    if (msg) msg.textContent = '';

    if (kind === 'product') {
      const id = form.dataset.id || '';
      const input = readProductForm(form);
      let newProductId = id;
      const ok = attempt((d) => {
        if (id) return S.updateProduct(d, id, input);
        const added = S.addProduct(d, input, now());
        newProductId = added.product.id;
        return added.data;
      }, id ? 'Product saved.' : 'Product added.', msg, false);
      if (ok) {
        location.hash = `#/products/${enc(newProductId)}`;
        render();
      }
      return;
    }

    if (kind === 'record') {
      const fd = new FormData(form);
      const [productId, variantId] = String(fd.get('pair') || '|').split('|');
      const ok = attempt((d) => S.recordMovement(d, {
        productId,
        variantId,
        type: String(fd.get('type') || ''),
        quantity: String(fd.get('quantity') || ''),
        counted: String(fd.get('counted') || ''),
        unitPrice: String(fd.get('unitPrice') || ''),
        payment: String(fd.get('payment') || ''),
        unitCost: String(fd.get('unitCost') || ''),
        note: String(fd.get('note') || '')
      }, now()).data, 'Movement recorded.', msg, true);
      if (ok) render();
      return;
    }

    if (kind === 'count') {
      const fd = new FormData(form);
      const note = String(fd.get('note') || '');
      let changed = 0;
      const ok = attempt((d) => {
        const counts = [];
        for (const [key, value] of fd.entries()) {
          if (!key.startsWith('c|')) continue;
          const text = String(value).trim();
          if (text === '') continue;
          const [, productId, variantId] = key.split('|');
          const product = d.products.find((p) => p.id === productId);
          const label = product ? product.name : 'Product';
          const counted = S.parseWhole(text, `Count for ${label}`);
          counts.push({ productId, variantId, counted });
        }
        const result = S.applyCounts(d, counts, now(), note);
        changed = result.changed;
        return result.data;
      }, null, msg, false);
      if (ok) {
        flashMsg = { text: changed ? `Saved ${plural(changed, 'count change')}.` : 'No counts changed.' };
        render();
      }
      return;
    }

    if (kind === 'filters') return;

    if (kind === 'history') {
      const fd = new FormData(form);
      const params = new URLSearchParams();
      for (const [key, value] of fd.entries()) if (String(value)) params.set(key, String(value));
      location.hash = `#/record${params.toString() ? `?${params.toString()}` : ''}`;
      return;
    }

    if (kind === 'report') {
      const fd = new FormData(form);
      location.hash = `#/reports?from=${enc(fd.get('from') || '')}&to=${enc(fd.get('to') || '')}`;
    }
  });

  window.addEventListener('hashchange', () => {
    const path = parseRoute().parts.join('/');
    // A message belongs to the page it was made on, or to the one it just opened.
    if (path !== lastPath && Date.now() - shownAt > 800) flashMsg = null;
    render();
    if (path !== lastPath) {
      window.scrollTo(0, 0);
      app.focus({ preventScroll: true });
    }
    lastPath = path;
  });

  // Another tab changed the shop: use its copy, so this tab cannot write over it.
  window.addEventListener('storage', (event) => {
    if (event.key !== S.KEY || event.newValue === null) return;
    loadStore();
    if (!app.querySelector('form[data-form="product"], form[data-form="count"]')) render();
  });

  loadStore();
  applyStoredTheme();
  lastPath = parseRoute().parts.join('/');
  render();
})();
