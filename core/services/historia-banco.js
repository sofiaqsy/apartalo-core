/**
 * The bank lines of January to October 2026 were saved as history ('ignored'), with no link to a record. This finds the
 * record of each one when it is read (General Manager, 15 Dec 2026: "use this data to match some register on october").
 * Nothing is written: the records and the bank lines stay as they are.
 *
 * The rules:
 *  1. The same operation number and the same amount, at most 10 days apart (the sheet's date is the day it was written).
 *     The history came from the PDF statements, which print only the last 6 digits: '123456' is the sheet's '7123456'.
 *  2. Without that: the same amount and at most 3 days apart, the same day first, only when exactly one line and one
 *     record fit. Never when both have an operation number and they are different. Marked 'monto': a person must check it.
 *  3. Each record explains one line only. When two fit, nothing is guessed.
 */
const op = v => String(v || '').replace(/\D/g, '').replace(/^0+/, '');          // as bank_op (fincas 0002)
const ops = v => String(v || '').split(',').map(op).filter(Boolean);            // a record can name several
// The bank's number against the record's: the same, or the last 6 digits of it when the bank's is a short one.
const mismo = (banco, registro) => banco === registro || (banco.length <= 6 && registro.length > 6 && banco.padStart(6, '0') === registro.slice(-6));
const centavos = v => Math.round(Math.abs(Number(v) || 0) * 100);
const dias = (a, b) => Math.abs(Date.parse(String(a).slice(0, 10)) - Date.parse(String(b).slice(0, 10))) / 86400000;

// lineas: [{id, fecha, monto, operacion}]; registros: [{fecha, monto, operacion, ...}]. Answers Map(line id → {registro, como}).
function emparejar(lineas, registros) {
  const hechos = new Map(), usados = new Set();
  const pasada = (como, cabe) => {
    const libres = registros.filter(r => !usados.has(r)), porLinea = new Map(), veces = new Map();
    for (const l of lineas) {
      if (hechos.has(l.id)) continue;
      const c = libres.filter(r => centavos(r.monto) === centavos(l.monto) && cabe(l, r));
      porLinea.set(l.id, c); c.forEach(r => veces.set(r, (veces.get(r) || 0) + 1));
    }
    for (const [id, c] of porLinea) if (c.length === 1 && veces.get(c[0]) === 1) { hechos.set(id, { registro: c[0], como }); usados.add(c[0]); }
  };
  const distinta = (l, r) => op(l.operacion) && ops(r.operacion).length > 0 && !ops(r.operacion).some(o => mismo(op(l.operacion), o));
  pasada('operacion', (l, r) => !!op(l.operacion) && ops(r.operacion).some(o => mismo(op(l.operacion), o)) && dias(l.fecha, r.fecha) <= 10);
  for (const margen of [0, 3]) pasada('monto', (l, r) => !distinta(l, r) && dias(l.fecha, r.fecha) <= margen);
  return hechos;
}

const mover = (fecha, n) => new Date(Date.parse(fecha) + n * 86400000).toISOString().slice(0, 10);

// The records that explain the history lines of money out between two dates. `leer(tabla, filtros)` reads all the rows.
// The lines and records of some days around are read too, so "exactly one" is also true at the edges of the month.
async function historiaDelBanco({ leer, cuenta, desde, hasta, esCargo }) {
  const entre = (campo, n) => `(${campo}.gte.${mover(desde, -n)},${campo}.lte.${mover(hasta, n)})`;
  const [lineas, pagos, partes, compras, anulados] = await Promise.all([
    leer('bank_movements', { select: 'id,movement_date,description,amount,operation_number', account_id: `eq.${cuenta}`, match_status: 'eq.ignored', amount: 'lt.0', and: entre('movement_date', 10) }),
    leer('payments', { select: 'id,payment_date,amount,bank_reference,kind,expense_id,party_id,counterparty_name,advance_id,advance_part_id',
      account_id: `eq.${cuenta}`, direction: 'eq.out', status: 'eq.recorded', bank_movement_id: 'is.null', and: entre('payment_date', 20) }),
    leer('advance_parts', { select: 'id,advance_id,part_date,amount,bank_reference', and: entre('part_date', 20) }),
    leer('purchase_history', { select: 'id,purchase_date,total,supplier_name', total: 'not.is.null', and: entre('purchase_date', 20) }),
    leer('advances', { select: 'id', status: 'eq.cancelled' }),
  ]);
  // A cancelled adelanto keeps its parts in the database (nothing is deleted there), but it explains nothing.
  const anulado = new Set(anulados.map(a => a.id));
  const conPago = new Set(pagos.map(p => String(p.advance_part_id)).filter(x => x !== 'null' && x !== 'undefined'));
  return emparejar(
    lineas.filter(l => !esCargo(l.description)).map(l => ({ id: l.id, fecha: l.movement_date, monto: l.amount, operacion: l.operation_number })),
    [...pagos.filter(p => !anulado.has(p.advance_id)).map(p => ({ tipo: 'pago', fecha: p.payment_date, monto: p.amount, operacion: p.bank_reference, pago: p })),
      ...partes.filter(p => !anulado.has(p.advance_id) && !conPago.has(String(p.id))).map(p => ({ tipo: 'adelanto', fecha: p.part_date, monto: p.amount, operacion: p.bank_reference, pago: { kind: 'advance', advance_id: p.advance_id } })),
      ...compras.map(c => ({ tipo: 'compra', fecha: c.purchase_date, monto: c.total, operacion: null, pago: { kind: 'purchase', counterparty_name: c.supplier_name } }))]);
}

module.exports = { emparejar, historiaDelBanco };
