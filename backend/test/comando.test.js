// Comando de texto ESL1: leitura, travas contra foto mal lida e resolução contra um ESL falso (só leitura).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-comando-'));
process.chdir(dir);
const { parseComando, resolverComando, dataHora } = await import('../src/comando.js');
after(() => { process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true }); });

const PECAS = { tipo: 'pecas', numero: '47548', serie: '1', cnpj: '10789064000258', fornecedor: 'THERMO KLIMA REFRIGERACAO LTDA', destinatario: '05555431000138', emissao: '30/11/2026 11:59', placa: 'FFA9920', valor: 10144, pagamento: 'A PRAZO',
  itens: [{ codigo: '033-2805', descricao: 'JUNTA DE DESCARGA', un: 'UN', qtd: 2, vUnit: 19.915, vTotal: 39.83 }, { codigo: '421313', descricao: 'TRANSDUTOR BAIXA PRESSAO 200PSIA', un: 'UN', qtd: 1, vUnit: 10104.17 }] };
const SERV = { tipo: 'servico', numero: '32', serie: '70000', cnpj: '15001693000104', fornecedor: 'ROBSON AUGUSTO', emissao: '2026-11-30T08:10', placa: 'FDB7941', valor: 4000, descricao: 'SERVICO DE GUINCHO', classe: 'GUINCHO - .', servico: 'GUINCHO', osTipo: 'help' };

test('lê o comando com ou sem prefixo/cercas e normaliza datas', () => {
  const a = parseComando('ESL1 ' + JSON.stringify({ notas: [SERV] }));
  const b = parseComando('```json\n' + JSON.stringify({ notas: [SERV] }) + '\n```');
  assert.equal(a.notas[0].tipo, 'servicos');
  assert.equal(b.notas[0].ref, a.notas[0].ref);
  assert.deepEqual(dataHora('2026-11-30T08:10'), { date: '30/11/2026', time: '08:10' });
  assert.equal(a.padroes.responsavel, 'EDUARDO');
  assert.throws(() => parseComando('oi'), /ESL1/);
});

test('trava foto mal lida: itens que não somam a nota, qtd × valor ≠ total, nota repetida', () => {
  const ruim = { ...PECAS, itens: [{ ...PECAS.itens[0], vTotal: 49.83 }, PECAS.itens[1]] };
  const p = parseComando(JSON.stringify({ notas: [ruim, SERV, SERV] }));
  assert.match(p.notas[0].pendencias.join(' '), /19.915 ≠ 49.83/);
  assert.match(p.notas[0].pendencias.join(' '), /itens somam/);
  assert.match(p.notas[2].pendencias.join(' '), /repetida/);
  assert.deepEqual(parseComando(JSON.stringify({ notas: [PECAS] })).notas[0].pendencias, []);
});

function eslFalso(rotas) {
  const s = { email: 't', status: 'ok', get page() { throw new Error('tentou abrir tela do ESL'); },
    context: { request: { get: async (url) => {
      const u = new URL(url); const hit = rotas.find(([re]) => re.test(u.pathname + u.search));
      const body = hit ? (typeof hit[1] === 'function' ? hit[1](u) : hit[1]) : [];
      return { url: () => url, text: async () => JSON.stringify(body), status: () => 200 };
    } } } };
  s.optCache = { '/fleet/service_orders|search[fleet_service_orders][corporation_id][]': [{ id: '22931', nome: 'TRANSMASSA - SBC' }, { id: '130679', nome: 'TRANSDALLA - RP' }] };
  return s;
}
const ROTAS = [
  [/^\/people\?term=10789064000258/, [{ id: 7770333, nickname: 'THERMO KLIMA - GUARULHOS', name: 'THERMO KLIMA REFRIGERACAO LTDA', cnpj: '10789064000258', formatted_document: '10.789.064/0002-58' }]],
  [/^\/people\?term=05555431000138/, [{ id: 595518, nickname: 'TRANSMASSA - SBC', name: 'TRANSMASSA LOGISTICA LTDA', cnpj: '05555431000138' }]],
  [/^\/people\?term=15001693000104/, []],
  [/^\/people\?term=ROBSON/, [{ id: 49629992, nickname: 'AUTO SOCORRO AGUIA DOURADA', name: 'ROBSON AUGUSTO', formatted_document: '15.001.693/0001-04' }]],
  [/^\/vehicles/, (u) => [{ id: 1, license_plate: u.searchParams.get('term').replace('-', '') , odometer: 1000 }]],
  [/^\/employees/, [{ id: 11421, name: 'EDUARDO DIAS DANTAS', active: true }]],
  [/^\/purchase\/warehouses/, [{ id: 1595, name: 'PEÇAS SBC' }, { id: 2286, name: 'PEÇAS RP' }]],
  [/^\/purchase\/groups/, [{ id: 1290, name: 'PEÇAS', group_type: 'Peças' }]],
  [/^\/purchase\/measurement_units/, [{ id: 1383, name: 'UN', code: 'UN' }]],
  [/^\/fleet\/sets\/items\/all\?term=GUINCHO/, [{ id: 32584, name_with_set: 'GUINCHO - .' }]],
  [/^\/purchase\/products\?term=GUINCHO/, [{ id: 43934, code: 'S1', name: 'GUINCHO', type: 'Purchase::Product::Service', label_name: 'GUINCHO' }]],
  [/^\/purchase\/products\?term=421313/, [{ id: 59617, code: '421313', name: 'TRANSDUTOR BAIXA PRESSÃO 200PSI', type: 'Purchase::Product::Part', label_name: '421313 - TRANSDUTOR' }]],
  [/^\/purchase\/products\?term=JUNTA/, [{ id: 50308, code: '00091', name: 'JUNTA DA DESCARGA 033-2805', type: 'Purchase::Product::Part', label_name: '00091 - JUNTA DA DESCARGA 033-2805' }]],
];

test('resolve serviço (CNPJ com dígito trocado acha pelo nome) e peças (código no nome / exato), pronto para lançar', async () => {
  const r = await resolverComando(eslFalso(ROTAS), JSON.stringify({ notas: [{ ...SERV, cnpj: '15001683000104' }, PECAS] }));
  const [sv, pc] = r.notas;
  assert.deepEqual(sv.pendencias, []);
  assert.match(sv.avisos.join(' '), /quase igual/);
  assert.equal(sv.payload.servicos[0].setItemId, 32584);
  assert.equal(sv.payload.os.modo, 'auto');
  assert.equal(sv.payload.os.novaForcada, true);
  assert.equal(sv.payload.os.nova.autoKm, true);
  assert.equal(sv.payload.os.nova.maintenanceType, 'help');
  assert.equal(sv.payload.fecharOs, true);
  assert.deepEqual(pc.pendencias, []);
  assert.deepEqual(pc.payload.itens.map((i) => [i.acao, i.produto?.id]), [['existente', 50308], ['existente', 59617]]);
  assert.equal(pc.payload.almoxarifado.nome, 'PEÇAS SBC');
  assert.equal(pc.payload.filial, 'TRANSMASSA - SBC');
  assert.equal(pc.payload.baixa.employeeId, 11421);
  assert.equal(pc.payload.tipoEntrada, 'pedido');
  assert.equal(r.prontas, 2);
});

test('fornecedor ou placa inexistentes viram pendência da nota, sem derrubar as outras', async () => {
  const r = await resolverComando(eslFalso(ROTAS.filter(([re]) => !/vehicles/.test(String(re)))), JSON.stringify({ notas: [SERV, { ...SERV, numero: '99', cnpj: '00000000000000', fornecedor: 'NINGUEM' }] }));
  assert.match(r.notas[0].pendencias.join(' '), /placa FDB7941/);
  assert.match(r.notas[1].pendencias.join(' '), /não cadastrado/);
  assert.equal(r.prontas, 0);
});
