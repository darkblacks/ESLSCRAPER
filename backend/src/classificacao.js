// Classificação conservadora de descrições fiscais contra o catálogo real do ESL.
const normalize = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const stop = new Set('DE DA DO DAS DOS E EM COM PARA POR UM UMA SERVICO SERVICOS PECA PECAS PRODUTO PRODUTOS TROCA SUBSTITUICAO REPARO MANUTENCAO EXECUCAO VALOR REFERENTE NOTA NF SEM'.split(' '));
const tokens = (s) => [...new Set(normalize(s).match(/[A-Z]{3,}/g) || [])].filter(w => !stop.has(w));
const rules = [
  ['FREIO', /\b(FREIOS?|LONAS?|PASTILHAS?|DISCOS? DE FREIO|CUI(CA|CAS)|TAMBOR DE FREIO)\b/],
  ['SUSPENSAO', /\b(SUSPENSAO|AMORTECEDOR(?:ES)?|MOLAS?|FEIXE|BUCHAS? DE MOLA)\b/],
  ['DIRECAO', /\b(DIRECAO|TERMINAL DE DIRECAO|BARRA DE DIRECAO|PIVO)\b/],
  ['ELETRICA', /\b(ELETRIC[AO]|ALTERNADOR|BATERIAS?|FAROIS?|FAROL|LANTERNAS?|MOTOR DE PARTIDA|CHICOTE)\b/],
  ['CABINE', /\b(CABINE|RETROVISOR(?:ES)?|PARABRISA|PARA BRISA|LIMPADOR|BANCO DO MOTORISTA)\b/],
  ['PNEU', /\b(PNEUS?|BORRACHARIA|RECAPAGEM|ALINHAMENTO|BALANCEAMENTO)\b/],
  ['TRANSMISSAO', /\b(TRANSMISSAO|EMBREAGEM|CARDAN|DIFERENCIAL|CAMBIO)\b/],
  ['AR CONDICIONADO', /\b(AR CONDICIONADO|CLIMATIZADOR)\b/],
  ['MOTOR', /\b(MOTOR|PISTAO|VIRABREQUIM|CABECOTE|INJETOR(?:ES)?)\b/],
  ['LUBRIFICACAO', /\b(LUBRIFICACAO|LUBRIFICANTE|OLEO LUBRIFICANTE|GRAXA)\b/],
  ['FILTRO', /\b(FILTROS?|ELEMENTO FILTRANTE)\b/],
];
export function temas(text) {
  const s = normalize(text).replace(/[^A-Z0-9]+/g, ' ');
  // Evita confundir motor de partida (elétrica) com motor do veículo.
  return rules.filter(([name,re]) => re.test(s) && !(name === 'MOTOR' && /MOTOR DE PARTIDA/.test(s))).map(([name]) => name);
}
export function rankCatalog(text, candidates, kind) {
  const words = tokens(text);
  const cats = temas(text);
  const input = normalize(text);
  const byId = new Map();
  for (const c of candidates) {
    if (!c?.id) continue;
    const label = c.nome || c.text;
    const ws = tokens(label);
    if (!ws.length) continue;
    const overlap = ws.filter(w => words.includes(w)).length;
    const cat = cats.length === 1 && normalize(label).includes(cats[0]);
    const exact = normalize(label).trim() === input.trim();
    let score = exact ? 100 : overlap * 12 + (overlap === ws.length ? 16 : 0) + (cat ? 20 : 0);
    if (kind === 'set' && cat && ws.some(w => words.includes(w) && !tokens(cats[0]).includes(w))) score += 18;
    if (kind === 'service' && overlap >= 2 && overlap === ws.length) score += 12;
    // Um grupo abrangente pode corresponder por categoria inequívoca.
    if (kind === 'group' && cat && ws.length === tokens(cats[0]).length) score = Math.max(score, 65);
    // Conjunto/item só pela categoria: deixa em dúvida se houver opções similares.
    if (kind === 'set' && cat && overlap === 0) score = Math.max(score, 20);
    if (kind === 'service' && !overlap && !exact) continue;
    if (score > 0) {
      const option = { id: c.id, text: c.text || c.nome, score, sub: 'Correspondência com a descrição do XML' };
      if (!byId.has(String(c.id)) || byId.get(String(c.id)).score < score) byId.set(String(c.id), option);
    }
  }
  const options = [...byId.values()].sort((a,b) => b.score-a.score).slice(0,8);
  const top = options[0], second = options[1];
  const min = kind === 'group' ? 45 : 48;
  const selected = top && top.score >= min && (!second || top.score-second.score >= 15) && cats.length <= 1 ? top : null;
  return { selected, options };
}
export function createClassifier({setItems, groups, services}) {
  const cache = new Map();
  async function search(kind, fn, term) {
    const k = kind + ':' + term;
    if (!cache.has(k)) cache.set(k, Promise.resolve().then(() => fn(term)).catch(() => []));
    return cache.get(k);
  }
  return async (text, kind, extra = []) => {
    const cats = temas(text);
    const words = tokens(text);
    const terms = [...new Set([...extra.filter(Boolean), ...cats, words.slice(0,2).join(' '), ...words.slice(0,2)].filter(t => t.length >= 3))].slice(0,5);
    const fn = {set:setItems,group:groups,service:services}[kind];
    const hits = (await Promise.all(terms.map(t => search(kind,fn,t)))).flat();
    return rankCatalog(text,hits,kind);
  };
}

/* ------------------------------------------------------------------ */
/* Peça nova: classificação pelas peças JÁ cadastradas no ESL          */
/* ------------------------------------------------------------------ */

/** Semelhança 0..1 entre a descrição do XML e o nome de uma peça do ESL. Exige o mesmo "substantivo" (1ª palavra). */
export function semelhanca(descricao, nome) {
  const a = tokens(descricao), b = tokens(nome);
  if (!a.length || !b.length || !b.includes(a[0])) return 0;
  const comum = a.filter((w) => b.includes(w)).length;
  return comum / Math.sqrt(a.length * b.length);
}

function apurar(votos, { minShare = 0.6, minPeso = 0.8 } = {}) {
  const porId = new Map();
  for (const v of votos) {
    if (!v.alvo?.id) continue;
    const k = String(v.alvo.id);
    const cur = porId.get(k) || { id: v.alvo.id, text: v.alvo.text, peso: 0, fontes: [] };
    cur.peso += v.peso;
    if (cur.fontes.length < 3) cur.fontes.push(v.fonte);
    porId.set(k, cur);
  }
  const total = [...porId.values()].reduce((a, x) => a + x.peso, 0);
  const options = [...porId.values()].sort((a, b) => b.peso - a.peso).slice(0, 8)
    .map((x) => ({ id: x.id, text: x.text, score: Math.round((x.peso / (total || 1)) * 100), sub: 'Usado em: ' + x.fontes.join(' · ') }));
  const top = [...porId.values()].sort((a, b) => b.peso - a.peso)[0];
  const selected = top && top.peso >= minPeso && top.peso / total >= minShare ? options[0] : null;
  return { selected, options, total };
}

/**
 * Vota conjunto/item e grupo a partir de:
 *  - peças parecidas já cadastradas no ESL (peso = semelhança do nome; +1 se o código casou com o item);
 *  - peças já vistas com o mesmo NCM (aprendido: 0,5 por peça, no máximo 1,5 por classificação).
 * vizinhos = [{ nome, codigo, score?, set:{id,text}, group:{id,text} }]; aprendidos = [{ set, group }]
 * gruposPecas = grupos do tipo "Peças" do ESL (fallback do grupo: o único/mais comum).
 */
export function votarClassificacao(descricao, vizinhos, aprendidos = [], gruposPecas = []) {
  const vs = [], vg = [];
  for (const v of vizinhos) {
    const sim = semelhanca(descricao, v.nome);
    const bonus = (v.score || 0) >= 85 ? 1 : 0;
    const peso = sim + bonus;
    if (peso < 0.3) continue;
    const fonte = (v.codigo ? v.codigo + ' ' : '') + String(v.nome || '').slice(0, 40);
    vs.push({ alvo: v.set, peso, fonte });
    vg.push({ alvo: v.group, peso, fonte });
  }
  const capado = (lista, campo) => {
    const n = new Map();
    for (const a of lista) if (a[campo]?.id) n.set(String(a[campo].id), { alvo: a[campo], k: (n.get(String(a[campo].id))?.k || 0) + 1 });
    return [...n.values()].map((x) => ({ alvo: x.alvo, peso: Math.min(1.5, 0.5 * x.k), fonte: `${x.k} peça(s) com o mesmo NCM` }));
  };
  vs.push(...capado(aprendidos, 'set'));
  vg.push(...capado(aprendidos, 'group'));
  const set = apurar(vs);
  let group = apurar(vg, { minShare: 0.6, minPeso: 0.5 });
  const tiposPeca = gruposPecas.filter((g) => /PECA/.test(normalize(g.tipo || '')) || !g.tipo);
  if (!group.selected && tiposPeca.length) {
    // tema explícito (ex.: CORREIA) → grupo com esse nome; senão o grupo de peças mais votado ou o "PEÇAS"
    const porTema = tiposPeca.find((g) => tokens(g.nome).some((w) => tokens(descricao).includes(w)));
    const padrao = porTema || group.options.find((o) => tiposPeca.some((g) => String(g.id) === String(o.id))) ||
      tiposPeca.find((g) => /^PECAS?$/.test(normalize(g.nome).replace(/[^A-Z]/g, ''))) || (tiposPeca.length === 1 ? tiposPeca[0] : null);
    if (padrao) {
      const sel = { id: padrao.id, text: padrao.text || padrao.nome, score: 60, sub: porTema ? 'Grupo com o tema da descrição' : 'Grupo padrão de peças do ESL' };
      group = { selected: sel, options: [sel, ...group.options.filter((o) => String(o.id) !== String(sel.id))] };
    }
  }
  return { set, group };
}
