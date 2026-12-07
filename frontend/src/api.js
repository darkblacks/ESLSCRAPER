import { ref } from 'vue';

// Endereço do backend e chave da API: o que estiver salvo neste navegador (tela /admin) vale mais que o do build.
const ENV_API = import.meta.env.VITE_API_URL || 'http://localhost:3333';
const ENV_KEY = import.meta.env.VITE_API_KEY || '';
const lsGet = (k) => {
  try {
    return localStorage.getItem(k) || '';
  } catch {
    return '';
  }
};
export const conexaoCfg = ref({ url: lsGet('esl_api_url') || ENV_API, key: lsGet('esl_api_key') || ENV_KEY });
export function salvarConexao({ url, key }) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  try {
    if (u && u !== ENV_API) localStorage.setItem('esl_api_url', u);
    else localStorage.removeItem('esl_api_url');
    if (key && key !== ENV_KEY) localStorage.setItem('esl_api_key', key);
    else localStorage.removeItem('esl_api_key');
  } catch {}
  conexaoCfg.value = { url: u || ENV_API, key: key || ENV_KEY };
}
export const padraoConexao = { url: ENV_API, key: ENV_KEY };
/** Erro de chave da API (o servidor trocou a chave): o App manda para /admin. */
export const chaveInvalida = ref(false);

// sessão ESL fica só no sessionStorage (some ao fechar a aba)
export const sessionId = ref(sessionStorage.getItem('esl_session') || '');
/** Pedido de login vindo do backend: null | { reuse: sessionId|null, motivo } — o App mostra o login por cima, sem perder a tela. */
export const authNeeded = ref(null);
export function pedirLogin(motivo, reuse = null) {
  if (!authNeeded.value) authNeeded.value = { motivo, reuse };
}
export function setSession(id) {
  sessionId.value = id || '';
  if (id) sessionStorage.setItem('esl_session', id);
  else sessionStorage.removeItem('esl_session');
}

async function call(method, path, body) {
  const res = await fetch(conexaoCfg.value.url + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': conexaoCfg.value.key,
      ...(sessionId.value ? { 'X-Session-Id': sessionId.value } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'api_key') chaveInvalida.value = true;
  else if (res.status === 401 && !path.startsWith('/api/auth/')) {
    if (data.code === 'reauth') pedirLogin(data.error, sessionId.value); // mesma sessão: o lote pausado continua
    else if (sessionId.value) pedirLogin(data.error || 'Sua sessão terminou. Entre de novo.');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || `HTTP ${res.status}`), { data, status: res.status });
  return data;
}

const q = (o) => '?' + new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();

/** Baixa um PDF do backend (com chave e sessão nos cabeçalhos) → { blob, incluidos, faltaram }. */
async function pdf(path) {
  const res = await fetch(conexaoCfg.value.url + path, {
    headers: { 'X-API-Key': conexaoCfg.value.key, ...(sessionId.value ? { 'X-Session-Id': sessionId.value } : {}) },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.code === 'api_key') chaveInvalida.value = true;
    else if (res.status === 401 && sessionId.value) pedirLogin(data.error || 'Sua sessão terminou. Entre de novo.');
    throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data, status: res.status });
  }
  const faltaram = decodeURIComponent(res.headers.get('X-Pedidos-Faltaram') || '');
  return { blob: await res.blob(), incluidos: Number(res.headers.get('X-Pedidos-Incluidos') || 0), faltaram };
}

/** Chamadas do painel de administração do servidor: usa a sessão do ESL já logada (X-Session-Id), sem senha extra. */
export async function adminCall(method, body, url = conexaoCfg.value.url) {
  const res = await fetch(url + '/api/admin/config', {
    method,
    headers: { 'Content-Type': 'application/json', ...(sessionId.value ? { 'X-Session-Id': sessionId.value } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.code, status: res.status });
  return data;
}

// Catálogos isolados por sessão e servidor; busca indexada em memória + IndexedDB.
const catalogos=new Map(),catalogRevision=ref(0);
const kinds=['vehicles','products:part','products:service','set-items','groups','warehouses','people','employees','units','filiais'];
const normal=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const scope=()=>JSON.stringify([conexaoCfg.value.url,sessionId.value]);
function catalog(kind,id=scope()){
 const k=JSON.stringify([id,kind]);
 if(!catalogos.has(k))catalogos.set(k,{rows:new Map(),terms:new Map(),pending:new Map(),loaded:0});
 return catalogos.get(k);
}
function absorb(c,rows,at=Date.now()){
 for(const row of rows||[])if(row?.id!=null)c.rows.set(String(row.id),{row,term:normal([row.nome,row.text,row.codigo,row.grupo,row.placa,row.modelo,row.frota,row.documento,row.filial].filter(Boolean).join(' '))});
 c.loaded=at;catalogRevision.value++;
}
let dbPromise;
function database(){
 if(!globalThis.indexedDB)return Promise.resolve(null);
 if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
  const req=indexedDB.open('esl-catalog-v2',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('snapshots');
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });return dbPromise;
}
async function stored(id,kind,c,write=false){
 try{
  const db=await database();if(!db)return;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id));
  const key=[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')+':'+kind;
  await new Promise((resolve,reject)=>{
   const tx=db.transaction('snapshots',write?'readwrite':'readonly'),store=tx.objectStore('snapshots');
   if(write)store.put({loaded:c.loaded,rows:[...c.rows.values()].map(x=>x.row)},key);
   else{const req=store.get(key);req.onsuccess=()=>{const v=req.result;if(v&&Date.now()-v.loaded<86400000&&!c.loaded)absorb(c,v.rows,v.loaded);};}
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
  });
 }catch{}
}
export function catalogLocal(kind,term=''){
 catalogRevision.value;if(!sessionId.value)return [];
 const words=normal(term).split(/\s+/).filter(Boolean),out=[];
 for(const {row,term:text} of catalog(kind).rows.values()){if(words.every(w=>text.includes(w))){out.push(row);if(out.length>=100)break;}}
 return out;
}
async function catalogSearch(kind,term=''){
 const id=scope(),c=catalog(kind,id),t=normal(term);
 if(c.terms.has(t)&&Date.now()-c.terms.get(t).at<300000)return c.terms.get(t).rows;
 if(c.pending.has(t))return c.pending.get(t);
 const productKind=kind.startsWith('products:')?kind.split(':')[1]:null;
 const p=call('GET','/api/lookup/'+(productKind?'products':kind)+q({term,kind:productKind})).then(rows=>{
  const safe=rows.map(({hodometro,saldo,...row})=>row);
  absorb(c,safe);c.terms.set(t,{at:Date.now(),rows:safe});void stored(id,kind,c,true);return safe;
 }).finally(()=>c.pending.delete(t));
 c.pending.set(t,p);return p;
}
export const catalogLookup=catalogSearch;
let warming=null;
const catalogErrors=ref([]);
export async function warmCatalogs(force=false){
 if(!sessionId.value)return;
 const id=scope();if(warming?.id===id)return warming.promise;
 const promise=(async()=>{
  await Promise.all(kinds.map(k=>stored(id,k,catalog(k,id))));
  const snap=await call('GET','/api/catalog'+q({refresh:force?'1':''}));if(scope()!==id)return;
  catalogErrors.value=Object.keys(snap.errors||{});
  await Promise.all(Object.entries(snap.catalogs||{}).map(async ([kind,data])=>{
   if(!Array.isArray(data.rows))return;const c=catalog(kind,id);absorb(c,data.rows,data.updated||Date.now());await stored(id,kind,c,true);
  }));catalogRevision.value++;
 })().finally(()=>{if(warming?.id===id)warming=null;});
 warming={id,promise};return promise;
}
export function catalogInfo(){
 catalogRevision.value;const counts=kinds.map(k=>catalog(k)),total=counts.reduce((s,c)=>s+c.rows.size,0),at=Math.max(0,...counts.map(c=>c.loaded));
 return total?'Catálogo do ESL: '+total.toLocaleString('pt-BR')+' itens guardados neste navegador · atualizado em '+new Date(at).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})+(catalogErrors.value.length?' · não foi possível atualizar: '+catalogErrors.value.join(', '):'')+' · o que não estiver aqui é buscado direto no ESL':'Catálogo do ESL ainda não carregado — as buscas vão direto no ESL.';
}
export const api = {
  health: () => call('GET', '/api/health'),
  login: (email, password, sessionId) => call('POST', '/api/auth/login', { email, password, sessionId }),
  code: (sessionId, code) => call('POST', '/api/auth/code', { sessionId, code }),
  resend: (sessionId) => call('POST', '/api/auth/code/resend', { sessionId }),
  status: () => call('GET', '/api/auth/status'),
  logout: () => call('POST', '/api/auth/logout'),
  modules: () => call('GET', '/api/modules'),
  menu: (mod) => call('GET', `/api/menu/${mod}`),
  list: (route) => call('GET', '/api/list' + q({ route })),
  form: (route, newHref) => call('GET', '/api/form' + q({ route, newHref })),
  insert: (payload) => call('POST', '/api/insert', payload),
  mntPreview: (files) => call('POST', '/api/manutencao/preview', { files }),
  mntLancar: (payload) => call('POST', '/api/manutencao/lancar', payload),
  mntHistorico: () => call('GET', '/api/manutencao/historico'),
  vehicles: (term) => call('GET', '/api/lookup/vehicles' + q({ term })),
  products: (term, kind) => ['part','service'].includes(kind) ? catalogSearch('products:'+kind,term) : call('GET', '/api/lookup/products' + q({ term, kind })),
  people: (term) => call('GET', '/api/lookup/people' + q({ term })),
  employees: (term) => call('GET', '/api/lookup/employees' + q({ term })),
  setItems: (term) => catalogSearch('set-items',term),
  warehouses: (term) => catalogSearch('warehouses',term),
  groups: (term) => catalogSearch('groups',term),
  units: () => call('GET', '/api/lookup/units'),
  filiais: () => call('GET', '/api/lookup/filiais'),
  serviceOrders: (term, status) => call('GET', '/api/lookup/service-orders' + q({ term, status })),
  serviceOrder: (id) => call('GET', `/api/lookup/service-orders/${id}`),
  xmlServicosPreview: (file) => call('POST', '/api/xml/servicos/preview', { file }),
  xmlServicosLancar: (payload) => call('POST', '/api/xml/servicos/lancar', payload),
  tiposEntrada: () => call('GET', '/api/xml/pecas/tipos-entrada'),
  buscarXmlChave: (chave) => call('POST', '/api/xml/buscar-chave', { chave }),
  xmlPecasPreview: (file) => call('POST', '/api/xml/pecas/preview', { file }),
  xmlPecasLancar: (payload) => call('POST', '/api/xml/pecas/lancar', payload),
  loteStart: (tipo, notas, nome) => call('POST', '/api/xml/lote', { tipo, notas, nome }),
  comandoPrevia: (texto) => call('POST', '/api/comando/previa', { texto }),
  comandoLancar: (texto, refs) => call('POST', '/api/comando/lancar', { texto, refs }),
  lotes: () => call('GET', '/api/xml/lotes'),
  loteStatus: (id) => call('GET', `/api/xml/lote/${id}`),
  loteTelas: (id, ref) => call('GET', `/api/xml/lote/${id}/telas/${ref}`),
  loteCancel: (id) => call('POST', `/api/xml/lote/${id}/cancelar`),
  xmlHistorico: (filtros = {}) => call('GET', '/api/xml/historico' + q(typeof filtros === 'string' ? { tipo: filtros } : filtros)),
  // PDF do pedido de compra de uma nota / de todas as notas concluídas dos filtros (Imprimir Tudo)
  pedidoPdf: (docKey) => pdf(`/api/xml/historico/${encodeURIComponent(docKey)}/pedido.pdf`),
  pedidosPdf: (filtros = {}) => pdf('/api/xml/historico/pedidos.pdf' + q(filtros)),
  completarHistorico: () => call('POST', '/api/xml/historico/completar'),
};
