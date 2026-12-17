// Quantities of a pedido (17 Dec 2026): coffee sold by the kilo can be 67.5; bags, packs and units are whole.
const esPorKilo = (unit, packSize) => String(unit || '').toLowerCase() === 'kg' && Number(packSize) === 1;

// The quantity to save (3 decimals, like the database). Throws a plain message, with status 400, when it cannot be sold.
function cantidadValida(cantidad, { unit, packSize, nombre } = {}) {
  const q = Math.round(Number(cantidad) * 1000) / 1000;
  const de = nombre ? ` de "${nombre}"` : '';
  const error = texto => Object.assign(new Error(texto), { status: 400 });
  if (!Number.isFinite(q) || q <= 0) throw error(`Escribe una cantidad mayor que cero${de}.`);
  if (!Number.isInteger(q) && !esPorKilo(unit, packSize)) {
    throw error(`La cantidad${de} debe ser un número entero: solo el café por kilo acepta decimales.`);
  }
  return q;
}

module.exports = { esPorKilo, cantidadValida };
