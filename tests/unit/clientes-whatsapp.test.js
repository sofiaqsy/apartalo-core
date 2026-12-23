// WhatsApp of a new or edited client: the person types 9 digits, the server adds 51 (General Manager, 23 Dec 2026).
jest.mock('../../core/services/supabase-service');
jest.mock('../../config/negocios', () => ({ getById: id => (id === 'BIZ-002' ? { farmId: 'farm-rosal' } : null) }));
jest.mock('../../core/services/whatsapp-service', () => ({}));
const http = require('http');
const express = require('express');
const supabaseService = require('../../core/services/supabase-service');
const router = require('../../routes/clientes-router');

const ID = '11111111-2222-3333-4444-555555555555';
function enviar(server, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ port: server.address().port, path, method,
      headers: { authorization: 'Bearer miembro', 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, res => {
      let out = ''; res.on('data', c => out += c); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(out || '{}') }));
    });
    req.on('error', reject); req.end(data);
  });
}

describe('WhatsApp with 51', () => {
  let server;
  beforeAll(done => {
    global.fetch = jest.fn(async url => {
      const fn = String(url).split('/rpc/')[1];
      const body = fn === 'farm_customer_access' ? { miembro: true, ve_todos: true } : true;
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    });
    const app = express();
    app.use(express.json());
    app.use('/api/clientes', router);
    server = app.listen(0, done);
  });
  afterAll(() => new Promise(res => server.close(res)));
  beforeEach(() => {
    jest.clearAllMocks();
    supabaseService.createCustomer.mockResolvedValue({ id: ID });
    supabaseService.updateCustomer.mockResolvedValue({});
  });

  test('9 digits get 51; with 51 or spaces it stays the same', async () => {
    for (const [escrito, guardado] of [['999 888 777', '51999888777'], ['51999888777', '51999888777'], ['+51 999-888-777', '51999888777']]) {
      const r = await enviar(server, 'POST', '/api/clientes/BIZ-002', { whatsapp: escrito, nombreNegocio: 'Café Cirilo' });
      expect(r.status).toBe(201);
      expect(r.body.cliente.whatsapp).toBe(guardado);
      expect(supabaseService.createCustomer).toHaveBeenLastCalledWith(expect.objectContaining({ phone: guardado }));
    }
  });

  test('a number that is not a Peruvian mobile is refused and nothing is saved', async () => {
    for (const malo of ['99988877', '1999888777', '5199988877']) {
      const r = await enviar(server, 'POST', '/api/clientes/BIZ-002', { whatsapp: malo, nombreNegocio: 'Café Cirilo' });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/9 dígitos/);
    }
    expect(supabaseService.createCustomer).not.toHaveBeenCalled();
  });

  test('editing a client also adds 51', async () => {
    expect((await enviar(server, 'PUT', `/api/clientes/BIZ-002/${ID}`, { whatsapp: '922247591' })).status).toBe(200);
    expect(supabaseService.updateCustomer).toHaveBeenCalledWith(ID, { phone: '51922247591' });
    expect((await enviar(server, 'PUT', `/api/clientes/BIZ-002/${ID}`, { whatsapp: '123' })).status).toBe(400);
    expect(supabaseService.updateCustomer).toHaveBeenCalledTimes(1);
  });
});
