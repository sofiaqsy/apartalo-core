const { crearLecturaCompartida } = require('../../core/services/lectura-compartida');

const abierta = () => { let listo; const p = new Promise((r) => { listo = r; }); return { p, listo }; };

test('requests that arrive together share one read; after its time it reads again', async () => {
  let t = 0; const cargar = jest.fn(async () => ({ n: cargar.mock.calls.length }));
  const l = crearLecturaCompartida({ ms: 2000, ahora: () => t });
  expect(await Promise.all([l.leer('a', cargar), l.leer('a', cargar)])).toEqual([{ n: 1 }, { n: 1 }]);
  t = 1999; expect(await l.leer('a', cargar)).toEqual({ n: 1 });
  t = 2000; expect(await l.leer('a', cargar)).toEqual({ n: 2 });
});

test('a read that started before a change is not used after it', async () => {
  const l = crearLecturaCompartida(); const antes = abierta();
  const vieja = l.leer('a', () => antes.p);
  l.limpiar();
  const nueva = l.leer('a', async () => 'after');
  antes.listo('before');
  expect(await vieja).toBe('before');
  expect(await nueva).toBe('after');
  expect(await l.leer('a', async () => 'again')).toBe('after');
});

test('an error is not remembered', async () => {
  const l = crearLecturaCompartida();
  await expect(l.leer('a', async () => { throw new Error('no signal'); })).rejects.toThrow('no signal');
  expect(await l.leer('a', async () => 'ok')).toBe('ok');
});
