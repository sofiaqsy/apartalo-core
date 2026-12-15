// Salud: a month's bank movements with their category (General Manager, 15 Dec 2026).
const mm = require('../../core/services/movimientos-mes');

const linea = o => ({ id: 1, movement_date: '2026-11-05', description: 'YAPE', amount: -50, match_status: 'matched', order_id: null, ...o });

describe('category of a bank line', () => {
  test('comes from the record it is matched with', () => {
    expect(mm.categoria(linea(), { pago: { kind: 'expense' }, gasto: { category: 'Combustible' } })).toBe('Gasto · Combustible');
    expect(mm.categoria(linea(), { pago: { kind: 'expense' }, gasto: { category: 'Construcción', is_investment: true } })).toBe('Inversión · Construcción');
    expect(mm.categoria(linea(), { pago: { kind: 'purchase' } })).toBe('Compra de café');
    expect(mm.categoria(linea(), { pago: { kind: 'transfer' } })).toBe('Retiro a caja');
    expect(mm.categoria(linea({ amount: 50, order_id: 'o1' }))).toBe('Venta');
    expect(mm.categoria(linea({ amount: 50 }), { pago: { kind: 'other' }, aporte: { contributor: 'X' } })).toBe('Aporte de los dueños');
  });
  test('one payment for several gastos: their category when it is the same, if not Varios gastos', () => {
    const pago = { kind: 'pay' };
    expect(mm.categoria(linea(), { pago, partes: [{ category: 'Insumos' }, { category: 'Insumos' }] })).toBe('Gasto · Insumos');
    expect(mm.categoria(linea(), { pago, partes: [{ category: 'Insumos' }, { category: 'Gas' }] })).toBe('Varios gastos');
    expect(mm.categoria(linea(), { pago, partes: [] })).toBe('Varios gastos');
  });
  test('the bank\'s charges by their text; a line with no match is never guessed', () => {
    expect(mm.categoria(linea({ description: 'IMPUESTO ITF', match_status: 'unmatched' }))).toBe('Impuesto ITF');
    expect(mm.categoria(linea({ description: 'COM.MANTENIM', match_status: 'unmatched' }))).toBe('Comisión del banco');
    expect(mm.categoria(linea({ match_status: 'unmatched' }))).toBe('Salida por identificar');
    expect(mm.categoria(linea({ match_status: 'unmatched', amount: 5 }))).toBe('Ingreso por identificar');
    expect(mm.categoria(linea({ match_status: 'ignored' }))).toBe('Historia, sin categoría');
  });
});

test('the month: names, totals equal to the lines, and it goes on without the customers', async () => {
  const tablas = {
    bank_movements: [linea({ id: 1 }), linea({ id: 2, amount: 120.5, order_id: 'o1' }), linea({ id: 3, amount: -0.1, description: 'IMPUESTO ITF', match_status: 'unmatched' }), linea({ id: 4, amount: -20 })],
    payments: [{ id: 'PY-1', bank_movement_id: 1, kind: 'expense', expense_id: 'EX-1' }, { id: 'PY-4', bank_movement_id: 4, kind: 'expense', expense_id: 'EX-1' }],
    expenses: [{ id: 'EX-1', category: 'Gas', description: 'balón', supplier_party_id: 'P-1' }], parties: [{ id: 'P-1', name: 'Grifo' }],
  };
  const urls = [];
  const db = async path => { urls.push(decodeURIComponent(path)); return { ok: true, data: tablas[path.split('?')[0]] || [] }; };
  const r = await mm.movimientosMes({ db, farmId: 'f', mes: '2026-11', pedidosPorIds: async () => { throw new Error('x'); } });
  expect(urls[0]).toMatch(/movement_date.gte.2026-11-01,movement_date.lte.2026-11-30/);
  expect(r.entro).toBe(120.5);
  expect(r.salio).toBe(70.1);
  expect(r.categorias).toEqual([
    { categoria: 'Venta', sentido: 'entro', movimientos: 1, total: 120.5 },
    { categoria: 'Gasto · Gas', sentido: 'salio', movimientos: 2, total: 70 },
    { categoria: 'Impuesto ITF', sentido: 'salio', movimientos: 1, total: 0.1 }]);
  expect(r.filas[0].detalle).toBe('Grifo · balón');
});

test('a payment for several gastos names each one', async () => {
  const tablas = { bank_movements: [linea({ id: 1, amount: -100 })], payments: [{ id: 'PY-1', bank_movement_id: 1, kind: 'pay', expense_id: null, party_id: 'P-1' }],
    expense_settlements: [{ id: 1, payment_id: 'PY-1', expense_id: 'EX-1' }, { id: 2, payment_id: 'PY-1', expense_id: 'EX-2' }],
    expenses: [{ id: 'EX-1', category: 'Insumos', description: 'abono' }, { id: 'EX-2', category: 'Transporte' }], parties: [{ id: 'P-1', name: 'Agro' }] };
  const r = await mm.movimientosMes({ db: async p => ({ ok: true, data: tablas[p.split('?')[0]] || [] }), farmId: 'f', mes: '2026-11' });
  expect(r.filas[0]).toMatchObject({ categoria: 'Varios gastos', detalle: 'Agro · Insumos (abono) + Transporte' });
});

describe('adelantos: closed or open today', () => {
  test('closed when nothing is left; open says how much; a cancelled one has no state', () => {
    expect(mm.estadoAdelanto({ id: 'ADV-016', open_balance: '0.00' })).toEqual({ adelanto: 'ADV-016', estado: 'Cerrado', queda: 0 });
    expect(mm.estadoAdelanto({ id: 'ADV-013', open_balance: '350.00' })).toEqual({ adelanto: 'ADV-013', estado: 'Abierto', queda: 350 });
    expect(mm.estadoAdelanto(undefined)).toBeNull();
  });
  test('found through the part the payment paid; other lines have no state', async () => {
    const tablas = { bank_movements: [linea({ id: 1, amount: -350 }), linea({ id: 2 })],
      payments: [{ id: 'PY-1', bank_movement_id: 1, kind: 'advance', advance_part_id: 7 }, { id: 'PY-2', bank_movement_id: 2, kind: 'purchase' }],
      advance_parts: [{ id: 7, advance_id: 'ADV-013' }], advance_balances: [{ id: 'ADV-013', open_balance: 350 }] };
    const r = await mm.movimientosMes({ db: async p => ({ ok: true, data: tablas[p.split('?')[0]] || [] }), farmId: 'f', mes: '2026-11' });
    expect(r.filas[0]).toMatchObject({ categoria: 'Adelanto a proveedor', adelanto: 'ADV-013', estado: 'Abierto', queda: 350 });
    expect(r.filas[1].estado).toBeUndefined();
  });
});
