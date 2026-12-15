/**
 * The bank lines of January to October 2026 were saved as history ('ignored'), with no link to a record. This finds the
 * record of each one when it is read (General Manager, 15 Dec 2026).
 * Nothing is written: the records and the bank lines stay as they are.
 *
 * The rules:
 *  1. The same operation number and the same amount, at most 10 days apart (the sheet's date is the day it was written).
 *     The history came from the PDF statements, which print only the last 6 digits: '123456' is the sheet's '7123456'.
 *     A coffee purchase with its operation number written can be paid in parts, or two with one transfer: there the
 *     bank's amount can be smaller than the purchases' total, never bigger by more than S/ 1 (rounding), and at most 30
 *     days apart, because a person wrote that number on that purchase.
 *  2. Without that: the same amount and at most 3 days apart, the nearest day first, only when exactly one line and one
 *     record fit. Never when both have an operation number and they are different. Marked 'monto': a person must check it.
 *  3. The same day, the same amount and as many lines as records (two and two): one each, in order.
 *  4. A record paid with two transfers of the same day that add up to it (800: 400 + 400), only when
 *     exactly one pair fits. 3 and 4 are also marked 'monto'.
 *  5. In any other case a record explains one line only, and when two fit nothing is guessed.
 */
const op = v => String(v || '').replace(/\D/g, '').replace(/^0+/, '');          // as bank_op (fincas 0002)
const ops = v => String(v || '').split(',').map(op).filter(Boolean);            // a record can name several
// The bank's number against the record's: the same, or the last 6 digits of it when the bank's is a short one.
const mismo = (banco, registro) => banco === registro || (banco.length <= 6 && registro.length > 6 && banco.padStart(6, '0') === registro.slice(-6));
const centavos = v => Math.round(Math.abs(Number(v) || 0) * 100);
const dias = (a, b) => Math.abs(Date.parse(String(a).slice(0, 10)) - Date.parse(String(b).slice(0, 10))) / 86400000;

// lineas: [{id, fecha, monto, operacion}]; registros: [{fecha, monto, operacion, parcial, ...}]. Answers Map(line id → {registro, como}).
function emparejar(lineas, registros) {
  const hechos = new Map(), usados = new Set();
  const pasada = (como, cabe) => {
    const libres = registros.filter(r => !usados.has(r)), porLinea = new Map(), veces = new Map();
    for (const l of lineas) {
      if (hechos.has(l.id)) continue;
      const c = libres.filter(r => cabe(l, r));
      porLinea.set(l.id, c); c.forEach(r => veces.set(r, (veces.get(r) || 0) + 1));
    }
    for (const [id, c] of porLinea) if (c.length === 1 && veces.get(c[0]) === 1) { hechos.set(id, { registro: c[0], como }); usados.add(c[0]); }
  };
  const igual = (l, r) => centavos(r.monto) === centavos(l.monto);
  const distinta = (l, r) => op(l.operacion) && ops(r.operacion).length > 0 && !ops(r.operacion).some(o => mismo(op(l.operacion), o));
  pasada('operacion', (l, r) => !!op(l.operacion) && ops(r.operacion).some(o => mismo(op(l.operacion), o)) && dias(l.fecha, r.fecha) <= (r.parcial ? 30 : 10)
    && (igual(l, r) || (r.parcial && centavos(l.monto) <= centavos(r.monto) + 100)));
  for (const margen of [0, 1, 2, 3]) pasada('monto', (l, r) => igual(l, r) && !r.parcial && !distinta(l, r) && dias(l.fecha, r.fecha) <= margen);
  const sueltos = () => registros.filter(r => !usados.has(r) && !r.parcial), porVer = () => lineas.filter(l => !hechos.has(l.id));
  const dia = v => String(v).slice(0, 10), anotar = (l, registro) => { hechos.set(l.id, { registro, como: 'monto' }); usados.add(registro); };
  // Rule 3.
  const clave = x => `${dia(x.fecha)}|${centavos(x.monto)}`, grupos = new Map();
  for (const l of porVer()) grupos.set(clave(l), [...(grupos.get(clave(l)) || []), l]);
  for (const [k, ls] of grupos) {
    const rs = sueltos().filter(r => clave(r) === k);
    if (rs.length === ls.length && ls.every(l => rs.every(r => !distinta(l, r)))) ls.forEach((l, i) => anotar(l, rs[i]));
  }
  // Rule 4.
  const pares = [], libresAhora = porVer();
  for (const r of sueltos()) {
    const caben = [];
    libresAhora.forEach((a, i) => libresAhora.slice(i + 1).forEach(b => {
      if (dia(a.fecha) === dia(b.fecha) && dias(a.fecha, r.fecha) <= 3 && centavos(a.monto) + centavos(b.monto) === centavos(r.monto)
        && !distinta(a, r) && !distinta(b, r)) caben.push([a, b]);
    }));
    if (caben.length === 1) pares.push([r, caben[0]]);
  }
  for (const [r, par] of pares) if (pares.every(([o, p]) => o === r || !p.some(l => par.includes(l)))) par.forEach(l => anotar(l, r));
  return hechos;
}

const soles = v => `S/ ${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The old compras: one record per operation number written on them; those without one, by amount and date.
function registrosDeCompras(compras, operaciones) {
  const porOp = new Map(), conOp = new Set(), porId = new Map(compras.map(c => [String(c.id), c]));
  for (const o of operaciones) {
    const c = porId.get(String(o.purchase_history_id)); if (!c) continue;
    conOp.add(c.id); porOp.set(op(o.operation_number), [...(porOp.get(op(o.operation_number)) || []), c]);
  }
  const registro = (cs, operacion) => {
    const monto = cs.reduce((s, c) => s + Number(c.total), 0), nombre = [...new Set(cs.map(c => c.supplier_name))].join(' y ');
    return { tipo: 'compra', fecha: cs[0].purchase_date, monto, operacion, parcial: !!operacion, nombre,
      parte: `${nombre} · parte de ${cs.length > 1 ? `${cs.length} compras por ` : ''}${soles(monto)}` };
  };
  return [...[...porOp].map(([o, cs]) => registro(cs, o)), ...compras.filter(c => !conOp.has(c.id)).map(c => registro([c], null))];
}

const mover = (fecha, n) => new Date(Date.parse(fecha) + n * 86400000).toISOString().slice(0, 10);

// The records that explain the history lines of money out between two dates. `leer(tabla, filtros)` reads all the rows.
// The lines and records of some days around are read too, so "exactly one" is also true at the edges of the month.
async function historiaDelBanco({ leer, cuenta, desde, hasta, esCargo }) {
  const entre = (campo, n) => `(${campo}.gte.${mover(desde, -n)},${campo}.lte.${mover(hasta, n)})`;
  const [lineas, pagos, partes, compras, anulados, operaciones] = await Promise.all([
    leer('bank_movements', { select: 'id,movement_date,description,amount,operation_number', account_id: `eq.${cuenta}`, match_status: 'eq.ignored', amount: 'lt.0', and: entre('movement_date', 10) }),
    leer('payments', { select: 'id,payment_date,amount,bank_reference,kind,expense_id,party_id,counterparty_name,advance_id,advance_part_id',
      account_id: `eq.${cuenta}`, direction: 'eq.out', status: 'eq.recorded', bank_movement_id: 'is.null', and: entre('payment_date', 20) }),
    leer('advance_parts', { select: 'id,advance_id,part_date,amount,bank_reference', and: entre('part_date', 20) }),
    leer('purchase_history', { select: 'id,purchase_date,total,supplier_name', total: 'not.is.null', and: entre('purchase_date', 40) }),
    leer('advances', { select: 'id', status: 'eq.cancelled' }),
    // fincas 0116. While that table is not there (404) the compras are found by amount and date, as before.
    leer('purchase_history_operations', { select: 'id,purchase_history_id,operation_number' }).catch(e => { if (e.respuesta && e.respuesta.status === 404) return []; throw e; }),
  ]);
  // A cancelled adelanto keeps its parts in the database (nothing is deleted there), but it explains nothing.
  const anulado = new Set(anulados.map(a => a.id));
  const conPago = new Set(pagos.map(p => String(p.advance_part_id)).filter(x => x !== 'null' && x !== 'undefined'));
  const hechos = emparejar(
    lineas.filter(l => !esCargo(l.description)).map(l => ({ id: l.id, fecha: l.movement_date, monto: l.amount, operacion: l.operation_number })),
    [...pagos.filter(p => !anulado.has(p.advance_id)).map(p => ({ tipo: 'pago', fecha: p.payment_date, monto: p.amount, operacion: p.bank_reference, pago: p })),
      ...partes.filter(p => !anulado.has(p.advance_id) && !conPago.has(String(p.id))).map(p => ({ tipo: 'adelanto', fecha: p.part_date, monto: p.amount, operacion: p.bank_reference, pago: { kind: 'advance', advance_id: p.advance_id } })),
      ...registrosDeCompras(compras, operaciones)]);
  // A purchase says when the transfer paid only a part of it.
  for (const [id, h] of hechos) if (h.registro.tipo === 'compra') {
    const l = lineas.find(x => x.id === id), g = h.registro;
    g.pago = { kind: 'purchase', counterparty_name: Math.abs(centavos(l.amount) - centavos(g.monto)) <= 100 ? g.nombre : g.parte };
  }
  return hechos;
}

module.exports = { emparejar, registrosDeCompras, historiaDelBanco };
