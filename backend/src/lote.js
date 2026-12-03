// Lançamento em LOTE: várias notas (serviços ou peças) executadas em sequência no backend, com progresso consultável.
// A OS pode vir como { modo: 'auto', placa, criarSeNaoHouver, nova: {...} }: o lote procura a OS pendente da placa
// na hora de lançar — assim várias notas do mesmo veículo caem na mesma OS (a 1ª cria, as seguintes reaproveitam).
import crypto from 'node:crypto';
import { kmInteiro } from './hodometro.js';
import { lancarServico } from './lancamento-servicos.js';
import { lancarPecas } from './lancamento-pecas.js';
import * as L from './ledger.js';
import { searchServiceOrders, searchVehicles, getServiceOrder } from './lookups.js';

import { GroupScheduler } from './group-scheduler.js';
const scheduler = new GroupScheduler(4);
const owners = new Map();
const jobs = new Map(); // id -> job
const telas = new Map(); // `${jobId}|${ref}` -> [{ em, legenda, img }]  (fora do job p/ o polling ficar leve)
setInterval(() => {
  const lim = Date.now() - 6 * 3600_000;
  for (const [id, j] of jobs) if (j.fim && Date.parse(j.fim) < lim) { jobs.delete(id); owners.delete(id); for (const k of telas.keys()) if (k.startsWith(id+'|')) telas.delete(k); }
}, 600_000).unref();

async function resolveOs(s, os) {
  if (os?.modo !== 'auto') return { os };
  const novaForcada = os.novaForcada === true && os.criarSeNaoHouver === true;
  const placa = String(os.placa || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!placa) return { erro: 'Sem placa/OS para esta nota.' };
  const abertas = novaForcada ? [] : (await searchServiceOrders(s, { term: placa, status: 'pending' })).filter((o) => String(o.placa || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === placa);
  if (abertas.length === 1) return { os: { modo: 'existente', id: abertas[0].id }, info: `OS ${abertas[0].numero} (aberta)` };
  if (abertas.length > 1) {
    return { erro: `Placa ${placa} tem ${abertas.length} OS abertas (${abertas.map((o) => o.numero).join(', ')}). Escolha a OS desta nota.`, osAbertas: abertas };
  }
  if (!os.criarSeNaoHouver) return { erro: `Placa ${placa} não tem OS aberta.` };
  const v = (await searchVehicles(s, placa)).find((x) => String(x.placa).toUpperCase().replace(/[^A-Z0-9]/g, '') === placa);
  if (!v) return { erro: `Veículo ${placa} não encontrado na frota do ESL.` };
  const rawKm = os.nova?.odometer;
  const km = kmInteiro(rawKm);
  if (rawKm != null && String(rawKm).trim() && km === null) return { erro: 'Hodômetro inválido para ' + placa + '.' };
  // Vazio: deixa o formulário ESL preencher ou exigir o valor.
  return {
    os: { ...os.nova, modo: 'nova', vehicleId: v.id, vehicleText: v.placa, placa: v.placa, odometer: km, kmVeiculo: v.hodometro, confirmarMesmoVeiculo: novaForcada },
    info: `nova OS para ${placa}`,
  };
}

/** tipo: 'servicos' | 'pecas'; notas: [{ ref, payload }] */
export function startBatch(parent, tipo, notas, { commit, nome = '' }) {
  const id = crypto.randomUUID();
  const loteId = L.novoLoteId(); // ID legível do envio (LOTE-AAAAMMDD-XXXX), gravado em cada nota do histórico
  const job = {
    id, loteId, tipo, nome, estado: 'na fila', worker: null, total: notas.length, feitos: 0, atual: null, inicio: new Date().toISOString(), fim: null, cancelado: false,
    resultados: notas.map((n) => ({ ref: n.ref, status: 'na fila' })), documentos: notas.map(n=>({ref:n.ref,tipo:n.tipo||tipo,numero:n.payload.nf?.numero||n.payload.doc?.numero,fornecedor:n.payload.fornecedor?.nome})),
  };
  jobs.set(id, job);
  owners.set(id, parent.id);
  parent.lotesAtivos = (parent.lotesAtivos || 0) + 1;
  parent.emLote = true;
  (async () => {
    // Resolve OS explícita para a mesma chave de placa usada pelo modo automático.
    const keys = new Set();
    for (const n of notas) {
      const os = n.payload.os;
      if (os?.modo === 'existente') {
        const detail = await getServiceOrder(parent, os.id);
        if (!detail.placa) throw new Error('Não foi possível identificar a placa da OS '+os.id);
        keys.add('placa:'+String(detail.placa).toUpperCase().replace(/[^A-Z0-9]/g,''));
        keys.add('os:'+os.id);
      } else if (os?.placa) keys.add('placa:'+String(os.placa).toUpperCase().replace(/[^A-Z0-9]/g,''));
      // Conservador: peças em comum e cadastros novos não concorrem entre grupos.
      for (const it of n.payload.itens || []) {
        if (it.produto?.id) keys.add('produto:'+it.produto.id);
        if (it.novo?.code) keys.add('codigo:'+String(it.novo.code).trim().toUpperCase());
        if (it.acao === 'cadastrar') keys.add('cadastro-pecas');
      }
    }
    await scheduler.run(keys, async worker => {
    job.worker = worker;
    job.estado = 'executando';
    const page = await parent.context.newPage();
    const s = { id: parent.id, context: parent.context, page, busy: null,
      get email() { return parent.email; },
      get status() { return parent.status; },
      set status(v) { parent.status = v; },
      get lastUsed() { return parent.lastUsed; },
      set lastUsed(v) { parent.lastUsed = v; }
    };
    try {
    // Login caiu: pausa o lote e espera o usuário entrar de novo (até 12 h); depois segue de onde parou.
    const esperarLogin = async () => {
      const limite = Date.now() + 12 * 3600_000;
      while (s.status !== 'ok' && !job.cancelado && Date.now() < limite) {
        job.pausado = 'O login no ESL caiu — entre de novo e o lote continua sozinho.';
        await new Promise((ok) => setTimeout(ok, 5000));
      }
      job.pausado = null;
      return s.status === 'ok';
    };
    const lancarNota = async (i, n, passada, tentativa = 1) => {
      if (s.status !== 'ok' && !(await esperarLogin())) job.cancelado = true;
      if (job.cancelado) {
        job.resultados[i] = { ref: n.ref, status: 'cancelado' };
        return;
      }
      job.atual = passada > 1 ? `${n.ref} (nova tentativa automática)` : n.ref;
      job.resultados[i] = { ref: n.ref, status: 'lançando' };
      try {
        const ro = await resolveOs(s, n.payload.os);
        if (ro.erro) {
          job.resultados[i] = { ref: n.ref, status: 'pendente', ok: false, error: ro.erro, osAbertas: ro.osAbertas };
        } else {
          const payload = { ...n.payload, os: ro.os };
          // liga a trilha de telas: print do ESL antes/depois de cada Salvar
          const trilha = [];
          s.page._trail = trilha;
          s.page._onShot = (t) => (job.ultimaTela = { ref: n.ref, legenda: t.legenda, em: t.em, img: t.img });
          telas.set(`${id}|${n.ref}`, trilha);
          const r = (n.tipo || tipo) === 'pecas' ? await lancarPecas(s, payload, { commit, loteId }) : await lancarServico(s, payload, { commit, loteId });
          delete r.servicosOs;
          if (r.screenshot) telas.get(`${id}|${n.ref}`)?.push({ em: new Date().toISOString(), legenda: r.ok ? 'tela final' : 'tela no momento do erro', img: r.screenshot });
          delete r.screenshot;
          job.resultados[i] = { ref: n.ref, status: r.ok ? 'lançado' : 'erro', destinoOs: ro.info, qtdTelas: telas.get(`${id}|${n.ref}`)?.length || 0, passada, ...r };
        }
      } catch (e) {
        job.resultados[i] = { ref: n.ref, status: 'erro', ok: false, error: e.message };
        if (e.status === 401) s.status = 'expirada';
      }
      s.page._trail = null;
      s.page._onShot = null;
      // caiu o login durante esta nota: espera relogar e refaz a nota (a retomada não repete o que já foi gravado)
      if (s.status !== 'ok' && tentativa < 3 && !job.cancelado) {
        job.resultados[i] = { ref: n.ref, status: 'na fila', aviso: 'aguardando novo login para continuar' };
        return lancarNota(i, n, passada, tentativa + 1);
      }
    };
      for (const [i, n] of notas.entries()) {
        await lancarNota(i, n, 1);
        job.feitos++;
      }
      // 2ª passada: notas que deram erro no meio do caminho (retomáveis) são relançadas sozinhas —
      // a retomada não repete o que já foi gravado. Validação, duplicidade e "pendente" (falta decisão) ficam de fora.
      const deNovo = notas.map((n, i) => [i, n]).filter(([i]) => job.resultados[i]?.status === 'erro' && job.resultados[i]?.retomavel && !job.resultados[i]?.precisaConfirmar && !job.resultados[i]?.precisaConfirmarPeca && !job.resultados[i]?.hodometroCorrecao);
      if (deNovo.length && !job.cancelado) {
        job.segundaPassada = deNovo.length;
        await new Promise((ok) => setTimeout(ok, 30_000)); // dá um respiro ao ESL
        for (const [i, n] of deNovo) await lancarNota(i, n, 2);
      }
    } finally {
      await page.close().catch(() => {});
    }
    }, () => job.cancelado);
  })().catch(e => {
    job.erro = e.message;
    for (const r of job.resultados) if (['na fila','lançando'].includes(r.status)) Object.assign(r,{status:'erro',ok:false,error:e.message});
  }).finally(() => {
    if (job.cancelado) for (const r of job.resultados) if (r.status === 'na fila') r.status = 'cancelado';
    parent.lotesAtivos--;
    parent.emLote = parent.lotesAtivos > 0;
    job.atual = null;
    job.estado = job.cancelado ? 'cancelado' : job.erro || job.resultados.some(r=>r.status!=='lançado') ? 'com pendências' : 'finalizado';
    job.fim = new Date().toISOString();
  });
  return job;
}

export const getBatch = (id, owner) => owners.get(id) === owner ? jobs.get(id) || null : null;
export const listBatches = owner => [...jobs.values()].filter(j => owners.get(j.id) === owner).map(({ultimaTela,...j}) => j);
export function cancelBatch(id) {
  const j = jobs.get(id);
  if (j) { j.cancelado = true; scheduler.pump(); }
  return j;
}

/** Telas capturadas de uma nota do lote (legenda + imagem). */
export const getTelas = (id, ref) => telas.get(`${id}|${ref}`) || [];
