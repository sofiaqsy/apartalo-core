/**
 * Salud → a month's bank movements, each with its category (General Manager, 15 Dec 2026: "for example of november can
 * you show all the movements with his category"). It explains the Entró and Salió of that month, line by line.
 *
 * The rules, here and not in the database:
 *  - Every line of the BCP account in the month (the same account as Entró and Salió in Salud), so the totals are equal.
 *  - The category comes from the record the line is matched with: the gasto's category, a compra, an adelanto, a retiro
 *    to Caja, a pedido or the owners' contribution. The bank's own charges say so by their text.
 *  - One payment can cover several gastos (kind 'pay', expense_settlements, fincas 0101): their category when all are
 *    the same, otherwise 'Varios gastos' with each one in the detail.
 *  - An adelanto says if it is closed or open today, with what is left (GM, 15 Dec 2026, "Yes, add it"): closed when
 *    nothing is left after the coffee and the money returned (advance_balances, the same as Compras → Adelantos).
 *  - A line without a match is never guessed: "por identificar". The lines of January to October 2026 were saved only as
 *    history, with no link to a record: historia-banco.js finds it by operation number; if not, "Historia, sin categoría".
 * `db(path)` reads fincas with the person's own login; the route checks the owner first.
 */
const { historiaDelBanco } = require('./historia-banco');

const CUENTA = 'AC-01'; // as finance_health_flows (fincas 0111)
const n0 = v => Number(v) || 0;
const cents = v => Math.round(v * 100) / 100;

// The bank's own charges, as bank_fee_label (fincas 0052).
function cargoDelBanco(texto) {
  const t = String(texto || '').trim().toUpperCase();
  if (t.startsWith('IMPUESTO ITF')) return 'Impuesto ITF';
  return ['COM.MANTENIM', 'ENVIO.EST.CTA', 'MANT TD'].some(x => t.startsWith(x)) ? 'Comisión del banco' : null;
}

const TIPOS_PAGO = { purchase: 'Compra de café', advance: 'Adelanto a proveedor', advance_return: 'Devolución de adelanto', transfer: 'Retiro a caja',
  pay: 'Varios gastos', sale: 'Venta', bank_fee: 'Comisión del banco', loan: 'Préstamo', pass_through: 'Dinero de terceros' };

// The category of one line. `pago`, `gasto` and `aporte` are the records it is matched with, if any.
function categoria(m, { pago, gasto, aporte, partes = [] } = {}) {
  const cargo = cargoDelBanco(m.description);
  if (cargo) return cargo;
  if (aporte) return 'Aporte de los dueños';
  const deGasto = g => `${g.is_investment ? 'Inversión' : 'Gasto'} · ${g.category}`;
  if (gasto) return deGasto(gasto);
  const distintas = new Set(partes.map(deGasto));
  if (distintas.size === 1) return [...distintas][0];
  if (pago && TIPOS_PAGO[pago.kind]) return TIPOS_PAGO[pago.kind];
  if (m.order_id) return 'Venta';
  if (pago) return 'Otro pago';
  if (m.match_status === 'ignored') return 'Historia, sin categoría';
  if (m.match_status === 'matched') return 'Conciliado, sin categoría';
  return n0(m.amount) > 0 ? 'Ingreso por identificar' : 'Salida por identificar';
}

// The state today of an adelanto (a row of advance_balances). A cancelled one is not in that view: no state.
function estadoAdelanto(a) {
  if (!a) return null;
  const queda = cents(n0(a.open_balance));
  return queda > 0 ? { adelanto: a.id, estado: 'Abierto', queda } : { adelanto: a.id, estado: 'Cerrado', queda: 0 };
}

// The totals of each category, the biggest first; money in and money out apart.
function porCategoria(filas) {
  const grupos = new Map();
  for (const f of filas) {
    const k = `${f.monto > 0 ? 'entro' : 'salio'}|${f.categoria}`;
    const g = grupos.get(k) || { categoria: f.categoria, sentido: f.monto > 0 ? 'entro' : 'salio', movimientos: 0, total: 0 };
    g.movimientos += 1; g.total = cents(g.total + Math.abs(f.monto)); grupos.set(k, g);
  }
  return [...grupos.values()].sort((a, b) => a.sentido.localeCompare(b.sentido) || b.total - a.total);
}

function rango(mes) {
  const [a, m] = mes.split('-').map(Number);
  return [`${mes}-01`, new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10)];
}

async function movimientosMes({ db, farmId, mes, pedidosPorIds }) {
  const pagina = 1000;
  const leer = async (tabla, filtros) => {
    const todo = [];
    for (let offset = 0; ; offset += pagina) {
      const r = await db(`${tabla}?${new URLSearchParams({ business_id: `eq.${farmId}`, order: 'id', ...filtros, limit: String(pagina), offset: String(offset) })}`);
      if (!r.ok) throw Object.assign(new Error('db'), { respuesta: r });
      todo.push(...(r.data || []));
      if ((r.data || []).length < pagina) return todo;
    }
  };
  // Rows by a list of ids, 80 at a time so the address is never too long.
  const porIds = async (tabla, campo, ids, select, extra = {}) => {
    const unicos = [...new Set(ids.filter(Boolean))], todo = [];
    for (let i = 0; i < unicos.length; i += 80) {
      todo.push(...await leer(tabla, { select, [campo]: `in.(${unicos.slice(i, i + 80).map(x => `"${x}"`).join(',')})`, ...extra }));
    }
    return new Map(todo.map(x => [String(x[campo]), x]));
  };
  const [desde, hasta] = rango(mes);
  const lineas = await leer('bank_movements', {
    select: 'id,movement_date,description,amount,match_status,order_id', account_id: `eq.${CUENTA}`,
    and: `(movement_date.gte.${desde},movement_date.lte.${hasta})`, order: 'movement_date.desc,id.desc' });
  const pagos = await porIds('payments', 'bank_movement_id', lineas.map(l => l.id), 'id,bank_movement_id,kind,expense_id,party_id,counterparty_name,advance_id,advance_part_id', { status: 'eq.recorded' });
  // The history lines: the record that explains each one, when there is exactly one.
  const historia = lineas.some(l => l.match_status === 'ignored' && n0(l.amount) < 0)
    ? await historiaDelBanco({ leer, cuenta: CUENTA, desde, hasta, esCargo: cargoDelBanco }) : new Map();
  for (const l of lineas) if (historia.has(l.id) && !pagos.has(String(l.id))) pagos.set(String(l.id), historia.get(l.id).registro.pago);
  const losPagos = [...pagos.values()];
  // The gastos of each payment made for several at once.
  const varios = losPagos.filter(p => !p.expense_id && p.kind === 'pay').map(p => p.id);
  const cubiertos = varios.length ? await leer('expense_settlements', { select: 'id,payment_id,expense_id', status: 'eq.recorded', payment_id: `in.(${varios.map(x => `"${x}"`).join(',')})` }) : [];
  const [gastos, aportes] = await Promise.all([
    porIds('expenses', 'id', [...losPagos.map(p => p.expense_id), ...cubiertos.map(c => c.expense_id)], 'id,category,description,is_investment,supplier_party_id'),
    porIds('capital_contributions', 'payment_id', losPagos.map(p => p.id).filter(Boolean), 'id,payment_id,contributor', { status: 'eq.recorded' }),
  ]);
  // The adelanto of each payment: named on it, or through the part it paid.
  const deAdelanto = losPagos.filter(p => p.kind === 'advance' || p.kind === 'advance_return');
  const partesAdelanto = await porIds('advance_parts', 'id', deAdelanto.map(p => p.advance_part_id), 'id,advance_id');
  const adelantoDe = p => p.advance_id || (partesAdelanto.get(String(p.advance_part_id)) || {}).advance_id;
  const adelantos = await porIds('advance_balances', 'id', deAdelanto.map(adelantoDe), 'id,open_balance');
  const personas = await porIds('parties', 'id', [...losPagos.map(p => p.party_id), ...[...gastos.values()].map(g => g.supplier_party_id)], 'id,name');
  // The customer of each pedido. Without it the list still shows, only without the name.
  const pedidos = new Map();
  const ids = [...new Set(lineas.map(l => l.order_id).filter(Boolean))];
  try {
    for (let i = 0; pedidosPorIds && i < ids.length; i += 80) {
      const r = await pedidosPorIds(farmId, ids.slice(i, i + 80));
      for (const p of (r && r.pedidos) || []) pedidos.set(p.supabaseId, p);
    }
  } catch (_) { /* names are only a help */ }

  const filas = lineas.map(l => {
    const pago = pagos.get(String(l.id));
    const gasto = pago && pago.expense_id ? gastos.get(pago.expense_id) : null;
    const partes = pago ? cubiertos.filter(c => c.payment_id === pago.id).map(c => gastos.get(c.expense_id)).filter(Boolean) : [];
    const aporte = pago ? aportes.get(pago.id) : null;
    const pedido = l.order_id ? pedidos.get(l.order_id) : null;
    const persona = id => (personas.get(id) || {}).name;
    const detalle = aporte ? aporte.contributor
      : pago ? [pago.counterparty_name || persona(pago.party_id) || (gasto && persona(gasto.supplier_party_id)), gasto && gasto.description,
        partes.length && partes.map(g => `${g.category}${g.description ? ` (${g.description})` : ''}`).join(' + ')].filter(Boolean).join(' · ')
        : pedido ? [pedido.cliente, pedido.id].filter(x => typeof x === 'string' && x).join(' · ') : '';
    return { id: l.id, fecha: l.movement_date, banco: l.description, monto: n0(l.amount), categoria: categoria(l, { pago, gasto, aporte, partes }), detalle: detalle || null,
      ...(historia.has(l.id) && historia.get(l.id).como === 'monto' ? { revisar: true } : {}),
      ...(pago && deAdelanto.includes(pago) ? estadoAdelanto(adelantos.get(adelantoDe(pago))) : {}) };
  });
  const suma = f => cents(filas.filter(f).reduce((s, x) => s + Math.abs(x.monto), 0));
  return { mes, entro: suma(x => x.monto > 0), salio: suma(x => x.monto < 0), categorias: porCategoria(filas), filas };
}

module.exports = { movimientosMes, categoria, estadoAdelanto, porCategoria, cargoDelBanco, rango };
