// Compras de café of Salud: the app's plus the old compras sheet (General Manager, 15 Dec 2026). Invented names and amounts.
const { monthWithHistory, yearWithHistory, unirNombres } = require('../../core/services/compras-cafe');
const { leerDetalleAnio } = require('../../core/services/detalle-anio');

const hoja = [
  { purchase_date: '2025-12-31', total: '50.00', supplier_name: 'Ana' }, { purchase_date: '2026-02-01', total: '100.10', supplier_name: 'Ana Luz' },
  { purchase_date: '2026-02-28', total: 200.2, supplier_name: 'Beto' }, { purchase_date: '2026-03-31', total: null, supplier_name: 'Beto' },
];

test('the year adds the old sheet to each month, the total and the year before', () => {
  const y = yearWithHistory({ anio: 2026, datos_desde: { compras: '2026-03-05', banco: '2025-04-16' }, anterior: { compras: 0, ventas: 1 }, total: { compras: 30, ventas: 9 },
    meses: [{ mes: '2026-01-01', compras: 0 }, { mes: '2026-02-01', compras: 0 }, { mes: '2026-03-01', compras: 30 }] }, hoja);
  expect(y.meses.map(m => m.compras)).toEqual([0, 300.3, 30]);
  expect(y.total).toEqual({ compras: 330.3, ventas: 9 });
  expect(y.anterior).toEqual({ compras: 50, ventas: 1 });
  expect(y.datos_desde).toEqual({ compras: '2025-12-31', banco: '2025-04-16' });
});

test('the month and the one before, also in January; no sheet changes nothing', () => {
  const m = monthWithHistory({ mes: '2026-01-01', flujos: { compras: 5 }, anterior: { compras: 1 } }, hoja);
  expect([m.flujos.compras, m.anterior.compras]).toEqual([5, 51]);
  expect(monthWithHistory({ mes: '2026-02-01' }, hoja)).toEqual({ mes: '2026-02-01' });
  expect(yearWithHistory({ anio: 2026 }, hoja)).toEqual({ anio: 2026 });
  expect(monthWithHistory({ mes: '2026-02-01', flujos: { compras: 5 }, anterior: null }, [])).toEqual({ mes: '2026-02-01', flujos: { compras: 5 }, anterior: null });
});

test('a short name joins the longer one only when it can be nobody else', () => {
  const u = (...n) => unirNombres(n.map(nombre => ({ nombre, amount: 1 }))).map(x => x.nombre);
  expect(u('Ana Luz', 'Ana Luz Rojas', 'Ana Luz Rojas Paz')).toEqual(['Ana Luz Rojas Paz', 'Ana Luz Rojas Paz', 'Ana Luz Rojas Paz']);
  expect(u('Ana Luz', 'Ana Luz Rojas', 'Ana Luz Vega')).toEqual(['Ana Luz', 'Ana Luz Rojas', 'Ana Luz Vega']);
  expect(u('Ana', 'Ana Luz')).toEqual(['Ana', 'Ana Luz']);
  expect(u('Ana Café', 'Ana Díaz')).toEqual(['Ana Café', 'Ana Díaz']);
});

test('the detail adds up to the new total, one line per supplier', async () => {
  const year = yearWithHistory({ anio: 2026, total: { compras: 30 }, meses: [{ mes: '2026-02-01', compras: 0 }] }, hoja);
  const filas = { purchases: [{ id: 1, total: 30, farmer_id: 'p' }], parties: [{ id: 'p', name: 'Ana Luz Rojas' }] };
  const d = await leerDetalleAnio({ db: async p => ({ ok: true, data: filas[p.split('?')[0]] || [] }), farmId: 'f', year, historia: hoja });
  expect(d.compras).toEqual([{ nombre: 'Beto', monto: 200.2 }, { nombre: 'Ana Luz Rojas', monto: 130.1 }]);
});
