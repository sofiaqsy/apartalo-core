// Bank history matched with its records (General Manager, 15 Dec 2026).
const { emparejar, historiaDelBanco } = require('../../core/services/historia-banco');
const l = (id, fecha, monto, operacion) => ({ id, fecha, monto: -monto, operacion });
const r = (fecha, monto, operacion, n) => ({ fecha, monto, operacion, n });
const ver = m => Object.fromEntries([...m].map(([id, x]) => [id, `${x.registro.n}:${x.como}`]));

describe('emparejar', () => {
  test('by operation number and amount, also when the sheet has another date; zeros at the start do not matter', () => {
    expect(ver(emparejar([l(1, '2026-10-16', 1479, '06000402')], [r('2026-10-14', 1479, '6000402', 'a')]))).toEqual({ 1: 'a:operacion' });
  });
  test('the same number with another amount, or months away, is not the same movement', () => {
    expect(emparejar([l(1, '2026-10-16', 50, '77')], [r('2026-10-16', 60, '77', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-10-16', 50, '77')], [r('2026-07-16', 50, '77', 'a')]).size).toBe(0);
  });
  test('two equal amounts the same day are told apart by their number', () => {
    expect(ver(emparejar([l(1, '2026-10-09', 50, '6020148'), l(2, '2026-10-09', 50, '6026126')],
      [r('2026-10-08', 50, '6026126', 'abono'), r('2026-10-08', 50, '6020148', 'lima')]))).toEqual({ 1: 'lima:operacion', 2: 'abono:operacion' });
  });
  test('without number: only when exactly one fits; with two nothing is guessed; another number never fits', () => {
    expect(ver(emparejar([l(1, '2026-10-21', 1000, '5')], [r('2026-10-23', 1000, '', 'a')]))).toEqual({ 1: 'a:monto' });
    expect(emparejar([l(1, '2026-10-21', 1000), l(2, '2026-10-22', 1000)], [r('2026-10-23', 1000, '', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-10-21', 50, '8')], [r('2026-10-21', 50, '9', 'a')]).size).toBe(0);
  });
  test('a record explains one line only, and an adelanto can name several numbers', () => {
    expect(ver(emparejar([l(1, '2026-10-22', 100, '5'), l(2, '2026-10-22', 100, '6')], [r('2026-10-22', 100, '4, 5', 'a')]))).toEqual({ 1: 'a:operacion' });
  });
});

test('reads payments, adelantos and the old compras; an adelanto part with its own payment is not counted twice', async () => {
  const t = { bank_movements: [{ id: 1, movement_date: '2026-10-22', description: 'RETIRO', amount: -2000, operation_number: '5887' }, { id: 2, movement_date: '2026-10-03', description: 'T', amount: -2480.5, operation_number: '1' }, { id: 3, movement_date: '2026-10-03', description: 'IMPUESTO ITF', amount: -5, operation_number: null }],
    payments: [{ id: 'PY-1', payment_date: '2026-10-22', amount: 2000, bank_reference: '5887', kind: 'advance', advance_part_id: 9 }, { id: 'PY-2', payment_date: '2026-10-03', amount: 5, bank_reference: null, kind: 'expense' }],
    advance_parts: [{ id: 9, advance_id: 'ADV-014', part_date: '2026-10-23', amount: 2000, bank_reference: '5887' }],
    purchase_history: [{ id: 4, purchase_date: '2026-10-03', total: 2480.5, supplier_name: 'José Luis' }] };
  const m = await historiaDelBanco({ leer: async x => t[x], cuenta: 'AC-01', desde: '2026-10-01', hasta: '2026-10-31', esCargo: d => d.startsWith('IMPUESTO') });
  expect(m.get(1).registro.pago.id).toBe('PY-1');
  expect(m.get(2).registro.pago).toEqual({ kind: 'purchase', counterparty_name: 'José Luis' });
  expect(m.has(3)).toBe(false);
});
