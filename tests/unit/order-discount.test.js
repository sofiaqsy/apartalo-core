// The discount of a web order stays in its total (7 Dec 2026): Brittany's order is S/ 180 + S/ 12 envío - S/ 36
// descuento = S/ 156. Changing the delivery cost or a quantity used to drop the discount (S/ 192).
jest.mock('axios');
const axios = require('axios');
const { updateOrderShipping, updateOrderItem } = require('../../core/services/supabase-service');

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://db.example';
  jest.clearAllMocks();
  axios.patch.mockImplementation(async (url, body) => ({ data: [body] }));
});

test('a new delivery cost keeps the discount', async () => {
  axios.get.mockResolvedValue({ data: [{ id: 'o1', subtotal_cents: 18000, discount_cents: 3600 }] });
  await updateOrderShipping('ORD-1', 1500);
  expect(axios.get.mock.calls[0][0]).toContain('discount_cents');
  expect(axios.patch.mock.calls[0][1]).toEqual({ shipping_cents: 1500, total_cents: 18000 + 1500 - 3600 });
});

test('a new quantity keeps the discount, never more than the products', async () => {
  axios.get.mockImplementation(async url => {
    if (url.includes('/orders?')) return { data: [{ id: 'o1', subtotal_cents: 18000, shipping_cents: 1200, discount_cents: 3600 }] };
    return { data: [{ id: 'i1', unit_price_cents: 6000, quantity: 3, line_total_cents: 18000 }] };
  });
  const r = await updateOrderItem('ORD-1', { presentacionId: 'p1', cantidad: 2 });
  expect(r).toEqual({ subtotal: 120, total: 120 + 12 - 36 });
});

test('an order without discount is as before', async () => {
  axios.get.mockResolvedValue({ data: [{ id: 'o1', subtotal_cents: 18000 }] });
  await updateOrderShipping('ORD-2', 1200);
  expect(axios.patch.mock.calls[0][1]).toEqual({ shipping_cents: 1200, total_cents: 19200 });
});
