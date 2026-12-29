(() => {
  const KEY = 'stockroom-inventory-v1';
  let data = { products: [], transactions: [] };
  try { const saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved && Array.isArray(saved.products) && Array.isArray(saved.transactions)) data = saved; } catch { /* Start fresh if browser data cannot be read. */ }
  const rows = document.querySelector('#product-rows');
  const search = document.querySelector('#product-search');
  const selector = document.querySelector('#movement-product');
  const safe = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function toast(message, error) {
    const el = document.querySelector('#toast');
    el.textContent = message;
    el.className = error ? 'toast error' : 'toast';
    el.classList.add('visible');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('visible'), 2800);
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); return true; }
    catch { toast('Browser storage is unavailable; changes may not persist.', true); return false; }
  }
  function render() {
    const low = Inventory.lowStockProducts(data.products);
    document.querySelector('#product-count').textContent = data.products.length;
    document.querySelector('#unit-count').textContent = data.products.reduce((sum, p) => sum + p.quantity, 0);
    document.querySelector('#low-count').textContent = low.length;
    const term = search.value.trim().toLowerCase();
    const visible = data.products.filter((p) => `${p.name} ${p.sku}`.toLowerCase().includes(term));
    rows.innerHTML = visible.map((p) => `<tr><td><strong>${safe(p.name)}</strong><small>KES ${p.price.toFixed(2)} / unit</small></td><td>${safe(p.sku)}</td><td>${p.quantity}</td><td>${p.reorderLevel}</td><td><span class="badge ${p.quantity <= p.reorderLevel ? 'low' : 'ok'}">${p.quantity <= p.reorderLevel ? 'Reorder' : 'In stock'}</span></td></tr>`).join('');
    document.querySelector('#no-products').hidden = data.products.length > 0;
    document.querySelector('#no-results').hidden = data.products.length === 0 || visible.length > 0;
    selector.innerHTML = '<option value="">Select a product</option>' + data.products.map((p) => `<option value="${safe(p.id)}">${safe(p.name)} (${p.quantity} in stock)</option>`).join('');
    document.querySelector('#activity-list').innerHTML = data.transactions.slice(0, 8).map((t) => `<article class="activity"><span class="${t.type}">${t.type === 'delivery' ? '↓' : '↑'}</span><div><strong>${safe(t.productName)}</strong><small>${safe(t.sku)} · ${new Date(t.date).toLocaleString()}</small></div><b class="${t.type}">${t.type === 'delivery' ? '+' : '−'}${t.quantity}</b></article>`).join('');
    document.querySelector('#no-activity').hidden = data.transactions.length > 0;
  }
  document.querySelector('#today').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date());
  document.querySelector('#product-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const fields = Object.fromEntries(new FormData(form));
      data.products = Inventory.addProduct(data.products, fields, crypto.randomUUID());
      const saved = persist(); render(); form.reset();
      form.elements.quantity.value = '0'; form.elements.reorderLevel.value = '5'; form.elements.price.value = '0';
      document.querySelector('#product-message').textContent = '';
      if (saved) toast('Product added to your catalog.');
    } catch (error) { document.querySelector('#product-message').textContent = error.message; }
  });
  document.querySelector('#movement-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    try {
      const result = Inventory.recordMovement(data.products, data.transactions, fields.productId, fields.type, fields.quantity, crypto.randomUUID(), new Date().toISOString());
      data = result; const saved = persist(); render(); form.elements.quantity.value = '1';
      document.querySelector('#movement-message').textContent = '';
      if (saved) toast(fields.type === 'delivery' ? 'Delivery recorded.' : 'Sale recorded.');
    } catch (error) { document.querySelector('#movement-message').textContent = error.message; }
  });
  search.addEventListener('input', render);
  render();
})();
