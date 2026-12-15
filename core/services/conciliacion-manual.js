/**
 * Conciliar manualmente (General Manager, 15 Dec 2026): a bank line that pays a compra or a gasto of a different amount
 * (the bank says S/ 500, the compra was registered for S/ 513).
 *
 * The rules, here and not in the database (General Manager, 11 Dec 2026):
 *  - The payment is always what the bank moved, never what the compra or gasto says.
 *  - 'pagado' (the default): the compra or gasto is closed whatever the difference.
 *  - 'pendiente': what is left stays to be paid. Only when the bank paid less than what is owed.
 *  - The difference is written in the note of the bank line.
 *  - A gasto already paid in part cannot be closed with less than what is left: the database has no way to close it.
 *
 * How a compra closes with less: purchase_balances adds up purchase_settlements, so the difference is one more
 * settlement of the same payment, marked with ORIGEN_DIFERENCIA. The payment keeps the bank's amount.
 *
 * `db(path, { method, body, prefer })` calls fincas with the person's own login: its access rules decide.
 */
const ORIGEN = 'conciliacion manual';
const ORIGEN_DIFERENCIA = 'diferencia aceptada al conciliar';
const CIERRES = new Set(['pagado', 'pendiente']);
const PAGINA = 20;

const centavos = v => Math.round((Number(v) || 0) * 100);
const soles = c => `S/ ${(c / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
const normal = v => String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

class ErrorConciliar extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Only money out that is still missing in the app (never ITF, the bank's fees or a line already matched). */
const admiteManual = m => !!m && Number(m.monto) < 0 && m.estado === 'Falta en la app';

/** What can be chosen for a bank line against what is owed. diferencia = owed - bank (positive: the bank paid less). */
function opciones({ banco, debe, tipo, enParte }) {
  const diferencia = debe - banco;
  if (diferencia <= 0) return { diferencia, cierres: ['pagado'] };
  return { diferencia, cierres: tipo === 'gasto' && enParte ? ['pendiente'] : ['pagado', 'pendiente'] };
}

function textoFecha(iso) {
  const [a, m, d] = String(iso || '').slice(0, 10).split('-').map(Number);
  return a && m && d ? `${d} de ${MESES[m - 1]} ${a} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${a} ${d}/${m}` : '';
}

/** Every word must be in the person, the id, the category, the text, the amount or the date. */
function coincide(c, q) {
  const palabras = normal(q).replace(/s\/\s*/g, '').replace(/,/g, '').split(/\s+/).filter(Boolean);
  if (!palabras.length) return true;
  const texto = normal([c.titulo, c.detalle, (c.total / 100).toFixed(2), (c.debe / 100).toFixed(2), textoFecha(c.fecha)].join(' '));
  return palabras.every(p => texto.includes(p));
}

function crearConciliacionManual({ db, farmId }) {
  const farm = `eq.${farmId}`;
  async function pedir(path, opts) {
    const r = await db(path, opts);
    if (!r.ok) throw new ErrorConciliar((r.data && (r.data.message || r.data.error)) || 'No se pudo conciliar', r.status === 401 || r.status === 403 ? 403 : 400);
    return r.data;
  }
  const leer = (tabla, filtros) => pedir(`${tabla}?${new URLSearchParams({ business_id: farm, ...filtros })}`);
  const crear = (tabla, body) => pedir(tabla, { method: 'POST', body, prefer: 'return=representation' });

  async function porIds(tabla, select, ids) {
    const unicos = [...new Set(ids.filter(Boolean))];
    const filas = [];
    for (let i = 0; i < unicos.length; i += 100) {
      filas.push(...((await leer(tabla, { select, id: `in.(${unicos.slice(i, i + 100).join(',')})` })) || []));
    }
    return new Map(filas.map(f => [f.id, f]));
  }

  /** The bank line. Its detail refuses anyone who is not an owner, so it is always asked first. */
  async function linea(id) {
    const detalle = await pedir('rpc/bank_movement_detail_v9', { method: 'POST', body: { p_business_id: farmId, p_movement_id: id } });
    if (detalle && detalle.estado === 'Conciliado') throw new ErrorConciliar('Este movimiento ya está conciliado.');
    if (!admiteManual(detalle)) throw new ErrorConciliar('Este movimiento no se concilia con una compra o un gasto.');
    return detalle;
  }

  /** Compras and gastos with something left to pay (in céntimos); with [ref], only that one. */
  async function porPagar({ tipo, ref } = {}) {
    const uno = ref ? { id: `eq.${ref}` } : {};
    const [compras, gastos] = await Promise.all([
      tipo === 'gasto' ? [] : leer('purchase_balances', { select: 'id,farmer_id,purchase_date,total,still_owed', still_owed: 'gt.0', order: 'purchase_date.desc,id.desc', limit: '1000', ...uno }),
      tipo === 'compra' ? [] : leer('expenses_to_pay', { select: 'id,expense_date,category,description,amount', order: 'expense_date.desc,id.desc', limit: '1000', ...uno }),
    ]);
    const datos = await porIds('expenses', 'id,supplier_party_id', gastos.map(g => g.id));
    const personas = await porIds('parties', 'id,name', [...compras.map(c => c.farmer_id), ...[...datos.values()].map(d => d.supplier_party_id)]);
    const partes = gastos.length
      ? await leer('expense_settlements', { select: 'expense_id,amount', status: 'eq.recorded', limit: '1000', ...(ref ? { expense_id: `eq.${ref}` } : {}) })
      : [];
    const pagado = new Map();
    for (const p of partes || []) pagado.set(p.expense_id, (pagado.get(p.expense_id) || 0) + centavos(p.amount));
    const nombre = id => (personas.get(id) || {}).name || '';
    return [
      ...compras.map(c => ({
        tipo: 'compra', ref: c.id, titulo: `Compra · ${nombre(c.farmer_id) || c.id}`, detalle: c.id, fecha: c.purchase_date,
        total: centavos(c.total), debe: centavos(c.still_owed), persona: c.farmer_id,
      })),
      ...gastos.map(g => ({
        tipo: 'gasto', ref: g.id, titulo: `Gasto · ${g.category}`, fecha: g.expense_date,
        detalle: [g.id, nombre((datos.get(g.id) || {}).supplier_party_id), g.description].filter(Boolean).join(' · '),
        total: centavos(g.amount), debe: centavos(g.amount) - (pagado.get(g.id) || 0), persona: (datos.get(g.id) || {}).supplier_party_id || null,
      })),
    ].filter(c => c.debe > 0).map(c => ({ ...c, enParte: c.debe < c.total }));
  }

  /** Conciliar manualmente, the list: the closest amount first, then the closest date; 20 at a time. */
  async function candidatos(id, { q = '', offset = 0 } = {}) {
    const m = await linea(id);
    const banco = centavos(-m.monto);
    const dias = f => Math.abs(Date.parse(f) - Date.parse(m.fecha)) / 86400000 || 0;
    const filas = (await porPagar()).filter(c => coincide(c, q))
      .sort((a, b) => Math.abs(a.debe - banco) - Math.abs(b.debe - banco) || dias(a.fecha) - dias(b.fecha) || a.ref.localeCompare(b.ref));
    return {
      candidatos: filas.slice(offset, offset + PAGINA).map(c => {
        const o = opciones({ banco, ...c });
        return {
          tipo: c.tipo, ref: c.ref, titulo: c.titulo, detalle: c.detalle, fecha: c.fecha,
          total: c.total / 100, debe: c.debe / 100, en_parte: c.enParte,
          banco: banco / 100, diferencia: o.diferencia / 100, cierres: o.cierres,
        };
      }),
      hayMas: filas.length > offset + PAGINA,
    };
  }

  /** Links the payment with the bank line; the database may have done it by itself when the payment was saved. */
  async function enlazar(id, pago) {
    const [y] = await leer('payments', { select: 'id,bank_movement_id', id: `eq.${pago}` });
    if (y && Number(y.bank_movement_id) === id) return;
    try {
      await pedir('rpc/confirm_bank_match', { method: 'POST', body: { p_movement_id: id, p_payment_id: pago } });
    } catch (_) {
      // The payment has the bank's amount, so the line's own detail offers it in "Puede ser".
      throw new ErrorConciliar(`El pago ${pago} se guardó, pero no se unió al movimiento. Vuelve a abrir el movimiento y concílialo con ese pago.`);
    }
  }

  async function conciliar(id, { tipo, ref, cierre = 'pagado', debeVisto, clientRef = null }) {
    const m = await linea(id);
    const banco = centavos(-m.monto);
    const [c] = await porPagar({ tipo, ref });
    if (!c) throw new ErrorConciliar(`${tipo === 'compra' ? 'Esa compra' : 'Ese gasto'} ya no está por pagar.`);
    // What the person saw and confirmed: if somebody paid a part meanwhile, the difference is another one.
    if (debeVisto != null && centavos(debeVisto) !== c.debe) {
      throw new ErrorConciliar(`Lo que se debe cambió: ahora es ${soles(c.debe)}. Vuelve a elegirlo.`);
    }
    const { diferencia, cierres } = opciones({ banco, ...c });
    if (!cierres.includes(cierre)) {
      throw new ErrorConciliar(cierre === 'pendiente'
        ? 'El banco pagó todo lo que se debía: no queda nada pendiente.'
        : 'Ese gasto ya se pagó en parte: sólo se puede dejar el resto pendiente.');
    }
    const [b] = await leer('bank_movements', { select: 'id,account_id,movement_date,operation_number', id: `eq.${id}` });
    if (!b) throw new ErrorConciliar('No se encontró ese movimiento.');
    const quien = await pedir('rpc/form_user', { method: 'POST', body: {} });
    const pagar = extra => crear('payments', {
      business_id: farmId, payment_date: b.movement_date, direction: 'out', amount: banco / 100, method: 'transfer',
      account_id: b.account_id, party_id: c.persona, bank_reference: b.operation_number || null,
      source: ORIGEN, source_ref: `bank_line:${id}`, created_by: quien, ...extra,
    }).then(f => f[0].id);
    const abonar = (pago, monto, source) => crear('purchase_settlements', {
      business_id: farmId, purchase_id: ref, payment_id: pago, amount: monto / 100, source, created_by: quien,
    });

    let pago;
    const avisos = [];
    if (tipo === 'compra' && diferencia >= 0) {
      // One step in the database: pays the compra with the bank's amount and links the line.
      const r = await pedir('rpc/bank_match_confirm_v5', { method: 'POST', body: { p_business_id: farmId, p_movement_id: id, p_kind: 'compra', p_ref: ref, p_client_ref: clientRef } });
      pago = r.pago;
      if (diferencia > 0 && cierre === 'pagado') {
        // The payment is already saved: if this fails nothing is undone, what is left stays pending and it is said.
        try { await abonar(pago, diferencia, ORIGEN_DIFERENCIA); } catch (_) {
          avisos.push(`Se concilió, pero ${soles(diferencia)} quedaron pendientes en la compra.`);
        }
      }
    } else if (tipo === 'compra') {
      pago = await pagar({ kind: 'purchase' });
      try { await abonar(pago, c.debe, ORIGEN); } catch (_) {
        avisos.push(`El pago ${pago} se guardó, pero la compra ${ref} todavía sale por pagar. Avisa a Tecnología; no lo registres otra vez.`);
      }
      await enlazar(id, pago);
    } else if (cierre === 'pendiente' || diferencia === 0) {
      const r = await pedir('rpc/admin_pay_expense_v3', { method: 'POST', body: {
        p_expense_id: ref, p_amount: banco / 100, p_method: 'transfer', p_bank_reference: b.operation_number || null,
        p_date: b.movement_date, p_business_id: farmId, p_client_ref: clientRef } });
      pago = r.payment_id;
      await enlazar(id, pago);
    } else {
      // A payment that names its gasto closes it, whatever its amount.
      pago = await pagar({ kind: 'expense', expense_id: ref });
      await enlazar(id, pago);
    }

    const queda = diferencia > 0 && (cierre === 'pendiente' || avisos.length > 0);
    if (diferencia !== 0) {
      const nota = `${ref} por ${soles(c.debe)}, el banco ${soles(banco)}: ${soles(Math.abs(diferencia))} ${
        queda ? 'quedan pendientes' : diferencia > 0 ? 'de menos, se marcó Pagado' : 'de más, se marcó Pagado'}`;
      try {
        const [ahora] = await leer('bank_movements', { select: 'notes', id: `eq.${id}` });
        await pedir(`bank_movements?${new URLSearchParams({ business_id: farm, id: `eq.${id}` })}`, {
          method: 'PATCH', body: { notes: [ahora && ahora.notes, nota].filter(Boolean).join(' · ') } });
      } catch (_) { avisos.push('La nota con la diferencia no se pudo guardar.'); }
    }
    return {
      movimiento: id, estado: 'Conciliado', pago, tipo, ref,
      diferencia: diferencia / 100, pendiente: queda ? diferencia / 100 : 0, ...(avisos.length ? { aviso: avisos.join(' ') } : {}),
    };
  }

  return { candidatos, conciliar };
}

module.exports = { crearConciliacionManual, ErrorConciliar, admiteManual, opciones, coincide, CIERRES, ORIGEN_DIFERENCIA };
