// Costo por lote (Salud, step 2). The General Manager, 11 Dec 2026: "all the business rules should be in the
// backend". The database (fincas 0114) only keeps the data: the old compras sheet (purchase_history), which gasto
// category is coffee cost (cost_category_buckets), whose sueldo is roasting cost (staff_cost_roles) and the cost of
// the coffee that was in a lot before the app (green_lot_opening_costs). Every rule is here.
//
// Decisions of the General Manager (11 Dec 2026, plans/costo-por-lote-v1.md in vr-coffee):
//   1. Coffee gastos (cost centre coffee) are shared by kilos each month: Transporte and Combustible go to buying
//      (per kg of green that entered), Gas and Servicios such as luz to roasting (per kg roasted), Empaque to the bags
//      (the month's kg sold). The rest stay as gastos operativos.
//   2. The roaster's pay (Misael) is roasting cost; the seller's pay (Obed) is a selling gasto.
//   3. The coffee bought before the app is priced from the old compras sheet.

const { historiaSinRepetidas } = require('./compras-cafe');

const GREEN_FROM_PARCHMENT = 0.8; // the factor the app uses for every Blend compra (Producción, 4 Nov 2026)
const LIMA_OFFSET_MS = 5 * 3600 * 1000; // Peru is UTC−5 all year

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const n0 = (v) => num(v) || 0;
function round(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.sign(v) * Math.round(Math.abs(v) * f + 1e-9) / f;
}
const limaDate = (ts) => (ts ? new Date(Date.parse(ts) - LIMA_OFFSET_MS).toISOString().slice(0, 10) : null);
const monthOf = (date) => String(date).slice(0, 7);
function addDays(date, days) { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function monthStart(date) { return `${monthOf(date)}-01`; }
function monthEnd(date) { const d = new Date(`${monthStart(date)}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); }
function prevMonthStart(date) { const d = new Date(`${monthStart(date)}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10); }
const between = (x, a, b) => x !== null && x >= a && x <= b;
const latest = (rows) => rows.slice().sort((a, b) => String(b.set_at).localeCompare(String(a.set_at)) || n0(b.id) - n0(a.id))[0];

// Kilos of coffee in an order line (checked on the real lines, 11 Dec 2026):
//   'kg' and '1kg': the quantity is kilos (one June 2026 line says a size of 100 by mistake; its price is per kg);
//   'g': quantity × the line's bag size in grams;
//   'und' and 'unidad' (lines brought from the sheets): kilos when the price per unit is above 1.2 times the product's
//     bag price (a 250 g Blend bag is S/ 20; these lines are S/ 28 to 50 each), otherwise bags of the product's size.
// Lines that are not coffee by weight (ml, products sold by the unit) count 0.
function orderItemKg(item, product) {
  const p = product || null;
  if (p && p.unit && p.unit !== 'g' && p.unit !== 'kg') return 0;
  const q = n0(item.quantity);
  if (item.unit === 'kg' || item.unit === '1kg') return q;
  if (item.unit === 'g') return n0(item.pack_size) / 1000 * q;
  if ((item.unit === 'und' || item.unit === 'unidad') && p) {
    if (p.unit === 'kg') return n0(p.pack_size) * q;
    if (p.unit === 'g') return q > 0 && n0(item.line_total_cents) / q > 1.2 * n0(p.price_cents) ? q : n0(p.pack_size) / 1000 * q;
  }
  return 0;
}

// Depreciation of an asset until a date: the same rule as Salud → Configurar (fincas 0112): the cost minus its
// residual value, spread over its years of use, for each full month from its purchase until the date (or until it
// was retired). Land and assets without years of use do not depreciate.
function fullMonths(from, to) {
  const [fy, fm, fd] = from.split('-').map(Number), [ty, tm, td] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
}
function assetDepreciation(a, until) {
  const life = num(a.useful_life_years);
  if (!life || a.kind === 'land' || until < a.purchase_date) return 0;
  const end = a.retired_on && a.retired_on < until ? a.retired_on : until;
  const base = n0(a.cost) - n0(a.residual_value);
  return Math.min(base, round(base / (life * 12) * Math.max(fullMonths(a.purchase_date, end), 0)));
}

// Which bucket a gasto goes to: a sueldo by its person, any other gasto by its category; operativo when nothing says
// otherwise. Only gastos of the coffee cost centre, and never an investment, can be coffee cost.
function expenseBucket(e, buckets, roles) {
  if (e.cost_centre !== 'coffee' || e.is_investment) return 'operativo';
  if (e.category === 'Personal') {
    const r = latest(roles.filter((x) => x.party_id === e.supplier_party_id));
    if (r) return r.bucket;
  }
  const b = latest(buckets.filter((x) => x.category === e.category));
  return b ? b.bucket : 'operativo';
}

// All the calculations over one business's data (see loadData). `today` is the Lima date (YYYY-MM-DD).
function costCalculator(data, { today }) {
  const d = {
    lots: data.lots || [], estimates: data.estimates || [], purchases: data.purchases || [], roasts: data.roasts || [],
    items: data.items || [], products: data.products || [], expenses: data.expenses || [], history: data.history || [],
    buckets: data.buckets || [], roles: data.roles || [], openingCosts: data.openingCosts || [],
    assets: data.assets || [], loanPayments: (data.loanPayments || []).filter((x) => x.status !== 'cancelled'),
  };
  const roasts = d.roasts.filter((t) => n0(t.green_in_kg) > 0 && n0(t.roasted_out_kg) > 0)
    .map((t) => ({ ...t, day: limaDate(t.roasted_at) }));
  const items = d.items.map((i) => ({ ...i, day: limaDate(i.orders && i.orders.created_at), cancelled: i.orders && i.orders.status === 'cancelled' }))
    .map((i) => ({ ...i, kg: orderItemKg(i, i.products) }));
  const expenses = d.expenses.filter((e) => e.status === 'recorded').map((e) => ({ ...e, bucket: expenseBucket(e, d.buckets, d.roles) }));

  // Each month: the gastos of each bucket and the base they are shared over. A bucket whose base is 0 that month
  // stays as gasto operativo.
  const rateCache = new Map();
  function monthRates(date) {
    const m = monthOf(date);
    if (rateCache.has(m)) return rateCache.get(m);
    const ini = monthStart(date), fin = monthEnd(date);
    const r = { compra: 0, tueste: 0, empaque: 0, operativo: 0, kg_verde: 0, kg_tostado: 0, kg_vendido: 0 };
    expenses.forEach((e) => { if (between(e.expense_date, ini, fin)) r[e.bucket] += n0(e.amount); });
    d.estimates.forEach((x) => { if (between(limaDate(x.created_at), ini, fin)) r.kg_verde += n0(x.green_kg); });
    roasts.forEach((t) => { if (between(t.day, ini, fin)) r.kg_tostado += n0(t.roasted_out_kg); });
    items.forEach((i) => { if (!i.cancelled && between(i.day, ini, fin)) r.kg_vendido += i.kg; });
    rateCache.set(m, r);
    return r;
  }
  const perKg = (money, kg) => (kg > 0 ? money / kg : 0);

  // Each green lot's cost.
  //   Coffee in the lot before the app (initial kg minus the green estimated from the app's compras) costs, per kg,
  //   the first of: what the owners set, the lot's own cost, or the average price of the parchment of the old compras
  //   sheet in the 90 days before the lot arrived (all of the sheet when it has no arrival date) ÷ 0.8.
  //   Each compra of the app adds its money and its estimated green kg, plus its share of the month's buying gastos.
  //   Green estimated without a compra behind it has no known cost: it stays in the lot's kilos but out of the average.
  //   Roasted: each roast adds green kg × the lot's cost per kg and its share of the month's roasting gastos.
  let lotCache = null, roastList = [];
  function lotCosts() {
    if (lotCache) return lotCache;
    const byDelivery = new Map(d.purchases.map((u) => [u.delivery_id, u]));
    lotCache = d.lots.map((l) => {
      let appKg = 0, appKgPriced = 0, appMoney = 0;
      d.estimates.filter((x) => x.green_lot_id === l.id).forEach((x) => {
        appKg += n0(x.green_kg);
        const u = x.delivery_id ? byDelivery.get(x.delivery_id) : null;
        if (!u) return;
        const rt = monthRates(limaDate(x.created_at));
        appKgPriced += n0(x.green_kg);
        appMoney += n0(u.total) + n0(x.green_kg) * perKg(rt.compra, rt.kg_verde);
      });
      const sheet = d.history.filter((h) => h.coffee_state === 'parchment' && num(h.total) !== null
        && (!l.arrived_at || between(h.purchase_date, addDays(l.arrived_at, -90), l.arrived_at)));
      const sheetKg = sheet.reduce((s, h) => s + n0(h.kg), 0);
      const sheetCost = sheetKg > 0 ? round(sheet.reduce((s, h) => s + n0(h.total), 0) / sheetKg / GREEN_FROM_PARCHMENT) : null;
      const owners = latest(d.openingCosts.filter((c) => c.green_lot_id === l.id));
      const lotOwn = num(l.cost_cents_per_kg) !== null ? num(l.cost_cents_per_kg) / 100 : null;
      const openingCost = owners ? num(owners.cost_per_kg) : (lotOwn !== null ? lotOwn : sheetCost);
      const openingSource = owners ? 'dueños' : (lotOwn !== null ? 'lote' : (sheetCost !== null ? 'hoja de compras' : null));
      const openingKg = Math.max(n0(l.initial_kg) - appKg, 0);
      let cpk = null;
      if (!(openingKg > 0 && openingCost === null) && openingKg + appKgPriced > 0) {
        cpk = round((openingKg * (openingCost || 0) + appMoney) / (openingKg + appKgPriced));
      }
      return { green_lot_id: l.id, lot_code: l.lot_code, current_kg: n0(l.current_kg), opening_kg: openingKg, opening_cost_per_kg: openingCost,
        opening_source: openingSource, app_green_kg: appKg, app_money: appMoney, unpriced_green_kg: appKg - appKgPriced, cost_per_kg: cpk };
    });
    // Roasted cost: each roast with its cost.
    const byLot = new Map(lotCache.map((l) => [l.green_lot_id, l]));
    roastList = roasts.filter((t) => byLot.has(t.green_lot_id)).map((t) => {
      const l = byLot.get(t.green_lot_id), rt = monthRates(t.day);
      const cost = l.cost_per_kg === null ? null
        : n0(t.green_in_kg) * l.cost_per_kg + n0(t.roasted_out_kg) * perKg(rt.tueste, rt.kg_tostado);
      return { roast_id: t.id, roasted_on: t.day, green_lot_id: t.green_lot_id, roasted_kg: n0(t.roasted_out_kg), cost };
    });
    lotCache.forEach((l) => {
      const mine = roastList.filter((r) => r.green_lot_id === l.green_lot_id);
      l.roasted_kg = mine.length ? mine.reduce((s, r) => s + r.roasted_kg, 0) : null;
      l.roasted_cost_per_kg = l.cost_per_kg !== null && l.roasted_kg > 0 ? round(mine.reduce((s, r) => s + r.cost, 0) / l.roasted_kg) : null;
    });
    return lotCache;
  }
  function roastCosts() { lotCosts(); return roastList.filter((r) => r.cost !== null); }

  // Roasting yield of all roasts: kg roasted ÷ kg green.
  const yieldAll = (() => {
    const g = roasts.reduce((s, t) => s + n0(t.green_in_kg), 0);
    return g > 0 ? roasts.reduce((s, t) => s + n0(t.roasted_out_kg), 0) / g : null;
  })();

  // A month's cost of sales: each order line's kg × the cost per kg of the coffee roasted in that month and the month
  // before (what was being sold then). When nothing was roasted in those two months (February to April 2026), an
  // estimate from the parchment bought in the 90 days before the month's end (old sheet and app compras) ÷ 0.8 ÷ the
  // roasting yield; the page says the month is estimated. Without either (January 2026: no compras before it), the
  // month has no cost, never an invented one. Plus the month's bags (empaque) when there were sales. The gastos that
  // went into the coffee cost leave the gastos operativos.
  function costsMonth(date) {
    const ini = monthStart(date);
    const fin = monthEnd(date) < today ? monthEnd(date) : today;
    const rt = monthRates(date);
    const window = roastCosts().filter((r) => between(r.roasted_on, prevMonthStart(date), fin));
    const wKg = window.reduce((s, r) => s + r.roasted_kg, 0);
    const ventana = wKg > 0 ? round(window.reduce((s, r) => s + r.cost, 0) / wKg) : null;
    const parch = d.history.filter((h) => h.coffee_state === 'parchment' && num(h.total) !== null).map((h) => ({ kg: n0(h.kg), total: n0(h.total), d: h.purchase_date }))
      .concat(d.purchases.filter((u) => u.coffee_state === 'parchment' && num(u.total) !== null).map((u) => ({ kg: n0(u.kg), total: n0(u.total), d: u.purchase_date })))
      .filter((p) => between(p.d, addDays(fin, -90), fin));
    const pKg = parch.reduce((s, p) => s + p.kg, 0);
    const estimado = pKg > 0 && yieldAll ? round(parch.reduce((s, p) => s + p.total, 0) / pKg / GREEN_FROM_PARCHMENT / yieldAll) : null;
    const cpk = ventana !== null ? ventana : estimado;
    const lines = items.filter((i) => !i.cancelled && between(i.day, ini, fin) && i.kg > 0);
    const kg = lines.reduce((s, i) => s + i.kg, 0);
    const kgCon = cpk !== null ? kg : 0;
    const gastos = expenses.filter((e) => !e.is_investment && between(e.expense_date, ini, fin)).reduce((s, e) => s + n0(e.amount), 0);
    const alCosto = (rt.kg_verde > 0 ? rt.compra : 0) + (rt.kg_tostado > 0 ? rt.tueste : 0) + (rt.kg_vendido > 0 ? rt.empaque : 0);
    return {
      kg_vendidos: round(kg, 3),
      lineas_sin_costo: kgCon > 0 ? 0 : lines.length,
      costo_estimado: ventana === null && estimado !== null,
      costo_kg_tostado: cpk,
      costo_ventas: kgCon > 0 ? round(kg * cpk + (kg > 0 ? rt.empaque : 0)) : null,
      gastos_al_costo: round(alCosto),
      gastos_operativos_netos: round(gastos - alCosto),
      ...belowEbitda(date),
    };
  }

  // Below EBITDA for a month: the month's depreciation (the whole month, as Configurar counts it) and the interest of
  // the loan payments made that month (gasto financiero).
  function belowEbitda(date) {
    const next = (() => { const x = new Date(`${monthStart(date)}T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); return x.toISOString().slice(0, 10); })();
    const dep = d.assets.reduce((s, a) => s + assetDepreciation(a, next) - assetDepreciation(a, monthStart(date)), 0);
    const interest = d.loanPayments.filter((x) => between(x.payment_date, monthStart(date), monthEnd(date))).reduce((s, x) => s + n0(x.interest), 0);
    return { depreciacion: round(dep), intereses: round(interest) };
  }
  // The depreciation of each asset in some months (dates of any day in them), for the detail of Salud → Año.
  function depreciationByAsset(dates) {
    return d.assets.map((a) => ({ nombre: a.name || 'Activo',
      monto: round(dates.reduce((s, x) => s + assetDepreciation(a, addDays(monthEnd(x), 1)) - assetDepreciation(a, monthStart(x)), 0)) }));
  }
  // What the assets are worth on a date: each active asset's cost minus its depreciation.
  function fixedAssetsValue(date) {
    return round(d.assets.filter((a) => a.status !== 'retired' && a.purchase_date <= date).reduce((s, a) => s + n0(a.cost) - assetDepreciation(a, date), 0));
  }

  // The owners' assumptions (Configurar → Impuesto y valor de la empresa) and the opening equity: the latest counts.
  const assumptions = latest(data.assumptions || []) || null;
  const eq = (data.equity || []).slice().sort((a, b) => String(b.set_at).localeCompare(String(a.set_at)) || n0(b.id) - n0(a.id))[0] || null;
  const equity = eq ? { fecha: eq.opening_date, capital: n0(eq.capital), resultados: n0(eq.retained_earnings),
    total: round(n0(eq.capital) + n0(eq.retained_earnings)), aproximado: /^aproximad/i.test(String(eq.notes || '').trim()) } : null;

  return { monthRates, lotCosts, roastCosts, costsMonth, depreciationByAsset, fixedAssetsValue, today, assumptions, equity, loans: data.loans || [], history: data.history || [] };
}

// Utilidad bruta, EBITDA and their margins over a month's sales (f = the month's flows with 'ventas').
function withMargins(f, c) {
  if (!c || c.costo_ventas === null) return c;
  const ventas = n0(f && f.ventas);
  const ub = ventas - c.costo_ventas, ebitda = ub - n0(c.gastos_operativos_netos);
  // Utilidad operativa = EBITDA − depreciación; utilidad antes de impuestos = operativa − intereses. Utilidad neta
  // waits for the tax regime (impuesto a la renta), so it is not calculated.
  const uo = ebitda - n0(c.depreciacion), uai = uo - n0(c.intereses);
  return { ...c, utilidad_bruta: round(ub), margen_bruto: ventas > 0 ? round(100 * ub / ventas, 1) : null,
    ebitda: round(ebitda), margen_ebitda: ventas > 0 ? round(100 * ebitda / ventas, 1) : null,
    utilidad_operativa: round(uo), margen_operativo: ventas > 0 ? round(100 * uo / ventas, 1) : null,
    utilidad_antes_impuestos: round(uai) };
}

// Impuesto a la renta and utilidad neta, with the owners' assumptions (Configurar):
//   General and MYPE Tributario: the rate over the profit before taxes (nothing when there is a loss);
//   RER: the rate over the sales, profit or not;
//   Nuevo RUS: a fixed monthly quota, not on the profit: no income tax is subtracted here.
// The month's tax is a provision at the year's rate; the year's tax is over the year's profit.
function taxFor(uai, ventas, a) {
  if (!a || uai === null || uai === undefined) return null;
  const rate = n0(a.tasa_renta) / 100;
  if (a.regimen === 'nrus') return 0;
  if (a.regimen === 'rer') return round(n0(ventas) * rate);
  return round(Math.max(uai, 0) * rate);
}
function withNet(c, ventas, a) {
  if (!c || c.utilidad_antes_impuestos === undefined || c.utilidad_antes_impuestos === null) return c;
  const tax = taxFor(c.utilidad_antes_impuestos, ventas, a);
  if (tax === null) return c;
  const un = c.utilidad_antes_impuestos - tax, v = n0(ventas);
  return { ...c, impuesto_renta: tax, utilidad_neta: round(un), margen_neto: v > 0 ? round(100 * un / v, 1) : null };
}
function assumptionsOut(calc) {
  const a = calc.assumptions;
  return { supuestos: a ? { regimen: a.regimen, tasa_renta: num(a.tasa_renta), multiplo: num(a.multiplo), aproximado: !!a.aproximado,
    desde: a.set_at, notas: a.notes || null } : null, patrimonio: calc.equity };
}

// The month (Salud → Mes): the database's health of the month (finance_health_v1) with the costs added.
function healthMonth(v1, calc) {
  const mes = String(v1.mes).slice(0, 10);
  return { ...v1, ...assumptionsOut(calc),
    costos: withNet(withMargins(v1.flujos, calc.costsMonth(mes)), v1.flujos && v1.flujos.ventas, calc.assumptions),
    costos_anterior: withNet(withMargins(v1.anterior, calc.costsMonth(prevMonthStart(mes))), v1.anterior && v1.anterior.ventas, calc.assumptions),
    faltan: (v1.faltan || []).filter((x) => x !== 'costo por lote') };
}

// The year (Salud → Año): finance_health_year_v2 with each month's costs and the year added up. 'costos_desde' is the
// first month with a cost of sales, so a total is never read as complete when it is not.
function healthYear(v2, calc) {
  const meses = (v2.meses || []).map((m) => withNet(withMargins(m, calc.costsMonth(String(m.mes).slice(0, 10))), m.ventas, calc.assumptions));
  const pares = (v2.meses || []).map((m, i) => [m, meses[i]]);
  const con = pares.filter(([, c]) => c.costo_ventas !== null);
  const costo = con.length ? con.reduce((s, [, c]) => s + c.costo_ventas, 0) : null;
  const ventasCon = con.reduce((s, [m]) => s + n0(m.ventas), 0);
  const total = {
    kg_vendidos: round(meses.reduce((s, c) => s + c.kg_vendidos, 0), 3),
    costo_ventas: round(costo),
    ventas_con_costo: round(ventasCon),
    gastos_al_costo: round(meses.reduce((s, c) => s + c.gastos_al_costo, 0)),
    gastos_operativos_netos: round(meses.reduce((s, c) => s + c.gastos_operativos_netos, 0)),
    costos_desde: con.length ? String(con[0][0].mes).slice(0, 10) : null,
    meses_sin_costo: pares.filter(([m, c]) => c.costo_ventas === null && n0(m.ventas) > 0).length,
  };
  if (costo !== null) {
    const suma = (k) => con.reduce((s, [, c]) => s + n0(c[k]), 0);
    total.utilidad_bruta = round(ventasCon - costo);
    total.margen_bruto = ventasCon > 0 ? round(100 * (ventasCon - costo) / ventasCon, 1) : null;
    total.ebitda = round(suma('ebitda'));
    total.margen_ebitda = ventasCon > 0 ? round(100 * suma('ebitda') / ventasCon, 1) : null;
    total.depreciacion = round(suma('depreciacion'));
    total.intereses = round(suma('intereses'));
    total.utilidad_operativa = round(suma('utilidad_operativa'));
    total.margen_operativo = ventasCon > 0 ? round(100 * suma('utilidad_operativa') / ventasCon, 1) : null;
    total.utilidad_antes_impuestos = round(suma('utilidad_antes_impuestos'));
  }
  // ROA before taxes: the year's profit before taxes ÷ what the company has today (bank + green coffee + assets).
  // Without what customers owe us (known only for today in Mes) and without the roasted coffee in stock.
  const anio = Number(v2.anio) || Number(String((v2.meses || [{}])[0].mes || '').slice(0, 4));
  const corte = calc.today && String(anio) === calc.today.slice(0, 4) ? calc.today : `${anio}-12-31`;
  const cafe = calc.lotCosts().reduce((s, l) => s + (l.cost_per_kg !== null ? l.current_kg * l.cost_per_kg : 0), 0);
  const activos = { banco: num(v2.efectivo), cafe_verde: round(cafe), activos_fijos: calc.fixedAssetsValue(corte) };
  activos.total = round(n0(activos.banco) + activos.cafe_verde + activos.activos_fijos);
  total.activos = activos;
  total.roa_antes_impuestos = total.utilidad_antes_impuestos !== undefined && activos.total > 0
    ? round(100 * total.utilidad_antes_impuestos / activos.total, 1) : null;
  // With the owners' assumptions: the year's tax, utilidad neta, ROA, ROE and the value of the company.
  const a = calc.assumptions;
  if (a && total.utilidad_antes_impuestos !== undefined) {
    total.impuesto_renta = taxFor(total.utilidad_antes_impuestos, total.ventas_con_costo, a);
    total.utilidad_neta = round(total.utilidad_antes_impuestos - total.impuesto_renta);
    total.margen_neto = ventasCon > 0 ? round(100 * total.utilidad_neta / ventasCon, 1) : null;
    total.roa = activos.total > 0 ? round(100 * total.utilidad_neta / activos.total, 1) : null;
    if (calc.equity && calc.equity.total > 0) total.roe = round(100 * total.utilidad_neta / calc.equity.total, 1);
  }
  if (a && num(a.multiplo) && total.ebitda !== undefined) total.valor_empresa = round(total.ebitda * num(a.multiplo));
  return { ...v2, ...assumptionsOut(calc), costos_meses: meses, costos: total };
}

// The Café tab: each green lot with its cost and value, the roasted cost per kg, each product's margin at its price,
// and the old compras sheet as history.
function coffee(data, calc) {
  const lots = calc.lotCosts().slice().sort((a, b) => String(a.lot_code).localeCompare(String(b.lot_code)));
  const byLot = new Map(lots.map((l) => [l.green_lot_id, l]));
  const productKg = (p) => (p.unit === 'g' ? n0(p.pack_size) / 1000 : n0(p.pack_size));
  const history = data.history || [];
  const dates = history.map((h) => h.purchase_date).sort();
  return {
    lotes: lots.map((l) => ({ id: l.green_lot_id, lote: l.lot_code, kg: l.current_kg, costo_kg: l.cost_per_kg,
      valor: l.cost_per_kg !== null ? round(l.current_kg * l.cost_per_kg) : null,
      kg_antes: l.opening_kg, costo_antes: l.opening_cost_per_kg, fuente_antes: l.opening_source, kg_app: l.app_green_kg,
      kg_sin_precio: round(l.unpriced_green_kg), kg_tostado: l.roasted_kg, costo_kg_tostado: l.roasted_cost_per_kg })),
    productos: (data.products || []).filter((p) => p.status === 'active' && (p.unit === 'g' || p.unit === 'kg') && n0(p.pack_size) > 0)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map((p) => {
        const l = byLot.get(p.green_lot_id) || null, kg = productKg(p), precio = n0(p.price_cents) / 100;
        const costo = l && l.roasted_cost_per_kg !== null ? round(l.roasted_cost_per_kg * kg) : null;
        return { producto: p.name, lote: l ? l.lot_code : null, precio, kg, costo,
          margen: costo !== null && precio > 0 ? round(100 * (precio - l.roasted_cost_per_kg * kg) / precio, 1) : null };
      }),
    historial: { compras: history.length, desde: dates[0] || null, hasta: dates[dates.length - 1] || null,
      kg_pergamino: round(history.filter((h) => h.coffee_state === 'parchment').reduce((s, h) => s + n0(h.kg), 0)),
      kg_cerezo: round(history.filter((h) => h.coffee_state === 'cherry').reduce((s, h) => s + n0(h.kg), 0)),
      sin_precio: history.filter((h) => num(h.total) === null).length },
  };
}

// Reads the business's data with the server key (call it only after the owner is checked), 1000 rows at a time.
const SOURCES = {
  lots: (f) => `green_lots?roastery_farm_id=eq.${f}&select=id,lot_code,current_kg,initial_kg,arrived_at,cost_cents_per_kg`,
  estimates: (f) => `green_lot_estimates?business_id=eq.${f}&status=neq.reversed&select=id,green_lot_id,green_kg,delivery_id,created_at`,
  purchases: (f) => `purchases?business_id=eq.${f}&status=neq.cancelled&select=id,delivery_id,total,kg,purchase_date,coffee_state,farmer_id,buyer_id`,
  roasts: (f) => `roast_events?farm_id=eq.${f}&status=eq.completed&select=id,green_lot_id,green_in_kg,roasted_out_kg,roasted_at`,
  items: (f) => `order_items?farm_id=eq.${f}&select=id,unit,pack_size,quantity,line_total_cents,product_name,orders!inner(created_at,status,customer_name,payment_status,subtotal_cents,discount_cents),products(unit,pack_size,price_cents)`,
  products: (f) => `products?farm_id=eq.${f}&select=id,name,unit,pack_size,price_cents,status,green_lot_id`,
  expenses: (f) => `expenses?business_id=eq.${f}&select=id,amount,expense_date,status,cost_centre,category,supplier_party_id,is_investment`,
  history: (f) => `purchase_history?business_id=eq.${f}&select=id,purchase_date,coffee_state,kg,total,supplier_name`,
  buckets: (f) => `cost_category_buckets?business_id=eq.${f}&select=id,category,bucket,set_at`,
  roles: (f) => `staff_cost_roles?business_id=eq.${f}&select=id,party_id,bucket,set_at`,
  openingCosts: (f) => `green_lot_opening_costs?business_id=eq.${f}&select=id,green_lot_id,cost_per_kg,set_at`,
  parties: (f) => `parties?business_id=eq.${f}&select=id,name`, // the names of the farmers (resumen-anio.js)
  assets: (f) => `fixed_assets?business_id=eq.${f}&select=id,name,kind,purchase_date,cost,useful_life_years,residual_value,status,retired_on`,
  loanPayments: (f) => `loan_payments?business_id=eq.${f}&select=id,payment_date,principal,interest,status`,
  // For the Estados financieros (estados-financieros.js): parchment in stock, owners' withdrawals and loans.
  parchment: (f) => `lot_stock?business_id=eq.${f}&coffee_state=eq.parchment&status=eq.active&select=id,kg_now`,
  withdrawals: (f) => `owner_withdrawals?business_id=eq.${f}&select=id,withdrawal_date,amount,status`,
  loans: (f) => `loans?business_id=eq.${f}&select=id,amount,start_date,status`,
  assumptions: (f) => `finance_assumptions?business_id=eq.${f}&select=id,regimen,tasa_renta,multiplo,aproximado,notes,set_at`,
  equity: (f) => `opening_equity?business_id=eq.${f}&select=id,opening_date,capital,retained_earnings,notes,set_at`,
};
async function loadData(farmId, { fetchImpl, url, key }) {
  const page = 1000;
  async function all(path) {
    const rows = [];
    for (let from = 0; ; from += page) {
      const res = await fetchImpl(`${url}/rest/v1/${path}&order=id`, {
        headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + page - 1}`, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`No se pudo leer ${path.split('?')[0]} (${res.status})`);
      const chunk = await res.json();
      rows.push(...chunk);
      if (chunk.length < page) return rows;
    }
  }
  const keys = Object.keys(SOURCES);
  const lists = await Promise.all(keys.map((k) => all(SOURCES[k](farmId))));
  const data = Object.fromEntries(keys.map((k, i) => [k, lists[i]]));
  return { ...data, history: historiaSinRepetidas(data.history, data.purchases, data.parties) };
}

const todayLima = (now = Date.now()) => new Date(now - LIMA_OFFSET_MS).toISOString().slice(0, 10);

module.exports = { orderItemKg, expenseBucket, assetDepreciation, taxFor, assumptionsOut, costCalculator, withMargins, healthMonth, healthYear, coffee, loadData, todayLima, limaDate };
