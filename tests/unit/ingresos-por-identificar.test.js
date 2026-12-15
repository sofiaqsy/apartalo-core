const { ingresosPorIdentificar } = require('../../core/services/ingresos-por-identificar');
const linea = (id, fecha = '2026-12-10') => ({ id, movement_date: fecha, description: 'TRAN.CTAS.TERC.HK', amount: '350.00', operation_number: '991', account_id: 'AC-01' });
const base = (cuentas, filas) => jest.fn(async path => ({ ok: true, data: path.startsWith('accounts') ? cuentas : filas }));

test('asks only unmatched money in, from the day the account starts, without the bank charges; newest first', async () => {
  const db = base([{ id: 'AC-01', name: 'BCP', opening_date: '2026-01-01' }], [linea(5)]);
  const r = await ingresosPorIdentificar({ db, farmId: 'f', offset: 20, ahora: new Date('2026-12-16T03:00:00Z') }); // still the 15th in Lima
  expect(r).toEqual({ hayMas: false, filas: [{ movimiento: 5, fecha: '2026-12-10', banco: 'TRAN.CTAS.TERC.HK', monto: 350, operacion: '991', dias: 5 }] });
  const q = new URLSearchParams(db.mock.calls[1][0].split('?')[1]);
  expect(Object.fromEntries(q)).toMatchObject({ business_id: 'eq.f', match_status: 'eq.unmatched', amount: 'gt.0', order: 'movement_date.desc,id.desc', offset: '20', limit: '21',
    or: '(and(account_id.eq.AC-01,movement_date.gte.2026-01-01))' });
  expect(q.get('and')).toContain('description.not.ilike."IMPUESTO ITF*"');
});
test('20 a page; the account name only when there is more than one', async () => {
  const dos = [{ id: 'AC-01', name: 'BCP' }, { id: 'AC-03', name: 'Interbank' }];
  const r = await ingresosPorIdentificar({ db: base(dos, Array.from({ length: 21 }, (_, i) => linea(i))), farmId: 'f' });
  expect([r.filas.length, r.hayMas, r.filas[0].cuenta]).toEqual([20, true, 'BCP']);
});
test('no bank account: nothing to ask', async () => {
  const db = base([], []);
  expect(await ingresosPorIdentificar({ db, farmId: 'f' })).toEqual({ filas: [], hayMas: false });
  expect(db).toHaveBeenCalledTimes(1);
});
