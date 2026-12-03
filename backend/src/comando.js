// Comando de texto "ESL1": várias notas (lidas de foto/PDF por fora) num único texto → lançamentos completos no ESL.
// Formato em COMANDO.md. O backend resolve sozinho tudo o que dá para achar no ESL (fornecedor, placa, filial,
// almoxarifado, solicitante, peças, classificação) e monta os mesmos payloads das abas de XML — os fluxos testados
// (duplicidade, pedido, entrada, OS, baixa, retomada) não mudam. Cada nota vira um lote próprio: até 4 rodam juntas.
import * as L from './ledger.js';
import { rankCatalog, createClassifier } from './classificacao.js';
import { matchItem, classificarPecaNova, checkPartsDuplicate } from './lancamento-pecas.js';
import { checkServiceDuplicate } from './lancamento-servicos.js';
import {
  findPersonByDocument, searchPeople, searchEmployees, searchVehicles, searchSetItems, searchGroups, searchProducts,
  searchWarehouses, listFiliais, matchUnit, searchServiceOrders, getServiceOrder,
} from './lookups.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const digits = (s) => String(s || '').replace(/\D/g, '');
const num = (v) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')));
const r2 = (n) => Math.round(Number(n) * 100) / 100;

export const PADROES = {
  responsavel: 'EDUARDO', solicitante: 'EDUARDO', filialOs: 'TRANSMASSA - SBC', tipo: 'corrective',
  tipoNf: 'pedido', fecharOs: true, novaOs: true, status: 'fixed',
};

/** "30/11/2026 11:59" | "2026-11-30T11:59" | "30/11/2026" → { date: "30/11/2026", time: "11:59" } */
export function dataHora(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (m) return { date: `${m[3]}/${m[2]}/${m[1]}`, time: m[4] ? `${m[4]}:${m[5]}` : '08:00' };
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
  if (m) return { date: `${m[1]}/${m[2]}/${m[3]}`, time: m[4] ? `${m[4]}:${m[5]}` : '08:00' };
  return { date: null, time: null };
}

/** Lê o texto (aceita "ESL1 {...}", só o JSON, ou o JSON dentro de ```). Valida a estrutura e os totais. */
export function parseComando(texto) {
  const t = String(texto || '').replace(/```(?:json)?/g, '').trim();
  const i = t.indexOf('{');
  if (i < 0) throw new Error('Comando vazio: cole o texto que começa com ESL1 {');
  let cmd;
  try {
    cmd = JSON.parse(t.slice(i, t.lastIndexOf('}') + 1));
  } catch (e) {
    throw new Error(`Comando com JSON inválido: ${e.message}`);
  }
  if (!Array.isArray(cmd.notas) || !cmd.notas.length) throw new Error('O comando não tem notas.');
  const padroes = { ...PADROES, ...(cmd.padroes || {}) };
  const notas = cmd.notas.map((n, k) => {
    const tipo = /pe[cç]a|nfe|produto/i.test(n.tipo) ? 'pecas' : 'servicos';
    const pend = [];
    if (!n.numero) pend.push('número da nota');
    if (!digits(n.cnpj) && !n.fornecedor) pend.push('CNPJ/nome do fornecedor');
    const { date, time } = dataHora(n.emissao);
    if (!date) pend.push('data de emissão');
    if (!n.placa && (tipo === 'servicos' || padroes.aplicarOs !== false)) pend.push('placa');
    const itens = (n.itens || []).map((it, j) => ({
      nItem: j + 1, codigo: String(it.codigo ?? '').trim(), descricao: String(it.descricao || '').trim(), ncm: digits(it.ncm) || null,
      un: String(it.un || 'UN').trim(), qtd: num(it.qtd), vUnit: num(it.vUnit), vTotal: it.vTotal != null ? num(it.vTotal) : null,
      classe: it.classe || null, peca: it.peca || null,
    }));
    const valor = n.valor != null ? num(n.valor) : null;
    if (tipo === 'pecas') {
      if (!itens.length) pend.push('itens');
      itens.forEach((it) => {
        if (!it.codigo || !it.descricao) pend.push(`código/descrição do item ${it.nItem}`);
        if (!(it.qtd > 0) || !(it.vUnit > 0)) pend.push(`quantidade/valor do item ${it.nItem}`);
        if (it.vTotal != null && Math.abs(r2(it.qtd * it.vUnit) - it.vTotal) > 0.05) pend.push(`item ${it.nItem}: ${it.qtd} × ${it.vUnit} ≠ ${it.vTotal} (leitura errada?)`);
      });
      const soma = r2(itens.reduce((a, it) => a + (it.vTotal ?? it.qtd * it.vUnit), 0));
      const esperado = n.valorProdutos != null ? r2(num(n.valorProdutos)) : valor != null ? r2(valor - num(n.frete || 0) + num(n.desconto || 0) - num(n.outras || 0) - num(n.ipi || 0) - num(n.st || 0)) : null;
      if (esperado != null && Math.abs(soma - esperado) > 0.05) pend.push(`itens somam R$ ${soma.toFixed(2)}, a nota diz R$ ${valor.toFixed(2)} (leitura errada?)`);
    } else if (!(valor > 0)) pend.push('valor do serviço');
    return { ref: n.ref || `${tipo === 'pecas' ? 'NFe' : 'NFSe'}-${n.numero || k + 1}-${digits(n.cnpj).slice(0, 8) || k + 1}`, tipo, n, date, time, itens, valor, pendencias: pend };
  });
  const refs = new Set();
  for (const x of notas) {
    if (refs.has(x.ref)) x.pendencias.push('nota repetida no comando');
    refs.add(x.ref);
  }
  return { padroes, notas };
}

/** Distância de dígitos (CNPJ lido de foto: aceita até 2 dígitos trocados quando o nome bate). */
const difDigitos = (a, b) => (a.length !== b.length ? 99 : [...a].filter((c, i) => c !== b[i]).length);

/** Contexto de resolução com cache (uma consulta por coisa no comando inteiro). */
function contexto(s) {
  const memo = new Map();
  const m = (k, fn) => (memo.has(k) ? memo.get(k) : (memo.set(k, Promise.resolve().then(fn).catch((e) => { memo.delete(k); throw e; })), memo.get(k)));
  return {
    pessoa: (cnpj, nome) => m(`p:${digits(cnpj)}:${norm(nome)}`, async () => {
      const exato = digits(cnpj) ? await findPersonByDocument(s, cnpj).catch(() => null) : null;
      if (exato) return { ...exato, aviso: null };
      // por nome (e CNPJ quase igual): foto com dígito trocado
      const termos = [...new Set([nome, String(nome || '').split(/\s+/).slice(0, 2).join(' ')].filter((x) => x && x.length >= 3))];
      for (const t of termos) {
        const lista = await searchPeople(s, t).catch(() => []);
        const porDoc = lista.filter((p) => digits(cnpj) && difDigitos(digits(p.documento), digits(cnpj)) <= 2);
        if (porDoc.length === 1) return { ...porDoc[0], aviso: `CNPJ ${cnpj} não achado; usei ${porDoc[0].nome} (${porDoc[0].documento}), quase igual.` };
        const porNome = lista.filter((p) => norm(p.razao) === norm(nome) || norm(p.nome) === norm(nome));
        if (porNome.length === 1) return { ...porNome[0], aviso: `Fornecedor achado pelo nome (${porNome[0].documento}).` };
      }
      return null;
    }),
    veiculo: (placa) => m(`v:${norm(placa)}`, async () => (await searchVehicles(s, norm(placa)))[0] || null),
    filiais: () => m('filiais', () => listFiliais(s)),
    funcionario: (nome) => m(`f:${norm(nome)}`, async () => {
      const l = await searchEmployees(s, nome);
      const ex = l.filter((e) => norm(e.nome) === norm(nome));
      return ex.length === 1 ? ex[0] : l.length === 1 ? l[0] : { ambiguo: l.map((e) => e.nome) };
    }),
    almox: () => m('almox', () => searchWarehouses(s, '')),
    grupos: () => m('grupos', () => searchGroups(s, '').then((g) => g.filter((x) => /PECA/.test(norm(x.tipo))))),
    classificar: createClassifier({ setItems: (t) => searchSetItems(s, t), groups: (t) => searchGroups(s, t), services: (t) => searchProducts(s, t, 'service') }),
    setItem: (texto) => m(`si:${norm(texto)}`, async () => {
      const l = await searchSetItems(s, String(texto).split(' - ').pop().trim()).catch(() => []);
      const l2 = l.length ? l : await searchSetItems(s, texto).catch(() => []);
      const ex = l2.find((x) => norm(x.nome) === norm(texto));
      return ex ? { id: ex.id, text: ex.nome } : rankCatalog(texto, l2, 'set').selected;
    }),
    servico: (texto) => m(`sv:${norm(texto)}`, async () => {
      const l = await searchProducts(s, texto, 'service').catch(() => []);
      const ex = l.find((x) => norm(x.nome) === norm(texto));
      return ex ? { id: ex.id, text: ex.text } : rankCatalog(texto, l.map((x) => ({ ...x, nome: x.nome })), 'service').selected;
    }),
  };
}

/** Serviço desta NFS-e já lançado em OS da placa (qualquer status) — pega também lançamentos feitos à mão. */
async function servicoJaLancado(s, placa, numero, valor) {
  const oss = await searchServiceOrders(s, { term: placa, status: 'all' }).catch(() => []);
  const re = new RegExp(`NFS-?e\\s*(?:n[º°o.]?\\s*)?0*${numero}\\b`, 'i');
  for (const o of oss.slice(0, 15)) {
    const det = await getServiceOrder(s, o.id).catch(() => null);
    const hit = det?.servicos.find((x) => re.test(x.comentario) && (!valor || Math.abs(x.valor - valor) < 0.01));
    if (hit) return { os: det.numero, osId: det.id };
  }
  return null;
}

const filialPorNome = (fil, nome) => fil.find((f) => norm(f.nome) === norm(nome)) || null;
const sufixo = (nome) => (String(nome).split('-').pop() || '').trim();

/**
 * Resolve uma nota do comando contra o ESL e devolve { ref, tipo, resumo, pendencias, avisos, payload }.
 * Sem pendências = pronta para lançar.
 */
async function resolverNota(s, C, x, padroes) {
  const { n } = x;
  const pend = [...x.pendencias];
  const avisos = [];
  const resumo = { tipo: x.tipo, numero: n.numero, fornecedor: n.fornecedor, placa: n.placa, valor: x.valor, data: x.date };
  if (pend.length) return { ref: x.ref, tipo: x.tipo, resumo, pendencias: pend, avisos };

  const forn = await C.pessoa(n.cnpj, n.fornecedor);
  if (!forn) pend.push(`fornecedor ${n.fornecedor || ''} (${n.cnpj}) não cadastrado no ESL`);
  else if (forn.aviso) avisos.push(forn.aviso);
  const veic = n.placa ? await C.veiculo(n.placa).catch(() => null) : null;
  if (n.placa && !veic) pend.push(`placa ${n.placa} não encontrada na frota`);
  const fil = await C.filiais();
  const filialOs = filialPorNome(fil, n.filialOs || padroes.filialOs);
  if (!filialOs) pend.push(`filial da OS "${n.filialOs || padroes.filialOs}"`);
  const resp = await C.funcionario(padroes.responsavel);
  if (resp?.ambiguo) pend.push(`responsável "${padroes.responsavel}" ambíguo: ${resp.ambiguo.slice(0, 5).join(', ')}`);
  else if (!resp) pend.push(`responsável "${padroes.responsavel}" não encontrado`);
  if (pend.length) return { ref: x.ref, tipo: x.tipo, resumo, pendencias: pend, avisos };
  const fornecedor = { id: forn.id, nome: forn.nome };
  resumo.fornecedor = forn.nome;
  const kmNf = n.km != null && String(n.km).trim() ? Number(digits(n.km)) : null;
  const os = {
    modo: 'auto', placa: norm(veic.placa), criarSeNaoHouver: true, novaForcada: padroes.novaOs !== false,
    nova: {
      odometer: kmNf, autoKm: true, corporationId: filialOs.id, corporationText: filialOs.nome, maintenanceType: n.osTipo || padroes.tipo,
      date: x.date, time: x.time, workshopType: 'outsourced', oficinaId: fornecedor.id, oficinaText: fornecedor.nome, receptionResponsible: resp.nome,
      description: String(n.descricao || `${x.tipo === 'pecas' ? 'Peças NF-e' : 'NFS-e'} ${n.numero} - ${fornecedor.nome}`).slice(0, 500),
    },
  };

  if (x.tipo === 'servicos') {
    const doc = {
      numero: String(n.numero), serie: n.serie ? String(n.serie) : '', chave: digits(n.chave) || null, prestador: { cnpj: digits(n.cnpj) || forn.documento, nome: forn.razao || forn.nome },
      valorServicos: x.valor, date: x.date, time: x.time, discriminacao: n.descricao || '',
    };
    const dup = await checkServiceDuplicate(s, doc, fornecedor.id);
    if (dup.bloqueado) pend.push(dup.motivos.join(' '));
    const jaOs = await servicoJaLancado(s, veic.placa, n.numero, x.valor);
    if (jaOs) pend.push(`NFS-e ${n.numero} já está na OS ${jaOs.os} desta placa`);
    const aprendido = L.learnedService(doc.prestador.cnpj);
    const set = (n.classe && (await C.setItem(n.classe))) || (await C.classificar(n.descricao || '', 'set')).selected || aprendido?.setItem || null;
    const prod = (n.servico && (await C.servico(n.servico))) || (await C.classificar(n.descricao || '', 'service')).selected || aprendido?.produto || null;
    if (!set?.id) pend.push(`classificação (conjunto/item) do serviço${n.classe ? ` "${n.classe}"` : ''}`);
    if (!prod?.id) pend.push(`serviço do catálogo${n.servico ? ` "${n.servico}"` : ''}`);
    resumo.classe = set?.text;
    resumo.servico = prod?.text;
    if (pend.length) return { ref: x.ref, tipo: x.tipo, resumo, pendencias: pend, avisos };
    const comentario = [`NFS-e nº ${n.numero}${n.serie ? ' série ' + n.serie : ''}`, n.chave && `Chave ${digits(n.chave)}`, `placa ${veic.placa}`, kmNf && `KM ${kmNf} (NF)`, n.descricao].filter(Boolean).join(' - ').slice(0, 480);
    return {
      ref: x.ref, tipo: x.tipo, resumo, pendencias: [], avisos,
      payload: {
        doc, fornecedor, os, comentario, fecharOs: padroes.fecharOs !== false,
        servicos: [{ nItem: 1, setItemId: set.id, setItemText: set.text, status: n.status || padroes.status, productId: prod.id, productText: prod.text, valor: x.valor, descricao: n.descricao || '' }],
      },
    };
  }

  // ---------------- peças ----------------
  const solic = await C.funcionario(padroes.solicitante);
  if (!solic || solic.ambiguo) pend.push(`solicitante da baixa "${padroes.solicitante}"`);
  const destPessoa = n.destinatario ? await C.pessoa(n.destinatario, null) : null;
  const filialNf = filialPorNome(fil, n.filial || destPessoa?.nome || padroes.filialNf || padroes.filialOs);
  if (!filialNf) pend.push(`filial da NF (destinatário ${n.destinatario || '?'})`);
  const whs = await C.almox();
  const alvoAlmox = n.almoxarifado || padroes.almoxarifado || (filialNf ? `PEÇAS ${sufixo(filialNf.nome)}` : '');
  const almox = whs.find((w) => norm(w.nome) === norm(alvoAlmox)) || null;
  if (!almox) pend.push(`almoxarifado "${alvoAlmox}"`);
  const nf = {
    numero: String(n.numero), serie: String(n.serie || '1'), chave: digits(n.chave) || null, emissao: null,
    emitente: { cnpj: digits(n.cnpj) || digits(forn.documento), nome: forn.razao || forn.nome }, destinatario: { cnpj: digits(n.destinatario) || null },
    valorNota: x.valor ?? r2(x.itens.reduce((a, it) => a + it.qtd * it.vUnit, 0)), pagamentos: [], vencimentos: [], placaNoTexto: norm(veic.placa),
    items: x.itens.map((it) => ({ quantidade: it.qtd, valorTotal: r2(it.vTotal ?? it.qtd * it.vUnit) })),
  };
  const dup = await checkPartsDuplicate(s, nf, fornecedor.id);
  if (dup.bloqueado) pend.push(dup.motivos.join(' '));
  if (pend.length) return { ref: x.ref, tipo: x.tipo, resumo, pendencias: pend, avisos };
  const gruposPecas = await C.grupos();
  const itens = [];
  for (const it of x.itens) {
    const desc = it.descricao.toUpperCase();
    const base = { nItem: it.nItem, cProd: it.codigo, cProdBase: it.codigo.split('-')[0], oem: null, ean: null, descricao: desc, nomeLimpo: desc, ncm: it.ncm, unidade: it.un, quantidade: it.qtd, valorUnitario: it.vUnit };
    const m = await matchItem(s, nf.emitente.cnpj, base);
    const comum = { nItem: it.nItem, cProd: it.codigo, descricao: desc, quantidade: it.qtd, valorUnitario: it.vUnit, desconto: 0, frete: 0 };
    if (m.situacao === 'certo') {
      itens.push({ ...comum, acao: 'existente', produto: { id: m.produto.id, text: m.produto.text } });
      continue;
    }
    // não achou com segurança → cadastra (o cadastro reconfere o código e usa a peça existente se aparecer)
    const cls = await classificarPecaNova(s, base, m.sugestoes, gruposPecas, C.classificar);
    const set = (it.classe && (await C.setItem(it.classe))) || cls.set.selected || null;
    const grupo = cls.group.selected || null;
    const un = await matchUnit(s, it.un).catch(() => null);
    if (!set?.id) pend.push(`classificação do item ${it.nItem} (${it.codigo} ${desc.slice(0, 30)})${cls.set.options[0] ? ` — sugestão: ${cls.set.options[0].text}` : ''}`);
    if (!grupo?.id) pend.push(`grupo do item ${it.nItem}`);
    if (!un?.id) pend.push(`unidade "${it.un}" do item ${it.nItem}`);
    if (m.situacao === 'duvida') avisos.push(`Item ${it.nItem} (${it.codigo}) parecido com ${m.sugestoes.slice(0, 2).map((p) => p.text).join(' / ')} — vou cadastrar como peça nova.`);
    itens.push({
      ...comum, acao: 'cadastrar', produto: null,
      novo: {
        code: it.codigo, name: desc.slice(0, 120), unitId: un?.id, unitText: un?.nome, setItemId: set?.id, setItemText: set?.text, groupId: grupo?.id, groupText: grupo?.text,
        comments: [it.ncm && `NCM ${it.ncm}`, `Cód. fornecedor ${it.codigo}`, `NF-e ${n.numero}`].filter(Boolean).join(' · '),
      },
    });
  }
  resumo.itens = itens.map((it) => `${it.cProd} ${it.acao === 'existente' ? '→ ' + it.produto.text : '→ cadastrar (' + (it.novo.setItemText || '?') + ')'}`);
  resumo.almoxarifado = almox?.nome;
  resumo.filial = filialNf?.nome;
  if (pend.length) return { ref: x.ref, tipo: x.tipo, resumo, pendencias: pend, avisos };
  return {
    ref: x.ref, tipo: x.tipo, resumo, pendencias: [], avisos,
    payload: {
      nf, date: x.date, time: x.time, fornecedor, filial: filialNf.nome, almoxarifado: { id: almox.id, nome: almox.nome },
      tipoEntrada: padroes.tipoNf === 'avulsa' ? 'avulsa' : 'pedido', condicaoPagamento: ['A PRAZO', 'A VISTA', 'CARTAO CREDITO'].includes(String(n.pagamento || '').toUpperCase()) ? String(n.pagamento).toUpperCase() : 'A PRAZO',
      baixa: { employeeId: solic.id, employeeText: solic.nome }, comentarioOs: `NF-e ${n.numero}`, comentarioNf: String(n.descricao || '').slice(0, 300),
      os, itens, fecharOs: padroes.fecharOs !== false,
    },
  };
}

/** Resolve o comando inteiro (3 notas por vez). */
export async function resolverComando(s, texto) {
  const { padroes, notas } = parseComando(texto);
  const C = contexto(s);
  const out = new Array(notas.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(3, notas.length) }, async () => {
    while (i < notas.length) {
      const k = i++;
      try {
        out[k] = await resolverNota(s, C, notas[k], padroes);
      } catch (e) {
        if (e.status === 401) throw e;
        out[k] = { ref: notas[k].ref, tipo: notas[k].tipo, resumo: { numero: notas[k].n.numero }, pendencias: [`erro ao conferir no ESL: ${e.message}`], avisos: [] };
      }
    }
  }));
  return { padroes, notas: out, prontas: out.filter((x) => !x.pendencias.length).length };
}
