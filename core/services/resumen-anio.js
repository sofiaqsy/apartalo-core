/**
 * Salud → Año: who bought and what we sold, and from whom we bought (General Manager, 15 Dec 2026: "Yes, build them").
 *
 * The rules, here and not in the database or the page:
 *  - Ventas come from the pedidos of the year that are not cancelled, less their discount. They are not the Ingresos (the
 *    bank, which the profit uses): the difference is shown, never hidden. It can be sales without a pedido, pedidos of
 *    another year paid in this one, or deposits that are not a sale.
 *  - The kilos are the ones of the cost of sales (orderItemKg). Coffee that went out at S/ 0 is not in the price per kilo:
 *    it is said apart. What is not sold by weight counts in soles, with no kilos.
 *  - One customer or product written with and without accents or capitals is one line. A product is one line in all its
 *    bag sizes, ground or whole, with or without 'Café' in front.
 *  - Compras: the app and the old sheet together, with the names joined as in the detail of Compras de café. Cherry and
 *    parchment are never added in kilos. A compra without a price counts its kilos, not in the price per kilo.
 *  - A list has the 10 biggest; the rest is one line, 'Otros', so it always adds up to its total.
 */
const { orderItemKg, limaDate } = require('./costo-lote');
const { unirNombres } = require('./compras-cafe');

const MAXIMO = 10;
const n0 = v => Number(v) || 0;
const cents = v => Math.round((n0(v) + Number.EPSILON) * 100) / 100;
const uno = v => Math.round(n0(v) * 10) / 10;
const hay = v => v !== null && v !== undefined;
const limpio = v => String(v || '').trim().replace(/\s+/g, ' ');
const clave = v => limpio(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const porKg = (monto, kg) => (kg > 0 ? cents(monto / kg) : null);
const parte = (monto, total) => (total > 0 ? uno(100 * monto / total) : null);

// 'Blend de la casa – 250g', 'Café blend de la casa molido 1 Kg' → 'Blend de la casa', 'Café blend de la casa' (one key).
const sinTamano = nombre => limpio(limpio(nombre).replace(/\((grano|molido)\)/ig, ' ').replace(/(^|\s)[–-]?\s*\d+([.,]\d+)?\s*(kg|g|gr|ml)\b/ig, ' ').replace(/\s[–-]\s*$/, '').replace(/\s+(en grano|grano|molido)\s*$/i, '')) || limpio(nombre);
const claveProducto = v => clave(v).replace(/^cafe (?=\S)/, '');
const mayusculas = v => v === v.toUpperCase();

// The rows added up by name: { nombre, monto, kg, kg_con_precio, monto_con_kg }. The name shown is the one with most soles,
// and one written all in capitals only when there is no other.
function sumarPor(filas, nombreDe, claveDe = clave) {
  const g = new Map();
  for (const f of filas) {
    const nombre = limpio(nombreDe(f)) || 'Sin nombre', k = claveDe(nombre);
    const x = g.get(k) || { nombres: new Map(), filas: [] };
    x.nombres.set(nombre, n0(x.nombres.get(nombre)) + n0(f.monto));
    x.filas.push(f); g.set(k, x);
  }
  return [...g.values()].map(x => ({ nombre: [...x.nombres].sort((a, b) => mayusculas(a[0]) - mayusculas(b[0]) || b[1] - a[1])[0][0], filas: x.filas }));
}
const suma = (xs, f) => xs.reduce((s, x) => s + n0(f(x)), 0);

// The biggest ones and 'Otros' with the rest, each with its numbers (`linea`: rows → numbers).
function lista(grupos, linea) {
  const orden = grupos.map(g => ({ ...g, ...linea(g.filas) })).sort((a, b) => b.monto - a.monto);
  const otros = orden.length > MAXIMO + 1 ? orden.splice(MAXIMO) : [];
  const limpia = ({ filas, ...x }) => x;
  return [...orden.map(limpia), ...(otros.length ? [{ nombre: `Otros (${otros.length})`, ...linea(otros.flatMap(o => o.filas)) }] : [])];
}

function ventasDelAnio(items, anio, ingresos) {
  const filas = (items || []).filter(i => i.orders && i.orders.status !== 'cancelled' && String(limaDate(i.orders.created_at) || '').slice(0, 4) === String(anio)).map(i => {
    const o = i.orders, linea = n0(i.line_total_cents), descuento = n0(o.subtotal_cents) > 0 ? n0(o.discount_cents) * linea / n0(o.subtotal_cents) : 0;
    return { monto: (linea - descuento) / 100, kg: orderItemKg(i, i.products), cliente: o.customer_name, producto: sinTamano(i.product_name), pago: o.payment_status };
  });
  if (!filas.length) return null;
  const total = suma(filas, f => f.monto);
  const linea = xs => {
    const pesadas = xs.filter(f => f.kg > 0 && f.monto > 0), monto = suma(xs, f => f.monto);
    return { monto: cents(monto), pct: parte(monto, total), kg: uno(suma(xs, f => f.kg)), precio_kg: porKg(suma(pesadas, f => f.monto), suma(pesadas, f => f.kg)) };
  };
  const { monto, kg, precio_kg } = linea(filas);
  return { monto, kg, precio_kg, kg_sin_precio: uno(suma(filas.filter(f => !(f.monto > 0)), f => f.kg)),
    sin_pagar: cents(suma(filas.filter(f => f.pago === 'pending'), f => f.monto)), pagado_en_parte: cents(suma(filas.filter(f => f.pago === 'partial'), f => f.monto)),
    ingresos: hay(ingresos) ? cents(ingresos) : null, diferencia: hay(ingresos) ? cents(n0(ingresos) - monto) : null,
    clientes: lista(sumarPor(filas, f => f.cliente), linea), productos: lista(sumarPor(filas, f => f.producto, claveProducto), linea) };
}

function comprasDelAnio(compras, historia, personas, anio) {
  const nombres = new Map((personas || []).map(p => [p.id, p.name])), delAnio = c => String(c.purchase_date || '').slice(0, 4) === String(anio);
  const fila = (c, nombre) => ({ nombre: nombre || 'Sin proveedor', monto: n0(c.total), precio: hay(c.total), kg: n0(c.kg), estado: c.coffee_state });
  const filas = unirNombres([...(compras || []).filter(delAnio).map(c => fila(c, nombres.get(c.farmer_id || c.buyer_id))), ...(historia || []).filter(delAnio).map(h => fila(h, h.supplier_name))]);
  if (!filas.length) return null;
  const total = suma(filas, f => f.monto);
  const de = (xs, estado) => {
    const ys = xs.filter(f => f.estado === estado), con = ys.filter(f => f.precio);
    return { kg: uno(suma(ys, f => f.kg)), precio_kg: porKg(suma(con, f => f.monto), suma(con, f => f.kg)) };
  };
  const linea = xs => {
    const p = de(xs, 'parchment'), c = de(xs, 'cherry'), monto = suma(xs, f => f.monto);
    return { monto: cents(monto), pct: parte(monto, total), kg_pergamino: p.kg, precio_pergamino: p.precio_kg, kg_cerezo: c.kg, precio_cerezo: c.precio_kg };
  };
  const grupos = sumarPor(filas, f => f.nombre), montos = grupos.map(g => suma(g.filas, f => f.monto)).sort((a, b) => b - a);
  const { pct, ...todo } = linea(filas);
  return { ...todo, sin_precio: filas.filter(f => !f.precio).length, proveedores_total: grupos.length, cinco_pct: grupos.length > 5 ? parte(suma(montos.slice(0, 5), m => m), total) : null,
    proveedores: lista(grupos, linea) };
}

// `year`: the answer of healthYear. `datos`: the raw data of costo-lote.js (loadData).
function resumenAnio(year, datos) {
  if (!year || !year.anio || !datos) return null;
  return { ventas: ventasDelAnio(datos.items, year.anio, year.total && year.total.ventas), compras: comprasDelAnio(datos.purchases, datos.history, datos.parties, year.anio) };
}

module.exports = { resumenAnio, ventasDelAnio, comprasDelAnio, sinTamano };
