// "Agregar producto" in the order detail (General Manager, 24 Dec 2026, design 2.7 · Todo el contenido).
// Pure rules: who can get a product added, and the unit price, the same way Nuevo Pedido prices it.

/** Only a pending order takes new products (after confirming, stock and payments already started). */
function puedeAgregar(status) {
  return String(status || '').toLowerCase() === 'pending';
}

/**
 * Unit price in cents: the customer's own price first, then the wholesale price when the quantity reaches the
 * presentation's minimum, then the presentation's price, then the product's price.
 */
function precioUnitarioCents({ precioCliente, presentacion, producto, cantidad }) {
  if (precioCliente > 0) return Math.round(precioCliente);
  const p = presentacion || {};
  const minimo = Number(p.min_order_qty || 0);
  if (p.b2b_price_cents > 0 && minimo > 0 && Number(cantidad) >= minimo) return p.b2b_price_cents;
  if (p.price_cents > 0) return p.price_cents;
  return Math.round(Number((producto || {}).price_cents || 0));
}

/** The name kept on the line: what the app shows ("anturio escencia – Maceta #15"), or the product's name. */
function nombreDeLinea(nombre, producto) {
  const n = String(nombre || '').trim().slice(0, 200);
  return n || String((producto || {}).name || 'Producto');
}

module.exports = { puedeAgregar, precioUnitarioCents, nombreDeLinea };
