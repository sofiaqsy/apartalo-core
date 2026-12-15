// Ingresos from the real bank account (General Manager, 15 Dec 2026).
const ib = require('../../core/services/ingresos-banco');

describe('ingresos from the bank', () => {
  test('money in, without the owners\' contributions and the loans; the pedidos stay apart', () => {
    expect(ib.flowsFromBank({ ventas: 900, entro: 1500.5, aportes: 200 }, 300))
      .toEqual({ ventas: 1000.5, ventas_pedidos: 900, prestamos_recibidos: 300, entro: 1500.5, aportes: 200 });
  });
  test('a month with pedidos and no money in has no ingresos', () => {
    expect(ib.flowsFromBank({ ventas: 900, entro: 0, aportes: 0 }).ventas).toBe(0);
  });
  test('an answer without bank data is left as it came', () => {
    expect(ib.flowsFromBank({ ventas: 900 })).toEqual({ ventas: 900 });
    expect(ib.yearFromBank({ anio: 2026 })).toEqual({ anio: 2026 });
    expect(ib.monthFromBank({ mes: '2026-11-01' })).toEqual({ mes: '2026-11-01' });
  });
  test('the year: its months, the total and the year before; a cancelled loan does not count', () => {
    const loans = [{ amount: 100, start_date: '2026-02-28', status: 'active' }, { amount: 999, start_date: '2026-01-05', status: 'cancelled' },
      { amount: 40, start_date: '2025-06-01', status: 'paid' }];
    const y = ib.yearFromBank({ anio: 2026, meses: [{ mes: '2026-01-01', ventas: 1, entro: 500, aportes: 50 }, { mes: '2026-02-01', ventas: 2, entro: 700, aportes: 0 }],
      total: { ventas: 3, entro: 1200, aportes: 50 }, anterior: { ventas: 4, entro: 90, aportes: 0 } }, loans);
    expect(y.meses.map((m) => m.ventas)).toEqual([450, 600]);
    expect(y.total.ventas).toBe(1050);
    expect(y.anterior.ventas).toBe(50);
  });
  test('the month and the one before, also across the year', () => {
    const m = ib.monthFromBank({ mes: '2026-01-01', flujos: { ventas: 9, entro: 100, aportes: 10 }, anterior: { ventas: 9, entro: 80, aportes: 0 } },
      [{ amount: 30, start_date: '2025-12-31', status: 'active' }]);
    expect(m.flujos.ventas).toBe(90);
    expect(m.anterior.ventas).toBe(50);
  });
});
