// Estados financieros (Salud → Estados). The General Manager, 12 Dec 2026: "create a section there, remember all
// the business rules formulas in the code", after asking for the statements in the format of the CFI Amazon case
// (cash flow, income statement, balance sheet). The database only keeps the data; every rule is here.
//
// Decisions of the General Manager used here (second audit, reports/auditoria-2026-v2 in vr-coffee):
//   1. (11 Dec 2026) Finca Rosal and VR Coffee / Omagua are one company (one RUC).
//   2. (12 Dec 2026) The farm's coffee is the family's: the family (her father) grows coffee that VR Coffee uses, and
//      VR Coffee pays the farm's costs instead of a price per kg. So a gasto of the farm cost centre (not an
//      investment) is the cost of the family's coffee, part of the cost of sales, not a gasto operativo.
//   2b. (12 Dec 2026, "Yes, change it", after the external review) The investments of the farm and venue cost centres
//      (local, road, depulper) were paid from the company's bank to suppliers, and there is one legal entity, so they
//      are NOT taken as money given to the family. Until the accountant decides (company asset under construction,
//      receivable from the family, or owner distribution) they are a separate non-current asset, "Construcción y obras:
//      clasificación pendiente", and an investing outflow in the cash flow. Not depreciated. Profit does not change.
//   3. (11 Dec 2026) All bank deposits are sales; the mensualidad is a salary (a gasto).
//   4. (12 Dec 2026) Use the stock in the database: green lots at their cost, parchment not yet in a green lot at the
//      parchment price ÷ 0.8 × 0.8 (that is, the parchment price per kg). Roasted coffee in stock is not counted: its
//      lots never go down when coffee is sold, so the number is not real.
//   5. The opening balance at 1 Jan is the owners' opening equity (Configurar): bank and assets, no debts. Customers'
//      debts, advances and coffee stock at that date were not recorded, so they start from 0 (marked). Of 2026 the GM
//      said (15 Dec 2026) that the coffee in stock on 1 January was "almost nothing", so 0 is right for that year.
//   6. (15 Dec 2026, "read just about the real accounts", "the ingresos") 'ventas' is the money that entered the bank,
//      without owners' contributions and loans (ingresos-banco.js). A pedido not paid yet is not income, so what
//      customers owe is not an asset here: it is sent apart (por_cobrar_fuera), only as information.
// Anything that does not add up is shown as "Diferencia por aclarar", never hidden or forced to zero, and (GM, 12 Dec
// 2026, "Yes, move it") never inside equity or the cash flow: equity and the cash flow carry only what the records
// explain, and each difference is a reconciliation below its statement.

const { taxFor } = require('./costo-lote');

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const n0 = (v) => num(v) || 0;
function round(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.sign(v) * Math.round(Math.abs(v) * f + 1e-9) / f;
}
const between = (x, a, b) => x !== null && x !== undefined && x >= a && x <= b;
const sum = (rows, f) => rows.reduce((s, r) => s + n0(f(r)), 0);
const FAMILY_INVESTMENT_CENTRES = ['farm', 'venue'];

// The family's part of the gastos (decision 2).
const isFarmCost = (e) => e.status === 'recorded' && e.cost_centre === 'farm' && !e.is_investment;
const isFamilyProject = (e) => e.status === 'recorded' && !!e.is_investment && FAMILY_INVESTMENT_CENTRES.includes(e.cost_centre);
const isCompanyInvestment = (e) => e.status === 'recorded' && !!e.is_investment && !FAMILY_INVESTMENT_CENTRES.includes(e.cost_centre);

// Price of a kg of parchment: the parchment bought (old sheet and app) in the 90 days before the date; all of it
// when there is none in those days. Null without any priced parchment.
function parchmentPricePerKg(data, until) {
  const rows = (data.history || []).filter((h) => h.coffee_state === 'parchment' && num(h.total) !== null)
    .map((h) => ({ kg: n0(h.kg), total: n0(h.total), d: h.purchase_date }))
    .concat((data.purchases || []).filter((u) => u.coffee_state === 'parchment' && num(u.total) !== null)
      .map((u) => ({ kg: n0(u.kg), total: n0(u.total), d: u.purchase_date })));
  const from = new Date(`${until}T00:00:00Z`); from.setUTCDate(from.getUTCDate() - 90);
  const recent = rows.filter((r) => between(r.d, from.toISOString().slice(0, 10), until));
  const use = recent.some((r) => r.kg > 0) ? recent : rows;
  const kg = sum(use, (r) => r.kg);
  return kg > 0 ? round(sum(use, (r) => r.total) / kg) : null;
}

// The profit of a year, one calculation for Salud → Estados and Salud → Año (General Manager, 15 Dec 2026: Año must
// calculate the cost of coffee "the same way" as Estados). Before, Año charged every kg sold at the price paid to other
// farmers and also subtracted the farm's gastos, so the farm's own coffee was counted twice.
function resultadosDelAnio(year, data, calc) {
  const anio = Number(year.anio);
  const ini = `${anio}-01-01`;
  const corte = calc.today && calc.today.slice(0, 4) === String(anio) ? calc.today : `${anio}-12-31`;
  const enCurso = corte < `${anio}-12-31`;
  const expenses = (data.expenses || []).filter((e) => between(e.expense_date, ini, corte));
  const meses = year.meses || [], costos = year.costos_meses || [];

  // Coffee in stock at the cut date (decision 4).
  const lots = calc.lotCosts();
  const verde = sum(lots.filter((l) => l.cost_per_kg !== null), (l) => l.current_kg * l.cost_per_kg);
  const verdeKg = sum(lots, (l) => l.current_kg);
  const verdeSinCostoKg = sum(lots.filter((l) => l.cost_per_kg === null), (l) => l.current_kg);
  const pergaminoKg = sum(data.parchment || [], (p) => p.kg_now);
  const precioPergamino = parchmentPricePerKg(data, corte);
  const pergamino = precioPergamino !== null ? pergaminoKg * precioPergamino : null;
  const cafeFinal = verde + n0(pergamino);

  // ── Estado de resultados ── cost basis, the usual way for a whole period: cost of sales = coffee at the start
  // (0, decision 5) + coffee bought in the year (old compras sheet and app compras) + the family's coffee (farm costs,
  // decision 2) + the gastos that go into the coffee (transport and fuel of buying, gas, light and the roaster's pay,
  // bags: the same buckets as Salud → Café) − coffee still in stock. So each sol paid for coffee counts once, and the
  // farm's coffee is not charged at a market price on top of its costs.
  const ventas = sum(meses, (m) => m.ventas);
  const compradas = (data.history || []).concat(data.purchases || []).filter((u) => between(u.purchase_date, ini, corte));
  const cafeComprado = sum(compradas, (u) => u.total);
  const gastosAlCosto = sum(costos, (c) => c.gastos_al_costo);
  const cafeFamilia = sum(expenses.filter(isFarmCost), (e) => e.amount);
  const gastosTotal = sum(expenses.filter((e) => e.status === 'recorded' && !e.is_investment), (e) => e.amount);
  const costoVentas = cafeComprado + gastosAlCosto + cafeFamilia - cafeFinal;
  const utilidadBruta = ventas - costoVentas;
  const gastosOperativos = gastosTotal - gastosAlCosto - cafeFamilia;
  const ebitda = utilidadBruta - gastosOperativos;
  const depreciacion = sum(costos, (c) => c.depreciacion);
  const intereses = sum(costos, (c) => c.intereses);
  const utilidadOperativa = ebitda - depreciacion;
  const uai = utilidadOperativa - intereses;
  const tax = taxFor(uai, ventas, calc.assumptions);
  const utilidadNeta = tax === null ? null : uai - tax;
  const pctOf = (v) => (ventas > 0 && v !== null ? round(100 * v / ventas, 1) : null);
  const resultados = {
    desde: ini, hasta: corte,
    ventas: round(ventas),
    cafe_inicial: 0,
    cafe_comprado: round(cafeComprado), cafe_comprado_sin_precio: compradas.filter((u) => num(u.total) === null).length,
    gastos_al_costo: round(gastosAlCosto),
    costo_cafe_familia: round(cafeFamilia),
    cafe_final: round(-cafeFinal),
    costo_ventas: round(costoVentas),
    utilidad_bruta: round(utilidadBruta), margen_bruto: pctOf(utilidadBruta),
    gastos_operativos: round(gastosOperativos),
    ebitda: round(ebitda), margen_ebitda: pctOf(ebitda),
    depreciacion: round(depreciacion),
    utilidad_operativa: round(utilidadOperativa), margen_operativo: pctOf(utilidadOperativa),
    intereses: round(intereses),
    utilidad_antes_impuestos: round(uai),
    impuesto_renta: tax === null ? null : round(tax),
    utilidad_neta: utilidadNeta === null ? null : round(utilidadNeta), margen_neto: pctOf(utilidadNeta),
  };
  return { anio, ini, corte, enCurso, expenses, meses, resultados, verde, verdeKg, verdeSinCostoKg, pergaminoKg, precioPergamino, pergamino, cafeFinal, depreciacion, uai, tax, utilidadNeta };
}

// Salud → Año: healthYear's answer with the year's cost and profit of resultadosDelAnio. The months keep their own
// estimate (kg sold × cost per kg), because the stock at the end of each month is not known, so they do not add up to the
// year. A year without compras has no cost: never an invented one.
// `salio_sin_registro`: the money that left the bank and no record explains (Estados, Conciliación del efectivo). If it
// was a cost, the profit is that much lower, so the page says it (GM, 15 Dec 2026: "Yes, change it"). Under S/ 1,000 it is
// not worth a warning. It needs `posicion` (por pagar and adelantos, known only for today): without it, null.
const AVISO_DESDE = 1000;
function yearWithStatements(year, data, calc, posicion = null) {
  const x = resultadosDelAnio(year, data, calc), q = x.resultados, k = year.costos || {}, a = calc.assumptions;
  const base = { kg_vendidos: k.kg_vendidos, activos: k.activos };
  if (!(q.cafe_comprado > 0)) return { ...year, costos: { ...base, costo_ventas: null } };
  const falta = posicion ? -n0(statements(year, posicion, data, calc).flujo.diferencia_por_aclarar) : null;
  const activos = n0(k.activos && k.activos.total), de = (v, total) => (v !== null && total > 0 ? round(100 * v / total, 1) : null);
  return { ...year, costos: { ...base, costo_ventas: q.costo_ventas, ventas: q.ventas,
    costo_partes: { compras: q.cafe_comprado, finca: q.costo_cafe_familia, gastos_al_costo: q.gastos_al_costo, queda_verde: round(x.verde), queda_pergamino: round(n0(x.pergamino)) },
    salio_sin_registro: falta !== null && falta >= AVISO_DESDE ? round(falta) : null,
    utilidad_bruta: q.utilidad_bruta, margen_bruto: q.margen_bruto, gastos_operativos_netos: q.gastos_operativos, ebitda: q.ebitda, margen_ebitda: q.margen_ebitda,
    depreciacion: q.depreciacion, intereses: q.intereses, utilidad_operativa: q.utilidad_operativa, margen_operativo: q.margen_operativo,
    utilidad_antes_impuestos: q.utilidad_antes_impuestos, roa_antes_impuestos: de(q.utilidad_antes_impuestos, activos),
    ...(q.utilidad_neta !== null ? { impuesto_renta: q.impuesto_renta, utilidad_neta: q.utilidad_neta, margen_neto: q.margen_neto, roa: de(q.utilidad_neta, activos),
      ...(calc.equity && calc.equity.total > 0 ? { roe: de(q.utilidad_neta, calc.equity.total) } : {}) } : {}),
    ...(a && num(a.multiplo) ? { valor_empresa: round(q.ebitda * num(a.multiplo)) } : {}) } };
}

// The three statements of one year. `year` is healthYear's answer (Salud → Año, with costos_meses), `posicion` the
// current month's position from finance_health_v1 (por cobrar, por pagar, adelantos; only known for today), `data`
// the loaded data (costo-lote loadData) and `calc` its cost calculator.
function statements(year, posicion, data, calc) {
  const { anio, ini, corte, enCurso, expenses, meses, resultados, verde, verdeKg, verdeSinCostoKg, pergaminoKg, precioPergamino, pergamino, cafeFinal, depreciacion, uai, tax, utilidadNeta } = resultadosDelAnio(year, data, calc);

  // ── Balance general ── at the cut date. The position (por cobrar, por pagar, adelantos) exists only for today.
  const activosFijos = calc.fixedAssetsValue(corte);
  const loans = (data.loans || []).filter((l) => l.status !== 'cancelled' && l.start_date <= corte);
  const pagadoCapital = sum((data.loanPayments || []).filter((p) => p.status !== 'cancelled' && p.payment_date <= corte), (p) => p.principal);
  const prestamos = Math.max(sum(loans, (l) => l.amount) - pagadoCapital, 0);
  const hayPosicion = !!posicion;
  const porCobrar = hayPosicion ? n0(posicion.por_cobrar) : null;
  const adelantos = hayPosicion ? n0(posicion.adelantos_abiertos) : null;
  const porPagar = hayPosicion ? n0(posicion.por_pagar) : null;
  const banco = num(year.efectivo);
  const activosCorrientes = n0(banco) + n0(adelantos) + verde + n0(pergamino);
  const obras = sum(expenses.filter(isFamilyProject), (e) => e.amount); // decision 2b
  const activos = activosCorrientes + n0(activosFijos) + obras;
  const impuestoPorPagar = tax === null ? 0 : tax; // estimated for the year, not paid yet
  const pasivos = n0(porPagar) + impuestoPorPagar + prestamos;

  const eq = calc.equity;
  const aportes = sum(meses, (m) => m.aportes);
  const retiros = sum((data.withdrawals || []).filter((w) => w.status !== 'cancelled' && between(w.withdrawal_date, ini, corte)), (w) => w.amount);
  const utilidadAnio = utilidadNeta !== null ? utilidadNeta : uai;
  const patrimonioExplicado = n0(eq && eq.total) + aportes + utilidadAnio - retiros;
  const balance = {
    fecha: corte,
    activos: { banco: round(banco), adelantos: adelantos === null ? null : round(adelantos),
      cafe_verde: round(verde), cafe_verde_kg: round(verdeKg, 2), cafe_verde_sin_costo_kg: round(verdeSinCostoKg, 2),
      cafe_pergamino: pergamino === null ? null : round(pergamino), cafe_pergamino_kg: round(pergaminoKg, 2), precio_pergamino_kg: precioPergamino,
      cafe_tostado: null,
      corrientes: round(activosCorrientes), activos_fijos: round(activosFijos), obras_por_clasificar: round(obras),
      no_corrientes: round(n0(activosFijos) + obras), total: round(activos) },
    pasivos: { por_pagar: porPagar === null ? null : round(porPagar), impuesto_renta: round(impuestoPorPagar), prestamos: round(prestamos), total: round(pasivos) },
    patrimonio: { inicial: eq ? round(eq.total) : null, inicial_aproximado: !!(eq && eq.aproximado), aportes: round(aportes),
      utilidad_anio: round(utilidadAnio), retiros: round(retiros), total: round(patrimonioExplicado) },
    total_pasivo_patrimonio: round(pasivos + patrimonioExplicado),
    // Below the statement, not inside it: assets that liabilities and recorded equity do not explain.
    diferencia_por_aclarar: round(activos - pasivos - patrimonioExplicado),
    capital_de_trabajo: hayPosicion ? round(activosCorrientes - pasivos) : null,
    sin_posicion: !hayPosicion,
    por_cobrar_fuera: porCobrar === null ? null : round(porCobrar), // decision 6: information, not in any total
  };

  // ── Flujo de efectivo ── indirect method, as the Amazon case: from the profit to the change in the bank.
  // Opening balances of adelantos, café and por pagar are 0 (decision 5).
  const operativo = utilidadAnio + depreciacion + impuestoPorPagar
    - n0(adelantos) - cafeFinal + n0(porPagar);
  const inversionEmpresa = -sum(expenses.filter(isCompanyInvestment), (e) => e.amount);
  const inversion = inversionEmpresa - obras;
  const financiamiento = aportes - retiros + sum(loans.filter((l) => l.start_date >= ini), (l) => l.amount)
    - sum((data.loanPayments || []).filter((p) => p.status !== 'cancelled' && between(p.payment_date, ini, corte)), (p) => p.principal);
  const cambioCalculado = operativo + inversion + financiamiento;
  const cambioBanco = sum(meses, (m) => n0(m.entro) - n0(m.salio));
  const flujo = {
    desde: ini, hasta: corte,
    utilidad: round(utilidadAnio), depreciacion: round(depreciacion), impuesto_no_pagado: round(impuestoPorPagar),
    aumento_adelantos: round(-n0(adelantos)), aumento_cafe: round(-cafeFinal),
    aumento_por_pagar: round(n0(porPagar)),
    operativo: round(operativo),
    inversiones_empresa: round(inversionEmpresa), obras_por_clasificar: round(-obras), inversion: round(inversion),
    aportes: round(aportes), retiros: round(-retiros),
    financiamiento: round(financiamiento),
    cambio_calculado: round(cambioCalculado),
    banco_inicio: banco === null ? null : round(banco - cambioBanco),
    efectivo_final_registros: banco === null ? null : round(banco - cambioBanco + cambioCalculado),
    banco_fin: round(banco), cambio_banco: round(cambioBanco),
    diferencia_por_aclarar: round(cambioBanco - cambioCalculado),
  };

  return { anio, corte, en_curso: enCurso, resultados, balance, flujo };
}

module.exports = { statements, resultadosDelAnio, yearWithStatements, parchmentPricePerKg, isFarmCost, isFamilyProject, isCompanyInvestment };
