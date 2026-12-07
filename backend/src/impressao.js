// Impressão do PEDIDO DE COMPRA e da OS de cada nota, capturada como PDF no servidor (e juntada num PDF só).
//
// No ESL (lido no JS): pedido → printPurchaseOrder → window.open('/purchase/order/<products|services>/print?ids=<id>');
// OS → printServiceOrder → window.open('/fleet/service_orders/print?ids=<id>') (conferido em 07/12/2026).
// As páginas são HTML (não PDF), imprimem UM registro por vez e chamam window.print() ao carregar.
// Aqui: abre cada página numa ABA PRÓPRIA da mesma sessão (não mexe na aba de trabalho), desliga window.print antes de
// carregar e gera o PDF pelo próprio Chromium headless (page.pdf, mídia "print"). Nunca abre diálogo de impressão.
//
// Arquivos (data/pedidos/, fora do git, dentro do backup): <id>.pdf (pedido de peças), serv-<id>.pdf (pedido de serviço),
// os-<id>.pdf (OS). Histórico: etapas.impressao. "Imprimir" de uma nota = pedido + OS no mesmo PDF.
import fs from 'node:fs';
import path from 'node:path';
import * as L from './ledger.js';
import { BASE } from './esl.js';
import { mesclarPdfs } from './pdf.js';

const DIR = path.resolve('data', 'pedidos');
const idOk = (id) => /^\d{1,12}$/.test(String(id));
export const arquivoPedido = (pedidoId, kind = 'products') => (idOk(pedidoId) ? path.join(DIR, `${kind === 'services' ? 'serv-' : ''}${pedidoId}.pdf`) : null);
export const arquivoOs = (osId) => (idOk(osId) ? path.join(DIR, `os-${osId}.pdf`) : null);
const existe = (f) => !!f && fs.existsSync(f);
export const temPdf = (pedidoId, kind = 'products') => existe(arquivoPedido(pedidoId, kind));

/** Documentos imprimíveis de uma nota, na ordem em que saem: pedido de compra e depois a OS. */
export function documentosDaNota(r) {
  const e = r?.etapas || {};
  const docs = [];
  const pedidoId = e.entrada?.pedidoId || e.impressao?.pedidoId;
  const kind = e.entrada?.kind === 'services' || r?.tipo === 'servico' ? 'services' : 'products';
  if (pedidoId) {
    docs.push({ tipo: 'pedido', id: pedidoId, kind, numero: e.entrada?.pedidoNumero || e.impressao?.pedidoNumero || null,
      arquivo: arquivoPedido(pedidoId, kind), url: `/purchase/order/${kind}/print?ids=${pedidoId}` });
  }
  if (e.os?.id) {
    docs.push({ tipo: 'os', id: e.os.id, numero: e.os.numero || null, arquivo: arquivoOs(e.os.id), url: `/fleet/service_orders/print?ids=${e.os.id}` });
  }
  return docs.filter((d) => d.arquivo);
}

/** Abre uma página de impressão do ESL numa aba própria (mesma sessão) e salva o PDF. Devolve o Buffer. */
async function capturar(s, url, destino) {
  const page = await s.context.newPage();
  try {
    await page.addInitScript(() => {
      window.print = () => {}; // a página do ESL chama print() ao carregar: no servidor não abre nada
    });
    await page.goto(`${BASE}${url}`, { waitUntil: 'load', timeout: 30_000 });
    if (/\/users\/sign_in/.test(page.url())) {
      const e = new Error('Sessão expirada no ESL. Faça login de novo.');
      e.status = 401;
      throw e;
    }
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    if (!pdf?.length || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('O Chromium não gerou um PDF válido.');
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(destino + '.tmp', pdf);
    fs.renameSync(destino + '.tmp', destino);
    return pdf;
  } finally {
    await page.close().catch(() => {});
  }
}

/** Abre a impressão do pedido (peças ou serviços) numa aba própria e devolve o PDF (Buffer). */
export async function capturarPedido(s, pedidoId, kind = 'products') {
  if (!idOk(pedidoId)) throw new Error('Pedido inválido para impressão.');
  return capturar(s, `/purchase/order/${kind === 'services' ? 'services' : 'products'}/print?ids=${pedidoId}`, arquivoPedido(pedidoId, kind));
}

/** Abre a impressão da OS numa aba própria e devolve o PDF (Buffer). */
export async function capturarOs(s, osId) {
  if (!idOk(osId)) throw new Error('OS inválida para impressão.');
  return capturar(s, `/fleet/service_orders/print?ids=${osId}`, arquivoOs(osId));
}

/**
 * Depois do lançamento: captura o PDF do pedido de compra e o da OS da nota (o que ainda não houver) e registra no
 * histórico. Nunca derruba o lançamento — erro vira aviso (etapas.impressao.ok = false) e pode ser refeito pelo histórico.
 */
export async function registrarImpressao(s, key) {
  const reg = L.get(key);
  const docs = documentosDaNota(reg);
  if (!docs.length) return null; // NF avulsa sem OS: nada para imprimir
  const t0 = Date.now();
  const pedido = docs.find((d) => d.tipo === 'pedido');
  const os = docs.find((d) => d.tipo === 'os');
  const base = { pedidoId: pedido?.id || null, pedidoNumero: pedido?.numero || null, kind: pedido?.kind || null, osId: os?.id || null, osNumero: os?.numero || null };
  const erros = [];
  for (const d of docs) {
    if (existe(d.arquivo)) continue;
    try {
      await capturar(s, d.url, d.arquivo);
    } catch (e) {
      erros.push(`${d.tipo === 'os' ? 'OS' : 'pedido'}: ${e.message}`);
      if (e.status === 401) break;
    }
  }
  const arquivos = docs.filter((d) => existe(d.arquivo)).map((d) => path.basename(d.arquivo));
  console.log(`[tempo] ${((Date.now() - t0) / 1000).toFixed(1)}s — PDF ${docs.map((d) => `${d.tipo} ${d.numero || d.id}`).join(' + ')}`);
  return L.step(key, 'impressao', { ...base, ok: !erros.length, arquivos, arquivo: arquivos[0] || null, erro: erros.join(' | ') || null });
}

/** Filtros do histórico: { tipo, lote, status, nf, de, ate } (de/ate = AAAA-MM-DD, pela data de início). */
export function filtrarHistorico(lista, f = {}) {
  const nf = String(f.nf || '').replace(/\D/g, '');
  const lote = String(f.lote || '').trim().toUpperCase();
  return lista.filter((r) => {
    if (f.tipo && r.tipo !== f.tipo) return false;
    if (f.status && r.status !== f.status) return false;
    if (lote && !(r.lotes || [r.lote]).some((l) => String(l || '').toUpperCase().includes(lote))) return false;
    if (nf && !String(r.numero || '').replace(/^0+/, '').includes(nf.replace(/^0+/, ''))) return false;
    const dia = String(r.inicio || '').slice(0, 10);
    if (f.de && dia < f.de) return false;
    if (f.ate && dia > f.ate) return false;
    return true;
  });
}

/** Linha do histórico para o site: registro + pedido/OS/PDF. */
export function resumoHistorico(r) {
  const docs = documentosDaNota(r);
  const pedido = docs.find((d) => d.tipo === 'pedido');
  const os = docs.find((d) => d.tipo === 'os');
  return {
    ...r,
    pedidoId: pedido?.id || null,
    pedidoNumero: pedido?.numero || null,
    osId: os?.id || null,
    osNumero: os?.numero || null,
    imprimivel: docs.map((d) => d.tipo), // ex.: ['pedido', 'os']
    temPdf: docs.length > 0 && docs.every((d) => existe(d.arquivo)),
    impressaoErro: r.etapas?.impressao?.ok === false ? r.etapas.impressao.erro : null,
  };
}

/** PDF de uma nota: pedido de compra + OS no mesmo arquivo (os salvos, ou captura agora se houver sessão no ESL). */
export async function pdfDaNota(s, key) {
  const r = L.get(key);
  if (!r) throw Object.assign(new Error('Nota não encontrada no histórico.'), { status: 404 });
  const docs = documentosDaNota(r);
  if (!docs.length) throw Object.assign(new Error('Esta nota não tem pedido de compra nem OS para imprimir.'), { status: 404 });
  if (!docs.every((d) => existe(d.arquivo))) {
    if (!s || s.status !== 'ok') throw Object.assign(new Error('PDF ainda não capturado e não há sessão no ESL para capturar agora. Entre no ESL e tente de novo.'), { status: 409 });
    const res = await registrarImpressao(s, key);
    if (!res?.ok && !docs.some((d) => existe(d.arquivo))) throw Object.assign(new Error(`Não consegui gerar o PDF: ${res?.erro || 'erro desconhecido'}`), { status: 502 });
  }
  const bufs = docs.filter((d) => existe(d.arquivo)).map((d) => fs.readFileSync(d.arquivo));
  return bufs.length === 1 ? bufs[0] : mesclarPdfs(bufs);
}

/**
 * Um PDF só com os pedidos das notas (na ordem da lista). Notas sem PDF são capturadas agora se houver sessão.
 * Devolve { pdf, incluidas, faltaram: [{ numero, motivo }] }.
 */
export async function pdfMesclado(s, registros, { max = 200 } = {}) {
  const buffers = [];
  const incluidas = [];
  const faltaram = [];
  for (const r of registros.slice(0, max)) {
    try {
      buffers.push(await pdfDaNota(s, r.docKey));
      incluidas.push(r.numero);
    } catch (e) {
      faltaram.push({ numero: r.numero, motivo: e.message });
    }
  }
  if (!buffers.length) throw Object.assign(new Error(faltaram[0]?.motivo || 'Nenhum pedido para imprimir com esses filtros.'), { status: faltaram.length ? 409 : 404, faltaram });
  return { pdf: mesclarPdfs(buffers), incluidas, faltaram };
}

/** Lote das notas lançadas antes de existir o ID de lote: um por dia de início (LOTE-AAAAMMDD-ANT). */
export const loteAntigoDe = (r) => {
  const d = new Date(r.inicio || Date.now());
  const sp = new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
  return `LOTE-${sp}-ANT`;
};

/**
 * "Completar histórico": pega o que já foi lançado e completa o que falta para imprimir.
 *  1) notas sem lote ganham LOTE-AAAAMMDD-ANT (pelo dia em que foram lançadas);
 *  2) notas CONCLUÍDAS (peças ou serviço) com pedido de compra e/ou OS sem PDF → captura agora (com a sessão do ESL).
 * Faz no máximo `max` capturas por chamada (o site chama de novo até `restantes` = 0). Idempotente.
 */
/** Notas sem lote (lançadas antes do ID de lote) ganham LOTE-AAAAMMDD-ANT. Automático: na subida e ao abrir o histórico. */
export function migrarLotesAntigos() {
  let n = 0;
  for (const r of L.all()) {
    if (!r.lote && !(r.lotes || []).length) {
      L.marcarLote(r.docKey, loteAntigoDe(r));
      n++;
    }
  }
  return n;
}

export async function completarHistorico(s, { max = 15 } = {}) {
  const lotesAtribuidos = migrarLotesAntigos();
  const todos = L.all();
  const pendentes = todos
    .map(resumoHistorico)
    .filter((r) => r.status === 'concluido' && r.imprimivel.length && !r.temPdf)
    .sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)));
  const capturados = [];
  const falhas = [];
  for (const r of pendentes.slice(0, max)) {
    const res = await registrarImpressao(s, r.docKey);
    if (res?.ok) capturados.push({ numero: r.numero, pedido: res.pedidoNumero || res.pedidoId, os: res.osNumero || res.osId });
    else {
      falhas.push({ numero: r.numero, motivo: res?.erro || 'erro desconhecido' });
      if (/sess[aã]o expirada|sign_in/i.test(res?.erro || '')) break; // login caiu: para aqui, o resto fica para depois
    }
  }
  const restantes = Math.max(0, pendentes.length - capturados.length - falhas.length);
  return { lotesAtribuidos, capturados, falhas, restantes, totalPendentes: pendentes.length };
}
