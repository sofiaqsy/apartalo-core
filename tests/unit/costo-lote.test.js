// Costo por lote: the business rules (General Manager, 11 Dec 2026: "all the business rules should be in the backend").
const m = require('../../core/services/costo-lote');

const blend = { unit: 'g', pack_size: 250, price_cents: 2000 };

describe('kilos sold per order line', () => {
  test('kg and 1kg lines are kilos, even when the size says 100 by mistake', () => {
    expect(m.orderItemKg({ unit: 'kg', pack_size: 1, quantity: 3 }, blend)).toBe(3);
    expect(m.orderItemKg({ unit: 'kg', pack_size: 100, quantity: 122 }, blend)).toBe(122);
    expect(m.orderItemKg({ unit: '1kg', quantity: 2 }, null)).toBe(2);
  });
  test('g lines are bags of the line size', () => {
    expect(m.orderItemKg({ unit: 'g', pack_size: 250, quantity: 4 }, blend)).toBe(1);
  });
  test('und lines are kilos when priced above 1.2 bags, bags otherwise', () => {
    expect(m.orderItemKg({ unit: 'und', quantity: 2, line_total_cents: 7000 }, blend)).toBe(2);
    expect(m.orderItemKg({ unit: 'und', quantity: 2, line_total_cents: 4000 }, blend)).toBe(0.5);
    expect(m.orderItemKg({ unit: 'unidad', quantity: 3 }, { unit: 'kg', pack_size: 1 })).toBe(3);
  });
  test('products not sold by weight count 0', () => {
    expect(m.orderItemKg({ unit: 'kg', quantity: 5 }, { unit: 'ml', pack_size: 500 })).toBe(0);
    expect(m.orderItemKg({ unit: 'und', quantity: 5 }, null)).toBe(0);
  });
});

describe('which gasto is coffee cost', () => {
  const buckets = [{ id: 1, category: 'Gas', bucket: 'tueste', set_at: '2026-12-11' }, { id: 2, category: 'Gas', bucket: 'operativo', set_at: '2026-12-01' }];
  const roles = [{ id: 1, party_id: 'P-0045', bucket: 'tueste', set_at: '2026-12-11' }];
  test('the latest row of a category counts; only the coffee cost centre and never an investment', () => {
    expect(m.expenseBucket({ cost_centre: 'coffee', category: 'Gas' }, buckets, roles)).toBe('tueste');
    expect(m.expenseBucket({ cost_centre: 'farm', category: 'Gas' }, buckets, roles)).toBe('operativo');
    expect(m.expenseBucket({ cost_centre: 'coffee', category: 'Gas', is_investment: true }, buckets, roles)).toBe('operativo');
    expect(m.expenseBucket({ cost_centre: 'coffee', category: 'Otros' }, buckets, roles)).toBe('operativo');
  });
  test('a sueldo goes by its person (the roaster is roasting cost)', () => {
    expect(m.expenseBucket({ cost_centre: 'coffee', category: 'Personal', supplier_party_id: 'P-0045' }, buckets, roles)).toBe('tueste');
    expect(m.expenseBucket({ cost_centre: 'coffee', category: 'Personal', supplier_party_id: 'P-0044' }, buckets, roles)).toBe('operativo');
  });
});

// One lot of 100 kg green bought before the app at S/ 16 per kg of parchment (→ S/ 20 green), one app compra of
// 50 kg parchment (40 kg green) for S/ 1,000, one roast in November and sales in November.
function datos(extra = {}) {
  return {
    lots: [{ id: 'L1', lot_code: 'L-1', current_kg: 60, initial_kg: 140, arrived_at: '2026-11-01', cost_cents_per_kg: null }],
    history: [{ purchase_date: '2026-10-15', coffee_state: 'parchment', kg: 100, total: 1600 }],
    estimates: [{ id: 1, green_lot_id: 'L1', green_kg: 40, delivery_id: 'DL-1', created_at: '2026-11-05T15:00:00Z' },
      { id: 2, green_lot_id: 'L1', green_kg: 10, delivery_id: 'DL-2', created_at: '2026-11-05T15:00:00Z' }],
    purchases: [{ id: 'PU-1', delivery_id: 'DL-1', total: 1000, kg: 50, purchase_date: '2026-11-05', coffee_state: 'parchment' }],
    roasts: [{ id: 'R1', green_lot_id: 'L1', green_in_kg: 50, roasted_out_kg: 40, roasted_at: '2026-11-10T15:00:00Z' }],
    expenses: [{ amount: 200, expense_date: '2026-11-10', status: 'recorded', cost_centre: 'coffee', category: 'Gas' },
      { amount: 100, expense_date: '2026-11-10', status: 'recorded', cost_centre: 'venue', category: 'Luz' }],
    buckets: [{ id: 1, category: 'Gas', bucket: 'tueste', set_at: '2026-12-11' }],
    roles: [], openingCosts: [], products: [{ id: 'P1', name: 'Blend', unit: 'g', pack_size: 250, price_cents: 2000, status: 'active', green_lot_id: 'L1' }],
    items: [{ unit: 'kg', pack_size: 1, quantity: 10, orders: { created_at: '2026-11-20T15:00:00Z', status: 'delivered' }, products: blend },
      { unit: 'kg', pack_size: 1, quantity: 99, orders: { created_at: '2026-11-20T15:00:00Z', status: 'cancelled' }, products: blend }],
    ...extra,
  };
}

describe('cost per lot and cost of sales', () => {
  test('lot: coffee before the app at the sheet price ÷ 0.8, plus the priced compras; unpriced green stays out', () => {
    const calc = m.costCalculator(datos(), { today: '2026-12-11' });
    const [l] = calc.lotCosts();
    expect(l.opening_kg).toBe(90);              // 140 − 50 estimated from the app
    expect(l.opening_cost_per_kg).toBe(20);     // 16 ÷ 0.8
    expect(l.opening_source).toBe('hoja de compras');
    expect(l.unpriced_green_kg).toBe(10);
    expect(l.cost_per_kg).toBe(21.54);          // (90 × 20 + 1000) ÷ (90 + 40)
    expect(l.roasted_cost_per_kg).toBe(31.93);  // (50 × 21.54 + 40 × 200/40) ÷ 40
  });
  test('owners can set the cost of the coffee before the app; the latest counts', () => {
    const calc = m.costCalculator(datos({ openingCosts: [{ id: 1, green_lot_id: 'L1', cost_per_kg: 25, set_at: '2026-12-01' },
      { id: 2, green_lot_id: 'L1', cost_per_kg: 21, set_at: '2026-12-02' }] }), { today: '2026-12-11' });
    const [l] = calc.lotCosts();
    expect(l.opening_cost_per_kg).toBe(21);
    expect(l.opening_source).toBe('dueños');
  });
  test('a month: kg sold × the roasted cost of that month and the month before; cancelled orders do not count', () => {
    const calc = m.costCalculator(datos(), { today: '2026-12-11' });
    const c = calc.costsMonth('2026-11-01');
    expect(c.kg_vendidos).toBe(10);
    expect(c.costo_kg_tostado).toBe(31.93);
    expect(c.costo_estimado).toBe(false);
    expect(c.costo_ventas).toBe(319.3);
    expect(c.gastos_al_costo).toBe(200);        // the Gas went into the coffee cost
    expect(c.gastos_operativos_netos).toBe(100); // the rest
  });
  test('without roasts the month is estimated from the parchment price; with nothing at all it has no cost', () => {
    const d = datos({ roasts: [], items: [{ unit: 'kg', quantity: 2, orders: { created_at: '2026-10-20T15:00:00Z', status: 'delivered' }, products: blend }] });
    expect(m.costCalculator(d, { today: '2026-12-11' }).costsMonth('2026-10-01')).toMatchObject({ costo_ventas: null, lineas_sin_costo: 1 });
    const d2 = datos({ items: [{ unit: 'kg', quantity: 2, orders: { created_at: '2026-10-20T15:00:00Z', status: 'delivered' }, products: blend }] });
    d2.roasts[0].roasted_at = '2026-12-01T15:00:00Z';
    const c = m.costCalculator(d2, { today: '2026-12-11' }).costsMonth('2026-10-01');
    expect(c.costo_estimado).toBe(true);
    expect(c.costo_kg_tostado).toBe(25);         // 16 ÷ 0.8 ÷ (40 / 50)
    expect(c.costo_ventas).toBe(50);
  });
});

describe('margins, month, year and the Café tab', () => {
  const calc = m.costCalculator(datos(), { today: '2026-12-11' });
  test('the month adds the margins and no longer misses the cost per lot', () => {
    const r = m.healthMonth({ mes: '2026-11-01', flujos: { ventas: 500 }, anterior: { ventas: 0 }, faltan: ['costo por lote', 'activos'] }, calc);
    expect(r.costos).toMatchObject({ costo_ventas: 319.3, utilidad_bruta: 180.7, margen_bruto: 36.1, ebitda: 80.7, margen_ebitda: 16.1 });
    expect(r.faltan).toEqual(['activos']);
  });
  test('the year adds only the months with a cost and says from when', () => {
    const r = m.healthYear({ meses: [{ mes: '2026-10-01', ventas: 80 }, { mes: '2026-11-01', ventas: 500 }] }, calc);
    expect(r.costos).toMatchObject({ costo_ventas: 319.3, ventas_con_costo: 500, margen_bruto: 36.1, costos_desde: '2026-11-01', meses_sin_costo: 1 });
  });
  test('Café: the lot value and the product margin', () => {
    const c = m.coffee(datos(), calc);
    expect(c.lotes[0]).toMatchObject({ lote: 'L-1', valor: 1292.4, costo_kg_tostado: 31.93 });
    expect(c.productos[0]).toMatchObject({ producto: 'Blend', costo: 7.98, margen: 60.1 });
    expect(c.historial).toMatchObject({ compras: 1, sin_precio: 0 });
  });
});

describe('reading the data', () => {
  test('reads every table of the business with the server key, 1000 rows at a time', async () => {
    const fetchImpl = jest.fn(async (url, opts) => ({ ok: true, json: async () => (url.startsWith('https://db/rest/v1/order_items') && opts.headers.Range === '0-999' ? new Array(1000).fill({}) : []) }));
    const d = await m.loadData('farm-1', { fetchImpl, url: 'https://db', key: 'k' });
    expect(d.items).toHaveLength(1000);
    expect(fetchImpl.mock.calls.filter(([u]) => u.includes('order_items'))).toHaveLength(2);
    expect(fetchImpl.mock.calls.every(([u, o]) => o.headers.Authorization === 'Bearer k' && /=eq\.farm-1/.test(u))).toBe(true);
  });
  test('Lima dates', () => {
    expect(m.limaDate('2026-12-01T03:00:00Z')).toBe('2026-11-30');
    expect(m.todayLima(Date.parse('2026-12-11T04:00:00Z'))).toBe('2026-12-10');
  });
});

describe('depreciation, operating profit and ROA (assets of fincas 0112)', () => {
  const camioneta = { id: 'AF-2', kind: 'vehicle', purchase_date: '2026-01-01', cost: 20000, useful_life_years: 5, residual_value: 0, status: 'active' };
  const tostadora = { id: 'AF-1', kind: 'machinery', purchase_date: '2026-09-01', cost: 30000, useful_life_years: 5, residual_value: 5000, status: 'active' };
  test('the same rule as Configurar: full months since the purchase; land does not depreciate; a retired asset stops', () => {
    expect(m.assetDepreciation(camioneta, '2026-12-11')).toBe(3666.67);
    expect(m.assetDepreciation(tostadora, '2026-12-11')).toBe(1250);
    expect(m.assetDepreciation({ ...camioneta, kind: 'land' }, '2026-12-11')).toBe(0);
    expect(m.assetDepreciation({ ...camioneta, retired_on: '2026-03-01' }, '2026-12-11')).toBe(666.67);
    expect(m.assetDepreciation(camioneta, '2040-01-01')).toBe(20000);
  });
  test('a month carries its depreciation and loan interest; utilidad operativa = EBITDA − depreciación', () => {
    const calc = m.costCalculator(datos({ assets: [camioneta], loanPayments: [{ payment_date: '2026-11-15', interest: 50, status: 'recorded' }] }), { today: '2026-12-11' });
    const r = m.healthMonth({ mes: '2026-11-01', flujos: { ventas: 500 }, anterior: {}, faltan: [] }, calc);
    expect(r.costos).toMatchObject({ depreciacion: 333.34, intereses: 50, ebitda: 80.7, utilidad_operativa: -252.64, utilidad_antes_impuestos: -302.64 });
  });
  test('the year adds them up and gives ROA before taxes over bank, green coffee and assets', () => {
    const calc = m.costCalculator(datos({ assets: [camioneta] }), { today: '2026-12-11' });
    const r = m.healthYear({ anio: 2026, efectivo: 1000, meses: [{ mes: '2026-11-01', ventas: 500 }] }, calc);
    expect(r.costos.activos).toEqual({ banco: 1000, cafe_verde: 1292.4, activos_fijos: 16333.33, total: 18625.73 });
    expect(r.costos.utilidad_operativa).toBe(-252.64); // months take 333.33 or 333.34, so the total is exact
    expect(r.costos.roa_antes_impuestos).toBe(-1.4);
  });
});

describe('impuesto a la renta, utilidad neta, ROE and the value of the company (fincas 0115)', () => {
  test('the tax depends on the regime: profit × rate (nothing on a loss), sales × rate for RER, 0 for Nuevo RUS', () => {
    expect(m.taxFor(1000, 5000, { regimen: 'mype', tasa_renta: 10 })).toBe(100);
    expect(m.taxFor(-1000, 5000, { regimen: 'general', tasa_renta: 29.5 })).toBe(0);
    expect(m.taxFor(1000, 5000, { regimen: 'rer', tasa_renta: 1.5 })).toBe(75);
    expect(m.taxFor(1000, 5000, { regimen: 'nrus', tasa_renta: 0 })).toBe(0);
    expect(m.taxFor(1000, 5000, null)).toBeNull();
  });
  test('the year: utilidad neta, ROA, ROE over the opening equity and EBITDA × multiple; the latest assumptions count', () => {
    const calc = m.costCalculator(datos({ assumptions: [
      { id: 1, regimen: 'general', tasa_renta: 29.5, multiplo: 3, aproximado: true, set_at: '2026-12-01' },
      { id: 2, regimen: 'mype', tasa_renta: 10, multiplo: 4, aproximado: true, set_at: '2026-12-11' }],
    equity: [{ id: 1, opening_date: '2026-01-01', capital: 1000, retained_earnings: 0, notes: 'Aproximado. x', set_at: '2026-12-11' }] }), { today: '2026-12-11' });
    const r = m.healthYear({ anio: 2026, efectivo: 1000, meses: [{ mes: '2026-11-01', ventas: 500 }] }, calc);
    expect(r.costos).toMatchObject({ utilidad_antes_impuestos: 80.7, impuesto_renta: 8.07, utilidad_neta: 72.63, roe: 7.3, valor_empresa: 322.8 });
    expect(r.supuestos).toMatchObject({ regimen: 'mype', tasa_renta: 10, multiplo: 4, aproximado: true });
    expect(r.patrimonio).toMatchObject({ total: 1000, aproximado: true });
  });
  test('without assumptions nothing is invented', () => {
    const r = m.healthYear({ anio: 2026, efectivo: 1000, meses: [{ mes: '2026-11-01', ventas: 500 }] }, m.costCalculator(datos(), { today: '2026-12-11' }));
    expect(r.costos.utilidad_neta).toBeUndefined();
    expect(r.costos.valor_empresa).toBeUndefined();
    expect(r.supuestos).toBeNull();
  });
});
