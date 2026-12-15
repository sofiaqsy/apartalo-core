// Bank history matched with its records (General Manager, 15 Dec 2026).
const { emparejar, historiaDelBanco } = require('../../core/services/historia-banco');
const l = (id, fecha, monto, operacion) => ({ id, fecha, monto: -monto, operacion });
const r = (fecha, monto, operacion, n) => ({ fecha, monto, operacion, n });
const ver = m => Object.fromEntries([...m].map(([id, x]) => [id, `${x.registro.n}:${x.como}`]));

describe('emparejar', () => {
  test('by operation number and amount, also when the sheet has another date; zeros at the start do not matter', () => {
    expect(ver(emparejar([l(1, '2026-05-16', 444, '01111402')], [r('2026-05-14', 444, '1111402', 'a')]))).toEqual({ 1: 'a:operacion' });
  });
  test('the PDF statement prints only the last 6 digits, and its zeros at the start are lost when saved', () => {
    expect(ver(emparejar([l(1, '2026-05-01', 75, '123456'), l(2, '2026-05-02', 25, '12345'), l(3, '2026-05-02', 50, '999999')],
      [r('2026-05-02', 75, '7123456', 'a'), r('2026-05-02', 25, '7012345', 'b'), r('2026-05-02', 50, '7444555', 'c')]))).toEqual({ 1: 'a:operacion', 2: 'b:operacion' });
  });
  test('the same number with another amount, or months away, is not the same movement', () => {
    expect(emparejar([l(1, '2026-05-16', 50, '77')], [r('2026-05-16', 60, '77', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-05-16', 50, '77')], [r('2026-02-16', 50, '77', 'a')]).size).toBe(0);
  });
  test('two equal amounts the same day are told apart by their number', () => {
    expect(ver(emparejar([l(1, '2026-05-09', 50, '7222001'), l(2, '2026-05-09', 50, '7222002')],
      [r('2026-05-08', 50, '7222002', 'dos'), r('2026-05-08', 50, '7222001', 'uno')]))).toEqual({ 1: 'uno:operacion', 2: 'dos:operacion' });
  });
  test('without number: only when exactly one fits; with two nothing is guessed; another number never fits', () => {
    expect(ver(emparejar([l(1, '2026-05-21', 800, '5')], [r('2026-05-23', 800, '', 'a')]))).toEqual({ 1: 'a:monto' });
    expect(emparejar([l(1, '2026-05-21', 800), l(2, '2026-05-22', 800)], [r('2026-05-23', 800, '', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-05-21', 50, '8')], [r('2026-05-21', 50, '9', 'a')]).size).toBe(0);
  });
  test('a record explains one line only, and an adelanto can name several numbers', () => {
    expect(ver(emparejar([l(1, '2026-05-22', 100, '5'), l(2, '2026-05-22', 100, '6')], [r('2026-05-22', 100, '4, 5', 'a')]))).toEqual({ 1: 'a:operacion' });
  });
});

test('reads payments, adelantos and the old compras; an adelanto part with its own payment is not counted twice, and a cancelled adelanto never counts', async () => {
  const t = { bank_movements: [{ id: 1, movement_date: '2026-05-22', description: 'RETIRO', amount: -700, operation_number: '4321' }, { id: 2, movement_date: '2026-05-03', description: 'T', amount: -333.5, operation_number: '1' }, { id: 3, movement_date: '2026-05-03', description: 'IMPUESTO ITF', amount: -5, operation_number: null }],
    payments: [{ id: 'PY-1', payment_date: '2026-05-22', amount: 700, bank_reference: '4321', kind: 'advance', advance_part_id: 9 }, { id: 'PY-2', payment_date: '2026-05-03', amount: 5, bank_reference: null, kind: 'expense' }],
    advance_parts: [{ id: 9, advance_id: 'ADV-902', part_date: '2026-05-23', amount: 700, bank_reference: '4321' }, { id: 8, advance_id: 'ADV-901', part_date: '2026-05-23', amount: 700, bank_reference: '4321' }],
    advances: [{ id: 'ADV-901' }],
    purchase_history: [{ id: 4, purchase_date: '2026-05-03', total: 333.5, supplier_name: 'Proveedor A' }] };
  const m = await historiaDelBanco({ leer: async x => t[x], cuenta: 'AC-01', desde: '2026-05-01', hasta: '2026-05-31', esCargo: d => d.startsWith('IMPUESTO') });
  expect(m.get(1).registro.pago.id).toBe('PY-1');
  expect(m.get(2).registro.pago).toEqual({ kind: 'purchase', counterparty_name: 'Proveedor A' });
  expect(m.has(3)).toBe(false);
});
