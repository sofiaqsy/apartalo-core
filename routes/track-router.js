/**
 * TRACK ROUTER
 *
 * Public tracking page API for delivery confirmation.
 * URL structure: /track/:businessId/:pedidoId
 *
 * GET  /api/track/:businessId/:pedidoId          → pedido data (public)
 * POST /api/track/:businessId/:pedidoId/confirmar → validate admin phone + update estado
 */

const express = require('express');
const router = express.Router();
const negociosService   = require('../config/negocios');
const supabaseService   = require('../core/services/supabase-service');

// ── Helpers ───────────────────────────────────────────────

function stripPrecio(nombre) {
  return (nombre || '')
    .replace(/\s*[-–]\s*S\/\s*[\d.,]+\s*$/i, '')
    .replace(/\s*\(S\/\s*[\d.,]+\)\s*$/i, '')
    .trim();
}

function parseProductosPublico(productosStr) {
  if (!productosStr) return [];
  try {
    const parsed = JSON.parse(productosStr);
    if (Array.isArray(parsed)) {
      return parsed.map(p => ({
        cantidad: Number(p.cantidad || p.qty || 1),
        nombre: stripPrecio((p.nombre || p.name || '').toString().trim()),
      })).filter(p => p.nombre);
    }
  } catch (_) {}

  // Un ítem por línea. La coma sólo separa ítems si lo que sigue empieza
  // con cantidad ("2x ..."): hay productos con comas en el nombre, como
  // "Blend de Caturra, Pache, typica", que antes se partían en tres.
  return productosStr.split(/\n|,\s*(?=\d+(?:\.\d+)?\s*x\s)/i).map(line => {
    const m = line.trim().match(/^(\d+(?:\.\d+)?)x?\s+(.+)$/i);
    if (m) return { cantidad: parseFloat(m[1]), nombre: stripPrecio(m[2]) };
    const t = line.trim();
    if (t) return { cantidad: 1, nombre: stripPrecio(t) };
    return null;
  }).filter(p => p && p.nombre);
}

// "51944494966" → "+51 944 494 966"; otros formatos se devuelven tal cual.
function formatTelefono(raw) {
  const d = (raw || '').toString().replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 11 && d.startsWith('51')) {
    return `+51 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  }
  if (d.length === 9) return `+51 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  return raw.toString().trim();
}

// The same 5 steps as the order detail in the app (GM, 24 Dec 2026):
// 0 Pendiente, 1 Confirmado, 2 En preparación, 3 Enviado, 4 Entregado.
function estadoToStep(estado) {
  const s = (estado || '').toUpperCase();
  if (['ENTREGADO', 'RECIBIDO', 'COMPLETADO'].includes(s)) return 4;
  if (['ENVIADO', 'EN_CAMINO', 'EN CAMINO'].includes(s)) return 3;
  if (['EN_PREPARACION', 'LISTO', 'PREPARADO'].includes(s)) return 2;
  if (s === 'CONFIRMADO') return 1;
  return 0;
}

// Where the order goes, as the app shows it: for a national shipment with an agency chosen in
// Editar entrega, the agency (courier · agency, its address and district); otherwise the address.
function destinoPublico(pedido) {
  const telefono = formatTelefono(pedido.telefono || pedido.whatsapp || '');
  const referencia = pedido.referencia || '';
  if ((pedido.tipoEnvio || '').toUpperCase() === 'NACIONAL' && pedido.agenciaEnvio) {
    return {
      nombre:    [pedido.empresaEnvio, pedido.agenciaEnvio].filter(Boolean).join(' · '),
      direccion: pedido.agenciaDireccion || '',
      ciudad:    pedido.agenciaCiudad || '',
      referencia,
      telefono,
    };
  }
  return {
    nombre:    pedido.pickupName || '',
    direccion: pedido.direccion || pedido.pickupAddress || '',
    ciudad:    [pedido.ciudad, pedido.departamento].filter(Boolean).join(', ') || pedido.pickupCiudad || '',
    referencia,
    // Para que quien entrega pueda llamar al cliente desde la página.
    telefono,
  };
}

// ── GET /api/track/:businessId/:pedidoId ─────────────────

router.get('/:businessId/:pedidoId', async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Pedido completado: la página es pública, así que no se expone más
    // dirección, teléfono ni productos. Sólo se confirma que terminó.
    if ((pedido.estado || '').toUpperCase() === 'COMPLETADO') {
      return res.json({ id: pedido.id, estado: 'COMPLETADO', completado: true });
    }

    const productos    = parseProductosPublico(pedido.productos);
    const timelineStep = estadoToStep(pedido.estado);
    const tipoEnvio    = (pedido.tipoEnvio || '').toUpperCase();

    // Business address from local config (configExtra or top-level fields)
    const origen = {
      nombre:    negocio.nombre || businessId,
      direccion: negocio.configExtra?.direccion_tienda || negocio.direccion || '',
      ciudad:    negocio.configExtra?.departamento     || negocio.ciudad    || '',
    };

    const destino = destinoPublico(pedido);

    res.json({
      id:           pedido.id,
      fecha:        pedido.fecha,
      hora:         pedido.hora,
      estado:       pedido.estado || 'PENDIENTE',
      timelineStep,
      tipoEnvio,
      origen,
      destino,
      productos,
    });
  } catch (err) {
    console.error('[TRACK] Error GET:', err.message);
    res.status(500).json({ error: 'Error interno' });
  }
});

// ── POST /api/track/:businessId/:pedidoId/confirmar ──────

router.post('/:businessId/:pedidoId/confirmar', async (req, res) => {
  try {
    const { businessId, pedidoId } = req.params;
    const { tipo, keyAprobacion } = req.body;

    if (!tipo || !keyAprobacion) {
      return res.status(400).json({ error: 'Se requiere tipo y keyAprobacion' });
    }
    if (!['entrega', 'recepcion'].includes(tipo)) {
      return res.status(400).json({ error: 'tipo debe ser "entrega" o "recepcion"' });
    }

    const negocio = negociosService.getById(businessId);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    // Validate keyAprobacion as an admin phone number in Supabase
    const adminData = await supabaseService.getAdminFarmsByPhone(keyAprobacion.toString().trim());
    const farmId = negocio.farmId;
    const esAdmin = adminData?.authorized &&
      adminData.farms.some(f => f.id === farmId);

    if (!esAdmin) {
      return res.status(401).json({ error: 'Codigo de aprobacion invalido' });
    }

    // Read current state
    const pedido = await supabaseService.getOrderByIdOrNumber(pedidoId);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });

    const nuevoEstado  = 'ENTREGADO';
    const stepActual   = estadoToStep(pedido.estado);
    const stepNuevo    = estadoToStep(nuevoEstado);

    if (stepNuevo <= stepActual) {
      return res.status(400).json({ error: `El pedido ya está en estado ${pedido.estado}` });
    }

    await supabaseService.updateOrderStatus(pedidoId, nuevoEstado);

    console.log(`[TRACK] ${pedidoId} → ${nuevoEstado} (aprobado por admin del negocio ${businessId})`);

    res.json({
      ok:             true,
      pedidoId,
      estadoAnterior: pedido.estado,
      estadoNuevo:    nuevoEstado,
      timelineStep:   estadoToStep(nuevoEstado),
    });
  } catch (err) {
    console.error('[TRACK] Error POST confirmar:', err.message);
    res.status(500).json({ error: 'Error interno' });
  }
});

module.exports = router;
module.exports._test = { estadoToStep, destinoPublico };
