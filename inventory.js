(function (root) {
  function whole(value, zeroAllowed) {
    const quantity = Number(value);
    if (!Number.isInteger(quantity) || quantity < (zeroAllowed ? 0 : 1)) {
      throw new Error(zeroAllowed ? 'Quantity must be a whole number of zero or more.' : 'Movement quantity must be a positive whole number.');
    }
    return quantity;
  }
  function addProduct(products, input, id) {
    const name = String(input.name || '').trim();
    const sku = String(input.sku || '').trim();
    if (!name || !sku) throw new Error('Product name and SKU are required.');
    if (products.some((product) => product.sku.toLowerCase() === sku.toLowerCase())) throw new Error(`SKU ${sku} is already in use.`);
    const quantity = whole(input.quantity, true);
    const reorderLevel = whole(input.reorderLevel, true);
    const price = Number(input.price);
    if (!Number.isFinite(price) || price < 0) throw new Error('Unit price must be zero or more.');
    return [...products, { id, name, sku, quantity, reorderLevel, price: Math.round(price * 100) / 100 }];
  }
  function recordMovement(products, transactions, productId, type, amount, id, date) {
    const quantity = whole(amount, false);
    if (!['delivery', 'sale'].includes(type)) throw new Error('Choose a delivery or a sale.');
    const product = products.find((item) => item.id === productId);
    if (!product) throw new Error('Choose an existing product.');
    if (type === 'sale' && quantity > product.quantity) throw new Error(`Only ${product.quantity} unit(s) are available; sale was not recorded.`);
    return {
      products: products.map((item) => item.id === productId ? { ...item, quantity: item.quantity + (type === 'delivery' ? quantity : -quantity) } : item),
      transactions: [{ id, productId, productName: product.name, sku: product.sku, type, quantity, date }, ...transactions]
    };
  }
  function lowStockProducts(products) { return products.filter((product) => product.quantity <= product.reorderLevel); }
  const api = { addProduct, recordMovement, lowStockProducts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Inventory = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
