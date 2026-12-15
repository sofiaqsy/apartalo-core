/**
 * Comercialización → Por identificar (General Manager, 15 Dec 2026): money that came into the bank and has no match, so
 * it is found the same day and not weeks later (some clients transfer and never say it).
 *
 * The rules, here and not in the database:
 *  - Only bank lines of money in that nobody matched with a pedido, its voucher or a payment ('unmatched').
 *  - Not the bank's own charges, and not before the day an account starts in the app (the same as Finanzas, Movimientos).
 *  - The newest first, 20 at a time, each with how many days it has been waiting.
 * `db(path, opts)` reads fincas with the person's own login.
 */
const PAGINA = 20;
// The texts of the bank's own charges, as bank_fee_label (fincas 0052).
const CARGOS = ['IMPUESTO ITF*', 'COM.MANTENIM*', 'ENVIO.EST.CTA*', 'MANT TD*'];

const hoyEnLima = ahora => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(ahora);
const dias = (fecha, ahora) => Math.max(0, Math.round((Date.parse(hoyEnLima(ahora)) - Date.parse(fecha)) / 86400000));

async function ingresosPorIdentificar({ db, farmId, offset = 0, ahora = new Date() }) {
  const leer = async (tabla, filtros) => {
    const r = await db(`${tabla}?${new URLSearchParams({ business_id: `eq.${farmId}`, ...filtros })}`);
    if (!r.ok) throw Object.assign(new Error('db'), { respuesta: r });
    return r.data || [];
  };
  const cuentas = await leer('accounts', { select: 'id,name,opening_date', kind: 'eq.bank', status: 'eq.active' });
  if (!cuentas.length) return { filas: [], hayMas: false };
  const nombre = new Map(cuentas.map(c => [c.id, c.name]));
  const filas = await leer('bank_movements', {
    select: 'id,movement_date,description,amount,operation_number,account_id',
    match_status: 'eq.unmatched', amount: 'gt.0',
    or: `(${cuentas.map(c => `and(account_id.eq.${c.id},movement_date.gte.${c.opening_date || '1900-01-01'})`).join(',')})`,
    and: `(${CARGOS.map(t => `description.not.ilike."${t}"`).join(',')})`,
    order: 'movement_date.desc,id.desc', offset: String(offset), limit: String(PAGINA + 1), // one more tells if there is another page
  });
  return {
    filas: filas.slice(0, PAGINA).map(f => ({
      movimiento: f.id, fecha: f.movement_date, banco: f.description, monto: Number(f.amount), operacion: f.operation_number || null,
      dias: dias(f.movement_date, ahora), ...(cuentas.length > 1 ? { cuenta: nombre.get(f.account_id) } : {}),
    })),
    hayMas: filas.length > PAGINA,
  };
}

module.exports = { ingresosPorIdentificar };
