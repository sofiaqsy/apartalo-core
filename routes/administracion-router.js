/**
 * ADMINISTRACIÓN ROUTER: the Administración tab of the app (expenses, advances, coffee deliveries,
 * prices, payments, money in, cash withdrawals, pending lists and the month view).
 *
 * The operations tables live in fincas (Supabase). This router never uses the service key: it
 * forwards the person's own Firebase token to the database functions, so the database rules decide
 * (member of the farm, owner-only advances, never delete). Only the forms and lists below are allowed.
 * Each call verifies the Firebase ID token itself, so it works whatever AUTH_MODE is.
 *
 * Server settings: SUPABASE_URL (already set) and SUPABASE_PUBLISHABLE_KEY (the project's public key,
 * sb_publishable_...). fincas must accept Firebase logins (Authentication > Third-party auth > Firebase,
 * project apartalo-10146); until then the database answers 401 and the app shows "sin acceso".
 */
const crypto = require('crypto');
const express = require('express');
const { extractBearer } = require('../core/middleware/auth');
const gastosProveedor = require('../core/services/gastos-proveedor');
const costoLote = require('../core/services/costo-lote');
const estados = require('../core/services/estados-financieros');
const { resumenAnio } = require('../core/services/resumen-anio');
const ingresosBanco = require('../core/services/ingresos-banco');
const comprasCafe = require('../core/services/compras-cafe');
const { ingresosPorIdentificar } = require('../core/services/ingresos-por-identificar');
const { movimientosMes } = require('../core/services/movimientos-mes');
const { leerDetalleAnio } = require('../core/services/detalle-anio');
const { crearConciliacionManual, ErrorConciliar, admiteManual, CIERRES } = require('../core/services/conciliacion-manual');

/** Form name in the URL -> database function and the body fields it accepts (body -> parameter). */
// Money forms never ask for the operation number: the bank file fills it in when it matches the payment
// (General Manager, 1 Nov 2026; *_v2 functions, migration 0011).
const FORMS = Object.freeze({
  // A gasto is a payment request: no money moves until Administración pays it (pagoGasto).
  // Each gasto carries the area that answers for it (filled from the category, editable) and optional links.
  gasto: {
    // For Combustible the database finds the area itself (same-day purchase or delivery, the person's default);
    // paraQue is the optional one tap when it cannot.
    // proveedorId: the optional provider who is paid (General Manager, 6 Nov 2026; fincas 0065).
    fn: 'admin_request_expense_v6',
    fields: {
      paraQue: 'p_purpose', proveedorId: 'p_supplier_id',
      categoria: 'p_category', monto: 'p_amount', descripcion: 'p_description', area: 'p_area', centro: 'p_cost_centre',
      inversion: 'p_is_investment', loteId: 'p_lot_id', entregaId: 'p_delivery_id', compraId: 'p_purchase_id', envioId: 'p_shipment_id',
      equipoId: 'p_equipment_id', muestraId: 'p_sample_id', eventoId: 'p_event_booking_id', documentoId: 'p_document_id',
      parcelaId: 'p_plot_id', fecha: 'p_date',
    },
  },
  // Gastos a crédito (19 Nov 2026, fincas 0095): marked when registered; Solicitar pago sends it to Finanzas.
  gastoCredito: {
    fn: 'admin_mark_expense_credit',
    fields: { gastoId: 'p_expense_id' },
  },
  solicitarPagoGasto: {
    fn: 'admin_request_expense_credit_payment',
    fields: { gastoId: 'p_expense_id' },
  },
  // Edit or cancel an unpaid gasto (19 Nov 2026, who registered it or an owner; fincas 0096).
  editarGasto: {
    fn: 'admin_edit_expense_v2', // refuses a gasto paid in part (fincas 0101)
    fields: { gastoId: 'p_expense_id', monto: 'p_amount', descripcion: 'p_description', categoria: 'p_category', proveedorId: 'p_supplier_id', fecha: 'p_date' },
  },
  anularGasto: {
    fn: 'admin_cancel_expense_v2', // refuses a gasto paid in part (fincas 0101)
    fields: { gastoId: 'p_expense_id', motivo: 'p_reason' },
  },
  // Editar gasto → Cuándo se paga: A crédito (19 Nov 2026, fincas 0097).
  gastoACredito: {
    fn: 'admin_set_expense_credit_v2', // refuses a gasto paid in part (fincas 0101)
    fields: { gastoId: 'p_expense_id' },
  },
  // Administración sets a person's areas (two or more allowed, one principal); the others are ended, not deleted.
  areasPersona: {
    fn: 'admin_set_person_areas',
    fields: { perfilId: 'p_profile_id', areas: 'p_areas', principal: 'p_principal' },
  },
  // Administración corrects the area of an expense (a new record; the expense itself is kept).
  corregirArea: {
    fn: 'admin_correct_expense_area',
    fields: { gastoId: 'p_expense_id', area: 'p_area', centro: 'p_cost_centre', motivo: 'p_reason' },
  },
  // Pagar gasto with an amount (21 Nov 2026, fincas 0101): empty = what is still owed; a part leaves the rest waiting.
  pagoGasto: {
    fn: 'admin_pay_expense_v3',
    fields: { gastoId: 'p_expense_id', monto: 'p_amount', metodo: 'p_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  // Solicitar pago del resto (21 Nov 2026, fincas 0102): the rest of a gasto paid in part waits in its area until asked.
  solicitarRestoGasto: {
    fn: 'admin_request_expense_rest',
    fields: { gastoId: 'p_expense_id' },
  },
  // Several gastos of one provider with one payment, each with its amount (21 Nov 2026, fincas 0101).
  pagoGastos: {
    fn: 'admin_pay_expenses',
    fields: { gastos: 'p_items', metodo: 'p_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  // An adelanto is a request too: Administración approves it (choosing how it is paid) or rejects it.
  adelanto: {
    fn: 'admin_request_advance',
    fields: { personaId: 'p_party_id', monto: 'p_amount', devuelveEn: 'p_repay_in', motivo: 'p_reason', fecha: 'p_date' },
  },
  aprobarAdelanto: {
    fn: 'admin_approve_advance_v2',
    fields: { solicitudId: 'p_request_id', metodo: 'p_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  rechazarAdelanto: {
    fn: 'admin_reject_advance',
    fields: { solicitudId: 'p_request_id', motivo: 'p_reason' },
  },
  // A new farmer, buyer, supplier or service provider (rol service, with its codigo saved as a Nº de servicio account: fincas 0064, 6 Nov 2026). From a
  // process screen (Comercialización, 6 Nov 2026) area also puts the provider in that process's Proveedores (party_areas,
  // done by the database).
  proveedor: {
    fn: 'admin_register_party_v4',
    fields: { nombre: 'p_name', rol: 'p_role', tipo: 'p_kind', documento: 'p_dni_or_ruc', telefono: 'p_phone', vende: 'p_sells', recogidoPor: 'p_collected_by', comunidad: 'p_community', area: 'p_area', codigo: 'p_service_code' },
  },
  // Registrar proveedor in Finanzas (18 Nov 2026, owners): a provider like the contadora, with the account to transfer
  // to, saved together (fincas 0089). No Agricultor or Comprador here.
  proveedorFinanzas: {
    fn: 'admin_register_finance_provider_v2', // with the day and the fixed amount of its monthly payment (fincas 0090)
    fields: { nombre: 'p_name', tipoCuenta: 'p_account_kind', numero: 'p_number', banco: 'p_bank', titular: 'p_holder', documento: 'p_dni_or_ruc', telefono: 'p_phone', tipo: 'p_kind', dia: 'p_day', monto: 'p_amount' },
  },
  // Editar proveedor and its payment accounts (3 Nov 2026, owners only, decided by the database). An account is
  // never edited in place: cuentaProveedor with reemplazaId archives the old one and adds the new one.
  editarProveedor: {
    fn: 'admin_update_party',
    fields: { proveedorId: 'p_party_id', nombre: 'p_name', documento: 'p_dni_or_ruc', telefono: 'p_phone', comunidad: 'p_community', notas: 'p_notes' },
  },
  cuentaProveedor: {
    fn: 'admin_save_payment_method',
    fields: { proveedorId: 'p_party_id', tipo: 'p_kind', numero: 'p_number', banco: 'p_bank', titular: 'p_holder', reemplazaId: 'p_replace_id' },
  },
  quitarCuenta: {
    fn: 'admin_archive_payment_method',
    fields: { cuentaId: 'p_method_id' },
  },
  // Quitar evidencia (owners): archived, never deleted. Subir evidencia has its own route (it carries a file).
  quitarEvidencia: {
    fn: 'admin_archive_evidence',
    fields: { evidenciaId: 'p_evidence_id' },
  },
  // Registrar compra (3 Nov 2026): links the product the coffee is for; v4 (fincas 0026) never uses advances by itself.
  entrega: {
    fn: 'admin_record_delivery_v4',
    fields: { agricultorId: 'p_farmer_id', estado: 'p_coffee_state', kg: 'p_kg', compradorId: 'p_buyer_id', precioKg: 'p_price_per_kg', humedad: 'p_moisture_pct', rendimiento: 'p_yield_factor', metodoPago: 'p_pay_method', operacion: 'p_bank_reference', notas: 'p_notes', fecha: 'p_date', productoId: 'p_product_id' },
  },
  // Poner precio: v3 (fincas 0026) never uses advances by itself.
  precio: {
    fn: 'admin_set_price_v3',
    fields: { entregaId: 'p_delivery_id', precioKg: 'p_price_per_kg', metodoPago: 'p_pay_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  // Solicitar pago (3 Nov 2026): on demand, with the amount and how (transfer, or the farmer's own advance).
  solicitarPago: {
    fn: 'admin_request_purchase_payment_v2',
    fields: { compraId: 'p_purchase_id', monto: 'p_amount', metodo: 'p_method', adelantoId: 'p_advance_id', nota: 'p_note' },
  },
  // Finanzas confirms a request paid with an advance (owners only, decided by the database).
  pagoConAdelanto: {
    fn: 'admin_pay_purchase_with_advance',
    fields: { solicitudId: 'p_request_id' },
  },
  // Marcar como pagado desde adelantos (3 Nov 2026): the farmer's own open advances, owners only (decided by the database).
  pagoDesdeAdelantos: {
    fn: 'admin_pay_purchase_from_advances',
    fields: { compraId: 'p_purchase_id' },
  },
  // Cerrar cuentas with a farmer (18 Nov 2026, owners): advances pay the compras, the rest is requested (fincas 0093).
  cerrarCuentas: {
    fn: 'admin_close_party_account_v2', // with the amount asked now; the rest stays owed (fincas 0094)
    fields: { proveedorId: 'p_party_id', monto: 'p_amount' },
  },
  pago: {
    fn: 'admin_pay_purchase_v2',
    fields: { compraId: 'p_purchase_id', monto: 'p_amount', metodo: 'p_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  // Pagar varias compras de un proveedor con un solo pago (General Manager, 21 Nov 2026: one BCP transfer must stay one
  // payment so it matches the bank line). Owners only, same provider, each with an open request (fincas 0100).
  pagoVarias: {
    fn: 'admin_pay_purchases',
    fields: { compraIds: 'p_purchase_ids', metodo: 'p_method', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  ingreso: {
    fn: 'admin_record_money_in',
    fields: { tipo: 'p_kind', monto: 'p_amount', metodo: 'p_method', descripcion: 'p_description', personaId: 'p_party_id', adelantoId: 'p_advance_id', operacion: 'p_bank_reference', fecha: 'p_date' },
  },
  retiro: {
    fn: 'admin_cash_withdrawal',
    fields: { monto: 'p_amount', operacion: 'p_bank_reference', notas: 'p_notes', fecha: 'p_date' },
  },
  // Registrar inversión (General Manager, 14 Nov 2026): an owner puts money into the business (fincas 0079); owners only,
  // decided by the database. A transfer is matched with the bank line right away when it is already uploaded.
  // Monthly services (General Manager, 16 Nov 2026; fincas 0081, owners only, decided by the database): mark a provider
  // as paid every month (Luz, day 15), stop it, and pay a month's bill with the amount from the bill.
  servicioMensual: {
    fn: 'admin_set_monthly_service_v2', // with the fixed amount (fincas 0090)
    fields: { proveedorId: 'p_party_id', nombre: 'p_name', dia: 'p_day', monto: 'p_amount', categoria: 'p_category' },
  },
  // Registrar personal (General Manager, 1 Dec 2026; fincas 0107, owners only): a person with a monthly sueldo of
  // category Personal; from its day each month it waits in Finanzas.
  // Since fincas 0108 the person is chosen from the team (their app account), never typed (General Manager, 1 Dec 2026).
  personal: {
    fn: 'admin_register_staff_v2',
    fields: { perfilId: 'p_profile_id', monto: 'p_amount', dia: 'p_day', documento: 'p_dni_or_ruc', telefono: 'p_phone',
      tipoCuenta: 'p_account_kind', numero: 'p_number', banco: 'p_bank', titular: 'p_holder' },
  },
  // Salud de la empresa → Configurar (11 Dec 2026, fincas 0112, owners only, decided by the database): the records
  // the balance sheet needs. Assets are retired, never deleted; the latest opening equity counts.
  activo: {
    fn: 'admin_add_fixed_asset',
    fields: { nombre: 'p_name', tipo: 'p_kind', fecha: 'p_purchase_date', costo: 'p_cost', vida: 'p_life_years', residual: 'p_residual', notas: 'p_notes' },
  },
  bajaActivo: {
    fn: 'admin_retire_fixed_asset',
    fields: { activoId: 'p_asset_id', fecha: 'p_date', motivo: 'p_reason' },
  },
  prestamo: {
    fn: 'admin_add_loan',
    fields: { prestamista: 'p_lender', monto: 'p_amount', fecha: 'p_start_date', tasa: 'p_annual_rate', meses: 'p_term_months', notas: 'p_notes' },
  },
  pagoPrestamo: {
    fn: 'admin_add_loan_payment',
    fields: { prestamoId: 'p_loan_id', fecha: 'p_date', capital: 'p_principal', interes: 'p_interest', notas: 'p_notes' },
  },
  sinPrestamos: {
    fn: 'admin_set_no_loans',
    fields: { valor: 'p_value' },
  },
  patrimonioInicial: {
    fn: 'admin_set_opening_equity',
    fields: { fecha: 'p_opening_date', capital: 'p_capital', resultados: 'p_retained', notas: 'p_notes' },
  },
  retiroDueno: {
    fn: 'admin_add_owner_withdrawal',
    fields: { fecha: 'p_date', monto: 'p_amount', dueno: 'p_owner', metodo: 'p_method', notas: 'p_notes' },
  },
  quitarMensual: {
    fn: 'admin_stop_monthly_service',
    fields: { proveedorId: 'p_party_id' },
  },
  pagoMensual: {
    fn: 'admin_pay_monthly_bill',
    fields: { mensualId: 'p_bill_id', monto: 'p_amount', metodo: 'p_method', fecha: 'p_date' },
  },
  // Sellers and commissions (General Manager, 17 Nov 2026; fincas 0083, owners only, decided by the database).
  vendedor: {
    fn: 'admin_set_seller',
    fields: { perfilId: 'p_profile_id', porcentaje: 'p_pct' },
  },
  quitarVendedor: {
    fn: 'admin_stop_seller',
    fields: { perfilId: 'p_profile_id' },
  },
  moverCliente: {
    fn: 'admin_move_customer',
    fields: { clienteId: 'p_customer_id', vendedorId: 'p_to_seller' },
  },
  pagarComision: {
    fn: 'admin_request_commission_payment',
    fields: { perfilId: 'p_profile_id', mes: 'p_month' },
  },
  inversion: {
    fn: 'admin_register_investment',
    fields: { monto: 'p_amount', quien: 'p_contributor', para: 'p_purpose', descripcion: 'p_description', como: 'p_method', fecha: 'p_date' },
  },
});

/** Read-only lists for the Pendientes and Resumen parts (views; the rules show only the farm's rows). */
const PENDIENTES = Object.freeze({
  adelantos: { view: 'advance_balances', filter: { open_balance: 'gt.0' }, order: 'advance_date' },
  porPagar: { view: 'purchase_balances', filter: { still_owed: 'gt.0' }, order: 'purchase_date' },
  sinPrecio: { view: 'deliveries_awaiting_price', filter: {}, order: 'delivery_date' },
  gastosPorPagar: { view: 'expenses_to_pay', filter: {}, order: 'expense_date' },
  adelantosPorAprobar: { view: 'advance_requests_pending', filter: {}, order: 'request_date' },
  banco: { view: 'finance_bank_to_match', filter: {}, order: 'movement_date' },
  porRevisar: { view: 'expenses_to_review_v2', filter: {}, order: 'expense_date' },
});

/** Body -> database parameters: only the allowed fields; empty values are left out so defaults apply. */
function toParams(form, body, farmId) {
  const params = { p_business_id: farmId };
  for (const [field, param] of Object.entries(form.fields)) {
    const value = body ? body[field] : undefined;
    if (value === undefined || value === null || value === '') continue;
    params[param] = typeof value === 'string' ? value.trim() : value;
  }
  const ref = body && typeof body.clientRef === 'string' ? body.clientRef.trim() : '';
  if (ref) params.p_client_ref = ref;
  return params;
}

/**
 * @param {object} deps
 * @param {(businessId:string)=>object|null} deps.getNegocio  e.g. negociosService.getById (has farmId)
 * @param {(token:string)=>Promise<object>} deps.verifyToken  firebaseService.verifyIdToken
 * @param {Function} [deps.fetchImpl]    fetch (injected in tests)
 * @param {()=>string} [deps.supabaseUrl]
 * @param {()=>string} [deps.publishableKey]
 */
function createAdministracionRouter({
  getNegocio,
  verifyToken,
  fetchImpl = (...a) => fetch(...a),
  supabaseUrl = () => (process.env.SUPABASE_URL || '').replace(/\/$/, '').replace(/\/rest\/v1$/, ''),
  publishableKey = () => process.env.SUPABASE_PUBLISHABLE_KEY || '',
  // Only for the private evidence bucket, and only after the database said yes with the person's own login.
  serviceKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  // The store orders as the Pedidos tab gets them, so an order opens the same detail (Comercialización, 4 Nov 2026).
  pedidosPorIds = (farmId, ids) => require('../core/services/supabase-service').getOrdersByFarm(farmId, { ids, limite: ids.length || 1 }),
  // Apartalo's own "verify this voucher against BCP" (the same as the Pedidos screen and the BCP extension do).
  verificarComprobante = (id, datos) => require('../core/services/supabase-service').verifyPaymentProof(id, datos),
} = {}) {
  const router = express.Router();

  // Login and business, for every route.
  router.use('/:businessId', async (req, res, next) => {
    const token = extractBearer(req);
    if (!token) return res.status(401).json({ error: 'No autenticado' });
    try {
      await verifyToken(token);
    } catch (err) {
      if (err && err.code === 'auth/not-initialized') return res.status(503).json({ error: 'Autenticación no disponible' });
      return res.status(401).json({ error: 'Token inválido o vencido' });
    }
    const negocio = getNegocio(req.params.businessId);
    if (!negocio || !negocio.farmId) return res.status(404).json({ error: 'Negocio no encontrado' });
    if (!supabaseUrl() || !publishableKey()) return res.status(503).json({ error: 'Administración no configurada en el servidor' });
    req.admin = { token, farmId: negocio.farmId };
    return next();
  });

  async function db(req, path, { method = 'GET', body, prefer } = {}) {
    const res = await fetchImpl(`${supabaseUrl()}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: publishableKey(),
        Authorization: `Bearer ${req.admin.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { message: text }; }
    return { status: res.status, ok: res.ok, data };
  }

  /** Database errors carry plain messages written for the person ("Only the owner releases advances."). */
  function sendDbError(res, r) {
    const message = (r.data && (r.data.message || r.data.error)) || 'No se pudo guardar';
    const status = r.status === 401 || r.status === 403 ? 403 : 400;
    return res.status(status).json({ error: message });
  }

  // This phone receives the push notifications of the person's own areas (fincas 0069, 10 Nov 2026). DELETE on sign-out.
  router.post('/:businessId/push-token', async (req, res) => {
    const { token, platform } = req.body || {};
    if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'Falta el token del teléfono.' });
    try {
      const r = await db(req, 'rpc/push_register_device', {
        method: 'POST', body: { p_business_id: req.admin.farmId, p_token: token, p_platform: typeof platform === 'string' ? platform : null },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.delete('/:businessId/push-token', async (req, res) => {
    const { token } = req.body || {};
    if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'Falta el token del teléfono.' });
    try {
      const r = await db(req, 'rpc/push_unregister_device', { method: 'POST', body: { p_token: token } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Forms.
  router.post('/:businessId/registrar/:form', async (req, res) => {
    const form = FORMS[req.params.form];
    if (!form) return res.status(404).json({ error: 'Formulario no encontrado' });
    try {
      const r = await db(req, `rpc/${form.fn}`, { method: 'POST', body: toParams(form, req.body, req.admin.farmId) });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true, result: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  /** Area of each expense (with Administración's corrections), so the app can show only the ticked areas. */
  async function areasDeGastos(req, ids) {
    if (!ids.length) return new Map();
    const qs = new URLSearchParams({ select: 'id,area', business_id: `eq.${req.admin.farmId}`, id: `in.(${ids.join(',')})` });
    const r = await db(req, `expenses_effective_area?${qs}`);
    return new Map(r.ok ? (r.data || []).map(x => [x.id, x.area]) : []);
  }

  // Pending lists.
  router.get('/:businessId/pendientes', async (req, res) => {
    try {
      const entries = await Promise.all(Object.entries(PENDIENTES).map(async ([key, p]) => {
        const qs = new URLSearchParams({ select: '*', business_id: `eq.${req.admin.farmId}`, order: p.order, ...p.filter });
        const r = await db(req, `${p.view}?${qs}`);
        if (!r.ok) throw Object.assign(new Error('db'), { r });
        return [key, r.data || []];
      }));
      const lists = Object.fromEntries(entries);
      // Each purchase to pay says which delivery it came from, so the app shows the delivery once, with its action.
      const ids = (lists.porPagar || []).map(p => p.id).filter(Boolean);
      if (ids.length) {
        const farm = `eq.${req.admin.farmId}`;
        const [r, abiertas] = await Promise.all([
          db(req, `purchases?${new URLSearchParams({ select: 'id,delivery_id', business_id: farm, id: `in.(${ids.join(',')})` })}`),
          db(req, `purchase_open_requests?${new URLSearchParams({ select: 'purchase_id', business_id: farm, purchase_id: `in.(${ids.join(',')})` })}`),
        ]);
        if (r.ok) {
          const deliveryOf = new Map((r.data || []).map(x => [x.id, x.delivery_id]));
          const pedidas = new Set(abiertas.ok ? (abiertas.data || []).map(x => x.purchase_id) : []);
          lists.porPagar = lists.porPagar.map(p => ({ ...p, delivery_id: deliveryOf.get(p.id) || null, pago_solicitado: pedidas.has(p.id) }));
        }
      }
      const gastos = lists.gastosPorPagar || [];
      const areaDe = await areasDeGastos(req, gastos.map(g => g.id).filter(Boolean));
      lists.gastosPorPagar = gastos.map(g => ({ ...g, area: areaDe.get(g.id) || null }));
      return res.json(lists);
    } catch (err) {
      if (err && err.r) return sendDbError(res, err.r);
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Search people for the phone picker, a page at a time: q matches name or nickname (in the notes) without
  // caring about accents or capitals; rol = agricultor | comprador | ambos (either); limit at most 50.
  // area = a process: only its providers (party_areas, set by an owner, or who supplied its gastos). Compras
  // asks rol=agricultor instead: its providers are the farmers who sell coffee.
  router.get('/:businessId/personas/buscar', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const rol = ['agricultor', 'comprador', 'ambos'].includes(req.query.rol) ? req.query.rol : null;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const area = typeof req.query.area === 'string' && /^[a-z_]{2,30}$/.test(req.query.area) ? req.query.area : null;
    try {
      // The database filters and cuts the page (3 Nov 2026); before, every provider was read and cut here.
      const r = await db(req, 'rpc/parties_page_v3', { method: 'POST', body: { p_business_id: req.admin.farmId, p_q: q || null, p_rol: rol, p_area: area, p_offset: offset, p_limit: limit } });
      if (!r.ok) return sendDbError(res, r);
      const total = (r.data && r.data.total) || 0;
      const personas = (r.data && r.data.personas) || [];
      return res.json({ personas, total, hayMas: offset + personas.length < total });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // People to choose in the forms: farmers, buyers and everyone else of the farm.
  router.get('/:businessId/personas', async (req, res) => {
    try {
      const farm = `eq.${req.admin.farmId}`;
      const [parties, farmers, buyers] = await Promise.all([
        db(req, `parties?${new URLSearchParams({ select: 'id,name,kind,status', business_id: farm, status: 'eq.active', order: 'name' })}`),
        db(req, `farmers?${new URLSearchParams({ select: 'party_id,sells,collected_by', business_id: farm })}`),
        db(req, `buyers?${new URLSearchParams({ select: 'party_id,active', business_id: farm })}`),
      ]);
      for (const r of [parties, farmers, buyers]) if (!r.ok) return sendDbError(res, r);
      const farmerById = new Map((farmers.data || []).map(f => [f.party_id, f]));
      const buyerIds = new Set((buyers.data || []).filter(b => b.active).map(b => b.party_id));
      return res.json((parties.data || []).map(p => ({
        id: p.id,
        nombre: p.name,
        agricultor: farmerById.has(p.id),
        comprador: buyerIds.has(p.id),
        recogidoPor: farmerById.get(p.id) ? farmerById.get(p.id).collected_by : null,
      })));
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Mis solicitudes: what each person sent and where it stands. The owner sees everyone's.
  router.get('/:businessId/solicitudes', async (req, res) => {
    try {
      const me = await db(req, 'rpc/my_memberships', { method: 'POST', body: {} });
      if (!me.ok) return sendDbError(res, me);
      const mine = (me.data || []).find(m => m.business_id === req.admin.farmId);
      if (!mine) return res.status(403).json({ error: 'Sin acceso a este negocio' });
      const qs = new URLSearchParams({ select: '*', business_id: `eq.${req.admin.farmId}`, order: 'request_date.desc,id.desc', limit: '200' });
      if (mine.role !== 'owner') qs.set('mine', 'is.true');
      const r = await db(req, `my_requests?${qs}`);
      if (!r.ok) return sendDbError(res, r);
      const filas = r.data || [];
      const areaDe = await areasDeGastos(req, filas.filter(f => f.kind === 'gasto').map(f => f.id).filter(Boolean));
      return res.json({ rol: mine.role, solicitudes: filas.map(f => (f.kind === 'gasto' ? { ...f, area: areaDe.get(f.id) || null } : f)) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Expense categories still offered, with what goes in each, the area and cost centre each one suggests,
  // and whether it is a main chip; plus the list of areas.
  router.get('/:businessId/categorias', async (req, res) => {
    try {
      const [cats, areas] = await Promise.all([
        db(req, `expense_category_guide?${new URLSearchParams({
          select: 'category,what_goes_here,not_here,default_area,default_cost_centre,is_investment,needs_description,main',
          active: 'is.true', order: 'sort_order',
        })}`),
        db(req, `areas?${new URLSearchParams({ select: 'id,name', order: 'sort_order' })}`),
      ]);
      for (const r of [cats, areas]) if (!r.ok) return sendDbError(res, r);
      return res.json({ categorias: cats.data || [], areas: areas.data || [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // The team (owners only): each person's role and active areas.
  router.get('/:businessId/equipo', async (req, res) => {
    try {
      const r = await db(req, 'rpc/team_members', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ equipo: r.data || [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Areas suggested for a person from what they registered in the last 60 days (owners only).
  router.get('/:businessId/equipo/:perfilId/sugerencia', async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.perfilId)) return res.status(400).json({ error: 'Persona no válida' });
    try {
      const r = await db(req, 'rpc/suggest_person_areas', { method: 'POST', body: { p_profile_id: req.params.perfilId, p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ sugeridas: r.data || [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // What the database would set as the area of an expense, before saving (for the form's summary line).
  router.get('/:businessId/sugerir-area', async (req, res) => {
    const categoria = typeof req.query.categoria === 'string' ? req.query.categoria.trim() : '';
    const fecha = typeof req.query.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha) ? req.query.fecha : undefined;
    if (!categoria) return res.status(400).json({ error: 'Falta la categoría' });
    try {
      const r = await db(req, 'rpc/suggest_expense_area_v2', {
        method: 'POST', body: { p_category: categoria, p_business_id: req.admin.farmId, ...(fecha ? { p_date: fecha } : {}) },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json(r.data || {});
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Registrar gasto (16 Nov 2026): the category for the chosen provider, from its last gasto, or Servicios for a
  // service (fincas 0080). {categoria: null} when nothing is known.
  router.get('/:businessId/sugerir-categoria', async (req, res) => {
    const proveedor = typeof req.query.proveedor === 'string' ? req.query.proveedor.trim().slice(0, 40) : '';
    if (!proveedor) return res.status(400).json({ error: 'Falta el proveedor' });
    try {
      const r = await db(req, 'rpc/suggest_expense_category_for_party', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: proveedor } });
      if (!r.ok) return sendDbError(res, r);
      return res.json(r.data || { categoria: null });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Mi área: the person's areas, and for the chosen ones (one, several, or "todas") their costs by month and
  // latest expenses. Only areas the person belongs to count (owners: every area); each expense has one area,
  // so adding areas never counts a cost twice.
  router.get('/:businessId/mi-area', async (req, res) => {
    try {
      const mine = await db(req, 'rpc/my_areas_v2', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!mine.ok) return sendDbError(res, mine);
      const areas = mine.data || [];
      if (!areas.length) return res.json({ areas: [], area: null, elegidas: [], meses: [], gastos: [] });
      const permitidas = new Set(areas.map(a => a.area));
      const pedido = typeof req.query.area === 'string' ? req.query.area.trim() : '';
      let elegidas = pedido === 'todas' ? [...permitidas] : pedido.split(',').map(a => a.trim()).filter(a => permitidas.has(a));
      if (!elegidas.length) elegidas = [areas[0].area];
      const farm = `eq.${req.admin.farmId}`;
      const filtro = `in.(${elegidas.join(',')})`;
      const [meses, gastos] = await Promise.all([
        db(req, `area_costs_by_month_v2?${new URLSearchParams({ select: '*', business_id: farm, area: filtro, order: 'month.desc' })}`),
        db(req, `area_expenses_recent_v2?${new URLSearchParams({ select: '*', business_id: farm, area: filtro, order: 'expense_date.desc,id.desc', limit: '30' })}`),
      ]);
      for (const r of [meses, gastos]) if (!r.ok) return sendDbError(res, r);
      return res.json({ areas, area: elegidas[0], elegidas, meses: meses.data || [], gastos: gastos.data || [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Finca, Compras, Producción and Comercialización cards: one summary each, from the database (money only for
  // owners, decided there). Comercialización is Apartalo's store sales by month (apartalo_sales_by_month).
  // Only the processes of the person's own areas are sent (my_areas_v2: owners have every area), so hiding a
  // card in the app is never the only protection (General Manager, 3 Nov 2026).
  const PROCESOS = [
    { key: 'finca', area: 'farm', fn: 'farm_summary_v2' }, // por pagar counts gastos paid together or in parts (fincas 0106)
    { key: 'compras', area: 'sourcing', fn: 'purchasing_summary_v2' },
    { key: 'produccion', area: 'production', fn: 'production_summary_v8' }, // by product, every open green lot with its product, the Blend lot's compras with their estimated green (4 Nov 2026), and each roasted lot with its own code T-YYMMDD-N (7 Nov 2026)
    { key: 'comercial', area: 'commercial', fn: 'apartalo_sales_by_month', wrap: data => ({ meses: data || [] }) },
    { key: 'logistica', area: 'fulfillment', fn: 'logistics_summary_v2' }, // the same (fincas 0106)
    { key: 'finanzas', area: 'finance', fn: 'finance_summary_v7' }, // money: the database answers only to owners
    // Personal (1 Dec 2026, fincas 0107): staff with their monthly sueldo; null (no card) for anyone but the owners.
    { key: 'personal', area: 'people', fn: 'staff_page' },
  ];
  router.get('/:businessId/procesos', async (req, res) => {
    try {
      const body = { p_business_id: req.admin.farmId };
      const mine = await db(req, 'rpc/my_areas_v2', { method: 'POST', body });
      if (!mine.ok) return sendDbError(res, mine);
      const permitidas = new Set((mine.data || []).map(a => a.area));
      // ?solo=compras: a process screen asks only for its own summary (3 Nov 2026), not all of them.
      const solo = typeof req.query.solo === 'string' ? req.query.solo : null;
      const pedidos = PROCESOS.filter(p => permitidas.has(p.area) && (!solo || p.key === solo));
      const respuestas = await Promise.all(pedidos.map(p => db(req, `rpc/${p.fn}`, { method: 'POST', body })));
      for (const r of respuestas) if (!r.ok) return sendDbError(res, r);
      const out = {};
      pedidos.forEach((p, i) => {
        const data = respuestas[i].data;
        if (data === null && p.key === 'personal') return; // only owners have the Personal card
        out[p.key] = p.wrap ? p.wrap(data) : data;
      });
      return res.json(out);
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  /** True when the person works in this area (owners have every area), as my_areas_v2 says. */
  async function tieneArea(req, area) {
    const mine = await db(req, 'rpc/my_areas_v2', { method: 'POST', body: { p_business_id: req.admin.farmId } });
    return mine.ok && (mine.data || []).some(a => a.area === area);
  }

  // Personal list (1 Dec 2026, fincas 0107): owners only (the database answers null to anyone else), 20 at a time,
  // ?q= searches by name.
  router.get('/:businessId/personal', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    try {
      const r = await db(req, 'rpc/staff_page', { method: 'POST',
        body: { p_business_id: req.admin.farmId, p_q: q || null, p_offset: offset, p_limit: limit } });
      if (!r.ok) return sendDbError(res, r);
      if (r.data === null) return res.status(403).json({ error: 'Solo los dueños ven el personal.' });
      const lista = Array.isArray(r.data.personal) ? r.data.personal : [];
      return res.json({ personal: lista, total: r.data.total || 0, hayMas: offset + lista.length < (r.data.total || 0) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Registrar personal (fincas 0108): the team members who are not in Personal yet, owners only.
  router.get('/:businessId/personal/candidatos', async (req, res) => {
    try {
      const r = await db(req, 'rpc/staff_candidates', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ equipo: Array.isArray(r.data) ? r.data : [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Compras tab: purchases newest first, a page at a time (offset, limit at most 50); only for the Compras area.
  router.get('/:businessId/compras', async (req, res) => {
    try {
      if (!(await tieneArea(req, 'sourcing'))) return res.status(403).json({ error: 'Compras no es de tus áreas.' });
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const r = await db(req, 'rpc/purchases_page_v5', { method: 'POST', body: { p_business_id: req.admin.farmId, p_offset: offset, p_limit: limit } }); // v5: the same list, fast (fincas 0110)
      if (!r.ok) return sendDbError(res, r);
      const total = (r.data && r.data.total) || 0;
      const filas = (r.data && r.data.filas) || [];
      return res.json({ compras: filas, total, hayMas: offset + filas.length < total });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Finanzas lists (3 Nov 2026): compras, gastos or adelantos; what waits (Pendiente or Urgente) and the last 30 days
  // of what was paid or decided, a page at a time (limit at most 50). Owners only, decided by the database.
  // finance_list_v2 (4 Nov 2026): each gasto also says whether its area needs review (revisar). finance_list_v3 (10 Nov
  // 2026): each row also has the operation number (operacion) once its payment is matched with the bank.
  router.get('/:businessId/finanzas/lista', async (req, res) => {
    try {
      const tipo = String(req.query.tipo || '');
      if (!['compras', 'gastos', 'adelantos'].includes(tipo)) return res.status(400).json({ error: 'Elige compras, gastos o adelantos.' });
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const r = await db(req, 'rpc/finance_list_v9', { method: 'POST', body: { p_business_id: req.admin.farmId, p_kind: tipo, p_offset: offset, p_limit: limit } });
      if (!r.ok) return sendDbError(res, r);
      const total = (r.data && r.data.total) || 0;
      const filas = (r.data && r.data.filas) || [];
      // An empty page ends the list: some rows are counted in total but left out after (General Manager, 1 Dec 2026:
      // "the first charge is really slow"; the app asked the same empty page up to 10 times).
      return res.json({ filas, total, hayMas: filas.length > 0 && offset + filas.length < total });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Finanzas → Pendientes in one answer (1 Dec 2026): compras, gastos and adelantos, each whole (what waits plus the
  // last month, at most 500 rows), asked to the database at the same time. Before, the app asked each list 20 at a
  // time, one page after another. Owners only, decided by the database.
  router.get('/:businessId/finanzas/pendientes', async (req, res) => {
    try {
      const tipos = ['compras', 'gastos', 'adelantos'];
      const rs = await Promise.all(tipos.map(tipo => db(req, 'rpc/finance_list_v9', { method: 'POST',
        body: { p_business_id: req.admin.farmId, p_kind: tipo, p_offset: 0, p_limit: 500 } })));
      for (const r of rs) if (!r.ok) return sendDbError(res, r);
      const out = {};
      tipos.forEach((tipo, i) => { out[tipo] = (rs[i].data && rs[i].data.filas) || []; });
      return res.json(out);
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Salud de la empresa, step 1 (11 Dec 2026, fincas 0111): the month's indicators that the app can already calculate
  // (plans/salud-del-mes-v2.md). ?mes=2026-12 (default: this month). Owners only: the database answers null to anyone
  // else. Read by the web page /salud/:businessId (Google sign-in) and later by the app.
  router.get('/:businessId/finanzas/salud', async (req, res) => {
    const mes = typeof req.query.mes === 'string' ? req.query.mes : '';
    if (mes && !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ error: 'Elige un mes como 2026-12.' });
    try {
      const r = await db(req, 'rpc/finance_health_v1', { method: 'POST',
        body: { p_business_id: req.admin.farmId, p_month: mes ? `${mes}-01` : null } });
      if (!r.ok) return sendDbError(res, r);
      if (r.data === null) return res.status(403).json({ error: 'Solo los dueños ven la salud de la empresa.' });
      // The database answered, so the person is an owner: the costs are calculated here (costo-lote.js).
      const calc = await calculadoraCostos(req);
      const mesBanco = comprasCafe.monthWithHistory(ingresosBanco.monthFromBank(r.data, calc ? calc.loans : []), calc ? calc.history : []);
      return res.json(calc ? costoLote.healthMonth(mesBanco, calc) : mesBanco);
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // The year (11 Dec 2026: "the most important is the annual health"): ?anio=2026 (default this year), month by month
  // and added up, with the year before and from when each kind of record exists. Owners only.
  router.get('/:businessId/finanzas/salud/anio', async (req, res) => {
    const anio = typeof req.query.anio === 'string' && req.query.anio ? Number(req.query.anio) : null;
    if (anio !== null && !(Number.isInteger(anio) && anio >= 2000 && anio <= 2100)) return res.status(400).json({ error: 'Elige un año como 2026.' });
    try {
      const r = await db(req, 'rpc/finance_health_year_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_year: anio } });
      if (!r.ok) return sendDbError(res, r);
      if (r.data === null) return res.status(403).json({ error: 'Solo los dueños ven la salud de la empresa.' });
      const calc = await calculadoraCostos(req);
      const anioBanco = comprasCafe.yearWithHistory(ingresosBanco.yearFromBank(r.data, calc ? calc.loans : []), calc ? calc.history : []);
      const year = calc ? estados.yearWithStatements(costoLote.healthYear(anioBanco, calc), calc.datos, calc, await posicionDeHoy(req, anioBanco.anio, calc)) : anioBanco;
      // What is inside each result (detalle-anio.js). It is only a help: without it the page still shows the results.
      let detalle = null;
      try {
        detalle = await leerDetalleAnio({ db: path => db(req, path), farmId: req.admin.farmId, year, historia: calc ? calc.history : [],
          depreciacion: calc ? calc.depreciationByAsset((year.meses || []).map(m => String(m.mes).slice(0, 10))) : null });
      } catch (err) {
        console.error('Salud: sin el detalle del año:', err.message);
      }
      // Ventas and Compras of the year (resumen-anio.js): also only a help.
      let resumen = null;
      try { resumen = calc ? resumenAnio(year, calc.datos) : null; } catch (err) { console.error('Salud: sin el resumen del año:', err.message); }
      return res.json({ ...year, ...(detalle ? { detalle } : {}), ...(resumen ? { resumen } : {}) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Salud → Año → Ver movimientos (General Manager, 15 Dec 2026): every bank line of a month with its category, so its
  // Entró and Salió are explained. Owners only; nothing is changed.
  router.get('/:businessId/finanzas/salud/movimientos', async (req, res) => {
    const mes = String(req.query.mes || '');
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ error: 'Elige un mes como 2026-11.' });
    try {
      if (!(await esDueno(req))) return res.status(403).json({ error: 'Solo los dueños ven los movimientos del banco.' });
      return res.json(await movimientosMes({ db: path => db(req, path), farmId: req.admin.farmId, mes, pedidosPorIds }));
    } catch (err) {
      if (err.respuesta) return sendDbError(res, err.respuesta);
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Estados financieros (General Manager, 12 Dec 2026: "create a section there, remember all the business rules
  // formulas in the code"): estado de resultados, balance general and flujo de efectivo of a year, as the CFI Amazon
  // case. The rules are in core/services/estados-financieros.js. ?anio=2026 (default this year). Owners only.
  router.get('/:businessId/finanzas/estados', async (req, res) => {
    const anio = typeof req.query.anio === 'string' && req.query.anio ? Number(req.query.anio) : null;
    if (anio !== null && !(Number.isInteger(anio) && anio >= 2000 && anio <= 2100)) return res.status(400).json({ error: 'Elige un año como 2026.' });
    try {
      const r = await db(req, 'rpc/finance_health_year_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_year: anio } });
      if (!r.ok) return sendDbError(res, r);
      if (r.data === null) return res.status(403).json({ error: 'Solo los dueños ven los estados financieros.' });
      const datos = await datosCostos(req);
      if (!datos) return res.status(503).json({ error: 'Los estados financieros no están configurados en el servidor.' });
      const calc = costoLote.costCalculator(datos, { today: costoLote.todayLima() });
      const year = costoLote.healthYear(ingresosBanco.yearFromBank(r.data, calc.loans), calc);
      const posicion = await posicionDeHoy(req, year.anio, calc);
      return res.json({ ...estados.statements(year, posicion, datos, calc), supuestos: year.supuestos || null });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Costo por lote (General Manager, 11 Dec 2026: "all the business rules should be in the backend"): the rules are in
  // core/services/costo-lote.js; the database (fincas 0114) only keeps the data. The data is read with the server key,
  // so every route checks the owner first with the person's own token. Null when the server key is missing.
  async function esDueno(req) {
    const r = await db(req, 'rpc/is_owner', { method: 'POST', body: { business: req.admin.farmId } });
    return r.ok && r.data === true;
  }
  async function datosCostos(req) {
    if (!serviceKey()) return null;
    return costoLote.loadData(req.admin.farmId, { fetchImpl, url: supabaseUrl(), key: serviceKey() });
  }
  // Por cobrar, por pagar and adelantos exist only for today (Salud → Mes of this month): null for another year.
  async function posicionDeHoy(req, anio, calc) {
    if (String(anio) !== calc.today.slice(0, 4)) return null;
    const m = await db(req, 'rpc/finance_health_v1', { method: 'POST', body: { p_business_id: req.admin.farmId, p_month: null } });
    return (m.ok && m.data && m.data.posicion) || null;
  }
  // For Año and Mes: when the costs can't be read, the page still shows the rest (without the costs).
  async function calculadoraCostos(req) {
    try {
      const datos = await datosCostos(req);
      return datos ? { ...costoLote.costCalculator(datos, { today: costoLote.todayLima() }), datos } : null;
    } catch (err) {
      return null;
    }
  }

  // Salud → Café: each green lot with its cost per kg and value, the roasted cost per kg, each product's margin, and
  // the old compras sheet kept as history. Owners only.
  router.get('/:businessId/finanzas/cafe', async (req, res) => {
    try {
      if (!(await esDueno(req))) return res.status(403).json({ error: 'Solo los dueños ven el costo del café.' });
      const datos = await datosCostos(req);
      if (!datos) return res.status(503).json({ error: 'El costo del café no está configurado en el servidor.' });
      return res.json(costoLote.coffee(datos, costoLote.costCalculator(datos, { today: costoLote.todayLima() })));
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Salud → Configurar → Impuesto y valor de la empresa (General Manager, 11 Dec 2026: "just approximately numbers,
  // but enable a section to update all this data"): the tax regime, the income-tax rate and the EBITDA multiple. Each
  // save is a new row and the latest counts. 'aproximado' marks numbers still to confirm.
  const REGIMENES = ['general', 'mype', 'rer', 'nrus'];
  router.post('/:businessId/finanzas/supuestos', async (req, res) => {
    const { regimen, tasa, multiplo, aproximado, notas, clientRef } = req.body || {};
    const t = Number(tasa), mu = multiplo === undefined || multiplo === null || multiplo === '' ? null : Number(multiplo);
    if (!REGIMENES.includes(regimen)) return res.status(400).json({ error: 'Elige el régimen tributario.' });
    if (!(t >= 0 && t <= 100)) return res.status(400).json({ error: 'Escribe la tasa del impuesto a la renta (0 a 100 %).' });
    if (mu !== null && !(mu > 0 && mu <= 50)) return res.status(400).json({ error: 'Escribe un múltiplo entre 0 y 50.' });
    if (!serviceKey()) return res.status(503).json({ error: 'Las finanzas no están configuradas en el servidor.' });
    try {
      if (!(await esDueno(req))) return res.status(403).json({ error: 'Solo los dueños configuran las finanzas.' });
      const quien = await db(req, 'rpc/form_user', { method: 'POST', body: {} });
      const fila = { business_id: req.admin.farmId, regimen, tasa_renta: Math.round(t * 100) / 100, multiplo: mu === null ? null : Math.round(mu * 100) / 100,
        aproximado: aproximado !== false, notes: typeof notas === 'string' && notas.trim() ? notas.trim().slice(0, 500) : null,
        client_ref: typeof clientRef === 'string' && clientRef ? clientRef.slice(0, 100) : null,
        set_by: (quien.ok && typeof quien.data === 'string' && quien.data) || 'dueño' };
      const ins = await fetchImpl(`${supabaseUrl()}/rest/v1/finance_assumptions?on_conflict=client_ref`, {
        method: 'POST',
        headers: { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify(fila) });
      if (!ins.ok) return res.status(400).json({ error: 'No se guardó: inténtalo de nuevo. No se duplicará.' });
      return res.json({ regimen: fila.regimen, tasa_renta: fila.tasa_renta, multiplo: fila.multiplo, aproximado: fila.aproximado });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Salud → Café → Costo del café antes de la app: an owner sets the cost per kg of the green coffee that was in a lot
  // before the app. The latest one counts; nothing is replaced. clientRef keeps a repeated tap from saving twice.
  router.post('/:businessId/finanzas/cafe/costo-lote', async (req, res) => {
    const { loteId, costo, notas, clientRef } = req.body || {};
    const valor = Number(costo);
    if (typeof loteId !== 'string' || !loteId) return res.status(400).json({ error: 'Elige un lote.' });
    if (!(valor > 0) || valor > 1000) return res.status(400).json({ error: 'Escribe el costo por kg de café verde.' });
    if (!serviceKey()) return res.status(503).json({ error: 'El costo del café no está configurado en el servidor.' });
    try {
      if (!(await esDueno(req))) return res.status(403).json({ error: 'Solo los dueños ponen el costo de un lote.' });
      const quien = await db(req, 'rpc/form_user', { method: 'POST', body: {} });
      const h = { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, 'Content-Type': 'application/json', Accept: 'application/json' };
      const lote = await fetchImpl(`${supabaseUrl()}/rest/v1/green_lots?id=eq.${encodeURIComponent(loteId)}&roastery_farm_id=eq.${req.admin.farmId}&select=id,lot_code`, { headers: h });
      const filas = lote.ok ? await lote.json() : [];
      if (!filas.length) return res.status(400).json({ error: 'Elige un lote de este negocio.' });
      const fila = { business_id: req.admin.farmId, green_lot_id: loteId, cost_per_kg: Math.round(valor * 100) / 100,
        notes: typeof notas === 'string' && notas.trim() ? notas.trim().slice(0, 500) : null,
        client_ref: typeof clientRef === 'string' && clientRef ? clientRef.slice(0, 100) : null,
        set_by: (quien.ok && typeof quien.data === 'string' && quien.data) || 'dueño' };
      const ins = await fetchImpl(`${supabaseUrl()}/rest/v1/green_lot_opening_costs?on_conflict=client_ref`, {
        method: 'POST', headers: { ...h, Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(fila) });
      if (!ins.ok) return res.status(400).json({ error: 'No se guardó: inténtalo de nuevo. No se duplicará.' });
      return res.json({ lote: filas[0].lot_code, costo_kg: fila.cost_per_kg });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Salud → Configurar (fincas 0112): assets with their depreciation, loans with their balance, opening equity,
  // contributions and withdrawals. Owners only.
  router.get('/:businessId/finanzas/configuracion', async (req, res) => {
    try {
      const r = await db(req, 'rpc/finance_setup_v1', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      if (r.data === null) return res.status(403).json({ error: 'Solo los dueños configuran las finanzas.' });
      // The owners' assumptions (fincas 0115), read with the server key now that the owner is known.
      let supuestos = null;
      if (serviceKey()) {
        try {
          const h = { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, Accept: 'application/json' };
          const q = await fetchImpl(`${supabaseUrl()}/rest/v1/finance_assumptions?business_id=eq.${req.admin.farmId}&select=regimen,tasa_renta,multiplo,aproximado,notes,set_at&order=set_at.desc,id.desc&limit=1`, { headers: h });
          const filas = q.ok ? await q.json() : [];
          supuestos = filas[0] || null;
        } catch (_) { supuestos = null; }
      }
      return res.json({ ...r.data, supuestos });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Finanzas → Movimientos (General Manager, 5 Nov 2026, in place of Proveedores): the statement of one account, the
  // newest first, 20 at a time (limit at most 50), with the balance after each movement and the opening balance on
  // the last page. Owners only, decided by the database; without ?cuenta it is the bank.
  // v2 (5 Nov 2026): the real bank lines the extension saves, matched with the app's payments, each with its status.
  // v3 (5 Nov 2026): each bank row carries its line id (movimiento) for the detail, and ITF is apart.
  // v4 (5 Nov 2026): the bank's own charges (ITF, maintenance, statement) apart; the detail and Conciliar too (_v2).
  // v5 (5 Nov 2026, the bank app's design): with resumen (balance now, the month's ingresos and gastos), ?buscar and
  // ?estado (at most 60 characters each).
  router.get('/:businessId/finanzas/movimientos', async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const cuenta = req.query.cuenta ? String(req.query.cuenta) : null;
      const texto = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : null);
      const r = await db(req, 'rpc/finance_account_statement_page_v5', { method: 'POST', body: {
        p_business_id: req.admin.farmId, p_account: cuenta, p_offset: offset, p_limit: limit,
        p_buscar: texto(req.query.buscar), p_estado: texto(req.query.estado) } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ cuentas: [], filas: [], ...(r.data || {}), hayMas: !!(r.data && r.data.hay_mas) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Finanzas → Movimientos → one bank line (General Manager, 5 Nov 2026): what it was matched with, or the records
  // of the same amount that could be it (bank_movement_detail, owners only). Conciliar links one of them, or pays the
  // gasto or compra from that bank line (bank_match_confirm). ITF is never conciliated.
  const TIPOS_CONCILIAR = new Set(['pago', 'pedido', 'gasto', 'compra', 'mensual']);
  router.get('/:businessId/finanzas/movimientos/:id', async (req, res) => {
    if (!/^\d{1,15}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Movimiento no válido.' });
    try {
      const r = await db(req, 'rpc/bank_movement_detail_v9', { method: 'POST', body: { p_business_id: req.admin.farmId, p_movement_id: Number(req.params.id) } });
      if (!r.ok) return sendDbError(res, r);
      // A store order comes as the Pedidos tab has it (pedido_app), so the app shows its Pago part with the same design
      // as the order detail (General Manager, 5 Nov 2026). Without it the detail still shows the database's summary.
      const m = r.data || {};
      const sugerencias = Array.isArray(m.sugerencias) ? m.sugerencias : [];
      const ids = [...new Set([...sugerencias.filter(x => x.tipo === 'pedido').map(x => x.ref), m.pedido && m.pedido.id].filter(Boolean))];
      let porId = {};
      if (ids.length) {
        try {
          const o = await pedidosPorIds(req.admin.farmId, ids);
          for (const p of (o && o.pedidos) || []) porId[p.supabaseId] = p;
        } catch (_) { porId = {}; }
      }
      return res.json({ movimiento: {
        ...m,
        ...(admiteManual(m) ? { manual: true } : {}), // the app offers Conciliar manualmente
        sugerencias: sugerencias.map(x => (x.tipo === 'pedido' && porId[x.ref] ? { ...x, pedido_app: porId[x.ref] } : x)),
        ...(m.pedido && porId[m.pedido.id] ? { pedido: { ...m.pedido, pedido_app: porId[m.pedido.id] } } : {}),
      } });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  // One app payment in Movimientos (General Manager, 5 Nov 2026): its data, status against the bank and evidence; and
  // the bank operation number written on it, for when the bank file and the payment did not meet by themselves (the
  // forms still never ask for it). Owners only, decided by the database.
  router.get('/:businessId/finanzas/pagos/:id', async (req, res) => {
    if (!/^[A-Z]{2,4}-\d{1,8}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Pago no válido.' });
    try {
      const r = await db(req, 'rpc/payment_detail', { method: 'POST', body: { p_business_id: req.admin.farmId, p_payment_id: req.params.id } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ pago: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  // Where a payment goes (General Manager, 5 Nov 2026: choosing Yape or transferencia shows the phone or account): for a
  // compra, gasto or adelanto request, the person paid, their phone and active accounts (payment_target, owners only).
  // mensual: Pagar el mes shows the provider's accounts too (fincas 0091, 18 Nov 2026).
  const TIPOS_DESTINO = { compra: 'purchase', gasto: 'expense', adelanto: 'advance_request', mensual: 'monthly_bill' };
  router.get('/:businessId/finanzas/destino', async (req, res) => {
    const kind = TIPOS_DESTINO[String(req.query.tipo || '')];
    const ref = String(req.query.id || '');
    if (!kind || !/^[A-Z]{2,4}-[A-Z0-9]{1,12}$/.test(ref)) return res.status(400).json({ error: 'Pago no válido.' });
    try {
      const r = await db(req, 'rpc/payment_target_v3', { method: 'POST', body: { p_business_id: req.admin.farmId, p_kind: kind, p_ref: ref } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ destino: r.data || { cuentas: [] } });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.post('/:businessId/finanzas/pagos/:id/operacion', async (req, res) => {
    const b = req.body || {};
    if (!/^[A-Z]{2,4}-\d{1,8}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Pago no válido.' });
    if (typeof b.operacion !== 'string' || !/\d/.test(b.operacion) || b.operacion.length > 40) {
      return res.status(400).json({ error: 'Escribe el número de operación del banco.' });
    }
    try {
      const r = await db(req, 'rpc/admin_set_payment_operation', {
        method: 'POST',
        body: { p_business_id: req.admin.farmId, p_payment_id: req.params.id, p_operation: b.operacion, p_client_ref: ref(b.clientRef) },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true, resultado: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  // The payment of the conciliated order that this bank line is: the same amount, the closest day within 7 days; its
  // vouchers not verified yet are verified with the bank's operation number and amount. Returns how many.
  async function certificarComprobantes(req, movimientoId) {
    const d = await db(req, 'rpc/bank_movement_detail_v9', { method: 'POST', body: { p_business_id: req.admin.farmId, p_movement_id: movimientoId } });
    const m = (d.ok && d.data) || {};
    if (!m.pedido || !m.pedido.id) return 0;
    const o = await pedidosPorIds(req.admin.farmId, [m.pedido.id]);
    const pedido = ((o && o.pedidos) || []).find(p => p.supabaseId === m.pedido.id);
    if (!pedido) return 0;
    const monto = Math.abs(Number(m.monto) || 0);
    const dia = Date.parse(`${m.fecha}T12:00:00-05:00`);
    const pago = (pedido.pagos || [])
      .filter(p => Math.abs((Number(p.monto) || 0) - monto) < 0.005 && Math.abs(Date.parse(p.fecha) - dia) <= 8 * 86400000)
      .sort((a, b) => Math.abs(Date.parse(a.fecha) - dia) - Math.abs(Date.parse(b.fecha) - dia))[0];
    if (!pago) return 0;
    const pendientes = (pedido.evidencias || []).filter(e => String(e.paymentId) === String(pago.id) && e.id
      && !(e.verificacion && e.verificacion.estado === 'VERIFICADO'));
    for (const e of pendientes) {
      await verificarComprobante(e.id, { bcpOpCode: m.operacion || null, amountVerifiedCents: Math.round(monto * 100), verifiedBy: 'CONCILIACION' });
    }
    return pendientes.length;
  }

  router.post('/:businessId/finanzas/movimientos/:id/conciliar', async (req, res) => {
    const b = req.body || {};
    if (!/^\d{1,15}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Movimiento no válido.' });
    if (!TIPOS_CONCILIAR.has(b.tipo) || typeof b.ref !== 'string' || !b.ref || b.ref.length > 80) {
      return res.status(400).json({ error: 'Elige con qué conciliar.' });
    }
    try {
      const r = await db(req, 'rpc/bank_match_confirm_v5', {
        method: 'POST',
        body: { p_business_id: req.admin.farmId, p_movement_id: Number(req.params.id), p_kind: b.tipo, p_ref: b.ref, p_client_ref: ref(b.clientRef) },
      });
      if (!r.ok) return sendDbError(res, r);
      // A store sale: its voucher becomes verified (the green certified look in the order), the same way the BCP
      // extension does it, with the bank line's operation number and amount (General Manager, 5 Nov 2026). The
      // conciliation is already saved: if this step fails, it is reported and nothing is undone.
      let verificados = 0;
      if (b.tipo === 'pedido') {
        try { verificados = await certificarComprobantes(req, Number(req.params.id)); } catch (_) { verificados = -1; }
      }
      return res.json({ ok: true, resultado: { ...(r.data || {}), ...(b.tipo === 'pedido' ? { comprobantes_verificados: verificados } : {}) } });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Conciliar manualmente (General Manager, 15 Dec 2026): a bank line with a compra or gasto of a different amount. The
  // list to choose from, and the match: closed whatever the difference, or with the rest still to be paid. The rules are
  // in core/services/conciliacion-manual.js. One at a time per bank line, so a double tap never pays twice.
  const conciliando = new Set();
  const manual = req => crearConciliacionManual({ db: (path, opts) => db(req, path, opts), farmId: req.admin.farmId });
  const errorManual = (res, err) => (err instanceof ErrorConciliar
    ? res.status(err.status).json({ error: err.message })
    : res.status(502).json({ error: 'No se pudo conectar con la base de datos' }));
  router.get('/:businessId/finanzas/movimientos/:id/candidatos', async (req, res) => {
    if (!/^\d{1,15}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Movimiento no válido.' });
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    try {
      return res.json(await manual(req).candidatos(Number(req.params.id), { q, offset }));
    } catch (err) { return errorManual(res, err); }
  });
  router.post('/:businessId/finanzas/movimientos/:id/conciliar-manual', async (req, res) => {
    const b = req.body || {};
    if (!/^\d{1,15}$/.test(String(req.params.id))) return res.status(400).json({ error: 'Movimiento no válido.' });
    if (!['compra', 'gasto'].includes(b.tipo) || typeof b.ref !== 'string' || !/^[A-Z]{2,4}-[A-Z0-9]{1,12}$/.test(b.ref)) {
      return res.status(400).json({ error: 'Elige la compra o el gasto.' });
    }
    if (!CIERRES.has(b.cierre) || typeof b.debe !== 'number' || !(b.debe > 0)) return res.status(400).json({ error: 'Elige qué pasa con la diferencia.' });
    const clave = `${req.admin.farmId}:${req.params.id}`;
    if (conciliando.has(clave)) return res.status(409).json({ error: 'Este movimiento ya se está conciliando.' });
    conciliando.add(clave);
    try {
      const resultado = await manual(req).conciliar(Number(req.params.id), {
        tipo: b.tipo, ref: b.ref, cierre: b.cierre, debeVisto: b.debe, clientRef: ref(b.clientRef) });
      return res.json({ ok: true, resultado });
    } catch (err) { return errorManual(res, err); } finally { conciliando.delete(clave); }
  });

  // Compras → Adelantos (3 Nov 2026): the requests waiting for Finanzas (first page only) and the advances, newest
  // first, a page at a time (limit at most 50), with the person's name. Only for the Compras area.
  router.get('/:businessId/adelantos', async (req, res) => {
    try {
      if (!(await tieneArea(req, 'sourcing'))) return res.status(403).json({ error: 'Compras no es de tus áreas.' });
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const farm = `eq.${req.admin.farmId}`;
      const [adv, pedidos] = await Promise.all([
        db(req, `advance_balances?${new URLSearchParams({ select: 'id,party_id,advance_date,amount,used_in_coffee,returned_in_money,open_balance,status,settle_by', business_id: farm, order: 'advance_date.desc,id.desc', offset: String(offset), limit: String(limit) })}`),
        offset === 0
          ? db(req, `advance_requests_pending?${new URLSearchParams({ select: 'id,request_date,party,amount,reason,created_by', business_id: farm, order: 'request_date.desc' })}`)
          : Promise.resolve({ ok: true, data: [] }),
      ]);
      for (const r of [adv, pedidos]) if (!r.ok) return sendDbError(res, r);
      const filas = adv.data || [];
      const ids = [...new Set(filas.map(a => a.party_id).filter(Boolean))];
      let nombre = new Map();
      if (ids.length) {
        const pr = await db(req, `parties?${new URLSearchParams({ select: 'id,name', business_id: farm, id: `in.(${ids.join(',')})` })}`);
        if (pr.ok) nombre = new Map((pr.data || []).map(x => [x.id, x.name]));
      }
      // The operation number of each adelanto once its payment is matched with the bank (fincas 0071, 10 Nov 2026).
      let operacion = {};
      if (filas.length) {
        const op = await db(req, 'rpc/operations_of', { method: 'POST', body: { p_business_id: req.admin.farmId, p_kind: 'advance', p_refs: filas.map(a => a.id) } });
        if (op.ok && op.data && typeof op.data === 'object') operacion = op.data;
      }
      return res.json({
        porAprobar: pedidos.data || [],
        adelantos: filas.map(a => ({ ...a, nombre: nombre.get(a.party_id) || null, operacion: operacion[a.id] || null })),
        hayMas: filas.length === limit,
      });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // One adelanto with its parts, the compras that used it and its operation number (General Manager, 10 Nov 2026:
  // fincas 0072, advance_detail). Only for the Compras area, like the list.
  router.get('/:businessId/adelantos/:id', async (req, res) => {
    try {
      if (!(await tieneArea(req, 'sourcing'))) return res.status(403).json({ error: 'Compras no es de tus áreas.' });
      const r = await db(req, 'rpc/advance_detail', { method: 'POST', body: { p_business_id: req.admin.farmId, p_advance_id: String(req.params.id).slice(0, 40) } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ adelanto: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // A provider's detail (3 Nov 2026). The database gives DNI or RUC, phone, accounts and money only to owners.
  router.get('/:businessId/proveedores/:id', async (req, res) => {
    try {
      const id = String(req.params.id).slice(0, 40);
      const [r, mensual, gastos] = await Promise.all([
        db(req, 'rpc/party_detail_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: id } }),
        // Its monthly payment, if it has one (owners; fincas 0081, 16 Nov 2026).
        db(req, 'rpc/monthly_service_of_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: id } }),
        // Its gastos, only for owners (17 Dec 2026; core/services/gastos-proveedor.js).
        db(req, gastosProveedor.VISTA(req.admin.farmId, id)),
      ]);
      if (!r.ok) return sendDbError(res, r);
      return res.json({ proveedor: { ...(gastosProveedor.conGastos(r.data, gastos.ok ? gastos.data : null) || {}), pago_mensual: mensual.ok ? mensual.data || null : null } });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Generar reporte: everything for the PDF, read only when asked (money only for owners, decided by the database).
  // Compras report (4 Nov 2026): a range of months, ?desde=2026-05&hasta=2026-09 (at most 12 months, checked by the
  // database: purchasing_report_v2). The old ?anio=2026&mes=11 still works (one month, or the whole year without mes).
  // Content decided by the Sourcing Manager; money only for owners, decided by the database.
  router.get('/:businessId/compras/reporte', async (req, res) => {
    try {
      const mesValido = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
      let desde = req.query.desde;
      let hasta = req.query.hasta;
      if (desde === undefined && hasta === undefined) {
        const anio = parseInt(req.query.anio, 10);
        const mes = req.query.mes === undefined || req.query.mes === '' ? null : parseInt(req.query.mes, 10);
        if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) return res.status(400).json({ error: 'Elige un año.' });
        if (mes !== null && (!Number.isInteger(mes) || mes < 1 || mes > 12)) return res.status(400).json({ error: 'Elige un mes del 1 al 12.' });
        const mm = String(mes || 1).padStart(2, '0');
        desde = `${anio}-${mm}`;
        hasta = mes === null ? `${anio}-12` : `${anio}-${mm}`;
      }
      if (!mesValido(desde) || !mesValido(hasta)) return res.status(400).json({ error: 'Elige el mes Desde y el mes Hasta.' });
      const [ha, hm] = hasta.split('-').map(Number);
      const fin = new Date(Date.UTC(ha, hm, 0)).toISOString().slice(0, 10); // last day of the Hasta month
      const r = await db(req, 'rpc/purchasing_report_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_from: `${desde}-01`, p_to: fin } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ reporte: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Producción report (4 Nov 2026): the same form as Compras, ?desde=2026-05&hasta=2026-09 (at most 12 months, checked by
  // the database: production_report_v3, validated again with Production on 4 Nov 2026; v4 since 7 Nov 2026: each roasted lot with its own code). Content decided by the Production Manager; costs only for owners.
  // Finca, Finanzas and Comercialización reports (4 Nov 2026): the same form, ?desde=2026-05&hasta=2026-09 (checked by the database with
  // report_range_check). Contents decided by the Farm and Finance Managers; Finanzas only for owners.
  for (const [ruta, fn] of [['finca', 'farm_report'], ['finanzas', 'finance_report'], ['comercial', 'commercial_report_v3']]) {
    router.get(`/:businessId/${ruta}/reporte`, async (req, res) => {
      try {
        const mesValido = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
        const { desde, hasta } = req.query;
        if (!mesValido(desde) || !mesValido(hasta)) return res.status(400).json({ error: 'Elige el mes Desde y el mes Hasta.' });
        const [ha, hm] = hasta.split('-').map(Number);
        const fin = new Date(Date.UTC(ha, hm, 0)).toISOString().slice(0, 10);
        // Finanzas, por conciliar (9 Nov 2026): ?solo=entradas or ?solo=salidas, only the lines not matched yet (fincas 0068).
        const solo = ruta === 'finanzas' ? req.query.solo : undefined;
        if (solo !== undefined && solo !== 'entradas' && solo !== 'salidas') return res.status(400).json({ error: 'Elige entradas o salidas.' });
        const body = { p_business_id: req.admin.farmId, p_from: `${desde}-01`, p_to: fin };
        const r = solo
          ? await db(req, 'rpc/finance_pending_report', { method: 'POST', body: { ...body, p_lado: solo } })
          : await db(req, `rpc/${fn}`, { method: 'POST', body });
        if (!r.ok) return sendDbError(res, r);
        return res.json({ reporte: r.data });
      } catch (err) {
        return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
      }
    });
  }

  // Comercialización (4 Nov 2026): its customers (from its orders) and its best-selling products this year, 20 at a time;
  // only for the Comercial area (owners have every area); money only for owners, decided by the database.
  for (const [ruta, fn, conBusqueda] of [['clientes', 'commercial_customers_page', true], ['productos', 'commercial_products_page_v2', false]]) {
    router.get(`/:businessId/comercial/${ruta}`, async (req, res) => {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      try {
        if (!(await tieneArea(req, 'commercial'))) return res.status(403).json({ error: 'Comercialización no es de tus áreas.' });
        const body = { p_business_id: req.admin.farmId, p_offset: offset, p_limit: limit };
        if (conBusqueda) body.p_buscar = typeof req.query.q === 'string' ? req.query.q.slice(0, 60) : null;
        const r = await db(req, `rpc/${fn}`, { method: 'POST', body });
        if (!r.ok) return sendDbError(res, r);
        return res.json(r.data || {});
      } catch (err) {
        return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
      }
    });
  }

  // Comercialización, Últimos pagos (General Manager, 4 Nov 2026): the payments recorded on store orders, newest first,
  // 20 at a time (commercial_payments_page decides who is a member and hides the amounts from staff); each comes with
  // its order as the Pedidos tab has it, so it opens the same order detail.
  router.get('/:businessId/comercial/pagos', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    try {
      if (!(await tieneArea(req, 'commercial'))) return res.status(403).json({ error: 'Comercialización no es de tus áreas.' });
      const r = await db(req, 'rpc/commercial_payments_page', { method: 'POST', body: { p_business_id: req.admin.farmId, p_offset: offset, p_limit: limit } });
      if (!r.ok) return sendDbError(res, r);
      const pagos = Array.isArray(r.data && r.data.pagos) ? r.data.pagos : [];
      const ids = [...new Set(pagos.map(p => p.pedido_id).filter(Boolean))];
      let porId = {};
      if (ids.length) {
        try {
          const o = await pedidosPorIds(req.admin.farmId, ids);
          for (const p of (o && o.pedidos) || []) porId[p.supabaseId] = p;
        } catch (_) { porId = {}; } // without the orders the list still shows; the row just doesn't open
      }
      return res.json({ ...r.data, pagos: pagos.map(p => (porId[p.pedido_id] ? { ...p, pedido: porId[p.pedido_id] } : p)) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Comercialización, Por identificar (General Manager, 15 Dec 2026, in place of the Vendedores tab): the money that came
  // into the bank with no match. Owners only, because it is the bank's money; each line opens its Movimientos detail.
  router.get('/:businessId/comercial/por-identificar', async (req, res) => {
    try {
      if (!(await esDueno(req))) return res.status(403).json({ error: 'Solo los dueños ven los ingresos del banco.' });
      return res.json(await ingresosPorIdentificar({
        db: path => db(req, path), farmId: req.admin.farmId, offset: Math.max(parseInt(req.query.offset, 10) || 0, 0) }));
    } catch (err) {
      if (err.respuesta) return sendDbError(res, err.respuesta);
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // The Gastos tab of a process (4 Nov 2026): that area's gastos, newest first, 20 at a time (at most 50); only for
  // the people of that area (owners have every area).
  const AREAS_GASTOS = new Set(['farm', 'sourcing', 'production', 'fulfillment', 'commercial', 'finance']);
  // Finca → Inversiones (14 Nov 2026): the owners' money in, newest first, 20 at a time; and the owners' names for the
  // form. Owners only, decided by the database (fincas 0079).
  // Comercialización → Vendedores (17 Nov 2026): the team, who sells with which %, clients and this month's commission
  // (owners and Comercial); one seller's commissions month by month (owners). Decided by the database (fincas 0083).
  router.get('/:businessId/comercial/vendedores', async (req, res) => {
    try {
      const r = await db(req, 'rpc/sellers_list', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json(r.data || { equipo: [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/comercial/vendedores/:perfil', async (req, res) => {
    const perfil = String(req.params.perfil);
    if (!/^[0-9a-f-]{36}$/i.test(perfil)) return res.status(400).json({ error: 'Vendedor no válido.' });
    try {
      const r = await db(req, 'rpc/seller_commissions', { method: 'POST', body: { p_business_id: req.admin.farmId, p_profile_id: perfil } });
      if (!r.ok) return sendDbError(res, r);
      return res.json(r.data || { meses: [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/finca/inversiones', async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const r = await db(req, 'rpc/investments_page', { method: 'POST', body: { p_business_id: req.admin.farmId, p_offset: offset, p_limit: limit } });
      if (!r.ok) return sendDbError(res, r);
      const filas = (r.data && r.data.filas) || [];
      const total = (r.data && r.data.total) || 0;
      return res.json({ filas, total, hayMas: offset + filas.length < total });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/finca/aportantes', async (req, res) => {
    try {
      const r = await db(req, 'rpc/investment_contributors', { method: 'POST', body: { p_business_id: req.admin.farmId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ aportantes: Array.isArray(r.data) ? r.data : [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/gastos-area', async (req, res) => {
    const area = String(req.query.area || '');
    if (!AREAS_GASTOS.has(area)) return res.status(400).json({ error: 'Área no válida.' });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    try {
      if (!(await tieneArea(req, area))) return res.status(403).json({ error: 'Esa área no es de tus áreas.' });
      const r = await db(req, `area_expenses_recent_v7?${new URLSearchParams({
        select: '*', business_id: `eq.${req.admin.farmId}`, area: `eq.${area}`, order: 'expense_date.desc,id.desc',
        offset: String(offset), limit: String(limit + 1),
      })}`);
      if (!r.ok) return sendDbError(res, r);
      const filas = Array.isArray(r.data) ? r.data : [];
      return res.json({ gastos: filas.slice(0, limit), hayMas: filas.length > limit });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Logística report (4 Nov 2026): the same form, ?desde=2026-05&hasta=2026-09 (at most 12 months, checked by the database:
  // logistics_report). Content decided by the Logistics Manager; money only for owners.
  router.get('/:businessId/logistica/reporte', async (req, res) => {
    try {
      const mesValido = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
      const { desde, hasta } = req.query;
      if (!mesValido(desde) || !mesValido(hasta)) return res.status(400).json({ error: 'Elige el mes Desde y el mes Hasta.' });
      const [ha, hm] = hasta.split('-').map(Number);
      const fin = new Date(Date.UTC(ha, hm, 0)).toISOString().slice(0, 10); // last day of the Hasta month
      const r = await db(req, 'rpc/logistics_report', { method: 'POST', body: { p_business_id: req.admin.farmId, p_from: `${desde}-01`, p_to: fin } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ reporte: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/produccion/reporte', async (req, res) => {
    try {
      const mesValido = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
      const { desde, hasta } = req.query;
      if (!mesValido(desde) || !mesValido(hasta)) return res.status(400).json({ error: 'Elige el mes Desde y el mes Hasta.' });
      const [ha, hm] = hasta.split('-').map(Number);
      const fin = new Date(Date.UTC(ha, hm, 0)).toISOString().slice(0, 10); // last day of the Hasta month
      const r = await db(req, 'rpc/production_report_v4', { method: 'POST', body: { p_business_id: req.admin.farmId, p_from: `${desde}-01`, p_to: fin } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ reporte: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Detail of a roasted lot (General Manager, 4 Nov 2026): what went in and out, the loss, the green lot, the roast data
  // that was recorded, notes, photos and kg by product (roast_lot_detail). Only for the Producción area.
  // Estado de lote of a roasted lot for one product, 20 lines at a time (General Manager, 4 Nov 2026).
  router.get('/:businessId/produccion/tostados/:eventId/cuenta', async (req, res) => {
    const evento = String(req.params.eventId);
    const producto = String(req.query.producto || '');
    const UUIDS = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!UUIDS.test(evento) || !UUIDS.test(producto)) return res.status(400).json({ error: 'Lote de tostado no válido.' });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    try {
      if (!(await tieneArea(req, 'production'))) return res.status(403).json({ error: 'Producción no es de tus áreas.' });
      const r = await db(req, 'rpc/roast_lot_statement_page', {
        method: 'POST',
        body: { p_business_id: req.admin.farmId, p_event_id: evento, p_product_id: producto, p_offset: offset, p_limit: limit },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ cuenta: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.get('/:businessId/produccion/tostados/:eventId', async (req, res) => {
    try {
      const eventId = String(req.params.eventId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)) return res.status(400).json({ error: 'Lote de tostado no válido.' });
      if (!(await tieneArea(req, 'production'))) return res.status(403).json({ error: 'Producción no es de tus áreas.' });
      const r = await db(req, 'rpc/roast_lot_detail_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_event_id: eventId } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ tostado: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Green lots (General Manager, 4 Nov 2026, "Yes, as recommended" after the meeting on green lots). Owners only, decided
  // by the database: the compras that can join the Blend lot, Agregar café al lote (milled coffee with its compras,
  // parchment in, green out, Quality's approval and cost) and Cerrar lote (only after a count of 0 kg).
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const numero = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const ref = v => (typeof v === 'string' ? v.slice(0, 80) : null);
  // The detail of a green lot (4 Nov 2026): data, product, its compras with their estimated green (green_lot_detail_v5: v3 plus the product of a lot made by a compra, 25 Nov 2026); its account statement comes a page at a time from /cuenta.
  // Tostar café (General Manager, 5 Nov 2026): the lot a product is roasted with, chosen by default in the start form:
  // its growing lot, its own lot, or the newest lot from its compras (product_green_lot, members).
  router.get('/:businessId/produccion/lote-del-producto', async (req, res) => {
    const producto = String(req.query.producto || '');
    if (!UUID.test(producto)) return res.status(400).json({ error: 'Producto no válido.' });
    try {
      if (!(await tieneArea(req, 'production'))) return res.status(403).json({ error: 'Producción no es de tus áreas.' });
      const r = await db(req, 'rpc/product_green_lot', { method: 'POST', body: { p_business_id: req.admin.farmId, p_product_id: producto } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ lote: r.data || {} });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.get('/:businessId/produccion/lotes-verdes/:id', async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: 'Lote no válido.' });
    try {
      if (!(await tieneArea(req, 'production'))) return res.status(403).json({ error: 'Producción no es de tus áreas.' });
      const r = await db(req, 'rpc/green_lot_detail_v5', { method: 'POST', body: { p_business_id: req.admin.farmId, p_green_lot_id: req.params.id } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ lote: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  // The account statement of a green lot, 20 lines at a time (General Manager, 4 Nov 2026: "don't forget the pagination").
  router.get('/:businessId/produccion/lotes-verdes/:id/cuenta', async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: 'Lote no válido.' });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    try {
      if (!(await tieneArea(req, 'production'))) return res.status(403).json({ error: 'Producción no es de tus áreas.' });
      const r = await db(req, 'rpc/green_lot_statement_page', {
        method: 'POST', body: { p_business_id: req.admin.farmId, p_green_lot_id: req.params.id, p_offset: offset, p_limit: limit },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ cuenta: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.get('/:businessId/produccion/lotes-verdes/:id/compras', async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: 'Lote no válido.' });
    try {
      const r = await db(req, 'rpc/green_lot_compras_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_green_lot_id: req.params.id } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ compras: Array.isArray(r.data) ? r.data : [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.post('/:businessId/produccion/lotes-verdes/:id/agregar', async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: 'Lote no válido.' });
    const b = req.body || {};
    const compras = Array.isArray(b.compras) ? b.compras.filter(c => typeof c === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(c)).slice(0, 100) : [];
    try {
      const r = await db(req, 'rpc/add_green_kg', {
        method: 'POST',
        body: {
          p_business_id: req.admin.farmId, p_green_lot_id: req.params.id, p_green_kg: numero(b.kgVerde), p_parchment_kg: numero(b.kgPergamino),
          p_compras: compras, p_quality_ok: b.calidadAprobo === true, p_cost_total: numero(b.costo),
          p_note: typeof b.nota === 'string' ? b.nota.slice(0, 300) : null, p_client_ref: ref(b.clientRef),
        },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true, resultado: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });
  router.post('/:businessId/produccion/lotes-verdes/:id/cerrar', async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: 'Lote no válido.' });
    const b = req.body || {};
    try {
      const r = await db(req, 'rpc/close_green_lot', {
        method: 'POST',
        body: {
          p_business_id: req.admin.farmId, p_green_lot_id: req.params.id, p_counted_kg: numero(b.kgContados),
          p_reason: typeof b.motivo === 'string' ? b.motivo.slice(0, 300) : null, p_client_ref: ref(b.clientRef),
        },
      });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ ok: true, resultado: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  router.get('/:businessId/proveedores/:id/reporte', async (req, res) => {
    try {
      const id = String(req.params.id).slice(0, 40);
      const [r, gastos] = await Promise.all([
        db(req, 'rpc/party_report_v2', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: id } }),
        db(req, gastosProveedor.VISTA(req.admin.farmId, id)),
      ]);
      if (!r.ok) return sendDbError(res, r);
      return res.json({ reporte: gastosProveedor.conGastos(r.data, gastos.ok ? gastos.data : null) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Cerrar cuentas, before confirming (owners, decided by the database; fincas 0093, 18 Nov 2026).
  router.get('/:businessId/proveedores/:id/cierre', async (req, res) => {
    try {
      const r = await db(req, 'rpc/party_account_close_preview', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: String(req.params.id).slice(0, 40) } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ cierre: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // One purchase with its detail; only for the Compras area.
  router.get('/:businessId/compras/:id', async (req, res) => {
    try {
      if (!(await tieneArea(req, 'sourcing'))) return res.status(403).json({ error: 'Compras no es de tus áreas.' });
      const r = await db(req, 'rpc/purchase_detail_v5', { method: 'POST', body: { p_business_id: req.admin.farmId, p_delivery_id: String(req.params.id).slice(0, 40) } });
      if (!r.ok) return sendDbError(res, r);
      return res.json({ compra: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Role of the person in this farm, and the month view (only for the owner).
  router.get('/:businessId/resumen', async (req, res) => {
    try {
      const me = await db(req, 'rpc/my_memberships', { method: 'POST', body: {} });
      if (!me.ok) return sendDbError(res, me);
      const mine = (me.data || []).find(m => m.business_id === req.admin.farmId);
      if (!mine) return res.status(403).json({ error: 'Sin acceso a este negocio' });
      if (mine.role !== 'owner') return res.json({ rol: mine.role, meses: [] });
      const qs = new URLSearchParams({ select: '*', business_id: `eq.${req.admin.farmId}`, order: 'month.desc,account' });
      const months = await db(req, `finance_account_months?${qs}`);
      if (!months.ok) return sendDbError(res, months);
      return res.json({ rol: mine.role, meses: months.data || [] });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // ── Evidence (3 Nov 2026): a photo or PDF of the voucher or receipt of a compra, gasto or adelanto ──
  // The file goes to the private bucket operations-evidence. The database decides first, with the person's own
  // login, that they may (owners) and in which folder; only then the server stores it with the service key.
  const BUCKET = 'operations-evidence';
  const TIPOS_EVIDENCIA = new Set(['purchase', 'expense', 'advance_request', 'advance']);
  const ARCHIVOS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
  const MAX_BYTES = 8 * 1024 * 1024;

  /** The first bytes must match the declared type, so a renamed file is refused. */
  function tipoReal(buf) {
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buf.length > 4 && buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
    return null;
  }

  async function storage(path, { method = 'POST', body, contentType = 'application/json' } = {}) {
    const res = await fetchImpl(`${supabaseUrl()}/storage/v1/${path}`, {
      method,
      headers: { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, 'Content-Type': contentType },
      body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { message: text }; }
    return { ok: res.ok, status: res.status, data };
  }

  router.post('/:businessId/evidencias', async (req, res) => {
    const b = req.body || {};
    const tipo = TIPOS_EVIDENCIA.has(b.tipo) ? b.tipo : null;
    const id = typeof b.id === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(b.id) ? b.id : null;
    if (!tipo || !id) return res.status(400).json({ error: 'Falta a qué registro va la evidencia.' });
    if (!serviceKey()) return res.status(503).json({ error: 'Evidencias no configuradas en el servidor' });
    const archivo = Buffer.from(typeof b.archivoBase64 === 'string' ? b.archivoBase64.replace(/^data:[^,]*,/, '') : '', 'base64');
    if (!archivo.length) return res.status(400).json({ error: 'Falta la foto o el PDF.' });
    if (archivo.length > MAX_BYTES) return res.status(400).json({ error: 'El archivo pesa más de 8 MB.' });
    const mime = tipoReal(archivo);
    if (!mime) return res.status(400).json({ error: 'Sólo fotos (JPG o PNG) o PDF.' });
    try {
      const carpeta = await db(req, 'rpc/evidence_folder', { method: 'POST', body: { p_kind: tipo, p_target_id: id, p_business_id: req.admin.farmId } });
      if (!carpeta.ok) return sendDbError(res, carpeta);
      const path = `${carpeta.data}${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ARCHIVOS[mime]}`;
      const subida = await storage(`object/${BUCKET}/${path}`, { body: archivo, contentType: mime });
      if (!subida.ok) return res.status(502).json({ error: 'No se pudo guardar el archivo. Inténtalo de nuevo.' });
      const r = await db(req, 'rpc/admin_add_evidence', {
        method: 'POST',
        body: {
          p_kind: tipo, p_target_id: id, p_path: path, p_mime: mime, p_size: archivo.length,
          p_note: typeof b.nota === 'string' ? b.nota.slice(0, 300) : null, p_business_id: req.admin.farmId,
          p_client_ref: typeof b.clientRef === 'string' ? b.clientRef.slice(0, 80) : null,
        },
      });
      if (!r.ok) {
        await storage(`object/${BUCKET}`, { method: 'DELETE', body: { prefixes: [path] } }).catch(() => {});
        return sendDbError(res, r);
      }
      return res.json({ ok: true, evidencia: r.data });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // The evidence of one record with links that work for 10 minutes; the database gives the rows only to owners.
  router.get('/:businessId/evidencias', async (req, res) => {
    const tipo = TIPOS_EVIDENCIA.has(req.query.tipo) ? req.query.tipo : null;
    const id = typeof req.query.id === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(req.query.id) ? req.query.id : null;
    if (!tipo || !id) return res.status(400).json({ error: 'Falta el registro.' });
    try {
      const r = await db(req, 'rpc/evidence_of', { method: 'POST', body: { p_business_id: req.admin.farmId, p_kind: tipo, p_target_id: id } });
      if (!r.ok) return sendDbError(res, r);
      const filas = Array.isArray(r.data) ? r.data : [];
      if (!filas.length || !serviceKey()) return res.json({ evidencias: filas.map(({ path, ...e }) => e) });
      const firmas = await storage(`object/sign/${BUCKET}`, { body: { expiresIn: 600, paths: filas.map(e => e.path) } });
      const porPath = new Map((firmas.ok && Array.isArray(firmas.data) ? firmas.data : [])
        .filter(f => f && f.signedURL).map(f => [f.path, f.signedURL.startsWith('http') ? f.signedURL : `${supabaseUrl()}/storage/v1${f.signedURL}`]));
      return res.json({ evidencias: filas.map(({ path, ...e }) => ({ ...e, url: porPath.get(path) || null })) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  // Provider report with evidence (General Manager, 10 Nov 2026): every evidence of the provider's compras, adelantos,
  // requests and gastos (fincas 0073, party_evidence: owners only), each with a link that works for 10 minutes.
  router.get('/:businessId/proveedores/:id/evidencias', async (req, res) => {
    try {
      const r = await db(req, 'rpc/party_evidence', { method: 'POST', body: { p_business_id: req.admin.farmId, p_party_id: String(req.params.id).slice(0, 40) } });
      if (!r.ok) return sendDbError(res, r);
      const filas = Array.isArray(r.data) ? r.data : [];
      if (!filas.length || !serviceKey()) return res.json({ evidencias: filas.map(({ path, ...e }) => e) });
      const firmas = await storage(`object/sign/${BUCKET}`, { body: { expiresIn: 600, paths: filas.map(e => e.path) } });
      const porPath = new Map((firmas.ok && Array.isArray(firmas.data) ? firmas.data : [])
        .filter(f => f && f.signedURL).map(f => [f.path, f.signedURL.startsWith('http') ? f.signedURL : `${supabaseUrl()}/storage/v1${f.signedURL}`]));
      return res.json({ evidencias: filas.map(({ path, ...e }) => ({ ...e, url: porPath.get(path) || null })) });
    } catch (err) {
      return res.status(502).json({ error: 'No se pudo conectar con la base de datos' });
    }
  });

  return router;
}

module.exports = { createAdministracionRouter, FORMS, PENDIENTES, toParams };
