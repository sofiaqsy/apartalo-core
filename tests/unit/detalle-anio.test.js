// Salud → Año: what is inside each result (General Manager, 15 Dec 2026). Invented amounts.
const { detalleAnio, leerDetalleAnio } = require('../../core/services/detalle-anio');

const year = {
  anio: 2026, hasta: '2026-12-15', supuestos: { regimen: 'mype', tasa_renta: 10, multiplo: 4 }, patrimonio: { capital: 800, resultados: 200, total: 1000 },
  total: { ventas: 900, aportes: 100, prestamos_recibidos: 0, compras: 300, gastos_operativos: 150, inversiones: 70, flujo_operativo: 370, flujo_libre: 300, kg_verde_tostado: 100, kg_tostado: 82 },
  meses: [{ entro: 400, salio: 200 }, { entro: 600, salio: 400 }],
  costos: { costo_ventas: 210, ventas: 900, costo_partes: { compras: 300, finca: 90, gastos_al_costo: 20, queda_verde: 150, queda_pergamino: 50 }, utilidad_bruta: 690, ebitda: 650, depreciacion: 40, utilidad_operativa: 610, intereses: 0, utilidad_antes_impuestos: 610,
    impuesto_renta: 61, utilidad_neta: 549, valor_empresa: 2600, activos: { total: 500, banco: 100, cafe_verde: 150, activos_fijos: 250 } },
};
const datos = {
  gastos: [{ amount: 60, category: 'Gas', cost_centre: 'coffee' }, { amount: 50, category: 'Insumos', cost_centre: 'farm' }, { amount: '40.00', category: 'Mano de obra', cost_centre: 'farm' }],
  inversiones: [{ amount: 45, category: 'Construcción', cost_centre: 'venue' }, { amount: 15, category: 'Construcción', cost_centre: 'farm' }, { amount: 10, category: 'Finca', cost_centre: 'farm' }],
  compras: [{ amount: 100, nombre: 'Ana' }, { amount: 200, nombre: 'Beto' }], aportes: [{ amount: 100, contributor: 'Carla' }],
};
const total = l => Math.round(100 * l.reduce((s, x) => s + x.monto, 0)) / 100;

test('every detail in soles adds up to its result', () => {
  const d = detalleAnio(year, datos, [{ nombre: 'Tostadora', monto: 40 }]);
  const t = year.total, k = year.costos;
  for (const [clave, v] of Object.entries({ ingresos: t.ventas, compras: t.compras, gastos_operativos: t.gastos_operativos, inversiones: t.inversiones, aportes: t.aportes,
    flujo_operativo: t.flujo_operativo, flujo_libre: t.flujo_libre, costo_ventas: k.costo_ventas, utilidad_bruta: k.utilidad_bruta, ebitda: k.ebitda, depreciacion: k.depreciacion,
    utilidad_operativa: k.utilidad_operativa, utilidad_antes_impuestos: k.utilidad_antes_impuestos, utilidad_neta: k.utilidad_neta })) {
    expect([clave, total(d[clave])]).toEqual([clave, v]);
    expect(d[clave].some(x => x.nombre === 'Sin detalle')).toBe(false);
  }
  expect(d.costo_ventas.map(x => x.monto)).toEqual([300, 90, 20, -150, -50]);
  expect(Object.is(d.utilidad_antes_impuestos[1].monto, 0)).toBe(true);
});

test('gastos by centre and category; inversiones keep the buildings apart from the finca', () => {
  const d = detalleAnio(year, datos);
  expect(d.gastos_operativos.map(x => [x.nombre, x.monto, (x.partes || []).map(p => [p.nombre, p.monto])])).toEqual([
    ['Finca', 90, [['Insumos', 50], ['Mano de obra', 40]]], ['Negocio de café', 60, []]]);
  expect(d.inversiones.map(x => [x.nombre, x.monto])).toEqual([['Construcción de casa, local y cafetería', 45], ['Carretera y obras de la finca', 15], ['Máquinas de la finca', 10]]);
  expect(d.finca.map(x => x.monto)).toEqual([90, 15, 10]);
  expect(d.finca_total).toBe(115);
});

test('each part of inversiones brings its records, the newest first, and they add up to the part', () => {
  const obra = { category: 'Construcción', cost_centre: 'venue' };
  const d = detalleAnio(year, { ...datos, inversiones: [{ ...obra, amount: 20, fecha: '2026-02-01', description: 'Finca · Piso · primera parte', source: 'import' },
    { ...obra, amount: '25.00', fecha: '2026-05-01', description: 'Mesas · dos', source: 'phone form' }, { amount: 25, category: 'Finca', cost_centre: 'farm', fecha: '2026-03-01', description: ' ', source: 'import' }] });
  expect(d.inversiones[0].registros).toEqual([{ fecha: '2026-05-01', descripcion: 'Mesas · dos', monto: 25 }, { fecha: '2026-02-01', descripcion: 'Piso · primera parte', monto: 20 }]);
  expect(d.inversiones[1].registros).toEqual([{ fecha: '2026-03-01', descripcion: 'Finca', monto: 25 }]);
  for (const g of d.inversiones) expect(total(g.registros)).toBe(g.monto);
  expect(d.finca.find(g => g.nombre === 'Máquinas de la finca').registros).toHaveLength(1);
});

test('every line made of records brings them, and they add up to the line', () => {
  const d = detalleAnio(year, datos);
  const hojas = [...d.gastos_operativos, ...d.finca, ...d.inversiones, ...d.compras, ...d.aportes].flatMap(g => g.partes || [g]);
  expect(hojas).toHaveLength(13);
  for (const g of hojas) expect([g.nombre, total(g.registros)]).toEqual([g.nombre, g.monto]);
  for (const k of ['ingresos', 'flujo_operativo', 'costo_ventas', 'ebitda']) expect(d[k].some(x => x.registros)).toBe(false);
});

test('what does not add up is said, and a year without records has no invented lines', () => {
  expect(detalleAnio(year, { ...datos, compras: [{ amount: 250, nombre: 'Ana' }] }).compras).toContainEqual({ nombre: 'Sin detalle', monto: 50 });
  const d = detalleAnio({ anio: 2025, total: { ventas: 100, aportes: 0 }, meses: [{ entro: 100, salio: 0 }] }, { gastos: [], inversiones: [], compras: [], aportes: [] });
  expect(d.gastos_operativos).toBeUndefined();
  expect(d.finca).toBeUndefined();
  expect(d.costo_ventas).toBeUndefined();
});

test('reads the year until its last day, and only the payments of inversiones', async () => {
  const tablas = { payments: [{ id: 1, amount: 70, expense_id: 'I', payment_date: '2026-04-02' }, { id: 2, amount: 9, expense_id: 'G' }], purchases: [{ id: 1, total: 300, farmer_id: 'p', purchase_date: '2026-03-04', kg: '1020.50', coffee_state: 'parchment' }, { id: 2, total: null, farmer_id: 'p' }], parties: [{ id: 'p', name: 'Ana' }],
    capital_contributions: [{ id: 1, amount: 100, contributor: 'Carla', contribution_date: '2026-06-01', description: null }] };
  const urls = [];
  const db = async p => { const u = decodeURIComponent(p); urls.push(u); const t = u.split('?')[0];
    return { ok: true, data: t === 'expenses' ? (u.includes('is_investment=is.true') ? [{ id: 'I', category: 'Finca', cost_centre: 'farm', description: 'Motor nuevo', source: 'phone form' }] : [{ id: 'G', amount: 150, category: 'Gas', cost_centre: 'coffee', expense_date: '2026-02-03', description: '', source: 'import' }]) : tablas[t] }; };
  const d = await leerDetalleAnio({ db, farmId: 'f', year });
  expect(d.inversiones).toEqual([{ nombre: 'Máquinas de la finca', monto: 70, registros: [{ fecha: '2026-04-02', descripcion: 'Motor nuevo', monto: 70 }] }]);
  expect(d.compras).toEqual([{ nombre: 'Ana', monto: 300, registros: [{ fecha: '2026-03-04', descripcion: 'Pergamino · 1,020.5 kg', monto: 300 }] }]);
  expect(d.aportes[0].registros).toEqual([{ fecha: '2026-06-01', descripcion: 'Aporte', monto: 100 }]);
  expect(d.gastos_operativos).toEqual([{ nombre: 'Negocio de café', monto: 150, registros: [{ fecha: '2026-02-03', descripcion: 'Gas', monto: 150 }] }]);
  expect(urls.every(u => u.includes('business_id=eq.f'))).toBe(true);
  expect(urls.join(' ')).toMatch(/payment_date.gte.2026-01-01,payment_date.lte.2026-12-15/);
  await expect(leerDetalleAnio({ db: async () => ({ ok: false }), farmId: 'f', year })).rejects.toThrow();
});
