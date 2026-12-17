// The gastos of a provider for their profile and report (General Manager, 17 Dec 2026: "I can't see all the insumos").
// Money is for owners only. Rows come from area_expenses_recent_v7, the same view of every Gastos tab, so a gasto has the
// same state and opens the same detail everywhere: Pagado, paid in part (falta) or waiting.
const n0 = (v) => Number(v) || 0;
const cents = (v) => Math.round(v * 100) / 100;

const VISTA = (farmId, partyId) => `area_expenses_recent_v7?${new URLSearchParams({
  select: '*', business_id: `eq.${farmId}`, proveedor_id: `eq.${partyId}`, order: 'expense_date.desc,id.desc', limit: '500',
})}`;

// What is still owed of one gasto.
const debeDe = (g) => (g.status === 'Pagado' ? 0 : g.falta == null ? n0(g.amount) : n0(g.falta));

/**
 * detalle: party_detail_v2 or party_report_v2. filas: the gastos, or null when they could not be read.
 * Adds gastos_lista, gastos { n, total, pagado, debe } and le_debemos (coffee not paid yet + gastos not paid yet).
 * dinero.debe stays as it was (only coffee), for the phones with an older app.
 */
function conGastos(detalle, filas) {
  if (!detalle || detalle.puede_editar !== true) return detalle;
  if (!Array.isArray(filas)) return { ...detalle, gastos_lista: null };
  const total = filas.reduce((s, g) => s + n0(g.amount), 0);
  const debe = filas.reduce((s, g) => s + debeDe(g), 0);
  return {
    ...detalle,
    gastos_lista: filas.map((g) => ({ ...g, debe: cents(debeDe(g)), situacion: debeDe(g) <= 0 ? 'Pagado' : debeDe(g) < n0(g.amount) ? 'Pagado en parte' : 'Pendiente' })),
    gastos: { n: filas.length, total: cents(total), pagado: cents(total - debe), debe: cents(debe) },
    le_debemos: cents(n0(detalle.dinero && detalle.dinero.debe) + debe),
  };
}

module.exports = { VISTA, conGastos };
