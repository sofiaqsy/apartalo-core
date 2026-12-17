// Pedidos by the kilo with decimals: 67.5 kg (General Manager, 17 Dec 2026). Invented prices.
jest.mock('axios');
const axios = require('axios');
const { cantidadValida } = require('../../core/services/cantidad-pedido');
const { createOrder, updateOrderItem } = require('../../core/services/supabase-service');

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://db.example';
  jest.clearAllMocks();
  axios.patch.mockImplementation(async (url, body) => ({ data: [body] }));
  axios.post.mockImplementation(async (url, body) => ({ data: [{ id: 'o1', ...body }] }));
});

test('kilos accept decimals; bags and units do not; zero never', () => {
  expect(cantidadValida(67.5, { unit: 'kg', packSize: 1 })).toBe(67.5);
  expect(cantidadValida('67.12345', { unit: 'kg', packSize: '1' })).toBe(67.123);
  expect(cantidadValida(3, { unit: 'g', packSize: 250 })).toBe(3);
  expect(() => cantidadValida(2.5, { unit: 'g', packSize: 250, nombre: 'Café' })).toThrow(/número entero/);
  expect(() => cantidadValida(2.5, { unit: 'kg', packSize: 5 })).toThrow(/número entero/);
  for (const q of [0, -1, 'x', undefined]) expect(() => cantidadValida(q, { unit: 'kg', packSize: 1 })).toThrow(/mayor que cero/);
});

const db = pres => axios.get.mockImplementation(async url => {
  if (url.includes('product_presentations')) return { data: [{ id: 'pr', stock: 0, ...pres }] };
  if (url.includes('green_lots')) return { data: [{ id: 'g1', current_kg: 100 }] };
  if (url.includes('/products')) return { data: [{ id: 'p1', green_lot_id: 'g1' }] };
  return { data: [] };
});
const item = extra => ({ productId: 'p1', productName: 'Café verde', unit: '1kg', presentacionId: 'pr', grind: 'green',
  quantity: 67.5, unitPriceCents: 2533, lineTotalCents: 170978, packSize: 1, ...extra });

test('a new pedido keeps 67.5 kg, and a bag with decimals saves nothing', async () => {
  db({ pack_size: 1, unit: 'kg' });
  await createOrder({ customer: {}, farmId: 'f', items: [item()] });
  const guardado = axios.post.mock.calls.find(c => c[0].includes('order_items'))[1];
  expect([].concat(guardado)[0]).toMatchObject({ quantity: 67.5, unit: 'kg', line_total_cents: 170978 });

  jest.clearAllMocks();
  db({ pack_size: 250, unit: 'g' });
  await expect(createOrder({ customer: {}, farmId: 'f', items: [item()] })).rejects.toMatchObject({ status: 400 });
  expect(axios.post).not.toHaveBeenCalled();
});

test('changing the quantity to 67.5 saves whole cents', async () => {
  axios.get.mockImplementation(async url => url.includes('/orders?')
    ? { data: [{ id: 'o1', subtotal_cents: 2533, shipping_cents: 0 }] }
    : { data: [{ id: 'i1', unit: 'kg', pack_size: 1, unit_price_cents: 2533, quantity: 1, line_total_cents: 2533 }] });
  expect(await updateOrderItem('ORD-1', { presentacionId: 'pr', cantidad: 67.5 })).toEqual({ subtotal: 1709.78, total: 1709.78 });
  expect(axios.patch.mock.calls[0][1]).toMatchObject({ quantity: 67.5, line_total_cents: 170978 });
});
