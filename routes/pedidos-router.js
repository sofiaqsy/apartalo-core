/**
 * PEDIDOS ROUTER - Gestión completa de pedidos (Supabase only)
 */

const express = require('express');
const router = express.Router();
const negociosService = require('../config/negocios');
const WhatsAppService = require('../core/services/whatsapp-service');
const supabaseService = require('../core/services/supabase-service');
const { guards } = require('../core/services/ownership-instance');
const firebaseService = require('../core/services/firebase-service');
const { createOrderOrigin } = require('../core/services/order-origin');
const { createClientesAcceso } = require('../core/services/clientes-acceso');

// Pedidos only for signed-in members of the business, and a seller only the pedidos of his clients and the ones he
// created (General Manager, 17 Nov 2026: before, these routes answered anyone without a login; fincas 0084).
const accesoPedidos = createClientesAcceso({ getNegocio: id => negociosService.getById(id) });
// B2B "pedidos solicitados": another business asked this one's Pedidos and got all of them (the filter was never
// applied). Someone who is not a member now gets an empty list, not this business's pedidos.
router.get('/:businessId', (req, res, next) => {
  if (!req.query.negocioSolicitante) return next();
  return accesoPedidos.acceso(req, {
    status: () => ({ json: () => res.json({ total: 0, pedidos: [], pagina: 1, totalPaginas: 0, hayMas: false }) }),
  }, next);
});
router.use('/:businessId', accesoPedidos.acceso);
router.param('pedidoId', async (req, res, next, pedidoId) => {
  if (req.clientes && req.clientes.veTodos) return next();
  try {
    const r = await req.clientes.rpc('farm_order_visible', { p_business_id: req.clientes.farmId, p_order_ref: String(pedidoId).slice(0, 80) });
    if (!r.ok) return res.status(503).json({ error: 'No se pudo verificar el acceso' });
    return r.data === true ? next() : res.status(404).json({ error: 'Pedido no encontrado' });
  } catch (_) {
    return res.status(503).json({ error: 'No se pudo verificar el acceso' });
  }
});

// Who created each pedido (fincas 0074, 11 Nov 2026): Nuevo Pedido in the app records the person signed in.
const origenPedido = createOrderOrigin({
  rpc: (fn, body) => supabaseService.post(`rpc/${fn}`, body),
  verifyToken: token => firebaseService.verifyIdToken(token),
});

// ==================== GET PEDIDOS ====================

/**
 * GET /:businessId
 *
 * Query params:
 *   - vista: PENDIENTES | HISTORIAL | POR_COBRAR | PAGADOS | MUESTRAS
 *   - estado: filtro directo por estado del pedido
 *   - estadoPago: filtro directo por estado de pago
 *   - cliente: búsqueda por nombre de cliente
 *   - fecha: filtro por fecha exacta
 *   - pagina: número de página (default 1)
 *   - limite: pedidos por página (default 50)
 */
router.get('/:businessId', async (req, res) => {
  try {
    const { businessId } = req.params;
    const { estado, estadoPago, cliente, fecha, vista, pagina = 1, limite = 50 } = req.query;

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    // A seller: only his clients' pedidos and the ones he created (fincas 0084).
    let ids;
    if (!req.clientes.veTodos) {
      const r = await req.clientes.rpc('farm_seller_order_ids', { p_business_id: negocio.farmId });
      if (!r.ok) return res.status(503).json({ error: 'No se pudieron cargar los pedidos' });
      ids = Array.isArray(r.data) ? r.data : [];
    }
    const result = await supabaseService.getOrdersByFarm(negocio.farmId, { vista, estado, estadoPago, cliente, fecha, pagina, limite, ids });
    return res.json(result);
  } catch (error) {
    console.error('❌ Error obteniendo pedidos:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== GET PEDIDO BY ID ====================

router.get('/:businessId/:pedidoId', guards.order, async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;
    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    // Where it came from and who created it (pedidos from 11 Nov 2026 on; null before).
    return res.json({ ...pedido, creadoPor: await origenPedido.de(pedido.supabaseId) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== EVIDENCIAS DE PAGO ====================

router.post('/:businessId/:pedidoId/evidencias', guards.order, async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;
    const { url, tipo, descripcion } = req.body;

    // url es opcional para evidencias BCP auto-generadas (sin imagen de voucher)

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    const sid = pedido.supabaseId;

    let paymentId = req.body.paymentId || pedido.pagos?.[0]?.id || null;
    if (!paymentId) {
      const pago = await supabaseService.addOrderPayment(sid, { amountCents: 0, notes: 'Creado automáticamente para comprobante', createdBy: 'APP' });
      paymentId = pago?.id || null;
    }
    if (!paymentId) return res.status(500).json({ error: 'No se pudo crear registro de pago para el comprobante' });

    const proof = await supabaseService.addPaymentProof(paymentId, { url, source: tipo || 'APP', notes: descripcion || '' });
    return res.json({
      success: true,
      evidencia: { id: proof?.id, paymentId, url, tipo: tipo || 'APP', fecha: proof?.created_at || new Date().toISOString(), descripcion: descripcion || '' },
      totalEvidencias: (pedido.evidencias?.length || 0) + 1
    });
  } catch (error) {
    console.error('❌ Error agregando evidencia:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/:businessId/:pedidoId/evidencias', guards.order, async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    return res.json({ evidencias: pedido.evidencias || [] });
  } catch (error) {
    console.error('❌ Error obteniendo evidencias:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== VERIFICAR EVIDENCIA CONTRA BCP ====================

router.put('/:businessId/:pedidoId/evidencias/:evidenciaId/verificar', guards.orderEvidence, async (req, res) => {
  try {
    const { businessId, pedidoId, evidenciaId } = req.params;
    const { operacionBCP, montoVerificado, fechaOperacion } = req.body;

    // operacionBCP puede ser vacío si el banco no incluyó número de operación

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    await supabaseService.verifyPaymentProof(evidenciaId, {
      bcpOpCode: operacionBCP,
      amountVerifiedCents: montoVerificado ? Math.round(parseFloat(montoVerificado) * 100) : null,
      verifiedBy: 'ADMIN'
    });
    return res.json({ success: true, evidenciaId, operacionBCP });
  } catch (error) {
    console.error('❌ Error verificando evidencia:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:businessId/:pedidoId/evidencias/:evidenciaId', guards.orderEvidence, async (req, res) => {
  try {
    const { businessId, pedidoId, evidenciaId } = req.params;

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    await supabaseService.deletePaymentProof(evidenciaId);
    return res.json({ success: true, message: 'Evidencia eliminada' });
  } catch (error) {
    console.error('❌ Error eliminando evidencia:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== CREAR PEDIDO ====================

router.post('/:businessId', async (req, res) => {
  try {
    const { businessId } = req.params;
    const {
      whatsapp, cliente, telefono, direccion, productos, total,
      observaciones, tipoEnvio, empresaEnvio, agenciaEnvio, notificarCliente,
      estadoPago, montoPagado, ciudad, departamento,
      tipo, sourceEventId, negocioSolicitante
    } = req.body;

    if (!whatsapp) return res.status(400).json({ error: 'Campo requerido: whatsapp' });
    if (!productos || (Array.isArray(productos) && productos.length === 0)) {
      return res.status(400).json({ error: 'Campo requerido: productos' });
    }

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const clienteFinal      = cliente      || '';
    const telefonoFinal     = telefono     || '';
    const direccionFinal    = direccion    || '';
    const ciudadFinal       = ciudad       || '';
    const departamentoFinal = departamento || '';
    const tipoEnvioFinal    = tipoEnvio    || '';
    const whatsappFinal     = (whatsapp || '').replace(/[^0-9]/g, '');

    const customer = await supabaseService.getCustomerByPhone(whatsappFinal);
    const productosArr = Array.isArray(productos) ? productos : [];
    const items = productosArr.map(p => ({
      productId:       p.codigo || p.id || '',
      productName:     p.nombre || p.name || '',
      unit:            p.unidad || p.unit || 'unidad',
      presentacionId:  p.presentacionId || null,
      grind:           p.grind || null,
      quantity:        p.cantidad || p.quantity || 1,
      unitPriceCents:  Math.round((p.precio || p.price || 0) * 100),
      lineTotalCents:  Math.round(((p.subtotal) || (p.precio || 0) * (p.cantidad || 1)) * 100),
      commissionRate:  negocio.commission_rate || 0.10,
      sourceEventId:   p.sourceEventId || null,
      packSize:        p.packSize != null ? Number(p.packSize) : null,
    }));

    const esPreventa = tipo === 'PREVENTA';
    const notasFinal = esPreventa
      ? `[PRE-VENTA:${sourceEventId || ''}] ${observaciones || ''}`.trim()
      : (observaciones || '');

    const order = await supabaseService.createOrder({
      customer: {
        id: customer?.id || null,
        email: customer?.email || `${whatsappFinal}@whatsapp.apartalo.co`,
        fullName: clienteFinal || '',
        phone: whatsappFinal
      },
      farmId: negocio.farmId,
      items,
      shippingAddress: {
        line1: direccionFinal,
        city: ciudadFinal,
        department: departamentoFinal,
        tipo: tipoEnvioFinal,
        courier: empresaEnvio || '',
        // Destination agency of the courier (General Manager, 24 Dec 2026): the order's own shipping data.
        agency: agenciaEnvio || ''
      },
      notes:          notasFinal,
      esPreventa,
      sourceEventId:  esPreventa ? (sourceEventId || null) : null,
      paymentMethod:  null,
      currency:       'PEN'
    });

    if (!order) return res.status(500).json({ error: 'Error creando pedido en Supabase' });
    await origenPedido.registrar(order.id, 'app', await origenPedido.persona(req));
    // Credited to the seller of the client, with the seller's % of today (fincas 0083, 17 Nov 2026).
    await supabaseService.post('rpc/order_commission_assign', { p_order_id: order.id }).catch(err => console.error('⚠️ Comisión del pedido:', err.message));

    if (notificarCliente) {
      try {
        const ws = new WhatsAppService(negocio.whatsapp);
        const productosTexto = items.map(i => `${i.quantity}x ${i.productName}`).join('\n');
        await ws.sendMessage(whatsappFinal, `✅ *Pedido Registrado*\n\n📋 *ID:* ${order.order_number}\n\n*Productos:*\n${productosTexto}\n\n💰 *Total:* S/ ${(order.total_cents / 100).toFixed(2)}\n\nTe avisaremos cuando esté listo. ¡Gracias! 🙏`);
      } catch (e) { console.error('⚠️ Error notificando cliente:', e.message); }
    }

    // Retornar el pedido completo para que la app pueda mostrar el detalle de inmediato
    const pedidoCompleto = await supabaseService.getOrderByIdOrNumber(order.order_number);

    return res.status(201).json({
      success: true,
      mensaje: 'Pedido creado',
      pedido: pedidoCompleto || { id: order.order_number, supabaseId: order.id, estado: 'PENDIENTE', estadoPago: 'PENDIENTE_PAGO' }
    });
  } catch (error) {
    console.error('❌ Error creando pedido:', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// ==================== ACTUALIZAR PEDIDO ====================

router.put('/:businessId/:pedidoId', guards.order, async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;
    const {
      estado, observaciones, direccion,
      estadoPago, montoPagado,
      nuevoPago, notaPago,
      notificarCliente
    } = req.body;

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
    const sid = pedido.supabaseId;

    if (estado !== undefined) await supabaseService.updateOrderStatus(sid, estado);

    const orderUpdates = {};
    if (observaciones !== undefined) orderUpdates.notes = observaciones;
    if (direccion !== undefined) {
      const addr = pedido._rawAddress || {};
      orderUpdates.shipping_address = { ...addr, line1: direccion };
    }
    if (Object.keys(orderUpdates).length > 0) await supabaseService.updateOrderFields(sid, orderUpdates);

    let pagoRegistrado = false;
    if (nuevoPago !== undefined && parseFloat(nuevoPago) > 0) {
      await supabaseService.addOrderPayment(sid, {
        amountCents: Math.round(parseFloat(nuevoPago) * 100),
        notes: notaPago || '',
        createdBy: 'APP'
      });
      pagoRegistrado = true;
    } else if (estadoPago !== undefined) {
      // Revertir a PENDIENTE_PAGO con monto 0 → eliminar todos los pagos y comprobantes
      if (estadoPago === 'PENDIENTE_PAGO' && parseFloat(montoPagado ?? 1) === 0) {
        await supabaseService.clearOrderPayments(sid);
      } else {
        const psMap = { PAGADO: 'paid', PARCIAL: 'partial', PENDIENTE_PAGO: 'pending' };
        await supabaseService.updateOrderFields(sid, { payment_status: psMap[estadoPago] || 'pending' });
      }
    }

    if (notificarCliente && estado) {
      try {
        const ws = new WhatsAppService(negocio.whatsapp);
        const msgs = {
          CONFIRMADO:     `✅ Tu pedido *${pedido.id}* ha sido confirmado.`,
          EN_PREPARACION: `📦 Tu pedido *${pedido.id}* está en preparación.`,
          ENVIADO:        `🚚 Tu pedido *${pedido.id}* ha sido enviado.`,
          COMPLETADO:     `✅ Tu pedido *${pedido.id}* ha sido completado. ¡Gracias!`,
          CANCELADO:      `❌ Tu pedido *${pedido.id}* ha sido cancelado.`
        };
        const msg = msgs[estado.toUpperCase()];
        if (msg) await ws.sendMessage(pedido.whatsapp, msg);
      } catch (e) { console.error('⚠️ Error notificando:', e.message); }
    }

    // Retornar pagos actualizados cuando se registra o revierte un pago
    const necesitaRefresh = pagoRegistrado ||
      (estadoPago === 'PENDIENTE_PAGO' && parseFloat(montoPagado ?? 1) === 0);

    if (necesitaRefresh) {
      const pedidoActualizado = await supabaseService.getOrderByIdOrNumber(pedidoId);
      return res.json({
        success: true,
        mensaje: 'Pedido actualizado',
        pedidoId,
        estadoPago:  pedidoActualizado?.estadoPago  ?? null,
        montoPagado: pedidoActualizado?.montoPagado ?? 0,
        pagos:       pedidoActualizado?.pagos       ?? [],
        evidencias:  pedidoActualizado?.evidencias  ?? [],
      });
    }

    return res.json({ success: true, mensaje: 'Pedido actualizado', pedidoId });
  } catch (error) {
    console.error('❌ Error actualizando pedido:', error);
    if (error.code === 'PREVENTA_STATUS_LOCKED') {
      return res.status(403).json({ error: error.message, code: error.code });
    }
    if (error.code === 'STOCK_INSUFICIENTE') {
      return res.status(409).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: error.message });
  }
});

// ==================== ELIMINAR PEDIDO ====================

router.delete('/:businessId/:pedidoId', guards.order, async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;
    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });

    if (pedido._status !== 'pending') {
      return res.status(403).json({ error: 'Solo se pueden eliminar pedidos en estado PENDIENTE', estadoActual: pedido.estado, pedidoId });
    }

    await supabaseService.restoreStockOnCancel(pedido.supabaseId);
    await supabaseService.updateOrderFields(pedido.supabaseId, { status: 'cancelled' });
    return res.json({ success: true, mensaje: 'Pedido cancelado/eliminado', pedidoId });
  } catch (error) {
    console.error('❌ Error eliminando pedido:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
