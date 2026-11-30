import test from 'node:test';
import assert from 'node:assert/strict';
import { searchVehicles, searchServiceOrders } from '../src/lookups.js';

const vehicle = (id, license_plate) => ({ id, license_plate, model: 'Teste', odometer: 123, fleet_number: '1' });
function session(reply) {
  const calls = [];
  const s = { context: { request: { get: async (url) => {
    const u = new URL(url);
    calls.push(u);
    const result = reply(u);
    return { url: () => url, text: async () => JSON.stringify(result), status: () => 200 };
  } } } };
  return { s, calls };
}
const managed = u => u.searchParams.has('search[fleet_managed]');
const active = u => u.searchParams.has('search[only_actives]');

test('placa completa normalizada prioriza a frota ativa e não corta a correspondência exata', async () => {
  const { s, calls } = session(() => [...Array.from({length: 25}, (_, i) => vehicle(i, 'AAA0000')), vehicle(99, 'FPB-7D72')]);
  const rows = await searchVehicles(s, ' fpb-7d72 ');
  assert.deepEqual(rows.map(v => v.id), [99]);
  assert.equal(rows[0].hodometro, 123);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get('term'), 'FPB7D72');
  assert.ok(managed(calls[0]) && active(calls[0]));
});

test('fallback tenta veículo ativo fora da frota, inclusive com hífen', async () => {
  const { s, calls } = session(u => !managed(u) && active(u) && u.searchParams.get('term') === 'FPB-7D72' ? {data: [vehicle(99,'FPB7D72')]} : []);
  assert.deepEqual((await searchVehicles(s,'FPB7D72')).map(v=>v.id), [99]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(active));
});

test('último fallback sem filtros não aceita outra placa', async () => {
  const { s, calls } = session(u => !active(u) && !managed(u) ? [vehicle(1,'FPB7D73'),vehicle(99,'FPB7D72')] : [vehicle(1,'FPB7D73')]);
  assert.deepEqual((await searchVehicles(s,'FPB7D72')).map(v=>v.id), [99]);
  assert.equal(calls.length, 5);
  const missing = session(() => [vehicle(1,'FPB7D73')]);
  assert.deepEqual(await searchVehicles(missing.s,'FPB7D72'), []);
});

test('busca parcial e catálogo mantêm filtros e limite originais', async () => {
  const { s, calls } = session(() => Array.from({length: 30}, (_, i) => vehicle(i,'FPB7D72')));
  assert.equal((await searchVehicles(s,'FPB')).length, 20);
  assert.equal((await searchVehicles(s,'')).length, 30);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(u => managed(u) && active(u)));
  assert.equal(calls[1].searchParams.get('term'), '');
});

test('consulta de OS utiliza apenas o veículo exato encontrado', async () => {
  const { s, calls } = session(u => u.pathname === '/vehicles' ? (managed(u) ? [vehicle(1,'FPB7D73')] : [vehicle(99,'FPB7D72')]) : []);
  await searchServiceOrders(s, { term: 'FPB7D72' });
  const os = calls.filter(u => u.pathname === '/fleet/service_orders.json');
  assert.equal(os.length, 1);
  assert.equal(os[0].searchParams.get('search[fleet_service_orders][vehicle_id]'), '99');
});

test('resposta inválida não é convertida em placa inexistente', async () => {
  const { s } = session(() => ({ error: 'Indisponível' }));
  await assert.rejects(searchVehicles(s,'FPB7D72'), /Resposta inválida/);
});
