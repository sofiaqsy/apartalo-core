// Package of an order (Información de entrega step 2, 24 Dec 2026).
// Each presentation can carry an optional weight (kg) and box size (cm) for one unit.
// The server estimates the order package from them; the app only shows it.

// Reads a number typed in the app: "1,2", "1.2", " 20 " -> 1.2 / 20. Empty, zero or negative -> null.
function numeroPositivo(v, max) {
  if (v == null || v === '') return null;
  const n = Number(String(v).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  return max != null && n > max ? max : n;
}

// The four fields of a presentation from the request body (pesoKg, cajaLargo, cajaAncho, cajaAlto).
// Only the keys that came in the body are returned, so a PUT without them changes nothing.
function camposPaquete(body = {}) {
  const out = {};
  if (body.pesoKg    !== undefined) out.package_weight_kg = numeroPositivo(body.pesoKg, 1000);
  if (body.cajaLargo !== undefined) out.box_length_cm     = numeroPositivo(body.cajaLargo, 500);
  if (body.cajaAncho !== undefined) out.box_width_cm      = numeroPositivo(body.cajaAncho, 500);
  if (body.cajaAlto  !== undefined) out.box_height_cm     = numeroPositivo(body.cajaAlto, 500);
  return out;
}

// The same four fields for the API answer.
function paqueteApi(pp = {}) {
  const n = v => (v == null ? null : Number(v));
  return {
    pesoKg:    n(pp.package_weight_kg),
    cajaLargo: n(pp.box_length_cm),
    cajaAncho: n(pp.box_width_cm),
    cajaAlto:  n(pp.box_height_cm),
  };
}

// Shalom's public package sizes (shalom.com.pe/tarifas, checked 24 Dec 2026). Sizes in cm, weight in kg.
const TALLAS_SHALOM = [
  { talla: 'XXS', dims: [15, 10, 10], maxKg: 0.25 },
  { talla: 'XS',  dims: [20, 15, 12], maxKg: 0.5 },
  { talla: 'S',   dims: [20, 13, 12], maxKg: 2 },
  { talla: 'M',   dims: [30, 24, 20], maxKg: 5 },
  { talla: 'L',   dims: [42, 30, 23], maxKg: 10 },
];

// The smallest Shalom size the box fits in (any side order), or 'Otra medida'.
function tallaShalom({ pesoKg, largo, ancho, alto }) {
  if (!(largo > 0 && ancho > 0 && alto > 0)) return null;
  const caja = [largo, ancho, alto].sort((a, b) => b - a);
  for (const t of TALLAS_SHALOM) {
    const d = [...t.dims].sort((a, b) => b - a);
    if (caja.every((v, i) => v <= d[i]) && (pesoKg || 0) <= t.maxKg) return t.talla;
  }
  return 'Otra medida';
}

const redondear = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

// items: [{ nombre, cantidad, pesoKg, cajaLargo, cajaAncho, cajaAlto }]
// Returns the estimated package: total kg, volume in m3, a box guess and what is missing.
// The box guess: one unit's box when there is one unit; otherwise the biggest unit's base
// with the height growing until the total volume fits (a rough guess the person can change).
function estimarPaquete(items = []) {
  let pesoKg = 0, volumenCm3 = 0, unidades = 0;
  const faltaPeso = [], faltaCaja = [];
  let mayor = null;
  for (const it of items) {
    const q = Number(it.cantidad) || 0;
    if (q <= 0) continue;
    unidades += q;
    const peso = numeroPositivo(it.pesoKg);
    const l = numeroPositivo(it.cajaLargo), a = numeroPositivo(it.cajaAncho), h = numeroPositivo(it.cajaAlto);
    if (peso == null) faltaPeso.push(it.nombre || 'Producto'); else pesoKg += peso * q;
    if (l == null || a == null || h == null) { faltaCaja.push(it.nombre || 'Producto'); continue; }
    volumenCm3 += l * a * h * q;
    if (!mayor || l * a * h > mayor.l * mayor.a * mayor.h) mayor = { l, a, h };
  }
  let caja = null;
  if (mayor) {
    if (unidades === 1) caja = { largo: mayor.l, ancho: mayor.a, alto: mayor.h };
    else {
      const base = mayor.l * mayor.a;
      caja = { largo: mayor.l, ancho: mayor.a, alto: redondear(Math.max(mayor.h, volumenCm3 / base), 1) };
    }
  }
  const completo = faltaPeso.length === 0 && faltaCaja.length === 0 && unidades > 0;
  return {
    unidades,
    pesoKg: redondear(pesoKg, 3),
    volumenM3: redondear(volumenCm3 / 1e6, 4),
    caja,
    talla: caja ? tallaShalom({ pesoKg, ...caja }) : null,
    completo,
    faltaPeso: [...new Set(faltaPeso)],
    faltaCaja: [...new Set(faltaCaja)],
  };
}

module.exports = { numeroPositivo, camposPaquete, paqueteApi, tallaShalom, estimarPaquete, TALLAS_SHALOM };
