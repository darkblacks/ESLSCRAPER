// Lançamento em massa: casamento de peças, classificação automática pelas peças já cadastradas, placa/OS no XML,
// e travas que impedem gravar a entrada quando a OS escolhida não aceita peças. Sem ESL real (sessão falsa só de leitura).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NFE } from './helpers.js';

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-automacao-'));
process.chdir(dir);
const L = await import('../src/ledger.js');
const { pontuarPeca, decidirPeca, previewPecas, lancarPecas } = await import('../src/lancamento-pecas.js');
const { votarClassificacao } = await import('../src/classificacao.js');
const { parseNfe, placaEm, osEm } = await import('../src/nfe.js');
after(() => { process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true }); });

const ITEM = { cProd: 'VA32634-143', cProdBase: 'VA32634', oem: '9584770015', ean: null, descricao: '9584770015-FILTRO SEPARADOR AGUA SEM COPO', nomeLimpo: 'FILTRO SEPARADOR AGUA SEM COPO' };

test('código-base único vence o OEM parecido (antes caía em dúvida)', () => {
  const sug = [
    { id: 56795, codigo: 'VA32634', nome: 'FILTRO RACOR MB AXOR ROSCA EXTERNA', text: 'VA32634 - FILTRO RACOR' },
    { id: 44029, codigo: 'A9584770015', nome: 'FILTRO COMBUSTIVEL RACOR MB AXOR', text: 'A9584770015 - FILTRO COMBUSTIVEL' },
  ].map((p) => ({ ...p, score: pontuarPeca(ITEM, p) })).sort((a, b) => b.score - a.score);
  assert.deepEqual(sug.map((x) => x.score), [92, 85]);
  const r = decidirPeca(sug, null);
  assert.equal(r.situacao, 'certo');
  assert.equal(r.produto.id, 56795);
});

test('dois códigos idênticos, OEM com prefixo longo e nome parecido continuam em dúvida/nenhum', () => {
  const dois = [{ id: 1, codigo: 'VA32634-143', score: 100 }, { id: 2, codigo: 'VA32634-143', score: 100 }];
  assert.equal(decidirPeca(dois, null).situacao, 'duvida');
  assert.ok(pontuarPeca(ITEM, { codigo: 'XYZ9584770015' }) < 85); // prefixo de 3 letras: não é o OEM
  assert.equal(decidirPeca([{ id: 3, codigo: 'X', score: 45 }], null).situacao, 'duvida');
  assert.equal(decidirPeca([], null).situacao, 'nenhum');
  // de-para aprendido perde só para OUTRA peça com o código idêntico
  assert.equal(decidirPeca([{ id: 9, codigo: 'VA32634-143', score: 100 }], { id: 9, text: 'x' }).situacao, 'certo');
  assert.equal(decidirPeca([{ id: 8, codigo: 'VA32634-143', score: 100 }], { id: 9, text: 'x' }).produto.id, 8);
});

const PECAS = { id: 1290, nome: 'PEÇAS', tipo: 'Peças' };
const CORREIA = { id: 2243, nome: 'CORREIA', tipo: 'Peças' };
const FILTROS = { id: 1, text: 'MOTOR - FILTROS' };
const viz = (nome, set, score) => ({ nome, set, group: { id: 1290, text: 'PEÇAS' }, score });

test('classificação de peça nova pela maioria das peças parecidas já cadastradas', () => {
  const r = votarClassificacao('FILTRO SEPARADOR AGUA SEM COPO', [
    viz('FILTRO SEPARADOR AGUA DIESEL AXOR 2544', FILTROS),
    viz('FILTRO SEPARADOR D AGUA S/COPO ACCELO', FILTROS),
    viz('FILTRO SEPARADOR DE AGUA', { id: 2, text: 'FILTRO - AR' }),
    viz('PASTILHA DE FREIO', { id: 3, text: 'FREIO - PASTILHA' }), // outro substantivo: não vota
  ], [], [PECAS, CORREIA]);
  assert.equal(r.set.selected.id, 1);
  assert.equal(r.group.selected.id, 1290);
  assert.ok(!r.set.options.some((o) => o.id === 3));
});

test('sem maioria clara não escolhe conjunto; grupo cai no padrão de peças ou no tema', () => {
  const r = votarClassificacao('FILTRO SEPARADOR AGUA', [viz('FILTRO SEPARADOR AGUA', FILTROS), viz('FILTRO SEPARADOR AGUA', { id: 2, text: 'FILTRO - AR' })], [], [PECAS, CORREIA]);
  assert.equal(r.set.selected, null);
  assert.equal(r.set.options.length, 2);
  assert.equal(votarClassificacao('PARAFUSO M10', [], [], [PECAS, CORREIA]).group.selected.id, 1290);
  assert.equal(votarClassificacao('CORREIA DENTADA', [], [], [PECAS, CORREIA]).group.selected.id, 2243);
  assert.equal(votarClassificacao('CORREIA DENTADA', [], [], []).group.selected, null);
});

test('NCM aprendido decide quando não há peça parecida, sem inflar ao repetir a mesma peça', () => {
  L.learnClass('84212300', 10, { set: FILTROS, group: { id: 1290, text: 'PEÇAS' } });
  L.learnClass('84212300', 10, { set: FILTROS, group: { id: 1290, text: 'PEÇAS' } });
  assert.equal(L.learnedClass('8421.23.00').length, 1);
  assert.equal(votarClassificacao('ELEMENTO XPTO', [], L.learnedClass('84212300'), [PECAS]).set.selected, null); // 1 peça só: pouco
  L.learnClass('84212300', 11, { set: FILTROS, group: { id: 1290, text: 'PEÇAS' } });
  assert.equal(votarClassificacao('ELEMENTO XPTO', [], L.learnedClass('84212300'), [PECAS]).set.selected.id, 1);
});

test('placa e OS lidas do texto da NF, do xPed e do infAdProd', () => {
  assert.equal(placaEm('LOCAL DE ENTREGA CEP: 09655010 - COD.PGTO: 30 - 30DD PEDIDO: 327483'), null);
  assert.equal(placaEm('PLACA: abc-1d23'), 'ABC1D23');
  assert.equal(placaEm('VEIC FQX 9I45'), 'FQX9I45');
  assert.equal(placaEm('aplicado no EVO9763.'), 'EVO9763');
  assert.equal(osEm('O.S. Nº 3516'), '3516');
  assert.equal(osEm('POS 12'), null);
  const xml = NFE.replace('<infCpl>PEDIDO: P-77 PLACA ABC-1D23</infCpl>', '<infCpl>PEDIDO: P-77</infCpl>')
    .replace('<vDesc>10.00</vDesc></prod>', '<vDesc>10.00</vDesc><xPed>OS 88 FQX9I45</xPed></prod>');
  const nf = parseNfe(xml);
  assert.equal(nf.placaNoTexto, 'FQX9I45');
  assert.equal(nf.osNoTexto, '88');
});

/* ---------------- ESL falso (só GET; qualquer tentativa de abrir tela falha o teste) ---------------- */
function eslFalso(rotas) {
  const calls = [];
  const s = {
    email: 't', status: 'ok',
    get page() { throw new Error('tentou abrir tela do ESL'); },
    context: { request: { get: async (url) => {
      calls.push(url);
      const u = new URL(url);
      const hit = rotas.find(([re]) => re.test(u.pathname + u.search));
      const body = hit ? (typeof hit[1] === 'function' ? hit[1](u) : hit[1]) : [];
      return { url: () => url, text: async () => JSON.stringify(body), status: () => 200 };
    } } },
  };
  return { s, calls };
}
const detalhe = (id, nome, set) => ({ id, code: String(id), name: nome, active: true, fleet_set_item: set && { id: set.id, name_with_set: set.text }, purchase_group: { id: 1290, name: 'PEÇAS' } });
const produto = (id, code, name) => ({ id, code, name, type: 'Purchase::Product::Part', label_name: `${code} - ${name}` });

test('prévia: item com código-base existente fica "certo"; peça nova já vem classificada', async () => {
  const { s, calls } = eslFalso([
    [/^\/people\?term=00000000000191/, [{ id: 7, name: 'FORNECEDOR TESTE LTDA', cnpj: '00000000000191' }]],
    [/^\/purchase\/products\?term=VA32634(&|$)/, [produto(56795, 'VA32634', 'FILTRO RACOR MB AXOR ROSCA EXTERNA')]],
    [/^\/purchase\/products\?term=9584770015/, [produto(44029, 'A9584770015', 'FILTRO COMBUSTIVEL RACOR MB AXOR')]],
    [/^\/purchase\/products\?term=PASTILHA/, [produto(1, 'P1', 'PASTILHA FREIO DIANTEIRA'), produto(2, 'P2', 'PASTILHA FREIO TRASEIRA')]],
    [/^\/purchase\/product\/parts\/1\.json/, detalhe(1, 'PASTILHA FREIO DIANTEIRA', { id: 50, text: 'FREIO - PASTILHA' })],
    [/^\/purchase\/product\/parts\/2\.json/, detalhe(2, 'PASTILHA FREIO TRASEIRA', { id: 50, text: 'FREIO - PASTILHA' })],
    [/^\/purchase\/product\/parts\/56795\.json/, detalhe(56795, 'FILTRO RACOR', FILTROS)],
    [/^\/purchase\/groups/, [{ id: 1290, name: 'PEÇAS', group_type: 'Peças' }, { id: 1293, name: 'MECANICA', group_type: 'Serviços' }]],
    [/^\/purchase\/measurement_units/, [{ id: 5, name: 'UN', code: 'UN', xml_units: [] }, { id: 6, name: 'JG', code: 'JG' }]],
    [/^\/vehicles/, [{ id: 3, license_plate: 'ABC1D23' }]],
  ]);
  const p = await previewPecas(s, { name: 'a.xml', content: NFE });
  assert.equal(p.ok, true);
  const [i1, i2] = p.itens;
  assert.equal(i1.situacao, 'certo');
  assert.equal(i1.produto.id, 56795);
  assert.equal(i2.situacao, 'duvida'); // achou peças com nome parecido, mas sem código: confere, porém já classificada
  assert.equal(i2.classificacao.set.selected.id, 50);
  assert.equal(i2.classificacao.group.selected.id, 1290);
  assert.equal(p.veiculoSugerido.placa, 'ABC1D23');
  assert.ok(calls.every((u) => !/\/(new|edit)\b/.test(u)));
});

test('OS existente entregue: recusa ANTES de cadastrar/dar entrada (nada gravado)', async () => {
  const nf = parseNfe(NFE);
  const { s, calls } = eslFalso([
    [/^\/fleet\/service_orders\/44\.json/, { id: 44, sequence_code: 3516, status: 'delivered', vehicle: { license_plate: 'FQX9I45' }, can_edit: true }],
  ]);
  const r = await lancarPecas(s, {
    nf, fornecedor: { id: 7, nome: 'F' }, filial: 'TRANSMASSA - SBC', almoxarifado: { id: 8, nome: 'Peças' }, date: '09/11/2026', time: '15:01',
    os: { modo: 'existente', id: 44 }, baixa: {},
    itens: nf.items.map((it) => ({ ...it, acao: 'existente', produto: { id: 100 + it.nItem, text: `${it.cProd} - x` } })),
  }, { commit: true });
  assert.equal(r.ok, false);
  assert.equal(r.etapa, 'OS');
  assert.match(r.error, /Entregue|delivered/);
  assert.match(r.error, /Nada foi gravado/);
  const key = L.docKey({ chave: nf.chave, cnpj: nf.emitente.cnpj, numero: nf.numero, serie: nf.serie, tipo: 'nfe' });
  assert.equal(L.get(key), null); // não abriu registro de lançamento
  assert.ok(calls.every((u) => !/(parts|order\/products|storage)\/new/.test(u)));
});
