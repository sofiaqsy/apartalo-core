// The texts must be exactly the ones the app showed before.
const f = require('../../core/services/fecha-lima');
const tz = { timeZone: 'America/Lima' };

test('the same texts as toLocaleString, over a year and around midnight in Lima', () => {
  for (let i = 0; i < 1500; i++) {
    const v = new Date(Date.UTC(2026, 0, 1, 4, 59, 58) + i * 21013000).toISOString(), d = new Date(v);
    expect(f.fechaLima(v)).toBe(d.toLocaleDateString('es-PE', tz));
    expect(f.horaLima(v)).toBe(d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', ...tz }));
    expect(f.fechaLimaDosCifras(v)).toBe(d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric', ...tz }));
    expect(f.fechaHoraLima(v)).toBe(d.toLocaleString('es-PE', tz));
  }
});

test('a date that is not a date does not break the list', () => {
  expect(f.fechaLima('x')).toBe(new Date('x').toLocaleDateString('es-PE', tz));
});
