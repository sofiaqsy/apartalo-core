// Salud → Año: Ventas and Compras of the year. Invented names and amounts.
const { resumenAnio, sinTamano } = require('../../core/services/resumen-anio');

const G = { unit: 'g', pack_size: 250, price_cents: 2000 };
const item = (cliente, producto, kg, soles, o = {}) => ({ unit: 'kg', quantity: kg, pack_size: 1, line_total_cents: soles * 100, product_name: producto, products: G,
  orders: { created_at: '2026-05-10T15:00:00Z', status: 'delivered', payment_status: 'paid', customer_name: cliente, subtotal_cents: soles * 100, discount_cents: 0, ...o } });
const items = [
  item('Café Luna', 'Mezcla – 1kg', 10, 400), item('cafe  luna', 'Mezcla 1 Kg (grano)', 5, 200, { payment_status: 'pending' }),
  item('Bodega Sol', 'Verde', 20, 500, { discount_cents: 5000 }), item('Bodega Sol', 'Mezcla – 250g', 4, 0),
  item('Bodega Sol', 'Verde', 99, 999, { status: 'cancelled' }), item('Bodega Sol', 'Verde', 99, 999, { created_at: '2026-01-01T03:00:00Z' }), // still 2025 in Lima
  { ...item('Bodega Sol', 'Esencia – 50ml', 1, 30), unit: 'ml', products: { unit: 'ml' } },
];
const parties = [{ id: 'P1', name: 'Ana Prado' }];
const purchases = [{ purchase_date: '2026-11-02', farmer_id: 'P1', total: 300, kg: 20, coffee_state: 'parchment' }, { purchase_date: '2026-11-03', buyer_id: 'P9', total: null, kg: 7, coffee_state: 'parchment' }];
const history = [{ purchase_date: '2026-03-01', supplier_name: 'Ana Prado Ruiz', total: 100, kg: 5, coffee_state: 'parchment' }, { purchase_date: '2026-03-01', supplier_name: 'Beto', total: 60, kg: 20, coffee_state: 'cherry' },
  { purchase_date: '2025-03-01', supplier_name: 'Beto', total: 999, kg: 20, coffee_state: 'cherry' }];
const datos = { items, parties, purchases, history }, r = resumenAnio({ anio: 2026, total: { ventas: 1500 } }, datos);

describe('ventas', () => {
  test('the pedidos of the year less their discount, against the bank', () => {
    expect(r.ventas).toMatchObject({ monto: 1080, kg: 39, ingresos: 1500, diferencia: 420, sin_pagar: 200, pagado_en_parte: 0 });
  });
  test('coffee at S/ 0 and what is not sold by weight stay out of the price per kilo', () => {
    expect(r.ventas.kg_sin_precio).toBe(4);
    expect(r.ventas.precio_kg).toBe(30); // (400 + 200 + 450) ÷ 35
  });
  test('one customer and one product per name, the biggest first', () => {
    expect(r.ventas.clientes).toEqual([{ nombre: 'Café Luna', monto: 600, pct: 55.6, kg: 15, precio_kg: 40 }, { nombre: 'Bodega Sol', monto: 480, pct: 44.4, kg: 24, precio_kg: 22.5 }]);
    expect(r.ventas.productos.map(p => [p.nombre, p.monto, p.kg])).toEqual([['Mezcla', 600, 19], ['Verde', 450, 20], ['Esencia', 30, 0]]);
    expect(r.ventas.productos[2].precio_kg).toBeNull();
  });
  test('the size leaves the name, the rest stays', () => {
    expect(['Mezcla – 1kg', 'Mezcla 250g molido', 'Mezcla 1Kg (grano)', 'Pack x3: A, B', '250g'].map(sinTamano)).toEqual(['Mezcla', 'Mezcla', 'Mezcla', 'Pack x3: A, B', '250g']);
  });
  test('a product with Café in front, ground or whole, is the same one; a name all in capitals gives way', () => {
    const v = resumenAnio({ anio: 2026, total: {} }, { items: [item('LA LUNA', 'Cafe mezcla molido 1 Kg', 1, 90), item('La Luna', 'Mezcla – 1kg', 1, 100), item('La Luna', 'CAFÉ EN GRANO VERDE', 1, 20), item('La Luna', 'Cafe 250g grano', 1, 5)] }).ventas;
    expect(v.productos.map(p => [p.nombre, p.monto])).toEqual([['Mezcla', 190], ['CAFÉ EN GRANO VERDE', 20], ['Cafe', 5]]);
    expect(v.clientes).toEqual([expect.objectContaining({ nombre: 'La Luna', monto: 215 })]);
    expect(v.diferencia).toBeNull();
  });
  test('ten lines and Otros add up to the total', () => {
    const v = resumenAnio({ anio: 2026, total: { ventas: 0 } }, { items: Array.from({ length: 14 }, (_, i) => item(`Cliente ${i}`, 'Mezcla', 1, 10 + i)) }).ventas;
    expect(v.clientes).toHaveLength(11);
    expect(v.clientes[10]).toMatchObject({ nombre: 'Otros (4)', monto: 46 });
    expect(v.clientes.reduce((s, c) => s + c.monto, 0)).toBe(v.monto);
  });
});

describe('compras', () => {
  test('app and sheet together, a short name joined, parchment and cherry apart', () => {
    expect(r.compras).toMatchObject({ monto: 460, kg_pergamino: 32, precio_pergamino: 16, kg_cerezo: 20, precio_cerezo: 3, sin_precio: 1, proveedores_total: 3, cinco_pct: null });
    expect(r.compras.proveedores[0]).toEqual({ nombre: 'Ana Prado Ruiz', monto: 400, pct: 87, kg_pergamino: 25, precio_pergamino: 16, kg_cerezo: 0, precio_cerezo: null });
    expect(r.compras.proveedores[2]).toMatchObject({ nombre: 'Sin proveedor', monto: 0, kg_pergamino: 7, precio_pergamino: null });
  });
  test('a year without records shows nothing', () => {
    expect(resumenAnio({ anio: 2024, total: { ventas: 5 } }, datos)).toEqual({ ventas: null, compras: null });
    expect(resumenAnio({ anio: 2026 }, null)).toBeNull();
  });
});
