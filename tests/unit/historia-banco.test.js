// Bank history matched with its records (General Manager, 15 Dec 2026).
const { emparejar, registrosDeCompras, historiaDelBanco } = require('../../core/services/historia-banco');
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
    expect(emparejar([l(1, '2026-05-22', 800), l(2, '2026-05-22', 800)], [r('2026-05-23', 800, '', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-05-21', 50, '8')], [r('2026-05-21', 50, '9', 'a')]).size).toBe(0);
  });
  test('the nearest day first; equal payments of one day one each; a record paid with two transfers of the same day', () => {
    expect(ver(emparejar([l(1, '2026-05-01', 90, '1'), l(2, '2026-05-03', 90, '2')], [r('2026-05-02', 90, '', 'a'), r('2026-05-04', 90, '', 'b')]))).toEqual({});
    expect(ver(emparejar([l(1, '2026-05-01', 90, '1'), l(2, '2026-05-04', 90, '2')], [r('2026-05-02', 90, '', 'a'), r('2026-05-04', 90, '', 'b')]))).toEqual({ 1: 'a:monto', 2: 'b:monto' });
    expect(ver(emparejar([l(1, '2026-05-01', 70, '1'), l(2, '2026-05-01', 70, '2')], [r('2026-05-01', 70, '', 'a'), r('2026-05-01', 70, '', 'b')]))).toEqual({ 1: 'a:monto', 2: 'b:monto' });
    expect(emparejar([l(1, '2026-05-01', 70, '1'), l(2, '2026-05-01', 70, '2'), l(3, '2026-05-01', 70, '3')], [r('2026-05-01', 70, '', 'a'), r('2026-05-01', 70, '', 'b')]).size).toBe(0);
    expect(ver(emparejar([l(1, '2026-05-01', 400, '1'), l(2, '2026-05-01', 400, '2')], [r('2026-05-01', 800, '', 'a')]))).toEqual({ 1: 'a:monto', 2: 'a:monto' });
    expect(emparejar([l(1, '2026-05-01', 400), l(2, '2026-05-01', 400), l(3, '2026-05-01', 400)], [r('2026-05-01', 800, '', 'a')]).size).toBe(0);
    expect(emparejar([l(1, '2026-05-01', 300), l(2, '2026-05-02', 500)], [r('2026-05-01', 800, '', 'a')]).size).toBe(0);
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
  const m = await historiaDelBanco({ leer: async x => { if (!t[x]) throw Object.assign(new Error('db'), { respuesta: { status: 404 } }); return t[x]; }, cuenta: 'AC-01', desde: '2026-05-01', hasta: '2026-05-31', esCargo: d => d.startsWith('IMPUESTO') });
  expect(m.get(1).registro.pago.id).toBe('PY-1');
  expect(m.get(2).registro.pago).toEqual({ kind: 'purchase', counterparty_name: 'Proveedor A' });
  expect(m.has(3)).toBe(false);
});

test('old compras by operation number: two in one transfer, one in two transfers, never more than their total', () => {
  const c = (id, total) => ({ id, purchase_date: '2026-05-14', total, supplier_name: 'Proveedor A' }), o = (purchase_history_id, operation_number) => ({ purchase_history_id, operation_number });
  const regs = registrosDeCompras([c(1, 400), c(2, 300), c(3, 900), c(4, 80)], [o(1, '7111222'), o(2, '7111222'), o(3, '7333444'), o(3, '7555666')]);
  const m = emparejar([l('a', '2026-05-14', 650, '111222'), l('b', '2026-05-10', 500, '333444'), l('c', '2026-05-16', 400, '555666'), l('d', '2026-05-15', 80, '9')], regs);
  expect([...m].map(([id, x]) => [id, x.registro.parte, x.como])).toEqual([
    ['a', 'Proveedor A · parte de 2 compras por S/ 700.00', 'operacion'], ['b', 'Proveedor A · parte de S/ 900.00', 'operacion'],
    ['c', 'Proveedor A · parte de S/ 900.00', 'operacion'], ['d', 'Proveedor A · parte de S/ 80.00', 'monto']]);
  expect(emparejar([l('a', '2026-05-14', 702, '111222')], regs).size).toBe(0);
  // Rounded up by less than S/ 1, and paid up to 30 days apart.
  expect(emparejar([l('a', '2026-05-14', 700.5, '111222')], regs).size).toBe(1);
  expect(emparejar([l('a', '2026-06-10', 650, '111222')], regs).size).toBe(1);
  expect(emparejar([l('a', '2026-06-20', 650, '111222')], regs).size).toBe(0);
});
