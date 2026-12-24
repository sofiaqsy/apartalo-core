const { puedeAgregar, precioUnitarioCents, nombreDeLinea } = require('../../core/services/agregar-producto');

describe('Agregar producto in the order detail', () => {
  test('only a pending order takes new products', () => {
    expect(puedeAgregar('pending')).toBe(true);
    expect(puedeAgregar('confirmed')).toBe(false);
    expect(puedeAgregar('cancelled')).toBe(false);
    expect(puedeAgregar(null)).toBe(false);
  });

  test('price: the customer price first, then wholesale from the minimum, then the presentation, then the product', () => {
    const presentacion = { price_cents: 4000, b2b_price_cents: 3500, min_order_qty: 10 };
    const producto = { price_cents: 5000 };
    expect(precioUnitarioCents({ precioCliente: 3000, presentacion, producto, cantidad: 1 })).toBe(3000);
    expect(precioUnitarioCents({ precioCliente: 0, presentacion, producto, cantidad: 10 })).toBe(3500);
    expect(precioUnitarioCents({ precioCliente: 0, presentacion, producto, cantidad: 3 })).toBe(4000);
    expect(precioUnitarioCents({ precioCliente: 0, presentacion: null, producto, cantidad: 3 })).toBe(5000);
  });

  test('the line keeps the name the app shows, or the product name', () => {
    expect(nombreDeLinea('Planta demo – Maceta #15', { name: 'Planta demo' })).toBe('Planta demo – Maceta #15');
    expect(nombreDeLinea('  ', { name: 'Planta demo' })).toBe('Planta demo');
  });
});
