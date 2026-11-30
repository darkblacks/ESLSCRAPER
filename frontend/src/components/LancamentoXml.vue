<script setup>
// Lançamento automatizado de XML — duas abas independentes (o tipo é escolhido ANTES do upload).
import { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { api } from '../api.js';
import LoteServicos from './LoteServicos.vue';
import LotePecas from './LotePecas.vue';

defineProps({ commitEnabled: Boolean });

const aba = ref('grupos');
let seq = 0;
const grupos = ref([{ id: ++seq, nome: 'Grupo 1', aba: 'servicos', notas: [] }]);
const grupoAtivo = ref(1);
const grupo = computed(() => grupos.value.find(g => g.id === grupoAtivo.value));
function novoGrupo() {
  const id = ++seq;
  grupos.value.push({ id, nome: 'Grupo '+id, aba: 'servicos', notas: [] });
  grupoAtivo.value = id;
}
const resumoGrupo = ref(null);
async function preparar(g, tipo, notas) {
  if (!notas.length) throw new Error('Nenhum documento pronto para adicionar.');
  const incoming = JSON.parse(JSON.stringify(notas)).map(n => ({...n, tipo, ref: tipo+':'+n.ref}));
  const updates = new Map(incoming.map(n=>[n.ref,n]));
  g.notas = g.notas.map(n=>{ const replacement=updates.get(n.ref); updates.delete(n.ref); return replacement || n; });
  g.notas.push(...updates.values());
  g.aviso = incoming.length+' documento(s) confirmado(s) no grupo. Total: '+g.notas.length+'.';
  g.erro='';
  await nextTick();
  resumoGrupo.value?.scrollIntoView({behavior:'smooth',block:'start'});
  return g.notas.length;
}
function mover(g,i,d) {
  const j=i+d;
  if(j<0 || j>=g.notas.length) return;
  [g.notas[i],g.notas[j]]=[g.notas[j],g.notas[i]];
}
async function enviar(g) {
  if(g.enviando || !g.notas.length || (g.job && !g.job.fim)) return;
  if(!confirm('Enviar '+g.notas.length+' documento(s) para o ESL na ordem indicada?')) return;
  g.enviando=true; g.erro='';
  try {
    g.job=await api.loteStart('misto',g.notas,g.nome);
    g.enviadas=g.notas.map(n=>n.ref);
    g.notas=[];
    g.aviso='Grupo enviado para a fila.';
  } catch(e) { g.erro=e.message; } finally { g.enviando=false; }
}
const jobs = ref([]);
let timer;
let consultando=false;
async function atualizarGrupos() {
  if(consultando) return;
  consultando=true;
  try {
    jobs.value=await api.lotes();
    for(const g of grupos.value) if(g.job) g.job=jobs.value.find(j=>j.id===g.job.id)||g.job;
    if(detalhes.value && !detalhes.value.fim) await abrirJob(detalhes.value);
  } catch {} finally { consultando=false; }
}
onMounted(()=>{ atualizarGrupos(); timer=setInterval(atualizarGrupos,2500); });
onBeforeUnmount(()=>clearInterval(timer));
const detalhes = ref(null);
async function abrirJob(j) { try { detalhes.value=await api.loteStatus(j.id); } catch(e) { aviso.value=e.message; } }
async function cancelarJob(j) { if(confirm('Parar este grupo após a nota atual?')) { await api.loteCancel(j.id); await atualizarGrupos(); } }
const numeroNota = n => n.payload.nf?.numero || n.payload.doc?.numero || n.ref;
const historico = ref(null);
const ST = { concluido: ['ok', 'concluído'], em_andamento: ['warn', 'em andamento'], erro: ['err', 'incompleto'] };

// Filtros do histórico (lote, situação, NF, período) — o "Imprimir Tudo" usa os mesmos
const filtros = reactive({ lote: '', status: '', nf: '', de: '', ate: '' });
const carregando = ref(false);
const imprimindo = ref(''); // docKey em impressão, ou 'tudo'
const aviso = ref('');
const lotesConhecidos = computed(() => [...new Set((historico.value || []).flatMap((r) => r.lotes || (r.lote ? [r.lote] : [])))].sort().reverse());
const imprimiveis = computed(() => (historico.value || []).filter(podeImprimir));

function trocar(a) {
  aba.value = a;
  sessionStorage.setItem('xml_aba', a);
}
async function carregar() {
  carregando.value = true;
  aviso.value = '';
  try {
    historico.value = await api.xmlHistorico({ ...filtros });
  } catch (e) {
    historico.value = [{ erro: e.message }];
  } finally {
    carregando.value = false;
  }
}
async function verHistorico() {
  if (historico.value) historico.value = null;
  else await carregar();
}
function limparFiltros() {
  Object.assign(filtros, { lote: '', status: '', nf: '', de: '', ate: '' });
  carregar();
}
const filtrarPorLote = (l) => {
  filtros.lote = l;
  carregar();
};

/** Nota inserida com sucesso, de peças, com pedido de compra (o PDF já salvo ou capturável agora). */
const podeImprimir = (r) => r.status === 'concluido' && r.tipo === 'pecas' && !!r.pedidoId;

/** Carrega o PDF num iframe oculto e abre a impressão nativa do navegador (impressora da máquina do usuário). */
function imprimirBlob(blob) {
  const url = URL.createObjectURL(blob);
  let f = document.getElementById('esl-print-frame');
  if (!f) {
    f = document.createElement('iframe');
    f.id = 'esl-print-frame';
    f.title = 'impressão';
    // fora da tela, mas renderizado (com display:none o leitor de PDF não carrega e o print() falha)
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;opacity:0;';
    document.body.appendChild(f);
  }
  f.onload = () =>
    setTimeout(() => {
      try {
        f.contentWindow.focus();
        f.contentWindow.print();
      } catch {
        window.open(url, '_blank'); // navegador bloqueou: abre o PDF numa aba para imprimir de lá
      }
    }, 400);
  f.src = url;
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}
async function imprimir(r) {
  imprimindo.value = r.docKey;
  aviso.value = '';
  try {
    imprimirBlob((await api.pedidoPdf(r.docKey)).blob);
    if (!r.temPdf) r.temPdf = true; // foi capturado agora
  } catch (e) {
    aviso.value = `NF ${r.numero}: ${e.message}`;
  } finally {
    imprimindo.value = '';
  }
}
/** Pega o que já foi lançado: dá lote às notas antigas e captura os PDFs de pedido que faltam (repete até acabar). */
const completando = ref('');
async function completarHistorico() {
  completando.value = 'Começando…';
  aviso.value = '';
  let lotes = 0;
  let feitos = 0;
  const falhas = [];
  try {
    for (let volta = 0; volta < 40; volta++) {
      const r = await api.completarHistorico();
      lotes += r.lotesAtribuidos;
      feitos += r.capturados.length;
      falhas.push(...r.falhas);
      completando.value = `PDFs gerados: ${feitos}${r.restantes ? ` · faltam ${r.restantes}` : ''}…`;
      if (!r.restantes || (!r.capturados.length && r.falhas.length)) break; // acabou, ou só falhando (ex.: login caiu)
    }
    aviso.value = [
      lotes && `${lotes} nota(s) antigas ganharam lote (LOTE-…-ANT)`,
      `${feitos} PDF(s) de pedido gerados`,
      falhas.length && `sem PDF: ${falhas.map((f) => `NF ${f.numero} (${f.motivo})`).join('; ')}`,
    ].filter(Boolean).join(' · ');
    await carregar();
  } catch (e) {
    aviso.value = e.message;
  } finally {
    completando.value = '';
  }
}
async function imprimirTudo() {
  imprimindo.value = 'tudo';
  aviso.value = '';
  try {
    // sempre só as notas inseridas com sucesso; respeita lote, NF e período dos filtros
    const { blob, incluidos, faltaram } = await api.pedidosPdf({ lote: filtros.lote, nf: filtros.nf, de: filtros.de, ate: filtros.ate, status: 'concluido' });
    imprimirBlob(blob);
    aviso.value = faltaram ? `${incluidos} pedido(s) enviados para impressão. Ficaram de fora: ${faltaram}` : `${incluidos} pedido(s) enviados para impressão.`;
  } catch (e) {
    aviso.value = e.message;
  } finally {
    imprimindo.value = '';
  }
}
</script>

<template>
  <div class="xml">
    <nav class="xmltabs">
      <button :class="{ active: aba === 'grupos' }" @click="trocar('grupos')">Central de grupos</button>
      <button :class="{ active: aba === 'servicos' }" @click="trocar('servicos')">XML de Serviços</button>
      <button :class="{ active: aba === 'pecas' }" @click="trocar('pecas')">XML de Peças</button>
      <span class="spacer" />
      <button class="ghost" @click="verHistorico">{{ historico ? 'Fechar histórico' : 'Histórico' }}</button>
    </nav>

    <section v-if="historico" class="card">
      <h3>Histórico de lançamentos</h3>
      <form class="grid" @submit.prevent="carregar">
        <label>ID do lote
          <input v-model.trim="filtros.lote" list="lotes-conhecidos" placeholder="LOTE-AAAAMMDD-XXXX" />
          <datalist id="lotes-conhecidos"><option v-for="l in lotesConhecidos" :key="l" :value="l" /></datalist>
        </label>
        <label>Situação
          <select v-model="filtros.status">
            <option value="">todas</option>
            <option value="concluido">sucesso / inserida</option>
            <option value="erro">incompleto</option>
            <option value="em_andamento">em andamento</option>
          </select>
        </label>
        <label>Nº da NF<input v-model.trim="filtros.nf" inputmode="numeric" placeholder="ex.: 35029" /></label>
        <label>De<input v-model="filtros.de" type="date" /></label>
        <label>Até<input v-model="filtros.ate" type="date" /></label>
      </form>
      <div class="row" style="margin-top: 10px">
        <button type="button" :disabled="carregando" @click="carregar">{{ carregando ? 'Buscando…' : 'Filtrar' }}</button>
        <button type="button" class="ghost" @click="limparFiltros">Limpar filtros</button>
        <button type="button" class="ghost" :disabled="!!completando || !!imprimindo" @click="completarHistorico"
          title="Pega o que já foi lançado: lote para as notas antigas e PDF do pedido de compra das notas concluídas que ainda não têm">
          {{ completando || 'Completar histórico' }}
        </button>
        <span class="spacer" />
        <button type="button" :disabled="!imprimiveis.length || !!imprimindo" @click="imprimirTudo"
          :title="'Um PDF só com os pedidos de compra das notas inseridas com sucesso' + (filtros.lote ? ' do lote ' + filtros.lote : ' dos filtros')">
          {{ imprimindo === 'tudo' ? 'Preparando…' : `Imprimir Tudo (${imprimiveis.length})` }}
        </button>
      </div>
      <p v-if="aviso" class="small" :class="/de fora|não|erro|sem sessão/i.test(aviso) ? 'warnc' : 'muted'">{{ aviso }}</p>
      <table class="items compact">
        <thead><tr><th>Início</th><th>Lote</th><th>Tipo</th><th>Nota</th><th>Fornecedor</th><th>Valor</th><th>Pedido / OS</th><th>Situação</th><th>Usuário</th><th></th></tr></thead>
        <tbody>
          <tr v-for="r in historico" :key="r.docKey || r.erro">
            <template v-if="r.erro && !r.docKey"><td colspan="10" class="msg">{{ r.erro }}</td></template>
            <template v-else>
              <td>{{ r.inicio ? new Date(r.inicio).toLocaleString('pt-BR') : '' }}</td>
              <td><a v-if="r.lote" class="link small" title="Filtrar por este lote" @click="filtrarPorLote(r.lote)">{{ r.lote }}</a></td>
              <td>{{ r.tipo === 'pecas' ? 'Peças' : 'Serviço' }}</td>
              <td>{{ r.numero }}<small v-if="r.serie" class="muted"> s{{ r.serie }}</small></td>
              <td>{{ r.fornecedor }}</td>
              <td>{{ Number(r.valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) }}</td>
              <td>
                <span v-if="r.pedidoNumero">Pedido {{ r.pedidoNumero }}</span>
                <span v-if="r.etapas?.os?.numero" class="block">OS {{ r.etapas.os.numero }}</span>
              </td>
              <td><span class="badge" :class="ST[r.status]?.[0]">{{ ST[r.status]?.[1] || r.status }}</span><small v-if="r.erro" class="muted block">{{ r.erro }}</small></td>
              <td class="small">{{ r.usuario }}</td>
              <td>
                <button v-if="podeImprimir(r)" type="button" class="ghost small" :disabled="!!imprimindo" @click="imprimir(r)"
                  :title="r.temPdf ? 'Imprimir o pedido de compra' : 'O PDF ainda não foi capturado: gera agora pelo ESL e imprime'">
                  {{ imprimindo === r.docKey ? '…' : 'Imprimir' }}
                </button>
                <small v-if="podeImprimir(r) && r.impressaoErro" class="warnc block" :title="r.impressaoErro">PDF não capturado no lançamento</small>
              </td>
            </template>
          </tr>
          <tr v-if="!historico.length"><td colspan="10" class="muted">Nenhum lançamento com esses filtros.</td></tr>
        </tbody>
      </table>
    </section>

    <section v-show="aba === 'grupos'" class="central-grupos">
      <section class="card">
        <h3>Central de lançamentos</h3>
        <p class="muted">Até 4 grupos simultâneos · notas de cada grupo em sequência</p>
        <div class="workers-grid">
          <article v-for="slot in 4" :key="slot" class="worker-card">
            <b>Scraper {{ slot }}</b>
            <template v-if="jobs.find(j=>j.worker===slot && !j.fim && j.estado==='executando')">
              <p>{{ jobs.find(j=>j.worker===slot && !j.fim && j.estado==='executando').nome || 'Lote' }}</p>
              <span class="badge ready">Executando</span>
            </template>
            <span v-else class="muted">Sem grupo desta sessão</span>
          </article>
        </div>
        <div v-for="j in jobs" :key="j.id" class="grupo-job">
          <div class="row"><b>{{ j.nome || j.loteId }}</b><span class="badge">{{ j.estado }}</span><span class="spacer"/><span>{{ j.feitos }}/{{ j.total }}</span><button class="ghost" @click="abrirJob(j)">Detalhes / tela</button><button v-if="!j.fim" class="ghost" @click="cancelarJob(j)">Cancelar</button></div>
          <progress :value="j.feitos" :max="j.total"/>
          <small v-if="j.erro" class="msg">{{ j.erro }}</small>
        </div>
        <div v-if="detalhes" class="card">
          <div class="row"><b>{{ detalhes.nome || detalhes.loteId }}</b><span class="spacer"/><button class="ghost" @click="abrirJob(detalhes)">Atualizar</button><button class="ghost" @click="detalhes=null">Fechar</button></div>
          <p v-for="r in detalhes.resultados" :key="r.ref">{{ detalhes.documentos?.find(d=>d.ref===r.ref)?.numero || r.ref }} · {{ r.status }} {{ r.error || '' }}</p>
          <img v-if="detalhes.ultimaTela" style="max-width:100%" :src="'data:image/jpeg;base64,'+detalhes.ultimaTela.img"/>
        </div>
      </section>
      <section ref="resumoGrupo" class="card grupo-resumo">
        <div class="row"><h3>Preparar grupos</h3><span class="spacer"/><button @click="novoGrupo">+ Novo grupo</button></div>
        <div class="row grupo-tabs"><button v-for="g in grupos" :key="g.id" :class="{ghost: grupoAtivo!==g.id}" @click="grupoAtivo=g.id">{{ g.nome }}</button></div>
        <template v-if="grupo">
          <label>Nome do grupo<input v-model="grupo.nome" maxlength="100"/></label>
          <h4>Sequência de lançamento · {{ grupo.notas.length }} documento(s)</h4>
          <p class="muted small">Importe e confira as notas abaixo. Depois, adicione-as ao grupo e lance a sequência.</p>
          <div v-for="(n,i) in grupo.notas" :key="n.ref" class="nota-resumo">
            <div class="row"><b>{{ i+1 }}. {{ n.tipo==='pecas'?'NF-e':'NFS-e' }} {{ numeroNota(n) }}</b><span class="spacer"/><button class="ghost" :disabled="i===0" @click="mover(grupo,i,-1)">↑</button><button class="ghost" :disabled="i===grupo.notas.length-1" @click="mover(grupo,i,1)">↓</button><button class="ghost" @click="grupo.notas.splice(i,1)">Remover</button></div>
            <div>{{ n.payload.fornecedor?.nome }} · {{ n.payload.os?.placa || (n.payload.os?.id ? 'OS ID '+n.payload.os.id : 'Estoque') }}</div>
          </div>
          <button :disabled="!commitEnabled || !grupo.notas.length || grupo.enviando || (grupo.job && !grupo.job.fim)" @click="enviar(grupo)">Lançar grupo</button>
          <p v-if="grupo.aviso" role="status" class="okc">{{ grupo.aviso }}</p>
          <p v-if="grupo.erro" role="alert" class="msg">{{ grupo.erro }}</p>
        </template>
      </section>
      <div v-for="g in grupos" :key="g.id" v-show="grupoAtivo===g.id">
        <nav class="xmltabs"><button :class="{active:g.aba==='servicos'}" @click="g.aba='servicos'">Serviços</button><button :class="{active:g.aba==='pecas'}" @click="g.aba='pecas'">Peças</button></nav>
        <div v-show="!g.job || g.job.fim">
          <LoteServicos v-show="g.aba==='servicos'" :refs-enviadas="(g.enviadas||[]).filter(r=>r.startsWith('servicos:')).map(r=>r.slice(9))" :commit-enabled="commitEnabled" :preparar-grupo="notas=>preparar(g,'servicos',notas)" />
          <LotePecas v-show="g.aba==='pecas'" :refs-enviadas="(g.enviadas||[]).filter(r=>r.startsWith('pecas:')).map(r=>r.slice(6))" :commit-enabled="commitEnabled" :preparar-grupo="notas=>preparar(g,'pecas',notas)" />
        </div>
      </div>
    </section>
    <KeepAlive>
      <LoteServicos v-if="aba === 'servicos'" :commit-enabled="commitEnabled" />
      <LotePecas v-else-if="aba === 'pecas'" :commit-enabled="commitEnabled" />
    </KeepAlive>
  </div>
</template>

<style scoped>
.workers-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin:16px 0}
.worker-card,.nota-resumo,.grupo-job{border:1px solid #8190a344;border-radius:12px;padding:14px;margin:8px 0}
.worker-card{display:grid;gap:8px}.grupo-tabs{flex-wrap:wrap;margin:12px 0}.grupo-job progress{width:100%}.central-grupos{display:grid;gap:14px}.grupo-resumo{scroll-margin-top:90px}
</style>
