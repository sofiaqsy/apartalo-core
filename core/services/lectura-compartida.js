// One read shared by the requests that arrive together (17 Dec 2026, "the app feels slow"): the Pedidos tab opens with
// its list and four counters, and each one read all the orders of the business again. Requests for the same key within
// `ms` use the same read. Any change clears it, so nobody sees the orders as they were before their own change.

function crearLecturaCompartida({ ms = 2000, ahora = Date.now } = {}) {
  const lecturas = new Map(); // key -> { promesa, vence } ; vence is null while the read is running

  function leer(clave, cargar) {
    const actual = lecturas.get(clave);
    if (actual && (actual.vence === null || ahora() < actual.vence)) return actual.promesa;
    const nueva = { promesa: null, vence: null };
    nueva.promesa = Promise.resolve().then(cargar).then(
      (datos) => { nueva.vence = ahora() + ms; liberar(clave, nueva); return datos; },
      (error) => { if (lecturas.get(clave) === nueva) lecturas.delete(clave); throw error; } // an error is never shared later
    );
    lecturas.set(clave, nueva);
    return nueva.promesa;
  }

  // The orders don't stay in memory after their time.
  function liberar(clave, lectura) {
    const t = setTimeout(() => { if (lecturas.get(clave) === lectura) lecturas.delete(clave); }, ms);
    if (t.unref) t.unref();
  }

  // After a change: the next request reads again, even if a read started before the change is still running.
  const limpiar = () => lecturas.clear();

  return { leer, limpiar };
}

module.exports = { crearLecturaCompartida };
