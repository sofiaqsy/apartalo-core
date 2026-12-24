// The customer tracking page shows the same information as the order in the app (24 Dec 2026).
// Invented data only.
const { estadoToStep, destinoPublico } = require('../../routes/track-router')._test;

describe('track page: same steps as the app', () => {
  test.each([
    ['PENDIENTE', 0], ['CONFIRMADO', 1], ['EN_PREPARACION', 2], ['ENVIADO', 3], ['ENTREGADO', 4], ['COMPLETADO', 4],
  ])('%s is step %i', (estado, paso) => expect(estadoToStep(estado)).toBe(paso));

  test('an order sent is no longer shown as Pendiente', () => {
    expect(estadoToStep('ENVIADO')).toBeGreaterThan(0);
  });
});

describe('track page: where the order goes', () => {
  const base = {
    tipoEnvio: 'NACIONAL', direccion: 'Av. Inventada 100', ciudad: 'Lima', departamento: 'Lima',
    telefono: '51900000001', referencia: 'Puerta azul',
  };

  test('national with an agency shows the agency, as in the app', () => {
    const d = destinoPublico({
      ...base, empresaEnvio: 'Courier Prueba', agenciaEnvio: 'Sede Centro',
      agenciaDireccion: 'Jr. Ficticio 200', agenciaCiudad: 'Cercado, Lima',
    });
    expect(d.nombre).toBe('Courier Prueba · Sede Centro');
    expect(d.direccion).toBe('Jr. Ficticio 200');
    expect(d.ciudad).toBe('Cercado, Lima');
    expect(d.telefono).toBe('+51 900 000 001');
  });

  test('without an agency it shows the address', () => {
    const d = destinoPublico(base);
    expect(d.nombre).toBe('');
    expect(d.direccion).toBe('Av. Inventada 100');
    expect(d.ciudad).toBe('Lima, Lima');
  });
});
