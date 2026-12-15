// Compras de café in Salud (Año and Mes): the app's compras plus the old compras sheet (purchase_history), so the year
// is complete (General Manager, 15 Dec 2026: "we have a problem: ... I have more compras here"). Before, only the
// compras registered in the app were added. The Estados already counted both.
//
// Rules:
//   1. A compra of the sheet counts on its date, with its total. One without a price counts nothing until it has one.
//   2. The sheet's rows that were also registered in the app were left out when it was imported, so nothing counts twice.
//   3. The sheet wrote some names short: a name of two words or more that begins exactly one longer name is that person.
//   4. A row of the sheet without a price is the same coffee as a compra of the app when the supplier, the kind of coffee
//      and the kilos are the same and the app's date is that day or later: the app dates a compra the day it gets its
//      price (General Manager, 15 Dec 2026). The app's one counts; the sheet's row stays in the database as it is.
const n0 = v => Number(v) || 0;
const cents = v => Math.round(v * 100) / 100;
const day = v => String(v || '').slice(0, 10);

const conPrecio = historia => (historia || []).filter(h => h.total !== null && h.total !== undefined);
const entre = (historia, desde, hasta) => conPrecio(historia).filter(h => day(h.purchase_date) >= desde && day(h.purchase_date) <= hasta);
const delMes = (historia, mes) => entre(historia, `${day(mes).slice(0, 7)}-01`, `${day(mes).slice(0, 7)}-31`);
const delAnio = (historia, anio) => entre(historia, `${anio}-01-01`, `${anio}-12-31`);

function sumar(f, filas) {
  if (!f || f.compras === undefined) return f;
  const hoja = filas.reduce((s, h) => s + n0(h.total), 0);
  return { ...f, compras: cents(n0(f.compras) + hoja) };
}

function mesAnterior(mes) {
  const d = new Date(`${day(mes).slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}

// The month (finance_health_v1): this month and the one before.
function monthWithHistory(v1, historia) {
  if (!v1 || !v1.flujos) return v1;
  return { ...v1, flujos: sumar(v1.flujos, delMes(historia, v1.mes)), anterior: sumar(v1.anterior, delMes(historia, mesAnterior(v1.mes))) };
}

// The year (finance_health_year_v2): each month, the total, the year before and since when there are compras.
function yearWithHistory(v2, historia) {
  if (!v2 || !v2.meses) return v2;
  const y = Number(v2.anio), antes = v2.datos_desde && v2.datos_desde.compras;
  const primera = [antes && day(antes), ...conPrecio(historia).map(h => day(h.purchase_date))].filter(Boolean).sort()[0];
  return { ...v2, meses: v2.meses.map(m => sumar(m, delMes(historia, m.mes))), total: sumar(v2.total, delAnio(historia, y)),
    anterior: sumar(v2.anterior, delAnio(historia, y - 1)),
    ...(v2.datos_desde ? { datos_desde: { ...v2.datos_desde, compras: primera || antes } } : {}) };
}

// Rule 3: the rows [{ amount, nombre }] with each short name replaced by the longest one it can only be.
function unirNombres(filas) {
  const limpio = v => String(v || '').trim().replace(/\s+/g, ' '), clave = v => limpio(v).toLowerCase();
  const nombres = [...new Map(filas.map(f => [clave(f.nombre), limpio(f.nombre)])).values()];
  const largo = corto => {
    if (!corto.includes(' ')) return corto;
    const siguen = nombres.filter(n => clave(n).startsWith(`${clave(corto)} `)).sort((a, b) => b.length - a.length);
    // All of them must be the same person: each one begins the longest.
    return siguen.length && siguen.every(n => n === siguen[0] || clave(siguen[0]).startsWith(`${clave(n)} `)) ? siguen[0] : corto;
  };
  const de = new Map(nombres.map(n => [clave(n), largo(n)]));
  return filas.map(f => ({ ...f, nombre: de.get(clave(f.nombre)) }));
}

// Rule 4. Each compra of the app takes out one row of the sheet at most.
function historiaSinRepetidas(historia, compras, personas) {
  const clave = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const nombres = new Map((personas || []).map(p => [p.id, clave(p.name)]));
  const libres = (compras || []).filter(c => c.total !== null && c.total !== undefined);
  return (historia || []).filter(h => {
    if (h.total !== null && h.total !== undefined) return true;
    const i = libres.findIndex(c => clave(h.supplier_name) && nombres.get(c.farmer_id || c.buyer_id) === clave(h.supplier_name)
      && c.coffee_state === h.coffee_state && n0(c.kg) === n0(h.kg) && day(c.purchase_date) >= day(h.purchase_date));
    if (i < 0) return true;
    libres.splice(i, 1);
    return false;
  });
}

module.exports = { historiaSinRepetidas, monthWithHistory, yearWithHistory, delAnio, unirNombres };
