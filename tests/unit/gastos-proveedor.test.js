// Invented data.
const { VISTA, conGastos } = require('../../core/services/gastos-proveedor');

const filas = [
  { id: 'EX-1', amount: 500, status: 'Pagado' },
  { id: 'EX-2', amount: '120.50', status: 'Pendiente de pago', pagado: 100, falta: 20.5 },
  { id: 'EX-3', amount: 80, status: 'Pendiente de pago', falta: null },
];
const dueno = { id: 'P-1', puede_editar: true, dinero: { comprado: 1000, debe: 200 } };

test('each gasto with its state, the totals, and what we owe with the coffee', () => {
  const r = conGastos(dueno, filas);
  expect(r.gastos_lista.map((g) => [g.id, g.situacion, g.debe])).toEqual([['EX-1', 'Pagado', 0], ['EX-2', 'Pagado en parte', 20.5], ['EX-3', 'Pendiente', 80]]);
  expect(r.gastos).toEqual({ n: 3, total: 700.5, pagado: 600, debe: 100.5 });
  expect(r.le_debemos).toBe(300.5);
  expect(r.dinero).toEqual({ comprado: 1000, debe: 200 });
});

test('a provider without coffee owes only the gastos; without gastos, zero', () => {
  expect(conGastos({ puede_editar: true }, filas).le_debemos).toBe(100.5);
  expect(conGastos({ puede_editar: true }, []).gastos).toEqual({ n: 0, total: 0, pagado: 0, debe: 0 });
});

test('who is not an owner gets no gastos', () => {
  const socio = { id: 'P-1', puede_editar: false };
  expect(conGastos(socio, filas)).toEqual(socio);
  expect(conGastos(null, filas)).toBe(null);
});

test('when the gastos could not be read it says so, and gives no wrong total', () => {
  const r = conGastos(dueno, null);
  expect(r.gastos_lista).toBe(null);
  expect(r).not.toHaveProperty('le_debemos');
});

test('it asks only for that provider of that business', () => {
  const q = new URLSearchParams(VISTA('farm', 'P-1').split('?')[1]);
  expect([q.get('business_id'), q.get('proveedor_id')]).toEqual(['eq.farm', 'eq.P-1']);
});
