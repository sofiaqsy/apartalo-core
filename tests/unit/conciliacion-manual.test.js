const { crearConciliacionManual, admiteManual, opciones, coincide, ORIGEN_DIFERENCIA } = require('../../core/services/conciliacion-manual');

const LINEA = { id: 7, monto: -500, fecha: '2026-12-12', estado: 'Falta en la app' };
/** A small fincas: answers by path and remembers every call. */
function base({ linea = LINEA, compras = [], gastos = [], partes = [], falla = () => false, unido = null } = {}) {
  const llamadas = [];
  const db = async (path, { method = 'GET', body, prefer } = {}) => {
    llamadas.push({ path: decodeURIComponent(path), method, body, prefer });
    const ok = data => ({ ok: true, status: 200, data });
    if (falla(path, body)) return { ok: false, status: 400, data: { message: 'no' } };
    const uno = /[?&]id=eq\.([^&]+)/.exec(path);
    const de = filas => ok(filas.filter(f => !uno || f.id === uno[1]));
    if (path.startsWith('rpc/bank_movement_detail_v9')) return ok(linea);
    if (path.startsWith('purchase_balances')) return de(compras);
    if (path.startsWith('expenses_to_pay')) return de(gastos);
    if (path.startsWith('expense_settlements')) return ok(partes);
    if (path.startsWith('expenses?')) return ok(gastos.map(g => ({ id: g.id, supplier_party_id: 'P-2' })));
    if (path.startsWith('parties?')) return ok([{ id: 'P-1', name: 'José Peña' }, { id: 'P-2', name: 'Grifo Sur' }]);
    if (path.startsWith('bank_movements') && method === 'GET') return ok([{ id: 7, account_id: 'AC-01', movement_date: '2026-12-12', operation_number: '991', notes: 'antes' }]);
    if (path.startsWith('rpc/form_user')) return ok('owner@x');
    if (path.startsWith('rpc/bank_match_confirm_v5')) return ok({ pago: 'PY-1' });
    if (path.startsWith('rpc/admin_pay_expense_v3')) return ok({ payment_id: 'PY-1' });
    if (path === 'payments') return ok([{ id: 'PY-1', ...body }]);
    if (path.startsWith('payments?')) return ok([{ id: 'PY-1', bank_movement_id: unido }]);
    return ok(null);
  };
  return { llamadas, c: crearConciliacionManual({ db, farmId: 'f' }), de: t => llamadas.filter(l => l.path.startsWith(t)) };
}
const compra = (id, total, still_owed = total, fecha = '2026-12-10') => ({ id, farmer_id: 'P-1', purchase_date: fecha, total, still_owed });
const gasto = (id, amount) => ({ id, expense_date: '2026-12-10', category: 'Combustible', description: 'petróleo', amount });

test('only money out still missing in the app', () => {
  expect(admiteManual(LINEA)).toBe(true);
  expect(admiteManual({ ...LINEA, monto: 500 })).toBe(false);
  for (const estado of ['Conciliado', 'Impuesto ITF', 'Comisión del banco', 'Ignorada']) expect(admiteManual({ ...LINEA, estado })).toBe(false);
});
test('Pagado comes first; the rest can stay pending only when the bank paid less', () => {
  expect(opciones({ banco: 50000, debe: 51300, tipo: 'compra' })).toEqual({ diferencia: 1300, cierres: ['pagado', 'pendiente'] });
  expect(opciones({ banco: 52000, debe: 51300, tipo: 'compra' })).toEqual({ diferencia: -700, cierres: ['pagado'] });
  expect(opciones({ banco: 50000, debe: 51300, tipo: 'gasto', enParte: true }).cierres).toEqual(['pendiente']);
});
test('the search finds person, amount and date, without accents or capitals', () => {
  const c = { titulo: 'Compra · José Peña', detalle: 'PU-0001', total: 151300, debe: 151300, fecha: '2026-12-08' };
  for (const q of ['', 'jose', 'PENA 1513', 'S/ 1,513', '8 de diciembre', '08/12', 'pu-0001']) expect(coincide(c, q)).toBe(true);
  expect(coincide(c, 'maria')).toBe(false);
});
test('the closest amount first, what is owed of a gasto paid in part, 20 at a time', async () => {
  const b = base({ compras: [compra('PU-1', 900), compra('PU-2', 513)], gastos: [gasto('EX-1', 730)], partes: [{ expense_id: 'EX-1', amount: 225 }] });
  const r = await b.c.candidatos(7);
  expect(r.candidatos.map(x => [x.ref, x.debe, x.diferencia])).toEqual([['EX-1', 505, 5], ['PU-2', 513, 13], ['PU-1', 900, 400]]);
  expect(r.candidatos[0]).toMatchObject({ en_parte: true, total: 730, cierres: ['pendiente'], detalle: 'EX-1 · Grifo Sur · petróleo' });
  const muchas = base({ compras: Array.from({ length: 21 }, (_, i) => compra(`PU-${i}`, 600 + i)) });
  expect((await muchas.c.candidatos(7))).toMatchObject({ hayMas: true });
  const fin = await muchas.c.candidatos(7, { offset: 20 });
  expect([fin.candidatos.length, fin.hayMas]).toEqual([1, false]);
});
test('compra 513, bank 500, Pagado: pays 500, closes the 13 as an accepted difference, and writes it in the note', async () => {
  const b = base({ compras: [compra('PU-1', 513)] });
  const r = await b.c.conciliar(7, { tipo: 'compra', ref: 'PU-1', cierre: 'pagado', debeVisto: 513, clientRef: 'conciliar-1' });
  expect(r).toEqual({ movimiento: 7, estado: 'Conciliado', pago: 'PY-1', tipo: 'compra', ref: 'PU-1', diferencia: 13, pendiente: 0 });
  expect(b.de('rpc/bank_match_confirm_v5')[0].body).toEqual({ p_business_id: 'f', p_movement_id: 7, p_kind: 'compra', p_ref: 'PU-1', p_client_ref: 'conciliar-1' });
  expect(b.de('purchase_settlements').map(l => l.body)).toEqual([{ business_id: 'f', purchase_id: 'PU-1', payment_id: 'PY-1', amount: 13, source: ORIGEN_DIFERENCIA, created_by: 'owner@x' }]);
  expect(b.de('bank_movements').find(l => l.method === 'PATCH').body).toEqual({ notes: 'antes · PU-1 por S/ 513.00, el banco S/ 500.00: S/ 13.00 de menos, se marcó Pagado' });
});
test('the same compra leaving the rest: 13 stay to be paid', async () => {
  const b = base({ compras: [compra('PU-1', 513)] });
  expect(await b.c.conciliar(7, { tipo: 'compra', ref: 'PU-1', cierre: 'pendiente', debeVisto: 513 })).toMatchObject({ pendiente: 13 });
  expect(b.de('purchase_settlements')).toHaveLength(0);
});
test('the bank paid more than the compra: the payment keeps the bank amount and the compra closes', async () => {
  const b = base({ compras: [compra('PU-1', 480)], unido: 7 });
  expect(await b.c.conciliar(7, { tipo: 'compra', ref: 'PU-1', debeVisto: 480 })).toMatchObject({ diferencia: -20, pendiente: 0 });
  expect(b.de('payments').find(l => l.method === 'POST')).toMatchObject({ prefer: 'return=representation', body: { amount: 500, kind: 'purchase', party_id: 'P-1', account_id: 'AC-01', bank_reference: '991' } });
  expect(b.de('purchase_settlements')[0].body.amount).toBe(480);
  expect(b.de('rpc/confirm_bank_match')).toHaveLength(0); // the database had already linked it
});
test('gasto 513, bank 500: Pagado is one payment that names it; leaving the rest is a part', async () => {
  const b = base({ gastos: [gasto('EX-1', 513)] });
  await b.c.conciliar(7, { tipo: 'gasto', ref: 'EX-1', debeVisto: 513 });
  expect(b.de('payments').find(l => l.method === 'POST').body).toMatchObject({ amount: 500, kind: 'expense', expense_id: 'EX-1' });
  expect(b.de('rpc/confirm_bank_match')[0].body).toEqual({ p_movement_id: 7, p_payment_id: 'PY-1' });
  const p = base({ gastos: [gasto('EX-1', 513)] });
  expect(await p.c.conciliar(7, { tipo: 'gasto', ref: 'EX-1', cierre: 'pendiente', debeVisto: 513 })).toMatchObject({ pendiente: 13 });
  expect(p.de('rpc/admin_pay_expense_v3')[0].body).toMatchObject({ p_expense_id: 'EX-1', p_amount: 500 });
  expect(p.llamadas.some(l => l.path === 'payments')).toBe(false);
});
test('nothing is written when it cannot be: matched line, paid record, changed amount, gasto paid in part', async () => {
  const casos = [
    [base({ linea: { ...LINEA, estado: 'Conciliado' }, compras: [compra('PU-1', 513)] }), { tipo: 'compra', ref: 'PU-1' }, /ya está conciliado/],
    [base({}), { tipo: 'compra', ref: 'PU-1' }, /ya no está por pagar/],
    [base({ compras: [compra('PU-1', 513, 400)] }), { tipo: 'compra', ref: 'PU-1', debeVisto: 513 }, /ahora es S\/ 400.00/],
    [base({ compras: [compra('PU-1', 480)] }), { tipo: 'compra', ref: 'PU-1', cierre: 'pendiente' }, /no queda nada pendiente/],
    [base({ gastos: [gasto('EX-1', 730)], partes: [{ expense_id: 'EX-1', amount: 200 }] }), { tipo: 'gasto', ref: 'EX-1' }, /ya se pagó en parte/],
  ];
  for (const [b, datos, mensaje] of casos) {
    await expect(b.c.conciliar(7, datos)).rejects.toThrow(mensaje);
    expect(b.llamadas.filter(l => l.method !== 'GET' && !l.path.startsWith('rpc/bank_movement_detail'))).toHaveLength(0);
  }
});
test('if closing the difference fails, the person is told that it is still pending', async () => {
  const b = base({ compras: [compra('PU-1', 513)], falla: p => p === 'purchase_settlements' });
  const r = await b.c.conciliar(7, { tipo: 'compra', ref: 'PU-1' });
  expect(r).toMatchObject({ pendiente: 13, aviso: expect.stringContaining('quedaron pendientes') });
  expect(b.de('bank_movements').find(l => l.method === 'PATCH').body.notes).toContain('quedan pendientes');
});
