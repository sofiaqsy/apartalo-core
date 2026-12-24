const { numeroPositivo, camposPaquete, paqueteApi, tallaShalom, estimarPaquete } = require('../../core/services/paquete');

describe('numeroPositivo', () => {
  test('reads comma and dot, refuses empty, zero and negative', () => {
    expect(numeroPositivo('1,2')).toBe(1.2);
    expect(numeroPositivo(' 20 ')).toBe(20);
    expect(numeroPositivo('')).toBeNull();
    expect(numeroPositivo('0')).toBeNull();
    expect(numeroPositivo(-3)).toBeNull();
    expect(numeroPositivo('abc')).toBeNull();
    expect(numeroPositivo(900, 500)).toBe(500);
  });
});

describe('camposPaquete', () => {
  test('only the keys that came in', () => {
    expect(camposPaquete({ pesoKg: '1,2' })).toEqual({ package_weight_kg: 1.2 });
    expect(camposPaquete({})).toEqual({});
  });
  test('an empty field clears it', () => {
    expect(camposPaquete({ cajaLargo: '', cajaAncho: '20', cajaAlto: null }))
      .toEqual({ box_length_cm: null, box_width_cm: 20, box_height_cm: null });
  });
  test('api answer turns numeric strings into numbers', () => {
    expect(paqueteApi({ package_weight_kg: '1.200', box_length_cm: '20.0', box_width_cm: null, box_height_cm: '40.0' }))
      .toEqual({ pesoKg: 1.2, cajaLargo: 20, cajaAncho: null, cajaAlto: 40 });
  });
});

describe('tallaShalom', () => {
  test('the smallest size that fits, any side order', () => {
    expect(tallaShalom({ pesoKg: 0.2, largo: 10, ancho: 15, alto: 10 })).toBe('XXS');
    expect(tallaShalom({ pesoKg: 3, largo: 20, ancho: 24, alto: 30 })).toBe('M');
    expect(tallaShalom({ pesoKg: 1.2, largo: 20, ancho: 20, alto: 40 })).toBe('L');
  });
  test('too heavy or too big is Otra medida', () => {
    expect(tallaShalom({ pesoKg: 11, largo: 10, ancho: 10, alto: 10 })).toBe('Otra medida');
    expect(tallaShalom({ pesoKg: 1, largo: 60, ancho: 60, alto: 60 })).toBe('Otra medida');
  });
  test('no box, no size', () => {
    expect(tallaShalom({ pesoKg: 1 })).toBeNull();
  });
});

describe('estimarPaquete', () => {
  const maceta = { nombre: 'Planta A – Maceta #15', pesoKg: 1.2, cajaLargo: 20, cajaAncho: 20, cajaAlto: 40 };

  test('one unit: its own box', () => {
    const p = estimarPaquete([{ ...maceta, cantidad: 1 }]);
    expect(p).toMatchObject({ unidades: 1, pesoKg: 1.2, volumenM3: 0.016, caja: { largo: 20, ancho: 20, alto: 40 }, talla: 'L', completo: true });
  });

  test('three units: weight adds up and the box grows', () => {
    const p = estimarPaquete([{ ...maceta, cantidad: 3 }]);
    expect(p.pesoKg).toBe(3.6);
    expect(p.volumenM3).toBe(0.048);
    expect(p.caja).toEqual({ largo: 20, ancho: 20, alto: 120 });
    expect(p.talla).toBe('Otra medida');
  });

  test('says what is missing and still adds what it knows', () => {
    const p = estimarPaquete([
      { ...maceta, cantidad: 1 },
      { nombre: 'Café B – 250g', cantidad: 2, pesoKg: null, cajaLargo: null, cajaAncho: null, cajaAlto: null },
    ]);
    expect(p.completo).toBe(false);
    expect(p.faltaPeso).toEqual(['Café B – 250g']);
    expect(p.faltaCaja).toEqual(['Café B – 250g']);
    expect(p.pesoKg).toBe(1.2);
    expect(p.unidades).toBe(3);
  });

  test('empty order', () => {
    expect(estimarPaquete([])).toMatchObject({ unidades: 0, pesoKg: 0, caja: null, talla: null, completo: false });
  });
});
