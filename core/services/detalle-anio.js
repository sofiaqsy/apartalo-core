/**
 * Salud → Año: what is inside each result (General Manager, 15 Dec 2026, on Inversiones pagadas: "this are all the
 * gastos of finca?", then "add that detail in each result").
 *
 * The rules, here and not in the database or the page:
 *  - Every detail adds up to its result. What can't be explained is shown as 'Sin detalle', never hidden.
 *  - Gastos operativos: by cost centre (the coffee business, the finca, the buildings), then by category.
 *  - Inversiones pagadas: buildings apart from the finca's road and works, and from its machines. They are payments of
 *    the year, as the result is (finance_health_flows).
 *  - 'La finca en el año' is a new line: its running gastos plus its own investments, without the buildings (the house,
 *    the local and the cafetería are not a cost of growing coffee). It repeats money that other lines already count, so
 *    it is never added to them.
 *  - The cost of sales and the profit are the ones of Estados (yearWithStatements, estados-financieros.js).
 *  - Where a line is made of records (gastos, inversiones, compras, aportes), it carries `registros`, one by one, the
 *    newest first (General Manager, 15 Dec 2026: "add the detail in all sections too"). A line that is a calculation has none.
 * A line is { nombre, monto } in soles, { nombre, kg } or { nombre, pct }; `partes` are the lines inside it.
 */
const { delAnio, unirNombres } = require('./compras-cafe');

const n0 = v => Number(v) || 0;
const cents = v => Math.round((n0(v) + Number.EPSILON) * 100) / 100;
const menos = v => cents(0 - cents(v)); // never −0
const suma = (xs, f = x => x.monto) => cents(xs.reduce((s, x) => s + n0(f(x)), 0));

// The lines plus 'Sin detalle' when they do not add up to the result.
function cuadrar(total, lineas) {
  const falta = cents(n0(total) - suma(lineas));
  return Math.abs(falta) >= 0.01 ? [...lineas, { nombre: 'Sin detalle', monto: falta }] : lineas;
}

// Rows added up by a name, the biggest first.
function agrupar(filas, nombreDe, montoDe = f => f.amount) {
  const g = new Map();
  for (const f of filas) g.set(nombreDe(f), n0(g.get(nombreDe(f))) + n0(montoDe(f)));
  return [...g].map(([nombre, monto]) => ({ nombre, monto: cents(monto) })).sort((a, b) => b.monto - a.monto);
}

const CENTROS = { coffee: 'Negocio de café', farm: 'Finca', venue: 'Casa, local y cafetería' };
const centro = e => CENTROS[e.cost_centre] || 'Sin centro de costo';

function grupoInversion(e) {
  if (e.cost_centre === 'venue') return 'Construcción de casa, local y cafetería';
  if (e.cost_centre === 'farm') return e.category === 'Construcción' ? 'Carretera y obras de la finca' : 'Máquinas de la finca';
  return 'Equipos del negocio de café';
}

// What a record was for. A gasto that came from the old sheet starts with the sheet's own label ('Finca · …'), which
// is not the group it is in today, so the label is left out.
function descripcion(f) {
  const t = String(f.description || '').trim(), i = t.indexOf(' · ');
  return (f.source === 'import' && i > 0 ? t.slice(i + 3).trim() : t) || f.category || 'Sin descripción';
}

const ESTADOS = { cherry: 'Cerezo', parchment: 'Pergamino', green: 'Café verde', roasted: 'Café tostado' };
const textoCompra = c => [ESTADOS[c.coffee_state] || 'Café', n0(c.kg) ? `${n0(c.kg).toLocaleString('en-US', { maximumFractionDigits: 1 })} kg` : 'sin kilos'].join(' · ');

// Rows by a name, each with its records, the newest first. The records add up to their line.
function conRegistros(filas, nombreDe) {
  return agrupar(filas, nombreDe).map(g => ({ ...g, registros: filas.filter(f => nombreDe(f) === g.nombre)
    .map(f => ({ fecha: f.fecha || null, descripcion: descripcion(f), monto: cents(f.amount) }))
    .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))) }));
}

// filas with their parts inside: by group, then by category. The records go in the last level.
function enGrupos(filas, grupoDe, parteDe) {
  return agrupar(filas, grupoDe).map(g => {
    const partes = conRegistros(filas.filter(f => grupoDe(f) === g.nombre), parteDe);
    return partes.length > 1 ? { ...g, partes } : { ...g, registros: partes[0].registros };
  });
}

// `year`: the answer of healthYear (or of yearFromBank when the costs can't be read). `datos`: gastos and inversiones
// ({ amount, category, cost_centre }), compras ({ amount, nombre }), aportes ({ amount, contributor }), all with fecha, description and source.
// `depreciacion`: [{ nombre, monto }] of the year, or null.
function detalleAnio(year, datos, depreciacion = null) {
  const t = year.total || {}, k = year.costos || {}, meses = year.meses || [];
  const d = {};
  const poner = (clave, total, lineas) => { const l = cuadrar(total, lineas); if (l.length) d[clave] = l; };
  const entro = suma(meses, m => m.entro), salio = suma(meses, m => m.salio), prestamos = n0(t.prestamos_recibidos);

  poner('ingresos', t.ventas, [{ nombre: 'Entró al banco', monto: entro }, { nombre: 'Aportes de los dueños', monto: menos(t.aportes) },
    ...(prestamos ? [{ nombre: 'Préstamos recibidos', monto: menos(prestamos) }] : [])]);
  poner('compras', t.compras, conRegistros(datos.compras, c => c.nombre));
  poner('gastos_operativos', t.gastos_operativos, enGrupos(datos.gastos, centro, e => e.category));
  poner('inversiones', t.inversiones, conRegistros(datos.inversiones, grupoInversion));
  poner('aportes', t.aportes, conRegistros(datos.aportes, a => a.contributor));

  const finca = [...agrupar(datos.gastos.filter(e => e.cost_centre === 'farm'), () => 'Gastos de funcionamiento')
    .map(g => ({ ...g, partes: conRegistros(datos.gastos.filter(e => e.cost_centre === 'farm'), e => e.category) })),
  ...conRegistros(datos.inversiones.filter(e => e.cost_centre === 'farm'), grupoInversion)];
  if (finca.length) Object.assign(d, { finca, finca_total: suma(finca) });

  poner('flujo_operativo', t.flujo_operativo, [{ nombre: 'Entró al banco', monto: entro }, { nombre: 'Salió del banco', monto: menos(salio) },
    { nombre: 'Inversiones pagadas', monto: cents(t.inversiones) }, { nombre: 'Aportes de los dueños', monto: menos(t.aportes) }]);
  poner('flujo_libre', t.flujo_libre, [{ nombre: 'Flujo de caja operativo', monto: cents(t.flujo_operativo) }, { nombre: 'Inversiones pagadas', monto: menos(t.inversiones) }]);
  if (n0(t.kg_verde_tostado) > 0) {
    d.rendimiento = [{ nombre: 'Café verde que entró a la tostadora', kg: n0(t.kg_verde_tostado) }, { nombre: 'Café tostado que salió', kg: n0(t.kg_tostado) },
      { nombre: 'Peso perdido al tostar', kg: cents(n0(t.kg_verde_tostado) - n0(t.kg_tostado)) }];
  }

  if (k.costo_ventas === null || k.costo_ventas === undefined) return d;
  const c = k.costo_partes || {}, ingresosCon = { nombre: 'Ingresos del año', monto: cents(k.ventas) };
  poner('costo_ventas', k.costo_ventas, [{ nombre: 'Compras de café', monto: cents(c.compras) }, { nombre: 'Gastos de la finca (nuestro café)', monto: cents(c.finca) },
    { nombre: 'Gastos que van al café (transporte, combustible, gas, luz, tostador y empaque)', monto: cents(c.gastos_al_costo) },
    { nombre: 'Café verde que queda', monto: menos(c.queda_verde) }, { nombre: 'Pergamino que queda', monto: menos(c.queda_pergamino) }].filter(l => l.monto));
  d.utilidad_bruta = [ingresosCon, { nombre: 'Costo de ventas', monto: menos(k.costo_ventas) }];
  d.margen_bruto = [{ nombre: 'Utilidad bruta', monto: cents(k.utilidad_bruta) }, ingresosCon];
  d.ebitda = [{ nombre: 'Utilidad bruta', monto: cents(k.utilidad_bruta) },
    { nombre: 'Gastos operativos que no van al costo del café', monto: cents(k.ebitda - k.utilidad_bruta) }];
  if (k.utilidad_operativa === null || k.utilidad_operativa === undefined) return d;
  if (depreciacion) poner('depreciacion', k.depreciacion, depreciacion.filter(x => x.monto));
  d.utilidad_operativa = [{ nombre: 'EBITDA', monto: cents(k.ebitda) }, { nombre: 'Depreciación', monto: menos(k.depreciacion) }];
  d.margen_operativo = [{ nombre: 'Utilidad operativa', monto: cents(k.utilidad_operativa) }, ingresosCon];
  d.utilidad_antes_impuestos = [{ nombre: 'Utilidad operativa', monto: cents(k.utilidad_operativa) }, { nombre: 'Intereses', monto: menos(k.intereses) }];
  const a = k.activos || {};
  const activos = { nombre: 'Activos de la empresa', monto: cents(a.total), partes: [{ nombre: 'Banco', monto: cents(a.banco) },
    { nombre: 'Café verde', monto: cents(a.cafe_verde) }, { nombre: 'Camioneta y máquinas', monto: cents(a.activos_fijos) }] };
  d.roa_antes_impuestos = [{ nombre: 'Utilidad antes de impuestos', monto: cents(k.utilidad_antes_impuestos) }, activos];
  if (k.utilidad_neta === null || k.utilidad_neta === undefined) return d;
  const s = year.supuestos || {}, neta = { nombre: 'Utilidad neta', monto: cents(k.utilidad_neta) };
  if (s.regimen && s.regimen !== 'nrus') {
    d.impuesto_renta = [s.regimen === 'rer' ? ingresosCon : { nombre: 'Utilidad antes de impuestos', monto: cents(k.utilidad_antes_impuestos) }, { nombre: 'Tasa', pct: n0(s.tasa_renta) }];
  }
  d.utilidad_neta = [{ nombre: 'Utilidad antes de impuestos', monto: cents(k.utilidad_antes_impuestos) }, { nombre: 'Impuesto a la renta', monto: menos(k.impuesto_renta) }];
  d.roa = [neta, activos];
  const p = year.patrimonio;
  if (p) d.roe = [neta, { nombre: 'Patrimonio inicial', monto: cents(p.total), partes: [{ nombre: 'Capital', monto: cents(p.capital) }, { nombre: 'Resultados acumulados', monto: cents(p.resultados) }] }];
  if (k.valor_empresa !== null && k.valor_empresa !== undefined) d.valor_empresa = [{ nombre: 'EBITDA del año', monto: cents(k.ebitda) }, { nombre: 'Múltiplo', veces: n0(s.multiplo) }];
  return d;
}

// Reads the year's records with the person's own login (the route checked the owner) and returns detalleAnio.
// `historia`: the old compras sheet (compras-cafe.js), or nothing when it could not be read.
async function leerDetalleAnio({ db, farmId, year, depreciacion, historia = [] }) {
  if (!year || !year.total) return null;
  const desde = `${year.anio}-01-01`, hasta = String(year.hasta || `${year.anio}-12-31`).slice(0, 10), pagina = 1000;
  const leer = async (tabla, filtros) => {
    const todo = [];
    for (let offset = 0; ; offset += pagina) {
      const r = await db(`${tabla}?${new URLSearchParams({ business_id: `eq.${farmId}`, order: 'id', ...filtros, limit: String(pagina), offset: String(offset) })}`);
      if (!r.ok || !Array.isArray(r.data)) throw new Error(`No se pudo leer ${tabla}`);
      todo.push(...r.data);
      if (r.data.length < pagina) return todo;
    }
  };
  const entre = c => `(${c}.gte.${desde},${c}.lte.${hasta})`;
  const [gastos, inversion, pagos, compras, aportes] = await Promise.all([
    leer('expenses', { select: 'id,amount,category,cost_centre,expense_date,description,source', status: 'eq.recorded', is_investment: 'is.false', and: entre('expense_date') }),
    leer('expenses', { select: 'id,category,cost_centre,description,source', is_investment: 'is.true' }),
    leer('payments', { select: 'id,amount,expense_id,payment_date', status: 'eq.recorded', direction: 'eq.out', expense_id: 'not.is.null', and: entre('payment_date') }),
    leer('purchases', { select: 'id,total,farmer_id,buyer_id,purchase_date,kg,coffee_state', status: 'neq.cancelled', and: entre('purchase_date') }),
    leer('capital_contributions', { select: 'id,amount,contributor,contribution_date,description', status: 'neq.cancelled', and: entre('contribution_date') }),
  ]);
  const ids = [...new Set(compras.map(c => c.farmer_id || c.buyer_id).filter(Boolean))], personas = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    for (const p of await leer('parties', { select: 'id,name', id: `in.(${ids.slice(i, i + 80).map(x => `"${x}"`).join(',')})` })) personas.set(p.id, p.name);
  }
  const deInversion = new Map(inversion.map(e => [e.id, e]));
  return detalleAnio(year, {
    gastos: gastos.map(e => ({ ...e, fecha: e.expense_date })),
    inversiones: pagos.filter(p => deInversion.has(p.expense_id)).map(p => ({ ...deInversion.get(p.expense_id), amount: p.amount, fecha: p.payment_date })),
    compras: unirNombres([...compras.filter(c => c.total !== null).map(c => ({ amount: c.total, nombre: personas.get(c.farmer_id || c.buyer_id) || 'Sin proveedor', fecha: c.purchase_date, description: textoCompra(c) })),
      ...delAnio(historia, year.anio).map(h => ({ amount: h.total, nombre: h.supplier_name || 'Sin proveedor', fecha: h.purchase_date, description: textoCompra(h) }))]),
    aportes: aportes.map(a => ({ ...a, fecha: a.contribution_date, description: a.description || 'Aporte' })),
  }, depreciacion);
}

module.exports = { detalleAnio, leerDetalleAnio, grupoInversion, cuadrar };
