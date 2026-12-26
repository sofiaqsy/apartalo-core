const axios = require('axios');
const { paqueteApi, estimarPaquete } = require('./paquete');
const entrega = require('./entrega');
const { cantidadValida } = require('./cantidad-pedido');
const agregarProducto = require('./agregar-producto');
const { crearLecturaCompartida } = require('./lectura-compartida');
const { fechaLima, fechaLimaDosCifras, horaLima, fechaHoraLima } = require('./fecha-lima');

// The orders of a business, read once for the requests that arrive together (17 Dec 2026). Every change to orders, their
// items or payments clears it: here, and in app.js after any request that is not a GET.
const lecturaPedidos = crearLecturaCompartida();
const tocaPedidos = (path) => /^orders?(_|$)/.test(path);

function base() {
  return (process.env.SUPABASE_URL || '').replace(/\/$/, '').replace(/\/rest\/v1$/, '');
}

function headers() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation'
  };
}

async function get(path, params = {}) {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const url = `${base()}/rest/v1/${path}${qs ? '?' + qs : ''}`;
  const { data } = await axios.get(url, { headers: headers() });
  return data;
}

async function post(path, body) {
  const url = `${base()}/rest/v1/${path}`;
  try {
    const { data } = await axios.post(url, body, { headers: { ...headers(), Prefer: 'return=representation' } });
    return data;
  } finally { if (tocaPedidos(path)) lecturaPedidos.limpiar(); }
}

async function patch(path, params, body) {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const url = `${base()}/rest/v1/${path}?${qs}`;
  try {
    const { data } = await axios.patch(url, body, { headers: { ...headers(), Prefer: 'return=representation' } });
    return data;
  } finally { if (tocaPedidos(path)) lecturaPedidos.limpiar(); }
}

// ─── FARMS ────────────────────────────────────────────────────────────────────

async function getFarm(farmId) {
  const rows = await get('farms', { 'id': `eq.${farmId}`, select: '*' });
  return rows[0] || null;
}

// ─── PRODUCTS ─────────────────────────────────────────────────────────────────

const PRODUCT_SELECT = 'id,name,description,unit,price_cents,b2b_price_cents,currency,stock,min_order_qty,status,images,green_lot_id';

async function getProducts(farmId) {
  return get('products', { farm_id: `eq.${farmId}`, status: 'eq.active', select: PRODUCT_SELECT, order: 'name.asc' });
}

async function getAllProducts(farmId) {
  return get('products', { farm_id: `eq.${farmId}`, select: PRODUCT_SELECT, order: 'name.asc' });
}

async function createProduct(farmId, { name, description, priceCents, stock, images, status, unit, b2bPriceCents, minOrderQty, manualStock }) {
  const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') + '-' + Date.now();
  const body = {
    farm_id:       farmId,
    slug,
    name,
    description:   description || '',
    unit:          unit || 'unidad',
    price_cents:   priceCents || 0,
    stock:         stock || 0,
    status:        status || 'active',
    images:        images || [],
    min_order_qty: minOrderQty || 1,
    currency:      'PEN'
  };
  if (b2bPriceCents != null) body.b2b_price_cents = b2bPriceCents;
  // A business that does not roast types its stock by hand (General Manager, 24 Dec 2026).
  if (typeof manualStock === 'boolean') body.manual_stock = manualStock;
  else {
    try { if (!(await require('./product-info').tuestaCafe(get, farmId))) body.manual_stock = true; } catch (_) { /* keep the default */ }
  }
  const rows = await post('products', body);
  return rows[0] || null;
}

async function updateProduct(productId, fields) {
  const rows = await patch('products', { id: `eq.${productId}` }, fields);
  return rows[0] || null;
}

async function getProductById(productId) {
  const rows = await get('products', {
    id: `eq.${productId}`,
    select: 'id,farm_id,name,description,unit,price_cents,b2b_price_cents,currency,stock,min_order_qty,status,images'
  });
  return rows[0] || null;
}


// ─── GREEN LOT OF A PRODUCT ───────────────────────────────────────────────────
// The lot a product's green coffee comes from now, the same rule as the database's product_green_lot (roasting):
// its growing lot, then the product's own lot (products.green_lot_id), then the newest lot made by its compras
// (green_lot_estimates of deliveries linked to the product); only available lots with coffee. If none has coffee,
// the product's own lot. General Manager, 25 Nov 2026: Essential's lot L-8 ran out and its compra opened L-9, but
// Nuevo pedido still read L-8 and showed Essential as sold out.
// products: [{ id, green_lot_id }] -> { [productId]: { id, current_kg } }
async function currentGreenLots(products) {
  const conGreen = (products || []).filter(p => p && p.id);
  if (!conGreen.length) return {};
  const ids = conGreen.map(p => p.id);
  const safe = async (path, params) => { try { return (await get(path, params)) || []; } catch (_) { return []; } };
  const [growing, deliveries] = await Promise.all([
    safe('green_lot_growing', { product_id: `in.(${ids.join(',')})`, select: 'product_id,green_lot_id,closes_on' }),
    safe('deliveries', { linked_product_id: `in.(${ids.join(',')})`, select: 'id,business_id,linked_product_id' }),
  ]);
  const hoy = new Date().toISOString().slice(0, 10);
  const productOf = {};
  for (const d of deliveries) productOf[`${d.business_id}|${d.id}`] = d.linked_product_id;
  const estimates = deliveries.length
    ? await safe('green_lot_estimates', { delivery_id: `in.(${[...new Set(deliveries.map(d => d.id))].join(',')})`, status: 'eq.active', select: 'business_id,delivery_id,green_lot_id,created_at' })
    : [];
  const candidates = {}; // productId -> [{ lot, orden, cuando }]
  const add = (pid, lot, orden, cuando) => { if (pid && lot) (candidates[pid] = candidates[pid] || []).push({ lot, orden, cuando }); };
  for (const g of growing) if (!g.closes_on || g.closes_on >= hoy) add(g.product_id, g.green_lot_id, 1, '');
  for (const p of conGreen) add(p.id, p.green_lot_id, 2, '');
  for (const e of estimates) add(productOf[`${e.business_id}|${e.delivery_id}`], e.green_lot_id, 3, e.created_at || '');
  const lotIds = [...new Set(Object.values(candidates).flat().map(c => c.lot))];
  if (!lotIds.length) return {};
  const lots = await safe('green_lots', { id: `in.(${lotIds.join(',')})`, select: 'id,current_kg,status' });
  const byId = {};
  for (const l of lots) byId[l.id] = l;
  const out = {};
  for (const p of conGreen) {
    const list = (candidates[p.id] || [])
      .filter(c => byId[c.lot] && byId[c.lot].status === 'available' && Number(byId[c.lot].current_kg) > 0)
      .sort((a, b) => a.orden - b.orden || String(b.cuando).localeCompare(String(a.cuando)));
    const lot = list.length ? byId[list[0].lot] : (p.green_lot_id && byId[p.green_lot_id]) || null;
    if (lot) out[p.id] = { id: lot.id, current_kg: Number(lot.current_kg || 0) };
  }
  return out;
}

// ─── PRODUCT PRESENTATIONS ────────────────────────────────────────────────────

const PRESENTATION_SELECT = 'id,product_id,pack_size,unit,price_cents,b2b_price_cents,min_qty_for_b2b,stock,min_order_qty,sort_order,is_default,is_visible,grind,package_weight_kg,box_length_cm,box_width_cm,box_height_cm';

async function getPresentations(productId) {
  const [presentations, mediaRows] = await Promise.all([
    get('product_presentations', {
      product_id: `eq.${productId}`,
      select: PRESENTATION_SELECT,
      order: 'sort_order.asc'
    }),
    get('media', {
      owner_id: `eq.${productId}`,
      select: 'id,presentation_id,url,role,sort_order',
      order: 'sort_order.asc'
    })
  ]);
  const presImageMap = {};
  const presPhotos = {};
  for (const m of mediaRows) {
    if (!m.presentation_id) continue;
    if (!presImageMap[m.presentation_id]) presImageMap[m.presentation_id] = m.url;
    (presPhotos[m.presentation_id] = presPhotos[m.presentation_id] || []).push({ id: m.id, url: m.url, orden: m.sort_order });
  }
  return presentations.map(pp => ({ ...pp, image_url: presImageMap[pp.id] || null, fotos: presPhotos[pp.id] || [] }));
}

async function getProductsWithPresentations(farmId) {
  const [products, salesRows] = await Promise.all([
    getAllProducts(farmId),
    get('order_items', { farm_id: `eq.${farmId}`, select: 'product_id,quantity' })
  ]);
  if (!products.length) return [];

  // Aggregate sales per product
  const salesMap = {};
  for (const row of salesRows) {
    salesMap[row.product_id] = (salesMap[row.product_id] || 0) + Number(row.quantity || 0);
  }

  const ids = products.map(p => p.id);
  const [presentations, mediaRows] = await Promise.all([
    get('product_presentations', {
      product_id: `in.(${ids.join(',')})`,
      select: PRESENTATION_SELECT,
      order: 'sort_order.asc'
    }),
    get('media', {
      owner_id: `in.(${ids.join(',')})`,
      select: 'id,owner_id,presentation_id,url,role,sort_order',
      order: 'sort_order.asc'
    })
  ]);

  // presentation_id set → image for that specific presentation
  // no presentation_id + role cover/profile → fallback product image
  const presImageMap = {};
  const presPhotos = {};
  const productCoverMap = {};
  for (const m of mediaRows) {
    if (m.presentation_id) {
      (presPhotos[m.presentation_id] = presPhotos[m.presentation_id] || []).push({ id: m.id, url: m.url, orden: m.sort_order });
    }
    if (m.presentation_id && !presImageMap[m.presentation_id]) {
      presImageMap[m.presentation_id] = m.url;
    } else if (!m.presentation_id && (m.role === 'cover' || m.role === 'profile') && !productCoverMap[m.owner_id]) {
      productCoverMap[m.owner_id] = m.url;
    }
  }

  // Derive available kg from product_lot_assignments (for coffee products managed via FIFO pool).
  // Only count assignments whose output_lot belongs to a 'completed' roast event.
  const lotSelect = 'product_id,kg_assigned,kg_sold,output_lot:roast_output_lots(event:roast_events(status))';
  const lotUrl = `${base()}/rest/v1/product_lot_assignments?product_id=in.(${ids.join(',')})&select=${encodeURIComponent(lotSelect)}`;
  let lotRows = [];
  try {
    const { data } = await axios.get(lotUrl, { headers: headers() });
    lotRows = data || [];
  } catch (_) { /* non-fatal — fall back to raw stock */ }

  // availableKgByProduct[id] = kg available in the FIFO pool (only set if product has assignments)
  const availableKgByProduct = {};
  for (const a of lotRows) {
    const ev = Array.isArray(a.output_lot?.event) ? a.output_lot?.event[0] : a.output_lot?.event;
    if (ev?.status !== 'completed') continue;
    const avail = Math.max(0, Number(a.kg_assigned) - Number(a.kg_sold));
    availableKgByProduct[a.product_id] = (availableKgByProduct[a.product_id] || 0) + avail;
  }

  // Green coffee: stock comes from green_lots.current_kg (separate map, only for 'verde' grind)
  const greenKgByProduct = {};
  try {
    const current = await currentGreenLots(products.filter(p => p.green_lot_id));
    for (const [pid, lot] of Object.entries(current)) greenKgByProduct[pid] = Math.max(0, lot.current_kg);
  } catch (_) { /* non-fatal */ }

  const presMap = {};
  for (const pp of presentations) {
    if (!presMap[pp.product_id]) presMap[pp.product_id] = [];
    let derivedStock = pp.stock || 0;

    const grindArr = Array.isArray(pp.grind) ? pp.grind : (pp.grind ? [pp.grind] : []);
    const isGreenPresentation = grindArr.some(g => g === 'green' || g === 'verde');

    if (isGreenPresentation && greenKgByProduct[pp.product_id] !== undefined) {
      // Verde presentation linked to a green lot → derive from green_lots.current_kg
      const availKg = greenKgByProduct[pp.product_id];
      const kgPerUnit = pp.unit === 'kg' ? Number(pp.pack_size) :
                        pp.unit === 'g'  ? Number(pp.pack_size) / 1000 : 0;
      derivedStock = kgPerUnit > 0 ? Math.max(0, Math.floor(availKg / kgPerUnit)) : 0;
    } else if (!isGreenPresentation && availableKgByProduct[pp.product_id] !== undefined) {
      // Tostado presentation → derive from roasted FIFO lot kg
      const availKg = availableKgByProduct[pp.product_id];
      const kgPerUnit = pp.unit === 'kg' ? Number(pp.pack_size) :
                        pp.unit === 'g'  ? Number(pp.pack_size) / 1000 : 0;
      derivedStock = kgPerUnit > 0 ? Math.max(0, Math.floor(availKg / kgPerUnit)) : 0;
    }
    // Verde without green_lot_id → pp.stock from DB (exact value, no derivation)

    presMap[pp.product_id].push({
      ...pp,
      stock: derivedStock,
      image_url: presImageMap[pp.id] || null,
      fotos: presPhotos[pp.id] || []
    });
  }

  // Pending roast events (planned/in_progress) → flag products that need attention
  const pendingProductIds = new Set();
  try {
    const evOfferSelect = 'event_offers(product_id)';
    const evUrl = `${base()}/rest/v1/roast_events?farm_id=eq.${farmId}&status=in.(planned,in_progress)&select=${encodeURIComponent(evOfferSelect)}`;
    const { data: pendingEvents } = await axios.get(evUrl, { headers: headers() });
    for (const ev of (pendingEvents || [])) {
      for (const offer of (ev.event_offers || [])) {
        if (offer.product_id) pendingProductIds.add(offer.product_id);
      }
    }
  } catch (_) { /* non-fatal */ }

  return products
    .map(p => ({
      ...p,
      presentations: presMap[p.id] || [],
      image_url: productCoverMap[p.id] || null,
      totalSold: salesMap[p.id] || 0,
      pendingTueste: pendingProductIds.has(p.id),
    }))
    .sort((a, b) => b.totalSold - a.totalSold || a.name.localeCompare(b.name));
}

async function createPresentation(productId, { packSize, unit, priceCents, b2bPriceCents, minQtyForB2b, stock, minOrderQty, sortOrder, isDefault, isVisible, grind, paquete }) {
  const body = {
    product_id:    productId,
    pack_size:     packSize || 1,
    unit:          unit || 'kg',
    price_cents:   priceCents || 0,
    stock:         stock || 0,
    min_order_qty: minOrderQty || 1,
    sort_order:    sortOrder || 0,
    is_default:    isDefault || false,
    is_visible:    isVisible !== false, // visible en tienda por defecto
    grind:         grind || []
  };
  if (b2bPriceCents != null) body.b2b_price_cents = b2bPriceCents;
  if (minQtyForB2b != null) body.min_qty_for_b2b = minQtyForB2b;
  // Optional weight and box (fincas 0119): only the ones with a value.
  for (const [k, v] of Object.entries(paquete || {})) if (v != null) body[k] = v;
  const rows = await post('product_presentations', body);
  return rows[0] || null;
}

async function updatePresentation(presentationId, fields) {
  const rows = await patch('product_presentations', { id: `eq.${presentationId}` }, fields);
  return rows[0] || null;
}

async function deletePresentation(presentationId) {
  await deleteRow('product_presentations', { id: `eq.${presentationId}` });
}

async function getRawSalesCounts(farmId) {
  return get('order_items', { farm_id: `eq.${farmId}`, select: 'product_id,quantity' });
}

// ─── AUTH / ADMIN LOGIN ───────────────────────────────────────────────────────

async function getAdminFarmsByPhone(phone) {
  const cleaned = phone.replace(/\D/g, '');
  const attempts = [cleaned];
  if (cleaned.length === 9) attempts.push('51' + cleaned);
  if (cleaned.startsWith('51') && cleaned.length > 9) attempts.push(cleaned.slice(2));

  for (const num of attempts) {
    const profiles = await get('profiles', { phone: `eq.${num}`, select: 'id,full_name,phone,email,role' });
    if (!profiles[0]) continue;

    const profile = profiles[0];
    // Allowed roles in farm_members
    const members = await get('farm_members', {
      user_id: `eq.${profile.id}`,
      role:    `in.(owner,staff)`,
      select:  'farm_id,role'
    });

    if (members.length === 0) return { profile, farms: [], authorized: false };

    const farmIds = members.map(m => m.farm_id);
    const farms = await get('farms', {
      id:     `in.(${farmIds.join(',')})`,
      select: 'id,name,slug,city,location,status'
    });

    return { profile, farms, authorized: true };
  }

  return null;
}

// ─── CUSTOMERS ────────────────────────────────────────────────────────────────

async function getCustomerByPhone(phone) {
  const cleaned = phone.replace(/\D/g, '');
  // Try exact match first, then with country prefix stripped
  const attempts = [cleaned];
  if (cleaned.startsWith('51') && cleaned.length > 9) attempts.push(cleaned.slice(2)); // Peru prefix
  if (cleaned.startsWith('57') && cleaned.length > 9) attempts.push(cleaned.slice(2)); // Colombia prefix

  for (const num of attempts) {
    const rows = await get('profiles', {
      phone: `eq.${num}`,
      select: 'id,email,full_name,business_name,phone,role'
    });
    if (rows[0]) return rows[0];
  }
  return null;
}

async function createCustomer({ fullName, businessName, phone, email }) {
  const cleaned = phone.replace(/\D/g, '');
  const customerEmail = email || `${cleaned}@whatsapp.apartalo.co`;

  try {
    // profiles.id is FK to auth.users.id — must create via Admin Auth API
    const authUrl = `${base()}/auth/v1/admin/users`;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { data: authUser } = await axios.post(authUrl, {
      email: customerEmail,
      email_confirm: true,
      phone: cleaned,
      user_metadata: { full_name: fullName || '' },
      email_change: ''
    }, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
    });

    // Trigger handle_new_user() auto-creates the profile — update fields explicitly
    if (authUser?.id) {
      const profilePatch = { phone: cleaned, full_name: fullName || '' };
      if (businessName) profilePatch.business_name = businessName;
      await patch('profiles', { id: `eq.${authUser.id}` }, profilePatch);
      return { id: authUser.id, email: customerEmail, full_name: fullName || '', business_name: businessName || '', phone: cleaned, role: 'customer' };
    }
    return null;
  } catch (error) {
    const errData = error.response?.data;
    if (errData?.error_code === 'email_exists') {
      const err = new Error('Ya existe un cliente registrado con ese número de WhatsApp');
      err.code = 'duplicate_phone';
      throw err;
    }
    console.error('[Supabase] createCustomer error:', errData || error.message);
    return null;
  }
}

async function updateCustomer(profileId, fields) {
  if (fields.phone) fields.phone = fields.phone.replace(/\D/g, '');
  const rows = await patch('profiles', { id: `eq.${profileId}` }, fields);
  return rows[0] || null;
}

// ─── ORDERS ───────────────────────────────────────────────────────────────────

async function createOrder({ customer, farmId, items, shippingAddress, notes, paymentMethod, currency = 'USD', shippingCents = 0, esPreventa = false, sourceEventId = null }) {
  // Batch-fetch pack_size + unit from product_presentations so deductStockOnConfirm
  // can calculate kgNeeded correctly for coffee FIFO deduction.
  const presIds = [...new Set(items.map(i => i.presentacionId).filter(Boolean))];
  const presPackMap = {}; // presentationId → { pack_size, unit }
  if (presIds.length) {
    try {
      const presRows = await get('product_presentations', {
        id: `in.(${presIds.join(',')})`,
        select: 'id,pack_size,unit'
      });
      for (const r of presRows) presPackMap[r.id] = { pack_size: r.pack_size, unit: r.unit };
    } catch (_) { /* non-fatal — pack_size stays null */ }
  }

  // Kilos can have decimals, bags and units cannot (17 Dec 2026). Checked before anything is saved.
  for (const i of items) {
    const pres = i.presentacionId ? presPackMap[i.presentacionId] : null;
    i.quantity = cantidadValida(i.quantity, { unit: pres?.unit || i.unit, packSize: pres?.pack_size ?? i.packSize, nombre: i.productName });
  }

  // ── Stock validation — skipped for pre-ventas (product not yet roasted) ──
  if (!esPreventa) for (const item of items) {
    // pack_size may not be sent by the client; fetch from DB when missing
    let packSize = item.pack_size;
    let unit     = item.unit;
    if ((!packSize || packSize === 0) && item.presentacionId) {
      try {
        const rows = await get('product_presentations', { id: `eq.${item.presentacionId}`, select: 'pack_size,unit' });
        if (rows[0]) { packSize = rows[0].pack_size; unit = rows[0].unit; }
      } catch (_) {}
    }

    const kgPerUnit = unit === 'kg' ? Number(packSize || 0) :
                      unit === 'g'  ? Number(packSize || 0) / 1000 : 0;
    const kgNeeded  = kgPerUnit * Number(item.quantity);

    // 1a. Coffee (green): check green_lots.current_kg
    if (kgNeeded > 0 && item.grind === 'green' && item.productId) {
      const prodRows = await get('products', { id: `eq.${item.productId}`, select: 'id,green_lot_id' });
      const greenLot = prodRows[0]?.green_lot_id ? (await currentGreenLots(prodRows))[item.productId] : null;
      if (greenLot) {
        const currentGreenKg = Number(greenLot.current_kg || 0);
        if (kgNeeded > currentGreenKg + 0.001) {
          throw new Error(`Stock insuficiente para "${item.productName}" (disponible: ${currentGreenKg.toFixed(2)} kg, pedido: ${kgNeeded.toFixed(2)} kg)`);
        }
        continue; // green coffee — no further stock check needed
      }
    }

    // 1b. Coffee (roasted): check FIFO lot pool — skip for green grind
    if (kgNeeded > 0 && item.productId && item.grind !== 'green') {
      const assignUrl = `${base()}/rest/v1/product_lot_assignments?product_id=eq.${item.productId}&select=kg_assigned,kg_sold,output_lot:roast_output_lots(event:roast_events(status))`;
      const { data: assignments } = await axios.get(assignUrl, { headers: headers() });
      if (assignments?.length) {
        const availableKg = assignments.reduce((sum, a) => {
          const ev = Array.isArray(a.output_lot?.event) ? a.output_lot?.event[0] : a.output_lot?.event;
          if (ev?.status !== 'completed') return sum;
          return sum + Math.max(0, Number(a.kg_assigned) - Number(a.kg_sold));
        }, 0);
        if (kgNeeded > availableKg + 0.001) {
          if (!item.sourceEventId) {
            throw new Error(`Stock insuficiente para "${item.productName}" (disponible: ${availableKg.toFixed(2)} kg, pedido: ${kgNeeded.toFixed(2)} kg)`);
          }
          // Per-item pre-venta: overage is covered by the next roast event
        }
        continue; // coffee — no further stock check needed
      }
    }

    // 2. Regular stock: check presentation or product stock
    if (item.presentacionId) {
      const presRows = await get('product_presentations', { id: `eq.${item.presentacionId}`, select: 'stock,pack_size,unit' });
      const pres = presRows[0];
      if (pres && Number(pres.stock) < Number(item.quantity)) {
        throw new Error(`Stock insuficiente para "${item.productName}" (disponible: ${pres.stock} uds)`);
      }
    } else if (item.productId) {
      const prodRows = await get('products', { id: `eq.${item.productId}`, select: 'stock,name' });
      const prod = prodRows[0];
      if (prod && Number(prod.stock) < Number(item.quantity)) {
        throw new Error(`Stock insuficiente para "${item.productName}" (disponible: ${prod.stock} uds)`);
      }
    }
  }

  const subtotalCents = items.reduce((sum, i) => sum + i.lineTotalCents, 0);
  const shipping = Math.round(shippingCents || 0);

  const orders = await post('orders', {
    customer_id:      customer.id || null,
    customer_email:   customer.email,
    customer_name:    customer.fullName || customer.full_name,
    customer_phone:   customer.phone,
    shipping_address: shippingAddress,
    notes,
    subtotal_cents:   subtotalCents,
    shipping_cents:   shipping,
    total_cents:      subtotalCents + shipping,
    currency,
    status:           'pending',
    payment_method:   paymentMethod || null
  });

  const order = orders[0];
  if (!order) throw new Error('Order creation failed');

  const orderItems = items.map(i => {
    const pres = i.presentacionId ? presPackMap[i.presentacionId] : null;
    return {
      order_id:         order.id,
      farm_id:          farmId,
      product_id:       i.productId,
      product_name:     i.productName,
      unit:             pres?.unit || i.unit,
      pack_size:        pres?.pack_size ?? i.packSize ?? null,
      presentation_id:  i.presentacionId || null,
      grind:            i.grind || null,
      quantity:         i.quantity,
      unit_price_cents: i.unitPriceCents,
      line_total_cents: i.lineTotalCents,
      commission_rate:  i.commissionRate || 0.10,
      commission_cents: Math.round(i.lineTotalCents * (i.commissionRate || 0.10)),
      payout_cents:     Math.round(i.lineTotalCents * (1 - (i.commissionRate || 0.10))),
      // Mark pre-venta items so deductStockOnConfirm skips them (kg already reserved)
      source_event_id:  i.sourceEventId || (esPreventa && sourceEventId ? sourceEventId : null),
    };
  });

  await post('order_items', orderItems);

  // kg_reserved se reserva al CONFIRMAR, no al crear — ver deductStockOnConfirm

  return order;
}

async function getOrdersByCustomer(customerId) {
  return get('orders', {
    customer_id: `eq.${customerId}`,
    select: 'id,order_number,status,subtotal_cents,shipping_cents,total_cents,currency,created_at,order_items(product_name,quantity,unit)',
    order: 'created_at.desc'
  });
}

async function getAllCustomers({ search, limit = 50 } = {}) {
  const select = 'id,email,full_name,business_name,phone,role,created_at';
  let url = `${base()}/rest/v1/profiles?select=${select}&phone=not.is.null&order=created_at.desc&limit=${limit}`;
  if (search && search.trim().length >= 2) {
    const s = encodeURIComponent(`*${search.trim()}*`);
    url += `&or=(full_name.ilike.${s},phone.ilike.${s},email.ilike.${s},business_name.ilike.${s})`;
  }
  const { data } = await axios.get(url, { headers: headers() });
  return data;
}

async function getGuestCustomers(farmId, { search, limit = 200 } = {}) {
  // Orders don't have farm_id directly — find order IDs via order_items
  const itemRows = await get('order_items', { farm_id: `eq.${farmId}`, select: 'order_id' });
  if (!itemRows.length) return [];
  const orderIds = [...new Set(itemRows.map(i => i.order_id))];
  const idList = orderIds.join(',');

  let url = `${base()}/rest/v1/orders?select=customer_name,customer_phone,customer_email,shipping_address,created_at&id=in.(${idList})&customer_id=is.null&order=created_at.desc&limit=${limit}`;
  if (search && search.trim().length >= 2) {
    const s = encodeURIComponent(`*${search.trim()}*`);
    url += `&or=(customer_name.ilike.${s},customer_phone.ilike.${s},customer_email.ilike.${s})`;
  }
  const { data } = await axios.get(url, { headers: headers() });
  return data || [];
}

async function getCustomerById(profileId) {
  const rows = await get('profiles', {
    id: `eq.${profileId}`,
    select: 'id,email,full_name,business_name,phone,role'
  });
  return rows[0] || null;
}

async function getCustomersByIds(ids) {
  if (!ids || ids.length === 0) return [];
  const rows = await get('profiles', {
    id: `in.(${ids.join(',')})`,
    select: 'id,email,full_name,business_name,phone,role'
  });
  return rows;
}

// ─── CUSTOMER PRODUCT PRICES ─────────────────────────────────────────────────

async function getCustomerPrices(customerId) {
  return get('customer_product_prices', {
    customer_id: `eq.${customerId}`,
    select: 'id,product_id,presentation_id,price_cents,updated_by,updated_at'
  });
}

async function upsertCustomerPrices(customerId, prices, updatedBy = 'APP') {
  // prices = { [presentationId]: priceValue (in currency units, not cents) }
  const presentationIds = Object.keys(prices);
  if (!presentationIds.length) return [];

  console.log(`[upsertCustomerPrices] customerId=${customerId} presentations=${presentationIds.join(',')} updatedBy=${updatedBy}`);

  // Fetch product_id for each presentation (required NOT NULL column)
  const presentations = await get('product_presentations', {
    id: `in.(${presentationIds.join(',')})`,
    select: 'id,product_id'
  });
  const productIdMap = {};
  for (const pp of presentations) productIdMap[pp.id] = pp.product_id;

  const records = presentationIds.map(presentationId => {
    const product_id = productIdMap[presentationId];
    if (!product_id) console.warn(`[upsertCustomerPrices] no product_id found for presentation ${presentationId}`);
    return {
      customer_id:     customerId,
      product_id:      product_id,
      presentation_id: presentationId,
      price_cents:     Math.round((parseFloat(prices[presentationId]) || 0) * 100),
      updated_by:      updatedBy,
      updated_at:      new Date().toISOString()
    };
  }).filter(r => r.product_id); // skip any with missing product_id

  if (!records.length) throw new Error('No se pudo resolver product_id para ninguna presentación');

  console.log(`[upsertCustomerPrices] upserting ${records.length} records`);

  const url = `${base()}/rest/v1/customer_product_prices`;
  const axios = require('axios');
  try {
    const { data } = await axios.post(url, records, {
      headers: {
        ...headers(),
        Prefer: 'resolution=merge-duplicates,return=representation'
      }
    });
    console.log(`[upsertCustomerPrices] OK saved ${data.length} records`);
    return data;
  } catch (err) {
    const detail = err.response?.data ?? err.message;
    console.error('[upsertCustomerPrices] Supabase error:', JSON.stringify(detail));
    throw new Error(typeof detail === 'object' ? (detail.message || detail.hint || JSON.stringify(detail)) : detail);
  }
}

async function deleteCustomerPrice(customerId, presentationId) {
  await deleteRow('customer_product_prices', {
    customer_id:     `eq.${customerId}`,
    presentation_id: `eq.${presentationId}`
  });
  return true;
}

// ─── ORDERS (extended) ────────────────────────────────────────────────────────

const ESTADO_TO_STATUS = {
  PENDIENTE: 'pending', CONFIRMADO: 'confirmed',
  EN_PREPARACION: 'preparing',
  ENVIADO: 'shipped', ENTREGADO: 'delivered',
  COMPLETADO: 'delivered', CANCELADO: 'cancelled'
};
const STATUS_TO_ESTADO = {
  pending: 'PENDIENTE', confirmed: 'CONFIRMADO', preparing: 'EN_PREPARACION',
  shipped: 'ENVIADO', delivered: 'COMPLETADO',
  cancelled: 'CANCELADO', refunded: 'CANCELADO'
};
const ESTADOPAGO_TO_PS = { PENDIENTE_PAGO: 'pending', PARCIAL: 'partial', PAGADO: 'paid' };
const PS_TO_ESTADOPAGO = { pending: 'PENDIENTE_PAGO', partial: 'PARCIAL', paid: 'PAGADO', succeeded: 'PAGADO' };

function toStatus(estado)     { return ESTADO_TO_STATUS[(estado||'').toUpperCase()]  || 'pending'; }
function fromStatus(s)        { return STATUS_TO_ESTADO[s]   || 'PENDIENTE'; }
function toPayStatus(ep)      { return ESTADOPAGO_TO_PS[(ep||'').toUpperCase()] || 'pending'; }
function fromPayStatus(ps)    { return PS_TO_ESTADOPAGO[ps]  || 'PENDIENTE_PAGO'; }

function mapOrder(o, items = [], payments = []) {
  const montoCents = payments.reduce((s, p) => s + (p.amount_cents || 0), 0);
  const addr = o.shipping_address || {};
  const evidencias = payments.flatMap(p =>
    (p.order_payment_proofs || []).map(pr => ({
      id: pr.id, paymentId: p.id, url: pr.url,
      tipo: pr.source || 'APP', fecha: pr.created_at, descripcion: pr.notes || '',
      verificacion: pr.verified ? {
        estado: 'VERIFICADO', operacionBCP: pr.bcp_op_code,
        montoVerificado: pr.amount_verified_cents ? pr.amount_verified_cents / 100 : 0,
        fechaVerificado: pr.verified_at, verificadoPor: pr.verified_by
      } : null
    }))
  );
  return {
    id: o.order_number, supabaseId: o.id,
    fecha: o.created_at ? fechaLima(o.created_at) : '',
    hora:  o.created_at ? horaLima(o.created_at) : '',
    whatsapp: o.customer_phone || '', cliente: o.customer_name || '', telefono: o.customer_phone || '',
    clienteId: o.customer_id || null,
    // Soporte para delivery_method: 'pickup' (recojo en tienda)
    ...(() => {
      const isPickup = addr.delivery_method === 'pickup';
      return {
        direccion:    addr.line1 || addr.address || (isPickup ? (addr.pickup_address || '') : ''),
        referencia:   addr.reference || addr.notes || '',
        ciudad:       addr.city  || (isPickup ? (addr.pickup_city || '') : ''),
        departamento: addr.department || (isPickup ? (addr.pickup_department || '') : ''),
        tipoEnvio:    addr.tipo  || (isPickup ? 'SEDE' : ''),
        empresaEnvio: addr.courier || '',
        // Agencia elegida en Editar entrega (24 Dec 2026)
        agenciaEnvio:     addr.agency || '',
        agenciaDireccion: addr.agency_address || '',
        agenciaCiudad:    [addr.agency_district, addr.agency_department].filter(Boolean).join(', '),
        // Campos extra para el widget de entrega
        pickupName:   isPickup ? (addr.pickup_name || '') : '',
        pickupAddress: isPickup ? (addr.pickup_address || '') : '',
        pickupCiudad: isPickup
          ? [addr.pickup_city, addr.pickup_department].filter(Boolean).join(', ')
          : '',
      };
    })(),
    productos: items.map(i => `${i.quantity}x ${i.product_name} - S/${(i.line_total_cents/100).toFixed(2)}`).join('\n'),
    productosDetalle: items.map(i => {
      const ev = Array.isArray(i.output_lot?.event) ? i.output_lot.event[0] : i.output_lot?.event;
      const srcEv = Array.isArray(i.source_event) ? i.source_event[0] : i.source_event;
      const roastDate = ev?.roasted_at || srcEv?.roasted_at || null;
      const roastedAt = roastDate
        ? fechaLimaDosCifras(roastDate)
        : null;
      return {
        id: i.product_id, codigo: i.product_id, nombre: i.product_name,
        cantidad: parseFloat(i.quantity), precio: i.unit_price_cents / 100,
        subtotal: i.line_total_cents / 100, unit: i.unit,
        packSize: i.pack_size != null ? Number(i.pack_size) : null,
        presentacionId: i.presentation_id || null,
        grind: i.grind || null,
        source_event_id: i.source_event_id || null,
        roastedAt,
      };
    }),
    paymentMethod: o.payment_method || null,
    subtotal: (o.subtotal_cents || 0) / 100,
    costoEnvio: (o.shipping_cents || 0) / 100,
    // The discount the web store applied (General Manager, 7 Dec 2026: "in el detalle del pedido add the info about the
    // discount"); total = subtotal + envío - descuento.
    descuento: (o.discount_cents || 0) / 100,
    cupon: o.coupon_code || null,
    total: o.total_cents / 100,
    estado: fromStatus(o.status), _status: o.status,
    observaciones: (o.notes || '').replace(/^\[PRE-VENTA:[^\]]*\]\s*/, ''),
    // Es preventa si tiene el prefijo en notes O si algún item tiene source_event_id
    tipo: /^\[PRE-VENTA:/.test(o.notes || '') || items.some(i => i.source_event_id)
        ? 'PREVENTA' : 'PEDIDO',
    sourceEventId: (o.notes || '').match(/^\[PRE-VENTA:([^\]]*)\]/)?.[1]
        || items.find(i => i.source_event_id)?.source_event_id
        || null,
    origen: 'APP',
    // Inferir PAGADO desde paid_at (seteo explícito de pago) no desde el status
    // — confirmar un pedido ≠ haberlo cobrado.
    estadoPago: (() => {
      const ps = o.payment_status;
      if (ps && ps !== 'pending') return fromPayStatus(ps);
      // paid_at indica que hubo un cobro real (checkout, evidencia verificada, etc.)
      if (o.paid_at) return 'PAGADO';
      return fromPayStatus(ps);
    })(),
    montoPagado: montoCents > 0 ? montoCents / 100 : (o.paid_at ? (o.total_cents || 0) / 100 : 0),
    fechaPago: o.paid_at ? fechaLima(o.paid_at) : '',
    pagos: payments.map(p => ({
      id: p.id, monto: p.amount_cents / 100,
      fecha: p.created_at, // UTC ISO — el cliente convierte a zona horaria local
      nota: p.notes || ''
    })),
    evidencias,
    fechaActualizacion: o.updated_at ? fechaHoraLima(o.updated_at) : '',
    fechaCompletado: o.delivered_at || null,
    tracking: {
      creadoEn: o.created_at, confirmedAt: o.confirmed_at,
      preparingAt: o.preparing_at, readyAt: o.ready_at,
      shippedAt: o.shipped_at, deliveredAt: o.delivered_at
    }
  };
}

// The orders of a business with their items and payments, as the database sends them. ids: only these orders.
async function leerPedidos(farmId, ids) {
  const nada = { orders: [], allPayments: [], allItems: [] };
  const itemRows = await get('order_items', { farm_id: `eq.${farmId}`, select: 'order_id' });
  const pedidas = Array.isArray(ids) ? new Set(ids) : null;
  const orderIds = [...new Set(itemRows.map(i => i.order_id))].filter(id => !pedidas || pedidas.has(id));
  if (!orderIds.length) return nada;
  const idList = orderIds.join(',');

  const [orders, allPayments, allItems] = await Promise.all([
    get('orders',       { id: `in.(${idList})`, select: '*', order: 'created_at.desc' }),
    get('order_payments', { order_id: `in.(${idList})`, select: `*,order_payment_proofs(*)`, order: 'created_at.asc' }),
    get('order_items',  { order_id: `in.(${idList})`, select: `*,output_lot:roast_output_lots(event:roast_events(roasted_at)),source_event:roast_events!source_event_id(roasted_at,status)` })
  ]);
  return { orders, allPayments, allItems };
}

async function getOrdersByFarm(farmId, filters = {}) {
  const { vista, estado, estadoPago, cliente, fecha, pagina = 1, limite = 50, orden, ids, comprador } = filters;

  // ids: only these orders, if they are of this farm (Comercialización, Últimos pagos; 4 Nov 2026). It is never shared:
  // a seller's list must not mix with the whole business's.
  const { orders, allPayments, allItems } = Array.isArray(ids)
    ? await leerPedidos(farmId, ids)
    : await lecturaPedidos.leer(farmId, () => leerPedidos(farmId));
  if (!orders.length) return { total: 0, pedidos: [], pagina: 1, totalPaginas: 0, hayMas: false };

  const payByOrder = {}, itemsByOrder = {};
  for (const p of allPayments) { if (!payByOrder[p.order_id]) payByOrder[p.order_id] = []; payByOrder[p.order_id].push(p); }
  for (const i of allItems)    { if (!itemsByOrder[i.order_id]) itemsByOrder[i.order_id] = []; itemsByOrder[i.order_id].push(i); }

  let pedidos = orders.map(o => mapOrder(o, itemsByOrder[o.id] || [], payByOrder[o.id] || []));

  if (vista) {
    const v = vista.toUpperCase();
    pedidos = pedidos.filter(p => {
      const s = p._status;
      const esMuestra = p.observaciones.toUpperCase().includes('MUESTRA');
      if (v === 'PENDIENTES') return !['delivered','cancelled','refunded'].includes(s) && !esMuestra;
      if (v === 'HISTORIAL')  return ['delivered','cancelled','refunded'].includes(s);
      if (v === 'POR_COBRAR') return s === 'delivered' && p.estadoPago !== 'PAGADO';
      if (v === 'PAGADOS')    return ['delivered','cancelled','refunded'].includes(s) && p.estadoPago === 'PAGADO';
      if (v === 'MUESTRAS')   return esMuestra;
      return true;
    });
  }
  if (estado)     pedidos = pedidos.filter(p => p.estado === estado.toUpperCase());
  if (estadoPago) pedidos = pedidos.filter(p => p.estadoPago === estadoPago.toUpperCase());
  if (cliente)    pedidos = pedidos.filter(p => p.cliente.toLowerCase().includes(cliente.toLowerCase()));
  if (fecha)      pedidos = pedidos.filter(p => p.fecha === fecha);
  // comprador: one customer's orders (client detail, General Manager 5 Nov 2026): the orders saved with their id, or,
  // for older orders without it, with the same phone digits.
  if (comprador) {
    const digitos = v => String(v || '').replace(/\D/g, '');
    const tel = digitos(comprador.telefono);
    pedidos = pedidos.filter(p => (comprador.id && p.clienteId === comprador.id) || (tel && digitos(p.telefono) === tel));
  }

  if (orden === 'antiguos') pedidos.reverse(); // the oldest first (orders come newest first)
  const total = pedidos.length;
  const paginaNum = parseInt(pagina) || 1;
  const limiteNum = parseInt(limite) || 50;
  const totalPaginas = Math.ceil(total / limiteNum);
  return { total, pagina: paginaNum, totalPaginas, hayMas: paginaNum < totalPaginas, pedidos: pedidos.slice((paginaNum-1)*limiteNum, paginaNum*limiteNum) };
}

async function getOrderByIdOrNumber(idOrNumber) {
  const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(idOrNumber);
  const param = isUUID ? { id: `eq.${idOrNumber}` } : { order_number: `eq.${idOrNumber}` };
  const orders = await get('orders', { ...param, select: '*' });
  if (!orders[0]) return null;
  const o = orders[0];
  const [items, payments] = await Promise.all([
    get('order_items', { order_id: `eq.${o.id}`, select: `*,output_lot:roast_output_lots(event:roast_events(roasted_at)),source_event:roast_events!source_event_id(roasted_at,status)` }),
    get('order_payments', { order_id: `eq.${o.id}`, select: `*,order_payment_proofs(*)`, order: 'created_at.asc' })
  ]);
  return mapOrder(o, items, payments);
}

/**
 * Increment (delta=+1) or decrement (delta=-1) kg_reserved in event_offers
 * for all items belonging to a pre-venta order.
 */
/**
 * Increment or decrement kg_reserved on a single event_offer row for a given product.
 * Used for per-item pre-venta reservations in mixed orders.
 */
async function adjustEventOfferKgReserved(eventId, productId, kgDelta) {
  try {
    const url = `${base()}/rest/v1/event_offers?event_id=eq.${eventId}&product_id=eq.${productId}&select=id,kg_reserved`;
    const { data: offers } = await axios.get(url, { headers: headers() });
    const offer = offers?.[0];
    if (!offer) return;
    const current = Number(offer.kg_reserved || 0);
    const updated = Math.max(0, Math.round((current + kgDelta) * 1000) / 1000);
    await patch('event_offers', { id: `eq.${offer.id}` }, { kg_reserved: updated });
  } catch (err) {
    console.error('[stock] adjustEventOfferKgReserved error:', err.message);
  }
}

async function adjustKgReservedForOrder(supabaseOrderId, sourceEventId, delta) {
  try {
    const itemsUrl = `${base()}/rest/v1/order_items?order_id=eq.${supabaseOrderId}&select=product_id,quantity,pack_size,unit`;
    const { data: items } = await axios.get(itemsUrl, { headers: headers() });
    if (!items?.length) return;

    // Get event offers via the roast_event (avoids needing to know FK column name)
    const evUrl = `${base()}/rest/v1/roast_events?id=eq.${sourceEventId}&select=event_offers(id,product_id,kg_reserved)`;
    const { data: evRows } = await axios.get(evUrl, { headers: headers() });
    const offers = evRows?.[0]?.event_offers || [];
    if (!offers.length) return;

    const offerByProduct = {};
    for (const o of offers) offerByProduct[o.product_id] = o;

    for (const item of items) {
      const offer = offerByProduct[item.product_id];
      if (!offer) continue;

      const ps = Number(item.pack_size || 0);
      const unit = (item.unit || '').toLowerCase();
      const kgPerUnit = unit === 'kg' ? ps
                      : unit === 'g'  ? ps / 1000
                      : unit === 'lb' ? ps * 0.453592 : 0;
      const kg = kgPerUnit * Number(item.quantity);
      if (kg <= 0) continue;

      const current = Number(offer.kg_reserved || 0);
      const updated = Math.max(0, Math.round((current + delta * kg) * 1000) / 1000);
      await patch('event_offers', { id: `eq.${offer.id}` }, { kg_reserved: updated });
      offer.kg_reserved = updated; // update local cache for subsequent items on same offer
    }
  } catch (err) {
    console.error('[stock] adjustKgReservedForOrder error:', err.message);
  }
}

/**
 * Reverse deductStockOnConfirm: restore stock for fulfilled order_items.
 * Called when a previously confirmed order is cancelled.
 */
async function restoreStockItems(supabaseOrderId) {
  const itemsUrl = `${base()}/rest/v1/order_items?order_id=eq.${supabaseOrderId}&fulfillment_status=eq.confirmed&select=id,product_id,presentation_id,quantity,unit,pack_size,output_lot_id`;
  const { data: items } = await axios.get(itemsUrl, { headers: headers() });
  if (!items?.length) return;

  for (const item of items) {
    try {
      const ps = Number(item.pack_size || 0);
      const unit = (item.unit || '').toLowerCase();
      const kgAmount = (unit === 'kg' ? ps : unit === 'g' ? ps / 1000 : 0) * Number(item.quantity);

      if (item.output_lot_id && kgAmount > 0) {
        // Roasted coffee — reverse FIFO lot deduction
        const lotRows = await get('product_lot_assignments', {
          output_lot_id: `eq.${item.output_lot_id}`,
          product_id:    `eq.${item.product_id}`,
          select:        'id,kg_sold'
        });
        if (lotRows[0]) {
          await patch('product_lot_assignments', { id: `eq.${lotRows[0].id}` }, {
            kg_sold: Math.max(0, Number(lotRows[0].kg_sold) - kgAmount)
          });
        }
      } else if (item.presentation_id) {
        const presRows = await get('product_presentations', { id: `eq.${item.presentation_id}`, select: 'stock' });
        if (presRows[0]) {
          await patch('product_presentations', { id: `eq.${item.presentation_id}` }, {
            stock: Number(presRows[0].stock) + Number(item.quantity)
          });
        }
      } else if (item.product_id) {
        const prodRows = await get('products', { id: `eq.${item.product_id}`, select: 'stock' });
        if (prodRows[0]) {
          await patch('products', { id: `eq.${item.product_id}` }, {
            stock: Number(prodRows[0].stock) + Number(item.quantity)
          });
        }
      }
      // Reset fulfillment flag
      await patch('order_items', { id: `eq.${item.id}` }, { fulfillment_status: null, output_lot_id: null });
    } catch (itemErr) {
      console.error('[stock] Error restoring item', item.id, itemErr.message);
    }
  }
}

/**
 * Called when any order is cancelled.
 * – Pre-venta orders: decrements kg_reserved in event_offers
 * – Regular confirmed orders: restores presentation / lot stock
 */
async function restoreStockOnCancel(supabaseOrderId) {
  try {
    const orderRows = await get('orders', { id: `eq.${supabaseOrderId}`, select: 'id,notes,status' });
    const order = orderRows[0];
    if (!order) return;

    // Detect pre-venta from notes prefix
    const preVentaMatch = (order.notes || '').match(/^\[PRE-VENTA:([^\]]*)\]/);
    const sourceEventId  = preVentaMatch?.[1] || null;

    if (sourceEventId) {
      // Full pre-venta order: release all reserved kg
      await adjustKgReservedForOrder(supabaseOrderId, sourceEventId, -1);
    } else {
      if (['confirmed', 'preparing', 'shipped', 'delivered'].includes(order.status)) {
        // Regular order already confirmed → restore stock
        await restoreStockItems(supabaseOrderId);
      }
      // Mixed order: release per-item pre-venta reservations (solo si fueron confirmados)
      const preVentaItemRows = await get('order_items', {
        order_id: `eq.${supabaseOrderId}`,
        fulfillment_status: 'eq.confirmed',
        select: 'product_id,quantity,pack_size,source_event_id'
      });
      for (const item of (preVentaItemRows || [])) {
        if (!item.source_event_id) continue;
        // pack_size is stored in kg (same convention as confirmation path)
        const kgToRelease = Number(item.pack_size || 0) * Number(item.quantity);
        if (kgToRelease > 0) {
          await adjustEventOfferKgReserved(item.source_event_id, item.product_id, -kgToRelease);
        }
      }
    }
  } catch (err) {
    console.error('[stock] restoreStockOnCancel error:', err.message);
  }
}

async function updateOrderStatus(supabaseId, estado) {
  const up = estado.toUpperCase();

  // ── Restricciones para pre-ventas ────────────────────────────────────────────
  // Permitido siempre:   CANCELADO, CONFIRMADO
  // Bloqueado hasta que el evento culmine: EN_PREPARACION, ENVIADO, ENTREGADO, etc.
  const ESTADOS_LIBRES_PREVENTA = new Set(['CANCELADO', 'CONFIRMADO']);
  if (!ESTADOS_LIBRES_PREVENTA.has(up)) {
    const orderRows = await get('orders', { id: `eq.${supabaseId}`, select: 'notes' });
    const order = orderRows[0];
    if (order) {
      const eventIdFromNotes = (order.notes || '').match(/^\[PRE-VENTA:([^\]]*)\]/)?.[1] || null;
      let sourceEventId = eventIdFromNotes;

      if (!sourceEventId) {
        const itemRows = await get('order_items', { order_id: `eq.${supabaseId}`, select: 'source_event_id', limit: 1 });
        sourceEventId = itemRows.find(i => i.source_event_id)?.source_event_id || null;
      }

      if (sourceEventId) {
        const eventRows = await get('roast_events', { id: `eq.${sourceEventId}`, select: 'status' });
        const eventStatus = eventRows[0]?.status;
        if (eventStatus !== 'completed') {
          const err = new Error('Las pre-ventas no permiten cambios manuales de estado. El estado se podrá actualizar cuando el evento de tostado culmine.');
          err.code = 'PREVENTA_STATUS_LOCKED';
          throw err;
        }
      }
    }
  }

  // Deduct stock BEFORE changing status so a stock error blocks the transition
  if (up === 'CONFIRMADO') {
    await deductStockOnConfirm(supabaseId);
  }

  const status = toStatus(estado);
  const fields = { status };
  const now = new Date().toISOString();
  if (up === 'CONFIRMADO'     || status === 'confirmed') fields.confirmed_at  = now;
  if (up === 'EN_PREPARACION' || status === 'preparing') fields.preparing_at  = now;
  if (up === 'ENVIADO'        || status === 'shipped')   fields.shipped_at    = now;
  if (up === 'ENTREGADO'      || status === 'delivered') fields.delivered_at  = now;
  // NO sincronizar payment_status desde el estado del pedido —
  // el pago se gestiona por separado (updatePaymentStatus / evidencias).
  const rows = await patch('orders', { id: `eq.${supabaseId}` }, fields);

  if (up === 'CANCELADO') {
    restoreStockOnCancel(supabaseId).catch(err =>
      console.error('[stock] restoreStockOnCancel failed', supabaseId, err.message)
    );
  }

  return rows[0] || null;
}

/**
 * Mirrors fincas /api/checkout/[token]/pay stock-deduction logic.
 * Called exactly once: when an order transitions to CONFIRMADO (paid).
 * Uses fulfillment_status = 'confirmed' on order_items as idempotency guard.
 */
async function deductStockOnConfirm(supabaseOrderId) {
  // 1. Fetch only items not yet fulfilled (guard against double-call)
  const itemsUrl = `${base()}/rest/v1/order_items?order_id=eq.${supabaseOrderId}&fulfillment_status=neq.confirmed&select=id,product_id,presentation_id,quantity,unit,pack_size,source_event_id`;
  const { data: items } = await axios.get(itemsUrl, { headers: headers() });
  if (!items?.length) return;

  // 2. Batch-fetch products for green_lot_id
  const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];
  const prodUrl = `${base()}/rest/v1/products?id=in.(${productIds.join(',')})&select=id,green_lot_id`;
  const { data: productRows } = await axios.get(prodUrl, { headers: headers() });
  const greenLotByProduct = {};
  const currentLots = await currentGreenLots((productRows || []).filter(p => p.green_lot_id));
  for (const [pid, lot] of Object.entries(currentLots)) greenLotByProduct[pid] = lot.id;

  // 3. Batch-fetch presentation grind (grind was moved to product_presentations in 0031)
  const presentationIds = [...new Set(items.map(i => i.presentation_id).filter(Boolean))];
  const grindByPresentation = {};
  if (presentationIds.length) {
    const presUrl = `${base()}/rest/v1/product_presentations?id=in.(${presentationIds.join(',')})&select=id,grind`;
    const { data: presRows } = await axios.get(presUrl, { headers: headers() });
    for (const p of (presRows || [])) grindByPresentation[p.id] = p.grind || [];
  }

  for (const item of items) {
    try {
      // ── Pre-venta: reservar kg al confirmar y marcar fulfilled ──
      if (item.source_event_id) {
        const kgToReserve = Number(item.pack_size || 0) * Number(item.quantity);
        console.log('[stock] pre-venta confirm | source_event_id:', item.source_event_id, '| kgToReserve:', kgToReserve);
        if (kgToReserve > 0) {
          await adjustEventOfferKgReserved(item.source_event_id, item.product_id, kgToReserve);
        }
        await patch('order_items', { id: `eq.${item.id}` }, { fulfillment_status: 'confirmed' });
        continue;
      }

      const kgPerUnit = item.unit === 'kg' ? Number(item.pack_size || 0) :
                        item.unit === 'g'  ? Number(item.pack_size || 0) / 1000 : 0;
      const kgNeeded  = kgPerUnit * Number(item.quantity);

      // ── Green coffee: decrement green_lots.current_kg ──────────────────
      const presGrind  = item.presentation_id ? (grindByPresentation[item.presentation_id] || []) : [];
      const isGreen    = Array.isArray(presGrind) ? presGrind.includes('green') : presGrind === 'green';
      const greenLotId = greenLotByProduct[item.product_id];

      if (isGreen && greenLotId && kgNeeded > 0) {
        const glRows = await get('green_lots', { id: `eq.${greenLotId}`, select: 'current_kg' });
        const currentGreenKg = Number(glRows[0]?.current_kg ?? 0);
        if (!glRows[0] || currentGreenKg < kgNeeded) {
          const err = new Error(`Sin stock de café verde (${kgNeeded} kg requeridos, ${currentGreenKg} kg disponibles).`);
          err.code = 'STOCK_INSUFICIENTE';
          throw err;
        }
        await patch('green_lots', { id: `eq.${greenLotId}` }, {
          current_kg: currentGreenKg - kgNeeded
        });
        await patch('order_items', { id: `eq.${item.id}` }, { fulfillment_status: 'confirmed' });
        continue;
      }

      // ── Roasted coffee: FIFO on product_lot_assignments ────────────────
      if (kgNeeded > 0) {
        const assignUrl = `${base()}/rest/v1/product_lot_assignments?product_id=eq.${item.product_id}&select=id,output_lot_id,kg_assigned,kg_sold&order=created_at.asc`;
        const { data: assignments } = await axios.get(assignUrl, { headers: headers() });
        if (assignments?.length) {
          // Find the oldest lot with remaining capacity (FIFO)
          const fifo = assignments.find(a => Number(a.kg_assigned) - Number(a.kg_sold) > 0);
          if (fifo) {
            await patch('product_lot_assignments', { id: `eq.${fifo.id}` }, {
              kg_sold: Number(fifo.kg_sold) + kgNeeded
            });
            await patch('order_items', { id: `eq.${item.id}` }, {
              output_lot_id: fifo.output_lot_id,
              fulfillment_status: 'confirmed'
            });
          } else {
            const err = new Error(`Sin stock disponible para este producto (${kgNeeded} kg requeridos). Registra un lote de café tostado antes de confirmar.`);
            err.code = 'STOCK_INSUFICIENTE';
            throw err;
          }
          continue; // coffee product handled
        }
      }

      // ── Regular stock (non-coffee): unit-quantity based ────────────────
      if (item.presentation_id) {
        const presStockRows = await get('product_presentations', {
          id: `eq.${item.presentation_id}`,
          select: 'stock'
        });
        if (!presStockRows[0]) {
          const err = new Error(`Presentación no encontrada (id: ${item.presentation_id}). Verifica que el producto siga activo.`);
          err.code = 'STOCK_INSUFICIENTE';
          throw err;
        }
        const currentStock = Number(presStockRows[0].stock ?? 0);
        if (currentStock < Number(item.quantity)) {
          const err = new Error(`Sin stock: se requieren ${item.quantity} unidades pero solo hay ${currentStock} disponibles.`);
          err.code = 'STOCK_INSUFICIENTE';
          throw err;
        }
        await patch('product_presentations', { id: `eq.${item.presentation_id}` }, {
          stock: currentStock - Number(item.quantity)
        });
      } else {
        const prodStockRows = await get('products', {
          id: `eq.${item.product_id}`,
          select: 'stock'
        });
        const currentStock = Number(prodStockRows[0]?.stock ?? 0);
        if (currentStock < Number(item.quantity)) {
          const err = new Error(`Sin stock: se requieren ${item.quantity} unidades pero solo hay ${currentStock} disponibles.`);
          err.code = 'STOCK_INSUFICIENTE';
          throw err;
        }
        await patch('products', { id: `eq.${item.product_id}` }, {
          stock: currentStock - Number(item.quantity)
        });
      }
      await patch('order_items', { id: `eq.${item.id}` }, { fulfillment_status: 'confirmed' });

    } catch (itemErr) {
      if (itemErr.code === 'STOCK_INSUFICIENTE') throw itemErr; // propagate — blocks status change
      console.error('[stock] Error processing item', item.id, itemErr.message);
    }
  }
}

async function updateOrderFields(supabaseId, fields) {
  const rows = await patch('orders', { id: `eq.${supabaseId}` }, fields);
  return rows[0] || null;
}

async function recalcPaymentStatus(supabaseId) {
  const orders = await get('orders', { id: `eq.${supabaseId}`, select: 'total_cents,paid_at' });
  const order = orders[0];
  const totalCents = order?.total_cents || 0;
  const payments = await get('order_payments', { order_id: `eq.${supabaseId}`, select: 'amount_cents' });
  const paidCents = payments.reduce((s, p) => s + (p.amount_cents || 0), 0);
  const ps = paidCents === 0 ? 'pending' : paidCents >= totalCents ? 'paid' : 'partial';
  const update = { payment_status: ps };
  if (ps === 'paid' && !order?.paid_at) update.paid_at = new Date().toISOString();
  await patch('orders', { id: `eq.${supabaseId}` }, update);
  return ps;
}

// ─── ORDER PAYMENTS ───────────────────────────────────────────────────────────

async function addOrderPayment(supabaseOrderId, { amountCents, notes, createdBy = 'APP' }) {
  const rows = await post('order_payments', {
    order_id: supabaseOrderId, amount_cents: amountCents,
    notes: notes || null, created_by: createdBy
  });
  await recalcPaymentStatus(supabaseOrderId);
  return rows[0] || null;
}

async function deleteOrderPayment(paymentId, supabaseOrderId) {
  await deleteRow('order_payments', { id: `eq.${paymentId}` });
  if (supabaseOrderId) await recalcPaymentStatus(supabaseOrderId);
  return true;
}

async function clearOrderPayments(supabaseOrderId) {
  // Delete all proofs first (FK constraint), then payments
  const payments = await get('order_payments', { order_id: `eq.${supabaseOrderId}`, select: 'id' });
  for (const p of (payments || [])) {
    await deleteRow('order_payment_proofs', { payment_id: `eq.${p.id}` });
  }
  await deleteRow('order_payments', { order_id: `eq.${supabaseOrderId}` });
  await patch('orders', { id: `eq.${supabaseOrderId}` }, { payment_status: 'pending', paid_at: null });
}

// ─── PAYMENT PROOFS ───────────────────────────────────────────────────────────

async function addPaymentProof(paymentId, { url, source = 'APP', notes }) {
  const rows = await post('order_payment_proofs', {
    payment_id: paymentId, url, source, notes: notes || null
  });
  return rows[0] || null;
}

async function verifyPaymentProof(proofId, { bcpOpCode, amountVerifiedCents, verifiedBy }) {
  const rows = await patch('order_payment_proofs', { id: `eq.${proofId}` }, {
    verified: true, verified_at: new Date().toISOString(),
    verified_by: verifiedBy || 'ADMIN',
    bcp_op_code: bcpOpCode || null,
    amount_verified_cents: amountVerifiedCents || null
  });
  return rows[0] || null;
}

async function deletePaymentProof(proofId) {
  await deleteRow('order_payment_proofs', { id: `eq.${proofId}` });
  return true;
}

// ─── ADDRESSES ────────────────────────────────────────────────────────────────

async function getAddressesByCustomer(customerId) {
  return get('customer_addresses', {
    customer_id: `eq.${customerId}`,
    select: '*,customer_address_courier(*)',
    order: 'is_primary.desc,created_at.asc'
  });
}

async function createAddress(customerId, { alias, isPrimary, addressLine, district, department, reference, notes, courier }) {
  const rows = await post('customer_addresses', {
    customer_id:  customerId,
    alias:        alias || null,
    is_primary:   isPrimary || false,
    address_line: addressLine || null,
    district:     district || null,
    department:   department || null,
    reference:    reference || null,
    notes:        notes || null
  });
  const address = rows[0];
  if (!address) throw new Error('Address creation failed');

  if (courier?.company) {
    const courierRows = await post('customer_address_courier', {
      address_id: address.id,
      company:    courier.company,
      agency:     courier.agency || null
    });
    address.customer_address_courier = courierRows[0] || null;
  } else {
    address.customer_address_courier = null;
  }
  return address;
}

async function updateAddress(addressId, { alias, isPrimary, addressLine, district, department, reference, notes, courier }) {
  const fields = {};
  if (alias !== undefined)        fields.alias        = alias;
  if (isPrimary !== undefined)    fields.is_primary   = isPrimary;
  if (addressLine !== undefined)  fields.address_line = addressLine;
  if (district !== undefined)     fields.district     = district;
  if (department !== undefined)   fields.department   = department;
  if (reference !== undefined)    fields.reference    = reference;
  if (notes !== undefined)        fields.notes        = notes;

  let address = null;
  if (Object.keys(fields).length > 0) {
    const rows = await patch('customer_addresses', { id: `eq.${addressId}` }, fields);
    address = rows[0] || null;
  }

  if (courier !== undefined) {
    if (courier?.company) {
      try {
        const existing = await patch('customer_address_courier', { address_id: `eq.${addressId}` }, { company: courier.company, agency: courier.agency || null });
        if (!existing.length) {
          await post('customer_address_courier', { address_id: addressId, company: courier.company, agency: courier.agency || null });
        }
      } catch {
        await post('customer_address_courier', { address_id: addressId, company: courier.company, agency: courier.agency || null });
      }
    } else {
      await deleteRow('customer_address_courier', { address_id: `eq.${addressId}` });
    }
  }
  return address;
}

async function deleteAddress(addressId) {
  await deleteRow('customer_addresses', { id: `eq.${addressId}` });
  return true;
}

async function updateOrderItem(orderNumber, { presentacionId, codigo, cantidad, grind }) {
  // Look up order by order_number
  const url = `${base()}/rest/v1/orders?order_number=eq.${encodeURIComponent(orderNumber)}&select=id,subtotal_cents,shipping_cents,discount_cents`;
  const { data: orders } = await axios.get(url, { headers: headers() });
  const order = orders[0];
  if (!order) throw new Error(`Pedido no encontrado: ${orderNumber}`);

  // Find the matching order_item
  const itemsUrl = `${base()}/rest/v1/order_items?order_id=eq.${order.id}&select=id,product_name,unit,pack_size,unit_price_cents,quantity,line_total_cents${presentacionId ? `&presentation_id=eq.${presentacionId}` : ''}`;
  const { data: items } = await axios.get(itemsUrl, { headers: headers() });

  let item = items[0];
  if (!item && codigo) {
    // fallback: match by product_name contains codigo
    const allUrl = `${base()}/rest/v1/order_items?order_id=eq.${order.id}&select=id,product_name,unit,pack_size,unit_price_cents,quantity,line_total_cents`;
    const { data: allItems } = await axios.get(allUrl, { headers: headers() });
    item = allItems.find(i => i.id === codigo) || allItems[0];
  }
  if (!item) throw new Error('Item no encontrado en el pedido');

  const nueva = cantidadValida(cantidad, { unit: item.unit, packSize: item.pack_size, nombre: item.product_name });
  const newLineTotalCents = Math.round(item.unit_price_cents * nueva); // whole cents, also with 67.5 kg
  const fields = { quantity: nueva, line_total_cents: newLineTotalCents };
  if (grind !== undefined) fields.grind = grind || null;

  await patch('order_items', { id: `eq.${item.id}` }, fields);

  // Recalculate order totals
  const allItemsUrl = `${base()}/rest/v1/order_items?order_id=eq.${order.id}&select=id,line_total_cents`;
  const { data: allItems } = await axios.get(allItemsUrl, { headers: headers() });
  // Replace the updated item's value
  const newSubtotalCents = allItems.reduce((sum, i) =>
    sum + (i.id === item.id ? newLineTotalCents : i.line_total_cents), 0);
  // The discount stays (7 Dec 2026): before, a new quantity dropped it from the total. Never more than the products.
  const newTotalCents = newSubtotalCents + (order.shipping_cents || 0) - Math.min(order.discount_cents || 0, newSubtotalCents);
  await patch('orders', { id: `eq.${order.id}` }, {
    subtotal_cents: newSubtotalCents,
    total_cents: newTotalCents,
  });
  return { subtotal: newSubtotalCents / 100, total: newTotalCents / 100 };
}

// Adds a product to a pending order (order detail "Agregar producto", 24 Dec 2026). The price comes from the catalog,
// never from the app. The same presentation and grind already in the order gets the new quantity added instead.
async function addOrderItem(orderNumber, { productoId, presentacionId, cantidad, grind, nombre }) {
  const orders = await get('orders', { order_number: `eq.${orderNumber}`, select: 'id,status,customer_id,shipping_cents,discount_cents' });
  const order = orders[0];
  if (!order) { const e = new Error(`Pedido no encontrado: ${orderNumber}`); e.status = 404; throw e; }
  if (!agregarProducto.puedeAgregar(order.status)) {
    const e = new Error('Solo se agregan productos a un pedido pendiente.'); e.status = 409; throw e;
  }
  if (!productoId) { const e = new Error('Elige un producto.'); e.status = 400; throw e; }

  const items = await get('order_items', { order_id: `eq.${order.id}`, select: 'id,farm_id,presentation_id,grind,quantity,line_total_cents' });
  const productos = await get('products', { id: `eq.${productoId}`, select: 'id,name,price_cents,farm_id' });
  const producto = productos[0];
  if (!producto) { const e = new Error('Producto no encontrado.'); e.status = 404; throw e; }
  const farmId = items[0]?.farm_id || producto.farm_id;
  if (producto.farm_id !== farmId) { const e = new Error('El producto es de otro negocio.'); e.status = 400; throw e; }

  let presentacion = null;
  if (presentacionId) {
    const pres = await get('product_presentations', {
      id: `eq.${presentacionId}`, product_id: `eq.${producto.id}`,
      select: 'id,pack_size,unit,price_cents,b2b_price_cents,min_order_qty',
    });
    presentacion = pres[0];
    if (!presentacion) { const e = new Error('Presentación no encontrada.'); e.status = 404; throw e; }
  }

  const igual = items.find(i => (i.presentation_id || null) === (presentacion?.id || null)
    && (i.grind || null) === (grind || null) && presentacion);
  const nombreLinea = agregarProducto.nombreDeLinea(nombre, producto);
  const qty = cantidadValida(Number(cantidad) + Number(igual?.quantity || 0), { unit: presentacion?.unit, packSize: presentacion?.pack_size, nombre: nombreLinea });

  let precioCliente = 0;
  if (order.customer_id && presentacion) {
    const precios = await getCustomerPrices(order.customer_id);
    precioCliente = Number(precios.find(r => r.presentation_id === presentacion.id)?.price_cents || 0);
  }
  const unitPriceCents = agregarProducto.precioUnitarioCents({ precioCliente, presentacion, producto, cantidad: qty });
  const lineTotalCents = Math.round(unitPriceCents * qty);

  let itemId;
  if (igual) {
    await patch('order_items', { id: `eq.${igual.id}` }, { quantity: qty, unit_price_cents: unitPriceCents, line_total_cents: lineTotalCents });
    itemId = igual.id;
  } else {
    const rows = await post('order_items', [{
      order_id: order.id,
      farm_id: farmId,
      product_id: producto.id,
      product_name: nombreLinea,
      unit: presentacion?.unit || 'unidad',
      pack_size: presentacion?.pack_size ?? null,
      presentation_id: presentacion?.id || null,
      grind: grind || null,
      quantity: qty,
      unit_price_cents: unitPriceCents,
      line_total_cents: lineTotalCents,
      commission_rate: 0.10,
      commission_cents: Math.round(lineTotalCents * 0.10),
      payout_cents: Math.round(lineTotalCents * 0.90),
    }]);
    itemId = rows[0]?.id;
  }

  const subtotalCents = items.reduce((s, i) => s + (i.id === igual?.id ? 0 : Number(i.line_total_cents || 0)), 0) + lineTotalCents;
  const totalCents = subtotalCents + (order.shipping_cents || 0) - Math.min(order.discount_cents || 0, subtotalCents);
  await patch('orders', { id: `eq.${order.id}` }, { subtotal_cents: subtotalCents, total_cents: totalCents });
  return { itemId, cantidad: qty, precio: unitPriceCents / 100, subtotal: subtotalCents / 100, total: totalCents / 100 };
}

// Estimated package of an order from its presentations' weight and box (Información de entrega step 2, 24 Dec 2026).
async function getOrderPackage(orderNumber) {
  const orders = await get('orders', { order_number: `eq.${orderNumber}`, select: 'id' });
  const order = orders[0];
  if (!order) { const e = new Error(`Pedido no encontrado: ${orderNumber}`); e.status = 404; throw e; }
  const items = await get('order_items', { order_id: `eq.${order.id}`, select: 'product_name,quantity,presentation_id' });
  const ids = [...new Set(items.map(i => i.presentation_id).filter(Boolean))];
  const pres = ids.length
    ? await get('product_presentations', { id: `in.(${ids.join(',')})`, select: 'id,package_weight_kg,box_length_cm,box_width_cm,box_height_cm' })
    : [];
  const byId = new Map(pres.map(p => [p.id, paqueteApi(p)]));
  return estimarPaquete(items.map(i => ({ nombre: i.product_name, cantidad: i.quantity, ...(byId.get(i.presentation_id) || {}) })));
}

// ─── ENTREGA (24 Dec 2026) ─────────────────────────────────────────────────────
let _agenciasCache = { at: 0, rows: [] };
async function getShalomAgencies() {
  if (Date.now() - _agenciasCache.at < 60 * 60 * 1000 && _agenciasCache.rows.length) return _agenciasCache.rows;
  const rows = await get('shalom_agencies', { select: 'id,name,department,city,district,address,hours,phone,lat,lng,is_active,shalom_type', limit: 2000 });
  _agenciasCache = { at: Date.now(), rows };
  return rows;
}

async function orderForEntrega(orderNumber) {
  const orders = await get('orders', { order_number: `eq.${orderNumber}`, select: 'id,customer_id,shipping_address,shipping_cents' });
  const order = orders[0];
  if (!order) { const e = new Error(`Pedido no encontrado: ${orderNumber}`); e.status = 404; throw e; }
  return order;
}

// Where the order goes: the order's own address, and the district from the customer's main address.
async function destinoDePedido(order) {
  const a = order.shipping_address || {};
  let distrito = a.district || '';
  if (!distrito && order.customer_id) {
    const dirs = await get('customer_addresses', { customer_id: `eq.${order.customer_id}`, select: 'district,department,is_primary', order: 'is_primary.desc', limit: 1 });
    distrito = dirs[0]?.district || '';
  }
  return { distrito, ciudad: a.city || '', departamento: a.department || '' };
}

function paqueteGuardado(pkg) {
  if (!pkg) return null;
  const caja = pkg.caja && pkg.caja.largo && pkg.caja.ancho && pkg.caja.alto ? pkg.caja : null;
  return { pesoKg: Number(pkg.pesoKg) || 0, caja };
}

async function getOrderEntrega(orderNumber) {
  const order = await orderForEntrega(orderNumber);
  const [agencias, destino, estimado] = await Promise.all([getShalomAgencies(), destinoDePedido(order), getOrderPackage(orderNumber)]);
  const a = order.shipping_address || {};
  const paquete = paqueteGuardado(a.package) || { pesoKg: estimado.pesoKg, caja: estimado.caja };
  const agencia = a.agency_id ? agencias.find(x => x.id === a.agency_id) : null;
  return {
    actual: {
      tipo: (a.tipo || '').toUpperCase() || 'LOCAL',
      courier: a.courier || '',
      agencia: agencia ? entrega.agenciaApi(agencia, null, paquete) : (a.agency ? { id: null, nombre: a.agency, direccion: a.agency_address || '' } : null),
      costoEnvio: (order.shipping_cents || 0) / 100,
      paquete: a.package || null,
    },
    destino,
    estimado,
    paquete,
    sugeridas: entrega.sugerirAgencias(agencias, destino, 3, paquete),
    precio: entrega.precioShalom(paquete, destino.departamento),
  };
}

// Price for the package, and the nearest agencies that can receive it.
async function cotizarEntrega(orderNumber, paquete, agenciaId) {
  const order = await orderForEntrega(orderNumber);
  const [agencias, destino] = await Promise.all([getShalomAgencies(), destinoDePedido(order)]);
  const elegida = agenciaId ? agencias.find(x => x.id === agenciaId) : null;
  return {
    precio: entrega.precioShalom(paquete, destino.departamento),
    sugeridas: entrega.sugerirAgencias(agencias, destino, 3, paquete),
    agenciaRecibe: elegida ? entrega.recibePaquete(elegida, paquete) : null,
  };
}

async function buscarShalomAgencias(q, pagina, paquete) {
  return entrega.buscarAgencias(await getShalomAgencies(), q, pagina, 20, paquete);
}

async function saveOrderEntrega(orderNumber, { tipo, agenciaId, costoEnvio, paquete }) {
  const order = await orderForEntrega(orderNumber);
  let agencia = null;
  if (String(tipo || '').toUpperCase() === 'NACIONAL') {
    agencia = (await getShalomAgencies()).find(x => x.id === agenciaId && x.is_active !== false) || null;
  }
  const direccion = entrega.nuevaDireccionEnvio(order.shipping_address || {}, { tipo, agencia, paquete });
  await patch('orders', { id: `eq.${order.id}` }, { shipping_address: direccion });
  const costo = Number(String(costoEnvio ?? '').replace(',', '.'));
  if (Number.isFinite(costo) && costo >= 0) await updateOrderShipping(orderNumber, Math.round(costo * 100));
  return getOrderEntrega(orderNumber);
}

async function updateOrderShipping(orderNumber, shippingCents) {
  const shipping = Math.round(shippingCents || 0);
  const url = `${base()}/rest/v1/orders?order_number=eq.${encodeURIComponent(orderNumber)}&select=id,subtotal_cents,discount_cents`;
  const { data: orders } = await axios.get(url, { headers: headers() });
  const order = orders[0];
  if (!order) throw new Error(`Pedido no encontrado: ${orderNumber}`);
  // The discount stays (7 Dec 2026): before, a new delivery cost dropped it from the total.
  const totalCents = (order.subtotal_cents || 0) + shipping - Math.min(order.discount_cents || 0, order.subtotal_cents || 0);
  const rows = await patch('orders', { id: `eq.${order.id}` }, { shipping_cents: shipping, total_cents: totalCents });
  return rows[0];
}

async function getAddressesByCustomers(customerIds) {
  if (!customerIds || customerIds.length === 0) return [];
  const ids = customerIds.join(',');
  const url = `${base()}/rest/v1/customer_addresses?customer_id=in.(${ids})&select=*,customer_address_courier(*)&order=is_primary.desc,created_at.asc`;
  const { data } = await axios.get(url, { headers: headers() });
  return data;
}

async function deleteRow(path, params) {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const url = `${base()}/rest/v1/${path}?${qs}`;
  const axios = require('axios');
  try {
    await axios.delete(url, { headers: headers() });
  } finally { if (tocaPedidos(path)) lecturaPedidos.limpiar(); }
}

/**
 * Returns total kg available in the FIFO lot pool for a product.
 * Only counts assignments whose roast event is 'completed'.
 * Returns null if no lot assignments exist (product uses manual stock).
 */
/**
 * Guarda el stock inicial manual en products.stock (en kg).
 * product_lot_assignments requiere output_lot_id no nulo (trigger),
 * por lo que usamos el campo stock del producto como almacén del kg manual.
 */
async function updateProductLotKg(productId, kgDisponible) {
  await patch('products', { id: `eq.${productId}` }, { stock: kgDisponible });
}

/**
 * Returns available kg split by source:
 *   roastedKg       — total kg disponible de eventos completados
 *   completedLots   — array de lotes completados: [{ kg, roastedAt, lotCode }]
 *   hasNoLots       — true when no completed roast lots
 *   nextEventKg     — kg_offered in the next planned/in_progress event
 *   nextEventDate   — roasted_at ISO string of that event (null if none)
 *   nextEventStatus — 'planned' | 'in_progress' | null
 *   nextEventLotCode— cached_lot_code of that event (null if none)
 */
async function getProductAvailableKgBreakdown(productId) {
  const [lotsRes, nextEventRes, productRes] = await Promise.all([
    axios.get(
      `${base()}/rest/v1/product_lot_assignments?product_id=eq.${productId}&select=${encodeURIComponent('kg_assigned,kg_sold,output_lot:roast_output_lots(event:roast_events(status,roasted_at,cached_lot_code))')}`,
      { headers: headers() }
    ).catch(() => ({ data: [] })),
    axios.get(
      `${base()}/rest/v1/event_offers?product_id=eq.${productId}&select=${encodeURIComponent('kg_offered,event:roast_events(id,roasted_at,status,cached_lot_code,notes)')}`,
      { headers: headers() }
    ).catch(() => ({ data: [] })),
    axios.get(
      `${base()}/rest/v1/products?id=eq.${productId}&select=id,green_lot_id`,
      { headers: headers() }
    ).catch(() => ({ data: [] })),
  ]);

  // ── Green coffee: fetch green_lots.current_kg if linked (its current lot, 25 Nov 2026) ──
  const prodRow = productRes.data?.[0];
  const greenLotId = prodRow?.green_lot_id ? ((await currentGreenLots([prodRow]))[productId]?.id || prodRow.green_lot_id) : null;
  let greenKg = null, greenLotCode = null;
  if (greenLotId) {
    const glRes = await axios.get(
      `${base()}/rest/v1/green_lots?id=eq.${greenLotId}&select=current_kg,lot_code`,
      { headers: headers() }
    ).catch(() => ({ data: [] }));
    const gl = glRes.data?.[0];
    greenKg = Math.max(0, Number(gl?.current_kg || 0));
    greenLotCode = gl?.lot_code || null;
  }

  // ── Roasted coffee: always compute from product_lot_assignments ───────
  const lots = lotsRes.data || [];

  // Build per-lot breakdown for completed events
  const completedLots = [];
  let roastedKg = 0;
  for (const a of lots) {
    const ev = Array.isArray(a.output_lot?.event) ? a.output_lot?.event[0] : a.output_lot?.event;
    if (ev?.status !== 'completed') continue;
    const kg = Math.max(0, Number(a.kg_assigned) - Number(a.kg_sold));
    roastedKg += kg;
    completedLots.push({
      kg,
      roastedAt: ev.roasted_at || null,
      lotCode:   ev.cached_lot_code || null,
    });
  }
  // Sort oldest → newest
  completedLots.sort((a, b) => new Date(a.roastedAt || 0) - new Date(b.roastedAt || 0));

  // Find next upcoming event (planned or in_progress), sorted by roasted_at asc
  const upcomingOffers = (nextEventRes.data || [])
    .filter(o => {
      const ev = Array.isArray(o.event) ? o.event[0] : o.event;
      return ev?.status === 'planned' || ev?.status === 'in_progress';
    })
    .sort((a, b) => {
      const dateA = new Date((Array.isArray(a.event) ? a.event[0] : a.event)?.roasted_at || 0);
      const dateB = new Date((Array.isArray(b.event) ? b.event[0] : b.event)?.roasted_at || 0);
      return dateA - dateB;
    });

  // Keep single-event fields for backwards compat, and add full upcomingEvents array
  let nextEventKg = 0, nextEventDate = null, nextEventStatus = null, nextEventLotCode = null, nextEventId = null;
  const upcomingEvents = upcomingOffers.map(offer => {
    const ev = Array.isArray(offer.event) ? offer.event[0] : offer.event;
    let mediaUrls = [];
    try {
      const parsed = ev?.notes ? JSON.parse(ev.notes) : {};
      mediaUrls = Array.isArray(parsed.media) ? parsed.media : [];
    } catch (_) {}
    return {
      kg:        Number(offer.kg_offered) || 0,
      date:      ev?.roasted_at || null,
      status:    ev?.status || null,
      lotCode:   ev?.cached_lot_code || null,
      eventId:   ev?.id || null,
      mediaUrls,
    };
  });
  if (upcomingEvents.length > 0) {
    const first = upcomingEvents[0];
    nextEventKg      = first.kg;
    nextEventDate    = first.date;
    nextEventStatus  = first.status;
    nextEventLotCode = first.lotCode;
    nextEventId      = first.eventId;
  }

  const hasNoLots = completedLots.length === 0;
  return {
    roastedKg, completedLots, hasNoLots,
    nextEventKg, nextEventDate, nextEventStatus, nextEventLotCode, nextEventId,
    upcomingEvents,
    greenKg,      // null if no green_lot_id linked
    greenLotCode, // null if no green_lot_id linked
    isGreenCoffee: greenLotId !== null,
  };
}

async function getProductAvailableKg(productId) {
  const { roastedKg, hasNoLots } = await getProductAvailableKgBreakdown(productId);
  if (hasNoLots) return null;
  return roastedKg;
}

module.exports = {
  currentGreenLots,
  // Low-level REST helpers, exported so other services (ownership checks, identity)
  // reuse the same base URL and service-role headers instead of duplicating them.
  get, post, patch, deleteRow,
  getOrderPackage,
  getOrderEntrega, cotizarEntrega, buscarShalomAgencias, saveOrderEntrega,
  getRawSalesCounts,
  getAdminFarmsByPhone,
  getFarm,
  getProducts,
  getAllProducts,
  getProductsWithPresentations,
  getProductAvailableKg,
  getProductAvailableKgBreakdown,
  updateProductLotKg,
  createProduct,
  updateProduct,
  getProductById,
  getPresentations,
  createPresentation,
  updatePresentation,
  deletePresentation,
  getCustomerByPhone,
  getAllCustomers,
  getGuestCustomers,
  getCustomerById,
  getCustomersByIds,
  createCustomer,
  updateCustomer,
  createOrder,
  getOrdersByCustomer,
  getAddressesByCustomer,
  getAddressesByCustomers,
  createAddress,
  updateAddress,
  deleteAddress,
  updateOrderItem,
  addOrderItem,
  updateOrderShipping,
  getCustomerPrices,
  upsertCustomerPrices,
  deleteCustomerPrice,
  getOrdersByFarm,
  olvidarPedidosLeidos: lecturaPedidos.limpiar,
  getOrderByIdOrNumber,
  updateOrderStatus,
  updateOrderFields,
  recalcPaymentStatus,
  addOrderPayment,
  deleteOrderPayment,
  clearOrderPayments,
  addPaymentProof,
  verifyPaymentProof,
  deletePaymentProof,
  getEventOffers,
  createPreorden,
  restoreStockOnCancel
};

// ─── PRE-VENTAS ───────────────────────────────────────────────────────────────

/**
 * Retorna eventos planned/in_progress de una farm con sus offers que aún
 * tienen capacidad disponible (kg_offered > kg_reserved).
 */
async function getEventOffers(farmId) {
  // Step 1: events + offers (product_id only — avoid fragile triple-nested join)
  const evSelect = 'id,roasted_at,status,cached_lot_code,cached_harvest_year,green_in_kg,roasted_out_kg,weight_loss_pct,event_offers(id,kg_offered,kg_reserved,product_id)';
  const evUrl = `${base()}/rest/v1/roast_events?farm_id=eq.${farmId}&status=in.(planned,in_progress)&select=${encodeURIComponent(evSelect)}&order=roasted_at.asc`;
  const { data: events } = await axios.get(evUrl, { headers: headers() });
  if (!events?.length) return [];

  // Step 2: collect unique product_ids across all offers
  const productIds = [...new Set(
    events.flatMap(ev => (ev.event_offers || []).map(o => o.product_id).filter(Boolean))
  )];

  // Step 3: fetch products + presentations + media images (solo si hay offers con productos)
  const productMap = {};
  if (productIds.length) {
    const pSelect = 'id,name,currency,price_cents,product_presentations(id,pack_size,unit,price_cents,min_order_qty,stock,is_default,is_visible,sort_order,grind)';
    const [productRows, mediaRows] = await Promise.all([
      axios.get(`${base()}/rest/v1/products?id=in.(${productIds.join(',')})&select=${encodeURIComponent(pSelect)}`, { headers: headers() }),
      get('media', {
        owner_id: `in.(${productIds.join(',')})`,
        select:   'presentation_id,url,sort_order',
        order:    'sort_order.asc'
      })
    ]);
    // Build presentation → image_url map (first image per presentation)
    const presImageMap = {};
    for (const m of (mediaRows || [])) {
      if (m.presentation_id && !presImageMap[m.presentation_id]) {
        presImageMap[m.presentation_id] = m.url;
      }
    }
    for (const p of (productRows.data || [])) {
      productMap[p.id] = {
        ...p,
        product_presentations: (p.product_presentations || []).map(pp => ({
          ...pp,
          image_url: presImageMap[pp.id] || null
        }))
      };
    }
  }

  // Calcular kg estimados de salida del tueste
  // Si ya tiene roasted_out_kg (tueste en progreso) lo usa directamente.
  // Si solo tiene green_in_kg lo aplica con weight_loss_pct o merma estándar (18%).
  function estimatedKgOut(ev) {
    if (ev.roasted_out_kg != null) return Number(ev.roasted_out_kg);
    if (ev.green_in_kg != null) {
      const loss = ev.weight_loss_pct != null ? Number(ev.weight_loss_pct) / 100 : 0.18;
      return Math.round(Number(ev.green_in_kg) * (1 - loss) * 100) / 100;
    }
    return null;
  }

  // Step 4: merge y attach product.
  // Se muestran TODOS los eventos planned/in_progress (incluso sin kg disponible)
  // para que la pantalla de pre-ventas los liste; la disponibilidad se indica visualmente.
  return events
    .map(ev => ({
      ...ev,
      green_in_kg:     ev.green_in_kg     != null ? Number(ev.green_in_kg)     : null,
      roasted_out_kg:  ev.roasted_out_kg  != null ? Number(ev.roasted_out_kg)  : null,
      weight_loss_pct: ev.weight_loss_pct != null ? Number(ev.weight_loss_pct) : null,
      estimated_kg_out: estimatedKgOut(ev),
      event_offers: (ev.event_offers || [])
        .map(o => ({ ...o, product: productMap[o.product_id] || null }))
        .filter(o => o.product) // solo excluir offers sin producto
    }));
}

/**
 * Crea una pre-orden: reserva kg en event_offers y crea la order + order_item
 * con source_event_id para trazabilidad.
 */
async function createPreorden({ farmId, offerId, sourceEventId, presentationId, cantidad = 1, cliente }) {
  const qty = Math.max(1, Math.round(Number(cantidad) || 1));

  // 1. Leer la offer + producto desde Supabase (2-step, igual que getEventOffers)
  const offerUrl = `${base()}/rest/v1/event_offers?id=eq.${offerId}&select=id,kg_offered,kg_reserved,product_id`;
  const { data: offerRows } = await axios.get(offerUrl, { headers: headers() });
  const offer = offerRows?.[0];
  if (!offer) throw new Error('Offer no encontrada');

  const remaining = Number(offer.kg_offered) - Number(offer.kg_reserved);
  if (remaining <= 0) throw new Error('Sin capacidad disponible para esta pre-venta');

  // Fetch product + presentations separately
  const pSelect = 'id,name,price_cents,currency,farm_id,product_presentations(id,pack_size,unit,price_cents)';
  const pUrl = `${base()}/rest/v1/products?id=eq.${offer.product_id}&select=${encodeURIComponent(pSelect)}`;
  const { data: productRows } = await axios.get(pUrl, { headers: headers() });
  const product = productRows?.[0];
  if (!product) throw new Error('Producto de la offer no encontrado');

  const presentations = product.product_presentations || [];
  const pres = presentationId
    ? presentations.find(p => p.id === presentationId)
    : presentations.find(p => p.is_default) || presentations[0];
  if (!pres) throw new Error('Presentación no encontrada');

  const kgPerUnit  = pres.unit === 'kg' ? Number(pres.pack_size) : Number(pres.pack_size) / 1000;
  if (kgPerUnit <= 0) throw new Error('Presentación inválida (kg por unidad = 0)');

  const kgToReserve = kgPerUnit * qty;
  if (kgToReserve > remaining) {
    throw new Error(`Solo quedan ${remaining.toFixed(2)} kg disponibles (pediste ${kgToReserve.toFixed(2)} kg)`);
  }

  const unitPriceCents = pres.price_cents || product.price_cents;
  const lineTotalCents = unitPriceCents * qty;
  const currency       = product.currency || 'PEN';

  // 2. Reservar kg totales atómicamente vía RPC
  await axios.post(
    `${base()}/rest/v1/rpc/reserve_offer_kg`,
    { p_offer_id: offerId, p_kg: kgToReserve },
    { headers: headers() }
  );

  // 3. Crear orden en Supabase
  const orderRows = await post('orders', {
    customer_id:    cliente.id    || null,
    customer_email: cliente.email || `guest-${Date.now()}@fincas.app`,
    customer_name:  cliente.nombre,
    customer_phone: cliente.whatsapp,
    subtotal_cents: lineTotalCents,
    shipping_cents: 0,
    total_cents:    lineTotalCents,
    currency,
    status:         'pending',
    payment_method: 'pending',
    notes:          `Pre-orden de tueste programado`
  });
  const order = orderRows[0];
  if (!order) throw new Error('No se pudo crear la orden');

  // 4. Crear order_item con source_event_id y cantidad correcta
  await post('order_items', [{
    order_id:           order.id,
    farm_id:            farmId,
    product_id:         product.id,
    presentation_id:    pres.id,
    product_name:       product.name,
    unit:               pres.unit,
    pack_size:          pres.pack_size,
    quantity:           qty,
    unit_price_cents:   unitPriceCents,
    line_total_cents:   lineTotalCents,
    commission_rate:    0.10,
    commission_cents:   Math.round(lineTotalCents * 0.10),
    payout_cents:       Math.round(lineTotalCents * 0.90),
    source_event_id:    sourceEventId,
    fulfillment_status: 'pending'
  }]);

  return { orderId: order.id, orderNumber: order.order_number };
}
