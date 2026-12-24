const { coincide, sugerirAgencias, buscarAgencias, precioShalom, nuevaDireccionEnvio } = require('../../core/services/entrega');

const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AG = [
  { id: U(1), name: 'Agencia Centro', department: 'Lima', city: 'Lima', district: 'Cercado Lima', address: 'Jr. Uno 100', lat: -12.05, lng: -77.04 },
  { id: U(2), name: 'Agencia Norte', department: 'Lima', city: 'Lima', district: 'Comas', address: 'Av. Dos 200', lat: -11.92, lng: -77.04 },
  { id: U(3), name: 'Agencia Sur', department: 'Lima', city: 'Lima', district: 'Villa el Salvador', address: 'Av. Tres 300', lat: -12.20, lng: -76.95 },
  { id: U(4), name: 'Agencia Breña', department: 'Lima', city: 'Lima', district: 'Breña', address: 'Av. Cuatro 400', lat: -12.06, lng: -77.05 },
  { id: U(5), name: 'Agencia Huancayo', department: 'Junin', city: 'Huancayo', district: 'Huancayo', address: 'Calle Cinco', lat: -12.07, lng: -75.21 },
  { id: U(6), name: 'Agencia Cerrada', department: 'Lima', city: 'Lima', district: 'Cercado Lima', address: 'X', lat: -12.05, lng: -77.04, is_active: false },
];

describe('coincide', () => {
  test('ignores accents and capitals, and a part matches', () => {
    expect(coincide('Lima', 'Cercado Lima')).toBe(true);
    expect(coincide('BREÑA', 'brena')).toBe(true);
    expect(coincide('Comas', 'Ate')).toBe(false);
    expect(coincide('', 'Lima')).toBe(false);
  });
});

describe('sugerirAgencias', () => {
  test('nearest first, only the department, never a closed one', () => {
    const r = sugerirAgencias(AG, { distrito: 'Lima', departamento: 'Lima' });
    expect(r.map(a => a.nombre)).toEqual(['Agencia Centro', 'Agencia Breña', 'Agencia Norte']);
    expect(r[0].distanciaKm).toBe(0);
    expect(r.find(a => a.nombre === 'Agencia Cerrada')).toBeUndefined();
  });
  test('another department', () => {
    expect(sugerirAgencias(AG, { distrito: 'Huancayo', departamento: 'Junín' }).map(a => a.nombre)).toEqual(['Agencia Huancayo']);
  });
});

describe('buscarAgencias', () => {
  test('by words in any field, 20 per page', () => {
    expect(buscarAgencias(AG, 'comas').agencias.map(a => a.nombre)).toEqual(['Agencia Norte']);
    expect(buscarAgencias(AG, 'av lima').agencias.length).toBe(3);
    const r = buscarAgencias(AG, '', 1, 2);
    expect(r.agencias.length).toBe(2);
    expect(r.hayMas).toBe(true);
  });
});

describe('precioShalom (from Villa Rica, read on shalom.com.pe/tarifas 24 Dec 2026)', () => {
  test('Lima: a box that fits L costs the L price, 1 day', () => {
    expect(precioShalom({ pesoKg: 1.2, caja: { largo: 20, ancho: 20, alto: 40 } }, 'Lima'))
      .toMatchObject({ precio: 20, talla: 'L', dias: 1, segun: 'caja' });
  });
  test('Lima Otra medida: the biggest of L, kg and m3 (90 x 90 x 90 costs S/ 169, as Shalom shows)', () => {
    expect(precioShalom({ pesoKg: 3.6, caja: { largo: 90, ancho: 90, alto: 90 } }, 'lima').precio).toBe(169);
    expect(precioShalom({ pesoKg: 1, caja: { largo: 60, ancho: 60, alto: 60 } }, 'Lima').precio).toBe(50);
    expect(precioShalom({ pesoKg: 40, caja: { largo: 50, ancho: 40, alto: 30 } }, 'Lima').precio).toBe(40);
  });
  test('Lima without a box uses the weight (3.6 kg is M, S/ 14)', () => {
    expect(precioShalom({ pesoKg: 3.6 }, 'Lima')).toMatchObject({ precio: 14, talla: 'M', segun: 'peso' });
    expect(precioShalom({ pesoKg: 0.4 }, 'Lima')).toMatchObject({ precio: 10, talla: 'XS' });
  });
  test('Arequipa: 3 days, L S/ 26, 60 cm box S/ 74', () => {
    expect(precioShalom({ pesoKg: 1.2, caja: { largo: 20, ancho: 20, alto: 40 } }, 'Arequipa')).toMatchObject({ precio: 26, dias: 3 });
    expect(precioShalom({ pesoKg: 1, caja: { largo: 60, ancho: 60, alto: 60 } }, 'Arequipa').precio).toBe(74);
  });
  test('a destination not checked yet has no price, and says why', () => {
    const r = precioShalom({ pesoKg: 1 }, 'Cusco');
    expect(r.precio).toBeNull();
    expect(r.motivo).toMatch(/Cusco/);
  });
  test('nothing known', () => {
    expect(precioShalom({}, 'Lima').precio).toBeNull();
  });
});

describe('nuevaDireccionEnvio', () => {
  const actual = { line1: 'Av. Uno 1', city: 'Lima', department: 'Lima', tipo: 'LOCAL', courier: '', agency: '' };
  test('Nacional keeps the address and saves the agency and package', () => {
    const r = nuevaDireccionEnvio(actual, { tipo: 'nacional', agencia: AG[0], paquete: { pesoKg: 3.6 } });
    expect(r).toMatchObject({ line1: 'Av. Uno 1', tipo: 'NACIONAL', courier: 'Shalom', agency: 'Agencia Centro', agency_id: U(1), agency_district: 'Cercado Lima', package: { pesoKg: 3.6 } });
  });
  test('back to Local removes the agency', () => {
    const nac = nuevaDireccionEnvio(actual, { tipo: 'NACIONAL', agencia: AG[0] });
    const r = nuevaDireccionEnvio(nac, { tipo: 'LOCAL' });
    expect(r.agency).toBe('');
    expect(r.agency_id).toBeUndefined();
    expect(r.line1).toBe('Av. Uno 1');
  });
  test('Nacional without agency, or an unknown type, is refused', () => {
    expect(() => nuevaDireccionEnvio(actual, { tipo: 'NACIONAL' })).toThrow('agencia');
    expect(() => nuevaDireccionEnvio(actual, { tipo: 'X' })).toThrow();
  });
});

describe('what each Shalom agency receives (Shalom Pro, 24 Dec 2026)', () => {
  const { recibePaquete } = require('../../core/services/entrega');
  const micro = { id: 'm', name: 'Agencia Micro', department: 'Lima', district: 'Lima', lat: -12.06, lng: -77.04, shalom_type: 'MICRO' };
  const mediana = { id: 'd', name: 'Agencia Mediana', department: 'Lima', district: 'Lima', lat: -12.07, lng: -77.05, shalom_type: 'MEDIANA' };
  const sinTipo = { id: 's', name: 'Agencia Sin Tipo', department: 'Lima', district: 'Lima', lat: -12.08, lng: -77.06, shalom_type: null };
  const cubo90 = { pesoKg: 3.6, caja: { largo: 90, ancho: 90, alto: 90 } };

  test('a Micro agency receives up to 25 kg / 0.12 m3', () => {
    expect(recibePaquete(micro, { pesoKg: 3.6, caja: null })).toBe(true);
    expect(recibePaquete(micro, cubo90)).toBe(false);
    expect(recibePaquete(micro, { pesoKg: 30, caja: null })).toBe(false);
    expect(recibePaquete(mediana, cubo90)).toBe(true);
  });

  test('no type or no package: unknown, never hidden', () => {
    expect(recibePaquete(sinTipo, cubo90)).toBeNull();
    expect(recibePaquete(micro, null)).toBeNull();
  });

  test('the suggestions and the search leave out agencies too small for the package', () => {
    const ag = [micro, mediana, sinTipo];
    expect(sugerirAgencias(ag, { distrito: 'Lima', departamento: 'Lima' }, 3, cubo90).map(a => a.nombre)).toEqual(['Agencia Mediana', 'Agencia Sin Tipo']);
    expect(sugerirAgencias(ag, { distrito: 'Lima', departamento: 'Lima' }, 3).length).toBe(3);
    expect(buscarAgencias(ag, 'agencia', 1, 20, cubo90).agencias.map(a => a.nombre)).toEqual(['Agencia Mediana', 'Agencia Sin Tipo']);
    const m = sugerirAgencias(ag, { distrito: 'Lima', departamento: 'Lima' }, 3).find(a => a.id === 'm');
    expect(m.recibeHasta).toBe('hasta 25 kg / 0.12 m³');
    const sin = sugerirAgencias(ag, { distrito: 'Lima', departamento: 'Lima' }, 3).find(a => a.id === 'd').distanciaKm;
    const con = sugerirAgencias(ag, { distrito: 'Lima', departamento: 'Lima' }, 3, cubo90).find(a => a.id === 'd').distanciaKm;
    expect(con).toBe(sin);
  });

  test('saving refuses an agency that cannot receive the package', () => {
    expect(() => nuevaDireccionEnvio({}, { tipo: 'NACIONAL', agencia: micro, paquete: cubo90 })).toThrow(/recibe hasta 25 kg/);
    expect(nuevaDireccionEnvio({}, { tipo: 'NACIONAL', agencia: mediana, paquete: cubo90 }).agency).toBe('Agencia Mediana');
  });
});
