// Información de entrega (General Manager, 24 Dec 2026): the delivery of an order can be edited,
// with the nearest Shalom agencies for the customer and a suggested price for the package.
// Rules live here (backend); the app only shows and sends.

const { tallaShalom } = require('./paquete');

const normalizar = s => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

// "Lima" matches "Cercado Lima"; "San Juan de Lurigancho" matches itself.
function coincide(a, b) {
  const x = normalizar(a), y = normalizar(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

function distanciaKm(a, b) {
  const R = 6371, rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const conPunto = a => Number.isFinite(a.lat) && Number.isFinite(a.lng);
function centro(lista) {
  const p = lista.filter(conPunto);
  if (!p.length) return null;
  return { lat: p.reduce((s, a) => s + a.lat, 0) / p.length, lng: p.reduce((s, a) => s + a.lng, 0) / p.length };
}

// The customer has no map point: use the middle of the agencies in their district (or city).
function puntoDestino(agencias, { distrito, ciudad, departamento } = {}) {
  const delDepto = departamento ? agencias.filter(a => coincide(a.department, departamento)) : agencias;
  const porDistrito = distrito ? delDepto.filter(a => coincide(a.district, distrito)) : [];
  if (porDistrito.length) return { punto: centro(porDistrito), segun: 'distrito' };
  const porCiudad = ciudad ? delDepto.filter(a => coincide(a.district, ciudad) || coincide(a.city, ciudad)) : [];
  if (porCiudad.length) return { punto: centro(porCiudad), segun: 'ciudad' };
  return { punto: centro(delDepto), segun: delDepto.length ? 'departamento' : null };
}

// What each Shalom agency type receives at most, read in Shalom Pro (restricciones-categorias) on 24 Dec 2026.
// m3 null: Shalom gives only a weight. A type not listed here (Agente, Solo envíos, empty) has no known limit.
const RECIBE_POR_TIPO = {
  'GRANDE / CO': { kg: 1500, m3: null, texto: 'hasta 1500 kg' },
  MEDIANA: { kg: 200, m3: 3, texto: 'hasta 200 kg / 3 m³' },
  'PEQUEÑA': { kg: 75, m3: 0.5, texto: 'hasta 75 kg / 0.5 m³' },
  TERMINAL: { kg: 75, m3: 0.5, texto: 'hasta 75 kg / 0.5 m³' },
  MICRO: { kg: 25, m3: 0.12, texto: 'hasta 25 kg / 0.12 m³' },
  'MICRO E/R': { kg: 25, m3: 0.12, texto: 'hasta 25 kg / 0.12 m³' },
  'MINI-MICRO': { kg: 5, m3: 0.02898, texto: 'hasta Paquete M (5 kg)' },
  'PUNTO PRO': { kg: 5, m3: 0.02898, texto: 'hasta Paquete M (5 kg)' },
  'MEGA PLAZA INDEPENDENCIA': { kg: 10, m3: 0.5, texto: 'hasta Paquete L (10 kg)' },
};
const recibeDe = a => RECIBE_POR_TIPO[String(a?.shalom_type || '').trim().toUpperCase()] || null;
const m3DePaquete = p => (p && p.caja ? (p.caja.largo * p.caja.ancho * p.caja.alto) / 1e6 : 0);

// true: it receives the package; false: too big or too heavy; null: Shalom gives no limit or no package.
function recibePaquete(a, paquete) {
  const lim = recibeDe(a);
  const kg = Number(paquete?.pesoKg) || 0, m3 = m3DePaquete(paquete);
  if (!lim || (!(kg > 0) && !(m3 > 0))) return null;
  return kg <= lim.kg && (lim.m3 == null || m3 <= lim.m3);
}

function agenciaApi(a, punto, paquete) {
  const lim = recibeDe(a);
  return {
    id: a.id, nombre: a.name, direccion: a.address || '', distrito: a.district || '',
    ciudad: a.city || '', departamento: a.department || '', horario: a.hours || '', telefono: a.phone || '',
    distanciaKm: punto && conPunto(a) ? Math.round(distanciaKm(punto, a) * 10) / 10 : null,
    tipo: a.shalom_type || '', recibeHasta: lim ? lim.texto : '',
    recibe: recibePaquete(a, paquete),
  };
}

// The n nearest active agencies in the customer's department that can receive the package.
function sugerirAgencias(agencias, destino = {}, n = 3, paquete = null) {
  // The customer's point comes from every active agency, so distances don't move with the package.
  const { punto } = puntoDestino(agencias.filter(a => a.is_active !== false), destino);
  const activas = agencias.filter(a => a.is_active !== false && recibePaquete(a, paquete) !== false);
  let lista = destino.departamento ? activas.filter(a => coincide(a.department, destino.departamento)) : activas;
  if (!lista.length) lista = activas;
  const conDist = lista.map(a => agenciaApi(a, punto, paquete));
  conDist.sort((x, y) => (x.distanciaKm ?? 1e9) - (y.distanciaKm ?? 1e9) || x.nombre.localeCompare(y.nombre));
  return conDist.slice(0, n);
}

// Search by name, district, city, department or address; 20 per page.
// With a package, agencies too small for it are left out.
function buscarAgencias(agencias, q, pagina = 1, porPagina = 20, paquete = null) {
  const palabras = normalizar(q).split(' ').filter(Boolean);
  const lista = agencias
    .filter(a => a.is_active !== false && recibePaquete(a, paquete) !== false)
    .filter(a => {
      const texto = normalizar([a.name, a.district, a.city, a.department, a.address].join(' '));
      return palabras.every(p => texto.includes(p));
    })
    .sort((x, y) => normalizar(x.department).localeCompare(normalizar(y.department)) || normalizar(x.name).localeCompare(normalizar(y.name)));
  const p = Math.max(1, parseInt(pagina, 10) || 1);
  const items = lista.slice((p - 1) * porPagina, p * porPagina).map(a => agenciaApi(a, null, paquete));
  return { agencias: items, pagina: p, hayMas: lista.length > p * porPagina };
}

// Shalom land prices from Villa Rica, read on shalom.com.pe/tarifas (24 Dec 2026). Only the routes checked.
// Logistics adds a destination here after checking it on the public page.
const TARIFAS_SHALOM = {
  origen: 'Villa Rica',
  revisado: '2026-12-24',
  destinos: {
    // Read at Jr. Huaraz - Breña and Av Venezuela (Breña), same prices.
    lima: { dias: 1, tallas: { XXS: 8, XS: 10, S: 12, M: 14, L: 20 }, porKg: 1, porM3: 232 },
    // Read at "Av Lima" (Alto Selva Alegre, Arequipa); it was first taken for Lima by mistake.
    arequipa: { dias: 3, tallas: { XXS: 8, XS: 10, S: 12, M: 20, L: 26 }, porKg: 1.5, porM3: 342 },
  },
};
const ORDEN_TALLAS = ['XXS', 'XS', 'S', 'M', 'L'];
const MAX_KG = { XXS: 0.25, XS: 0.5, S: 2, M: 5, L: 10 };

// paquete: { pesoKg, caja: {largo, ancho, alto} | null, volumenM3 }
function precioShalom(paquete = {}, departamento) {
  const ruta = TARIFAS_SHALOM.destinos[normalizar(departamento)];
  if (!ruta) {
    return { precio: null, motivo: `Precio de Shalom a ${departamento || 'este destino'} sin revisar: búscalo en shalom.com.pe/tarifas y escríbelo.` };
  }
  const kg = Number(paquete.pesoKg) || 0;
  const caja = paquete.caja || null;
  let talla = caja ? tallaShalom({ pesoKg: kg, ...caja }) : null;
  let segun = 'caja';
  if (!talla) {
    if (!(kg > 0)) return { precio: null, motivo: 'Falta el peso o la caja del paquete.' };
    talla = ORDEN_TALLAS.find(t => kg <= MAX_KG[t]) || 'Otra medida';
    segun = 'peso';
  }
  let precio;
  if (talla === 'Otra medida') {
    const m3 = caja ? (caja.largo * caja.ancho * caja.alto) / 1e6 : 0;
    precio = Math.round(Math.max(ruta.tallas.L, kg * ruta.porKg, m3 * ruta.porM3));
  } else {
    precio = ruta.tallas[talla];
  }
  return { precio, talla, dias: ruta.dias, segun, origen: TARIFAS_SHALOM.origen, revisado: TARIFAS_SHALOM.revisado };
}

const TIPOS = ['LOCAL', 'NACIONAL', 'SEDE'];

// New shipping_address for the order: keeps what it had (address, reference) and sets the delivery chosen.
function nuevaDireccionEnvio(actual = {}, { tipo, agencia, paquete } = {}) {
  const t = String(tipo || '').toUpperCase();
  if (!TIPOS.includes(t)) { const e = new Error('Elige Local, Nacional o Recojo en sede'); e.status = 400; throw e; }
  const out = { ...(actual || {}), tipo: t };
  for (const k of ['agency_id', 'agency_address', 'agency_district', 'agency_city', 'agency_department', 'agency_hours', 'package']) delete out[k];
  if (t === 'NACIONAL') {
    if (!agencia) { const e = new Error('Elige la agencia de Shalom'); e.status = 400; throw e; }
    if (recibePaquete(agencia, paquete) === false) {
      const e = new Error(`${agencia.name} recibe ${recibeDe(agencia).texto}: el paquete no entra. Elige otra agencia.`);
      e.status = 400; throw e;
    }
    Object.assign(out, {
      courier: 'Shalom', agency: agencia.name, agency_id: agencia.id, agency_address: agencia.address || '',
      agency_district: agencia.district || '', agency_city: agencia.city || '', agency_department: agencia.department || '',
      agency_hours: agencia.hours || '',
    });
  } else {
    out.courier = '';
    out.agency = '';
  }
  if (paquete && (paquete.pesoKg || paquete.caja)) out.package = paquete;
  return out;
}

module.exports = {
  normalizar, coincide, distanciaKm, puntoDestino, sugerirAgencias, buscarAgencias,
  recibePaquete, RECIBE_POR_TIPO, agenciaApi, precioShalom, nuevaDireccionEnvio, TARIFAS_SHALOM,
};
