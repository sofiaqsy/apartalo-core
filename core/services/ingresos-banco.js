// Ingresos of Salud (Año, Mes and Estados) from the real bank account. The General Manager, 15 Dec 2026: "we need
// read just about the real accounts", "the ingresos". Before, 'ventas' was the sum of the pedidos.
//
// Rules:
//   1. Ingresos = money that entered the BCP account − the owners' contributions − the loans received in the same
//      period. Contributions and loans enter the bank too, but nobody bought anything with them.
//   2. Everything else that enters is income (GM, 11 Dec 2026: all bank deposits are sales).
//   3. It is income when the money arrives. A pedido that is not paid yet is not income, so the Estados do not add
//      cuentas por cobrar to the balance either (estados-financieros.js).
// The database's answers (finance_health_v1 and finance_health_year_v2) stay as they are: here 'ventas' is replaced by
// the bank's money and the sum of the pedidos is kept in 'ventas_pedidos'.

const n0 = (v) => Number(v) || 0;
const cents = (v) => Math.round(v * 100) / 100;
const day = (v) => String(v || '').slice(0, 10);

// Loans received between two dates (inclusive), not cancelled.
function loansReceived(loans, from, to) {
  return (loans || []).filter((l) => l.status !== 'cancelled' && day(l.start_date) >= from && day(l.start_date) <= to)
    .reduce((s, l) => s + n0(l.amount), 0);
}

// One period's flows. Without the bank's money in the answer there is nothing to calculate: it stays as it came.
function flowsFromBank(f, prestamos = 0) {
  if (!f || f.entro === undefined || f.entro === null) return f;
  return { ...f, ventas_pedidos: f.ventas, prestamos_recibidos: cents(prestamos),
    ventas: cents(n0(f.entro) - n0(f.aportes) - prestamos) };
}

const monthRange = (mes) => [`${day(mes).slice(0, 7)}-01`, `${day(mes).slice(0, 7)}-31`];
function previousMonth(mes) {
  const d = new Date(`${day(mes).slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}

// The month (finance_health_v1): this month and the one before.
function monthFromBank(v1, loans) {
  if (!v1 || !v1.flujos) return v1;
  return { ...v1, flujos: flowsFromBank(v1.flujos, loansReceived(loans, ...monthRange(v1.mes))),
    anterior: flowsFromBank(v1.anterior, loansReceived(loans, ...monthRange(previousMonth(v1.mes)))) };
}

// The year (finance_health_year_v2): each month, the total and the year before.
function yearFromBank(v2, loans) {
  if (!v2 || !v2.meses) return v2;
  const y = Number(v2.anio);
  return { ...v2,
    meses: v2.meses.map((m) => flowsFromBank(m, loansReceived(loans, ...monthRange(m.mes)))),
    total: flowsFromBank(v2.total, loansReceived(loans, `${y}-01-01`, `${y}-12-31`)),
    anterior: flowsFromBank(v2.anterior, loansReceived(loans, `${y - 1}-01-01`, `${y - 1}-12-31`)) };
}

module.exports = { loansReceived, flowsFromBank, monthFromBank, yearFromBank };
