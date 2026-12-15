// Estados financieros: the business rules (General Manager, 12 Dec 2026: "remember all the business rules formulas
// in the code").
const ef = require('../../core/services/estados-financieros');

const gasto = (o) => ({ status: 'recorded', is_investment: false, cost_centre: 'coffee', expense_date: '2026-03-10', amount: 100, ...o });

describe('family and company gastos', () => {
  test('a farm gasto is the cost of the family coffee; a farm or venue investment is a family project', () => {
    expect(ef.isFarmCost(gasto({ cost_centre: 'farm' }))).toBe(true);
    expect(ef.isFarmCost(gasto({ cost_centre: 'farm', is_investment: true }))).toBe(false);
    expect(ef.isFarmCost(gasto({ cost_centre: 'farm', status: 'cancelled' }))).toBe(false);
    expect(ef.isFamilyProject(gasto({ cost_centre: 'venue', is_investment: true }))).toBe(true);
    expect(ef.isFamilyProject(gasto({ cost_centre: 'farm', is_investment: true }))).toBe(true);
    expect(ef.isFamilyProject(gasto({ cost_centre: 'coffee', is_investment: true }))).toBe(false);
    expect(ef.isCompanyInvestment(gasto({ cost_centre: 'coffee', is_investment: true }))).toBe(true);
  });
});

describe('parchment price', () => {
  const data = {
    history: [{ coffee_state: 'parchment', kg: 100, total: 1600, purchase_date: '2026-11-20' },
      { coffee_state: 'parchment', kg: 100, total: 1000, purchase_date: '2026-03-01' },
      { coffee_state: 'cherry', kg: 100, total: 300, purchase_date: '2026-11-20' }],
    purchases: [{ coffee_state: 'parchment', kg: 100, total: 2000, purchase_date: '2026-12-01' }],
  };
  test('the parchment of the 90 days before, old sheet and app together', () => {
    expect(ef.parchmentPricePerKg(data, '2026-12-12')).toBe(18);
  });
  test('all the parchment when none was bought in those days; null without any', () => {
    expect(ef.parchmentPricePerKg(data, '2026-03-05')).toBe(10);
    expect(ef.parchmentPricePerKg({}, '2026-12-12')).toBeNull();
  });
});

describe('the three statements', () => {
  const year = {
    anio: 2026, efectivo: 1500,
    meses: [
      { mes: '2026-01-01', ventas: 500, aportes: 0, entro: 400, salio: 300 },
      { mes: '2026-02-01', ventas: 1000, aportes: 200, entro: 1200, salio: 900 },
    ],
    costos_meses: [
      { costo_ventas: null, gastos_al_costo: 0, depreciacion: 5, intereses: 0 },
      { costo_ventas: 400, gastos_al_costo: 60, depreciacion: 10, intereses: 0 },
    ],
  };
  const data = {
    expenses: [gasto({ cost_centre: 'farm', expense_date: '2026-02-05', amount: 120 }),
      gasto({ cost_centre: 'coffee', expense_date: '2026-02-05', amount: 300 }),
      gasto({ cost_centre: 'coffee', expense_date: '2026-02-05', amount: 50, status: 'cancelled' }),
      gasto({ cost_centre: 'venue', is_investment: true, expense_date: '2026-02-06', amount: 700 }),
      gasto({ cost_centre: 'coffee', is_investment: true, expense_date: '2026-02-07', amount: 90 })],
    parchment: [{ kg_now: 10 }],
    history: [{ coffee_state: 'parchment', kg: 10, total: 150, purchase_date: '2026-02-01' },
      { coffee_state: 'parchment', kg: 5, total: 999, purchase_date: '2025-10-01' }],
    purchases: [{ coffee_state: 'parchment', kg: 30, total: 450, purchase_date: '2026-02-10' }],
    withdrawals: [{ withdrawal_date: '2026-02-10', amount: 30, status: 'recorded' }],
  };
  const calc = {
    today: '2026-02-20',
    lotCosts: () => [{ current_kg: 20, cost_per_kg: 20 }, { current_kg: 5, cost_per_kg: null }],
    fixedAssetsValue: () => 1000,
    equity: { total: 2000, aproximado: true },
    assumptions: { regimen: 'mype', tasa_renta: 10 },
  };
  const s = ef.statements(year, { por_cobrar: 300, adelantos_abiertos: 50, por_pagar: 80 }, data, calc);

  test('income statement on a cost basis: each sol paid for coffee counts once', () => {
    const r = s.resultados;
    expect(r.ventas).toBe(1500);
    expect(r.cafe_comprado).toBe(600); // this year's compras only, sheet and app
    expect(r.costo_cafe_familia).toBe(120);
    expect(r.cafe_final).toBe(-(400 + 150)); // green 20 kg × 20 + parchment 10 kg × 15
    expect(r.costo_ventas).toBe(600 + 60 + 120 - 550);
    expect(r.utilidad_bruta).toBe(1500 - 230);
    expect(r.gastos_operativos).toBe(420 - 60 - 120);
    expect(r.ebitda).toBe(1270 - 240);
    expect(r.depreciacion).toBe(15);
    expect(r.impuesto_renta).toBe(101.5);
    expect(r.utilidad_neta).toBe(913.5);
  });

  test('balance: coffee at cost, construction as a separate asset pending classification, the gap shown', () => {
    const b = s.balance;
    expect(b.activos.cafe_verde_sin_costo_kg).toBe(5);
    expect(b.activos.obras_por_clasificar).toBe(700);
    expect(b.activos.total).toBe(1500 + 50 + 400 + 150 + 1000 + 700);
    expect(b.activos.por_cobrar).toBeUndefined(); // income is the bank's money: unpaid pedidos are not in the totals
    expect(b.por_cobrar_fuera).toBe(300);
    expect(b.pasivos.total).toBe(80 + 101.5);
    expect(b.patrimonio.proyectos_familia).toBeUndefined();
    const explained = 2000 + 200 + 913.5 - 30;
    expect(b.patrimonio.total).toBe(round2(explained));
    expect(b.patrimonio.diferencia_por_aclarar).toBeUndefined();
    expect(b.total_pasivo_patrimonio).toBe(round2(b.pasivos.total + explained));
    expect(b.diferencia_por_aclarar).toBe(round2(b.activos.total - b.total_pasivo_patrimonio));
    expect(s.en_curso).toBe(true);
  });

  test('cash flow: from the profit to the bank, and the gap with the real bank', () => {
    const f = s.flujo;
    expect(f.operativo).toBe(round2(913.5 + 15 + 101.5 - 50 - 550 + 80));
    expect(f.inversiones_empresa).toBe(-90);
    expect(f.obras_por_clasificar).toBe(-700);
    expect(f.inversion).toBe(-790);
    expect(f.financiamiento).toBe(200 - 30);
    expect(f.cambio_banco).toBe(400);
    expect(f.banco_inicio).toBe(1100);
    expect(f.diferencia_por_aclarar).toBe(round2(400 - (f.operativo + f.inversion + f.financiamiento)));
    expect(f.efectivo_final_registros).toBe(round2(f.banco_inicio + f.cambio_calculado));
    expect(f.diferencia_por_aclarar).toBe(round2(f.banco_fin - f.efectivo_final_registros));
  });

  // General Manager, 15 Dec 2026: Año calculates the cost "the same way" as Estados.
  test('Año shows the same cost and profit as the income statement, and nothing about the bank without today\'s position', () => {
    const k = ef.yearWithStatements({ ...year, costos: { kg_vendidos: 7, costo_ventas: 1, activos: { total: 1000 } } }, data, calc).costos, r = s.resultados;
    for (const c of ['ventas', 'costo_ventas', 'utilidad_bruta', 'margen_bruto', 'ebitda', 'depreciacion', 'utilidad_operativa', 'utilidad_antes_impuestos']) expect([c, k[c]]).toEqual([c, r[c]]);
    if (r.utilidad_neta !== null) expect(k.utilidad_neta).toBe(r.utilidad_neta);
    expect(k.gastos_operativos_netos).toBe(r.gastos_operativos);
    const p = k.costo_partes;
    expect(p.compras + p.finca + p.gastos_al_costo - p.queda_verde - p.queda_pergamino).toBeCloseTo(k.costo_ventas, 2);
    expect(p.finca).toBe(120); // the farm's coffee costs its gastos, not a market price too
    expect(k.salio_sin_registro).toBeNull();
    expect(k.kg_vendidos).toBe(7);
  });
  test('the money that left the bank without a record is said from S/ 1,000, and never when money is left over', () => {
    const pos = { por_cobrar: 300, adelantos_abiertos: 50, por_pagar: 80 };
    const con = extra => {
      const y = { ...year, meses: year.meses.map((m, i) => (i ? { ...m, salio: m.salio + extra } : m)) };
      const falta = -ef.statements(y, pos, data, calc).flujo.diferencia_por_aclarar;
      return [falta, ef.yearWithStatements(y, data, calc, pos).costos.salio_sin_registro];
    };
    const base = con(0)[0];
    expect(con(5000 - base)).toEqual([5000, 5000]);
    expect(con(999 - base)[1]).toBeNull();
    expect(con(-5000 - base)[1]).toBeNull();
  });
  test('a year without compras has no cost or profit, never an invented one', () => {
    const k = ef.yearWithStatements({ ...year, anio: 2025, costos: { kg_vendidos: 0 } }, { ...data, history: [], purchases: [] }, calc).costos;
    expect(k.costo_ventas).toBeNull();
    expect(k.utilidad_operativa).toBeUndefined();
  });

  test('without today\'s position the balance says so', () => {
    const t = ef.statements(year, null, data, calc);
    expect(t.balance.sin_posicion).toBe(true);
    expect(t.balance.por_cobrar_fuera).toBeNull();
  });
});

function round2(v) { return Math.round(v * 100) / 100; }
