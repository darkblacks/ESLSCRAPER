<script setup>
import { reactive, ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { api, catalogLocal, warmCatalogs, catalogInfo, catalogLookup } from '../api.js';
import SearchPick from './SearchPick.vue';
import BuscaXmlChave from './BuscaXmlChave.vue';
import TelaAoVivo from './TelaAoVivo.vue';
import TelasEsl from './TelasEsl.vue';
import { ls, save } from './useLote.js';
import { copy, plate, money, defaults, createGroup, detectXml, hydrate, effectiveVehicle, effectiveOs, setting, effectiveConfig, dest, needsOs, canCreateOs, value, editable, issues, build, reconcile } from './group-model.js';
const props=defineProps({commitEnabled:Boolean,activeView:{type:Boolean,default:true}});
const confirm = message => window.confirm(message);
const groups=reactive(Array.from({length:4},(_,i)=>createGroup(i+1)));
const prefs=reactive({pecas:{...defaults.pecas,...ls('lote_pec_padroes',{})},servicos:{...defaults.servicos,...ls('lote_srv_padroes',{})}});
const settings=ref(null), editor=ref(null), live=ref(null), sync=ref(false), globalError=ref('');
const units=ref([]), filiais=ref([]), jobs=ref([]);
const commonName=computed(()=>prefs.pecas.responsavel||prefs.servicos.responsavel||'');
const commonBranch=computed(()=>prefs.pecas.filialOs||prefs.servicos.filial||null);
const editorCfg=computed(()=>editor.value?effectiveConfig(editor.value.g,editor.value.draft,prefs):null);
const branchOption=id=>{const f=filiais.value.find(f=>String(f.id)===String(id));return f?{id:f.id,text:f.nome}:null;};
function persistPrefs(){save('lote_pec_padroes',prefs.pecas);save('lote_srv_padroes',prefs.servicos);}
watch(()=>props.activeView,visible=>{if(visible){prefs.pecas={...defaults.pecas,...ls('lote_pec_padroes',{})};prefs.servicos={...defaults.servicos,...ls('lote_srv_padroes',{})};}});
function setCommonName(v){prefs.pecas.responsavel=v;prefs.servicos.responsavel=v;persistPrefs();}
function setCommonBranch(id){const f=branchOption(id);prefs.pecas.filialOs=f;prefs.servicos.filial=f; prefs.pecas.filial=f?.text||'';persistPrefs();}
function setEditorBranch(id){const f=branchOption(id);if(f)editor.value.draft.override.filialOs=f;else delete editor.value.draft.override.filialOs;}
function setEditorDefault(k,v){if(v==null||v==='')delete editor.value.draft.override[k];else editor.value.draft.override[k]=v;}
let seq=0,timer,catalogTimer,polling=false,stopped=false;
const active=g=>g.sending||!!(g.job&&!g.job.fim);
const refId=()=>globalThis.crypto?.randomUUID?.()||'nf-'+Date.now()+'-'+(++seq);
const map=(k,r)=>({id:r.id,text:k==='vehicles'?r.placa:r.text||r.nome,placa:r.placa,sub:[r.modelo,r.codigo,r.grupo,r.documento,r.frota].filter(Boolean).join(' · ')});
const local=(k,t)=>catalogLocal(k,t).map(r=>map(k,r));
const search=(k,t)=>catalogLookup(k,t).then(rows=>rows.map(r=>map(k,r)));
const types=[['corrective','Corretiva'],['preventive','Preventiva'],['preparation','Preparação'],['damage','Avaria'],['reform','Reforma'],['help','Socorro']];
const statuses=[['fixed','Consertou / completou'],['cleaned','Lavou / limpou'],['regulated','Regulou / reparou'],['changed','Trocou'],['verified','Verificou']];
const payments=['A PRAZO','CARTAO CREDITO','A VISTA'];
// Tipo escolhido na hora de enviar o XML: automático (pelo layout) ou forçado — peça e serviço seguem caminhos diferentes no ESL
const tipoEnvio=ref(sessionStorage.getItem('xml_tipo_envio')||'auto');
function setTipoEnvio(t){tipoEnvio.value=t;sessionStorage.setItem('xml_tipo_envio',t);}
const ehNfe=n=>/infNFe/i.test(n.xml||'');
/** Troca peça ⇄ serviço de uma nota já lida (relê o XML no outro fluxo). NFS-e só pode ser serviço. */
function trocarTipo(g,n,t){
 if(active(g)||n.tipo===t||n.estado==='lendo')return;
 if(t==='pecas'&&!ehNfe(n)){n.erro='NFS-e só pode ser lançada como serviço.';return;}
 if(n.p&&!confirm(t==='servicos'?'Lançar esta NF-e como SERVIÇO? Vai para a OS do veículo, sem entrada no estoque. As edições desta nota serão refeitas.':'Lançar esta NF-e como PEÇA? Entra no estoque (pedido + NF de entrada). As edições desta nota serão refeitas.'))return;
 preview(g,n,t);
}
const count=computed(()=>groups.reduce((s,g)=>s+g.notas.length,0));
const running=computed(()=>jobs.value.filter(j=>!j.fim&&j.estado==='executando').length);
const ready=(g,n)=>editable(n)&&!issues(g,n,prefs).length;
const pending=g=>remaining(g).filter(n=>!ready(g,n)).length;
// Nota já lançada antes (ou XML repetido) não trava o grupo: fica de fora do envio.
const skip=n=>n.estado==='bloqueada'&&!n.override?.refazer&&!n.override?.corrigir&&!n.override?.completar;
const remaining=g=>g.notas.filter(n=>n.estado!=='lançada'&&!skip(n));
const canSend=g=>!active(g)&&!g.loading&&remaining(g).length>0&&remaining(g).every(n=>ready(g,n));
const osRef=o=>({id:o.id,text:'OS '+o.numero,placa:o.placa,sub:o.placa});
const searchOs=async t=>(await api.serviceOrders(t,'pending')).filter(o=>o.status==='pending').map(osRef);
function selectGroupOs(g,o){g.osReq=(g.osReq||0)+1;g.os=o;g.osError='';if(o?.placa&&plate(g.veiculo?.placa)!==plate(o.placa)){g.veiculo={placa:o.placa,text:o.placa};g.km='';}if(o&&!g.osOptions.some(x=>String(x.id)===String(o.id)))g.osOptions.push(o);}
function selectNoteOs(e,o){e.osReq++;e.draft.override.os=o;if(o?.placa&&plate(effectiveVehicle(e.g,e.draft)?.placa)!==plate(o.placa)){e.draft.override.veiculo={placa:o.placa,text:o.placa};e.draft.override.km='';e.draft.kmCorrecao=null;e.draft.kmConfirmado=false;}}
async function loadOs(target,v){
 target.os=null;target.osOptions=[];
 const token=(target.osReq||0)+1;target.osReq=token;
 if(!v?.placa)return;
 try { const rows=await api.serviceOrders(v.placa,'pending');if(target.osReq!==token)return;target.osOptions=rows.filter(o=>plate(o.placa)===plate(v.placa)).map(osRef);if(target.osOptions.length===1)target.os=target.osOptions[0]; }
 catch(e){if(target.osReq===token)target.osError=e.message;}
}
function groupVehicle(g,v){g.veiculo=v;g.osError='';g.km='';loadOs(g,v);}
async function preview(g,n,tipo){
 if(active(g)||n.estado==='lendo'&&n.p)return;
 n.tipo=tipo;n.estado='lendo';n.erro='';n.duplicadoLocal=false;delete n.p;delete n.doc;
 try{
  const p=await (tipo==='pecas'?api.xmlPecasPreview:api.xmlServicosPreview)({name:n.arquivo,content:n.xml});
  if(!p.ok)throw Error(p.error||'Não foi possível interpretar o XML.');
  hydrate(n,tipo,p);
  const key=p.duplicidade?.docKey;
  if(key&&groups.some(gr=>gr.notas.some(other=>other!==n&&other.ref!==n.ref&&other.p?.duplicidade?.docKey===key&&other.estado!=='lançada'))){n.estado='bloqueada';n.erro='XML duplicado na bancada.';n.duplicadoLocal=true;}
 }catch(e){n.estado='erro';n.erro=e.message;}
}
async function add(g,files){
 if(active(g)||g.loading)return;
 const batch=[...files].filter(f=>/\.xml$/i.test(f.name));
 if(!batch.length){g.error='Selecione arquivos XML.';return;}
 g.loading=true;g.error='';
 try{
  for(const f of batch){
   const n=reactive({ref:refId(),arquivo:f.name,estado:'lendo',xml:'',erro:''});
   g.notas.push(n);
   try{
    n.xml=await f.text();
    let tipo=detectXml(new DOMParser().parseFromString(n.xml,'application/xml'));
    // escolha feita na hora do envio vale para os XMLs deste envio (NFS-e é sempre serviço)
    if(tipoEnvio.value==='servicos')tipo='servicos';
    else if(tipoEnvio.value==='pecas')tipo=tipo==='servicos'?'servicos':'pecas';
    if(tipo==='ambiguous'){n.estado='tipo';continue;}
    await preview(g,n,tipo);
   }catch(e){n.estado='erro';n.erro=e.message;}
  }
 }finally{g.loading=false;}
}
function openEditor(g,n){
 if(active(g)||!n.p)return;
 editor.value={g,original:n,draft:copy(n),osOptions:[],osError:'',osReq:0};
 const e=editor.value;
 const v=effectiveVehicle(g,e.draft);
 e.osOptions=(n.p.osSugeridas||[]).filter(o=>o.status==='pending'&&(!v||plate(o.placa)===plate(v.placa))).map(osRef);
 if(g.osOptions.length&&v&&plate(g.veiculo?.placa)===plate(v.placa))e.osOptions=g.osOptions;
 const selected=effectiveOs(g,e.draft);if(selected&&!e.osOptions.some(o=>String(o.id)===String(selected.id)))e.osOptions.push(selected);
 if(dest(g,e.draft,prefs)==='os'&&v?.placa) { const token=++e.osReq;api.serviceOrders(v.placa,'pending').then(rows=>{if(e.osReq===token)e.osOptions=rows.filter(o=>plate(o.placa)===plate(v.placa)).map(osRef);}).catch(err=>{if(e.osReq===token)e.osError=err.message;}); }
}
async function editVehicle(e,v){
 e.draft.override.veiculo=v;e.draft.override.os=null;e.draft.override.km='';e.draft.kmCorrecao=null;e.draft.kmConfirmado=false;e.osOptions=[];
 const token=++e.osReq;
 if(!v?.placa)return;
 try{const rows=await api.serviceOrders(v.placa,'pending');if(e.osReq!==token)return;e.osOptions=rows.filter(o=>plate(o.placa)===plate(v.placa)).map(osRef);if(e.osOptions.length===1)e.draft.override.os=e.osOptions[0];}
 catch(err){if(e.osReq===token)e.osError=err.message;}
}
async function changeEditorType(tipo){
 const e=editor.value;
 if(!e||e.busy||tipo===e.draft.tipo||e.draft.p?.duplicidade?.bloqueado||e.draft.override.completar)return;
 if(!confirm('Alterar o tipo de lançamento? A classificação dos itens será recalculada.'))return;
 e.busy=true;e.typeError='';
 const previous=e.draft;
 try {
  const draft=copy(previous);
  await preview(e.g,draft,tipo);
  if(editor.value!==e)return;
  if(!draft.p||draft.estado==='erro')throw Error(draft.erro||'Não foi possível ler como '+tipo);
  const kept={};for(const k of ['veiculo','os','km','criarOs','novaOs','responsavel','filialOs','tipo'])if(previous.override[k]!==undefined)kept[k]=previous.override[k];
  draft.override=kept;if(tipo==='servicos')delete draft.itens;else delete draft.servico;e.draft=draft;
  e.osOptions=(draft.p.osSugeridas||[]).filter(o=>o.status==='pending').map(osRef);
 }catch(err){if(editor.value===e)e.typeError=err.message;}
 finally{e.busy=false;}
}
function saveEditor(){
 const e=editor.value;if(!e||e.busy)return;
 if(active(e.g)){editor.value=null;return;}
 Object.assign(e.original,copy(e.draft));editor.value=null;
}
function move(g,i,d){if(active(g)||i+d<0||i+d>=g.notas.length)return;[g.notas[i],g.notas[i+d]]=[g.notas[i+d],g.notas[i]];}
function remove(g,n){if(!active(g))g.notas=g.notas.filter(x=>x!==n);}
function recover(g,n,kind,forceNew=false){
 if(n.duplicadoLocal||active(g))return;
 if(kind==='completar'&&!confirm('A entrada existente será preservada. Confirme que esta NF ainda não teve baixa manual no estoque.'+(forceNew?' Uma OS NOVA será criada, mesmo se houver outra aberta.':' Selecione a OS correta.')+' Continuar?'))return;
 openEditor(g,n);if(editor.value){const d=editor.value.draft;d.override[kind]=true;d.estado='conferir';d.erro='';if(kind==='completar'){d.override.destino='os';d.override.novaOs=forceNew;d.override.criarOs=forceNew;if(forceNew)d.override.os=null;delete d.override.refazer;delete d.override.corrigir;}}
}
async function launch(g){
 if(!canSend(g)||!props.commitEnabled)return;
 if(!confirm('Lançar '+remaining(g).length+' documento(s) do Grupo '+g.id+' no ESL?'))return;
 g.sending=true;g.error='';
 try{const notas=remaining(g).map(n=>build(g,n,prefs,units.value));reconcile(g,await api.loteStart('misto',notas,'Grupo '+g.id));}
 catch(e){g.error=e.message;}finally{g.sending=false;}
}
async function cancel(g){if(confirm('Cancelar após a operação atual?'))try{await api.loteCancel(g.job.id);await poll();}catch(e){g.error=e.message;}}
async function poll(){
 if(polling||stopped)return;polling=true;
 try{
  jobs.value=await api.lotes();
  for(const g of groups){
   if(!g.job||g.job.fim)continue;
   const j=jobs.value.find(j=>j.id===g.job.id);
   if(j)reconcile(g,j);else g.error='Grupo não encontrado no servidor. Consulte o histórico antes de reenviar.';
  }
  if(live.value&&!live.value.fim)live.value=await api.loteStatus(live.value.id);
  globalError.value='';
 }catch(e){globalError.value='Monitoramento: '+e.message;}finally{polling=false;}
}
async function showLive(j){try{live.value=await api.loteStatus(j.id);}catch(e){globalError.value=e.message;}}
async function refresh(force=false){
 if(sync.value)return;sync.value=true;
 try{await warmCatalogs(force);units.value=await api.units();filiais.value=await api.filiais();}
 catch(e){globalError.value='Catálogo: '+e.message;}finally{sync.value=false;}
}
const cfgOf=(g,n)=>effectiveConfig(g,n,prefs);
const setFallback=(g,n)=>n.override.setItem||g.setItem||cfgOf(g,n).setItem;
const attn=n=>(n.itens||[]).filter(it=>it.situacao!=='certo');
const sections=g=>[['pecas','Peças',g.aplicarOs?'NF-e · estoque + OS + baixa':'NF-e · entram no estoque'],['servicos','Serviços','NFS-e · vão para a OS do veículo'],[null,'A classificar','']].map(([t,l,d])=>({t,l,d,notas:g.notas.filter(n=>t?n.tipo===t:!n.tipo)})).filter(s=>s.notas.length);
const hint=g=>active(g)?'':g.loading?'Lendo XMLs…':!g.notas.length?'Arraste os XMLs: peças e serviços são separados sozinhos.':!remaining(g).length?'Nada novo para lançar neste grupo.':pending(g)?pending(g)+' nota(s) com campo faltando (em amarelo).':!props.commitEnabled?'Gravação no ESL desligada (modo simulação). Ative em ⚙ Admin.':'Tudo pronto para lançar.';
const skipLabel=(g,n)=>n.duplicadoLocal?'Repetida · ignorada':n.p?.duplicidade?.completavel?(dest(g,n,prefs)==='os'?'Entrada feita · falta OS e baixa':'Já está no estoque'):'Já lançada · ignorada';
const noteOsOpts=(g,n)=>{const v=effectiveVehicle(g,n);return n.osOpts||(n.p?.osSugeridas||[]).filter(o=>o.status==='pending'&&(!v||plate(o.placa)===plate(v.placa))).map(osRef);};
async function noteVehicle(g,n,v){
 n.override.veiculo=v;n.override.os=null;n.override.km='';n.kmCorrecao=null;n.kmConfirmado=false;n.osOpts=[];n.osErr='';
 const t=(n.osReq||0)+1;n.osReq=t;if(!v?.placa)return;
 try{const rows=await api.serviceOrders(v.placa,'pending');if(n.osReq!==t)return;n.osOpts=rows.filter(o=>plate(o.placa)===plate(v.placa)).map(osRef);if(n.osOpts.length===1)n.override.os=n.osOpts[0];}
 catch(e){if(n.osReq===t)n.osErr=e.message;}
}
function noteOs(g,n,o){n.osReq=(n.osReq||0)+1;n.override.os=o;if(o?.placa&&plate(effectiveVehicle(g,n)?.placa)!==plate(o.placa))n.override.veiculo={placa:o.placa,text:o.placa};}
function setCommonPref(k,v){prefs.pecas[k]=v;persistPrefs();}
function useSetForAll(g,n,set){if(!set)return;for(const it of n.itens||[])if(it.acao==='cadastrar'&&!it.setItem)it.setItem=set;}
function useGroupForAll(g,n,grp){if(!grp)return;for(const it of n.itens||[])if(it.acao==='cadastrar'&&!it.group)it.group=grp;}
function saveSettings(){Object.assign(prefs,copy(settings.value));persistPrefs();settings.value=null;}
onMounted(()=>{refresh();poll();timer=setInterval(poll,2200);catalogTimer=setInterval(()=>refresh(),10*60000);});
onBeforeUnmount(()=>{stopped=true;clearInterval(timer);clearInterval(catalogTimer);});
</script>

<template>
 <section class="workbench">
  <header class="bench-header">
   <div><h2>Lançamentos</h2><p class="muted">Importar · Conferir · Lançar</p></div>
   <div class="bench-tools"><span>{{ running }}/4 workers · {{ count }} documentos</span><button type="button" class="ghost" :disabled="sync" @click="refresh(true)">{{ sync?'Sincronizando…':'Sincronizar catálogo' }}</button><button type="button" class="ghost" @click="settings=copy(prefs)">⚙ Configurações</button></div>
  </header>
  <div class="edit-grid bench-common">
   <label>Nome do responsável (padrão)<input :value="commonName" @input="setCommonName($event.target.value)" placeholder="Responsável pela recepção" /></label>
   <label>Filial padrão<select :value="commonBranch?.id??''" @change="setCommonBranch($event.target.value)"><option value="">Selecionar filial</option><option v-for="f in filiais" :key="f.id" :value="f.id">{{ f.nome }}</option></select></label>
   <label>Almoxarifado das peças<SearchPick :model-value="prefs.pecas.almoxarifado" @update:model-value="v=>setCommonPref('almoxarifado',v)" :need="!prefs.pecas.almoxarifado" :search="t=>search('warehouses',t)" :local-search="t=>local('warehouses',t)" placeholder="Escolher almoxarifado" /></label>
   <label>Solicitante da baixa<SearchPick :model-value="prefs.pecas.solicitante" @update:model-value="v=>setCommonPref('solicitante',v)" :search="t=>search('employees',t)" :local-search="t=>local('employees',t)" placeholder="Opcional" /></label>
  </div>
  <p class="catalog-state muted small">{{ catalogInfo() }}</p>
  <p v-if="globalError" class="msg" role="alert">{{ globalError }}</p>
  <div class="bench-grid">
   <article v-for="g in groups" :key="g.id" class="work-group">
    <header class="group-head"><h3>Grupo 0{{ g.id }}</h3><span class="badge" :class="active(g)?'ready':'ok'">{{ g.job&&!g.job.fim ? (g.job.worker?'Worker '+g.job.worker+' · '+g.job.estado:g.job.estado):'Disponível' }}</span></header>
    <fieldset class="group-fields" :disabled="active(g)" :class="{locked:active(g)}">
     <div class="os-toggle seg" role="radiogroup" aria-label="O que fazer com as peças"><button type="button" role="radio" :aria-checked="!g.aplicarOs" :class="{on:!g.aplicarOs}" @click="g.aplicarOs=false">Peças só no estoque</button><button type="button" role="radio" :aria-checked="g.aplicarOs" :class="{on:g.aplicarOs}" @click="g.aplicarOs=true">Peças no estoque + OS + baixa</button></div>
     <p class="muted small os-toggle">{{ g.aplicarOs ? 'As peças entram no estoque, são aplicadas na OS do veículo e baixadas.' : 'As peças só entram no estoque (não precisa de placa).' }} Serviços sempre vão para a OS do veículo.</p>
     <template v-if="needsOs(g,prefs)">
     <label class="inline os-toggle"><input type="checkbox" v-model="g.criarOs"/> Criar OS nova quando o veículo não tiver OS aberta</label>
     <details class="os-toggle same-os" :open="!!(g.veiculo||g.os)"><summary class="muted small">Usar o mesmo veículo / OS em todas as notas (opcional)</summary>
      <div class="classify">
       <label>Veículo<SearchPick :model-value="g.veiculo" @update:model-value="v=>groupVehicle(g,v)" :local-search="t=>local('vehicles',t)" :search="t=>search('vehicles',t)" placeholder="Placa ou frota" /><button v-if="g.veiculo" type="button" class="text-btn" @click="groupVehicle(g,null)">Limpar</button></label>
       <label>OS aberta<SearchPick :model-value="g.os" :options="g.osOptions" :search="searchOs" @update:model-value="o=>selectGroupOs(g,o)" placeholder="Número da OS" /><button v-if="g.os" type="button" class="text-btn" @click="g.os=null">Limpar OS</button></label>
       <label v-if="g.criarOs&&!g.os">Hodômetro <span class="muted">(opcional)</span><input v-model.trim="g.km" inputmode="numeric" placeholder="Não informado" /></label>
      </div>
     </details>
     </template>
    </fieldset>
    <p v-if="needsOs(g,prefs)&&g.osError" class="msg">{{ g.osError }}</p>
    <div class="tipo-envio">
     <span class="small muted">Estes XMLs são de:</span>
     <div class="seg" role="radiogroup" aria-label="Tipo dos XMLs enviados">
      <button v-for="[t,l] in [['auto','Automático'],['pecas','Peças'],['servicos','Serviços']]" :key="t" type="button" role="radio" :aria-checked="tipoEnvio===t" :class="{on:tipoEnvio===t}" @click="setTipoEnvio(t)">{{ l }}</button>
     </div>
     <small class="muted">{{ tipoEnvio==='auto'?'NF-e → peças (estoque) · NFS-e → serviço (OS)':tipoEnvio==='pecas'?'NF-e entram como peças: pedido + NF de entrada no estoque':'Tudo como serviço: vai para a OS do veículo, sem estoque' }}</small>
    </div>
    <label class="upload-mini" :class="{locked:active(g)||g.loading}" @dragover.prevent @drop.prevent="add(g,$event.dataTransfer.files)">
     <input type="file" hidden accept=".xml" multiple :disabled="active(g)||g.loading" @change="add(g,$event.target.files);$event.target.value=''" />
     <b>{{ g.loading?'Lendo XMLs…':'＋ Arraste os XMLs aqui ou clique para escolher' }}</b><small class="muted">{{ tipoEnvio==='auto'?'Pode misturar peças (NF-e) e serviços (NFS-e): o sistema separa sozinho':'Todos entram como '+(tipoEnvio==='pecas'?'peças':'serviço')+' — dá para trocar em cada nota' }}</small>
    </label>
    <details v-if="!active(g)"><summary class="muted small">Buscar XML pela chave de acesso</summary><BuscaXmlChave @files="f=>add(g,f)" /></details>
    <div class="notes-list">
     <p v-if="!g.notas.length" class="empty-notes muted">Nenhum documento importado</p>
     <template v-for="sec in sections(g)" :key="sec.t||'x'"><h4 class="sec-head"><span class="note-type" :class="sec.t">{{ sec.l }}</span><span class="muted small">{{ sec.notas.length }} nota(s){{ sec.d?' · '+sec.d:'' }}</span></h4>
     <article v-for="n in sec.notas" :key="n.ref" class="note-card" :class="{need:n.p&&editable(n)&&!ready(g,n)}">
      <div class="note-top"><span class="note-type">{{ ehNfe(n)?'NF-e':n.tipo==='servicos'?'NFS-e':'XML' }}</span><b>{{ n.doc?.numero||n.arquivo }}</b><strong>{{ n.doc?money(value(n)):'' }}</strong></div>
      <div v-if="n.xml&&n.tipo&&!['lançada','lançando','na fila'].includes(n.estado)&&!n.p?.duplicidade?.bloqueado" class="seg tipo-nota" role="radiogroup" :aria-label="'Tipo da nota '+(n.doc?.numero||n.arquivo)">
       <button type="button" role="radio" :aria-checked="n.tipo==='pecas'" :class="{on:n.tipo==='pecas'}" :disabled="active(g)||n.estado==='lendo'||!ehNfe(n)" :title="ehNfe(n)?'Peça: pedido de compra + NF de entrada no estoque (+ OS/baixa se escolher)':'NFS-e só pode ser serviço'" @click="trocarTipo(g,n,'pecas')">Peça</button>
       <button type="button" role="radio" :aria-checked="n.tipo==='servicos'" :class="{on:n.tipo==='servicos'}" :disabled="active(g)||n.estado==='lendo'" title="Serviço: vai para a OS do veículo, sem estoque" @click="trocarTipo(g,n,'servicos')">Serviço</button>
      </div>
      <div v-if="n.doc" class="note-sub">{{ n.fornecedor?.text||n.doc.emitente?.nome||n.doc.prestador?.nome }} · {{ n.itens?.length||n.doc.itens?.length||1 }} item(ns) · {{ n.p?.date||n.doc.date }}</div>
      <div v-if="n.estado==='tipo'" class="note-actions"><span>NF-e com ISSQN: classificar como</span><button @click="preview(g,n,'pecas')">Peças</button><button @click="preview(g,n,'servicos')">Serviço</button></div>
      <div v-else class="note-actions">
       <span v-if="skip(n)" class="badge" :class="n.duplicadoLocal?'err':dest(g,n,prefs)==='os'&&n.p?.duplicidade?.completavel?'warn':'ok'">{{ skipLabel(g,n) }}</span>
       <span v-else class="badge" :class="ready(g,n)||n.estado==='lançada'?'ok':n.estado==='erro'||(n.estado==='bloqueada'&&(!n.p?.duplicidade?.completavel||n.duplicadoLocal))?'err':'warn'">{{ n.estado==='lançada'?'Lançada':ready(g,n)?'Pronta':n.estado==='bloqueada'&&n.p?.duplicidade?.completavel&&!n.duplicadoLocal?'Entrada concluída':n.estado==='conferir'?'Conferir':n.estado }}</span>
       <span v-if="n.doc&&!skip(n)&&!(editable(n)&&dest(g,n,prefs)==='os')" class="muted small">{{ dest(g,n,prefs)==='estoque'?'Estoque':effectiveOs(g,n)?.text||effectiveVehicle(g,n)?.placa||'Sem veículo' }}</span>
       <span class="spacer"/>
       <button v-if="n.p&&!active(g)&&n.estado!=='lançada'" class="ghost small" @click="openEditor(g,n)">Detalhes</button>
       <button v-if="!active(g)&&n.estado!=='lançada'" class="ghost small" :disabled="g.notas.indexOf(n)===0" @click="move(g,g.notas.indexOf(n),-1)" aria-label="Subir nota">↑</button>
       <button v-if="!active(g)&&n.estado!=='lançada'" class="ghost small" :disabled="g.notas.indexOf(n)===g.notas.length-1" @click="move(g,g.notas.indexOf(n),1)" aria-label="Descer nota">↓</button>
       <button v-if="!active(g)" class="ghost small" @click="remove(g,n)" aria-label="Remover nota">×</button>
      </div>
      <small v-if="n.erro" class="msg block">{{ n.erro }}</small>
      <div v-if="n.p&&editable(n)&&dest(g,n,prefs)==='os'" class="classify">
       <label>Veículo<SearchPick :model-value="effectiveVehicle(g,n)" @update:model-value="v=>noteVehicle(g,n,v)" :need="!effectiveVehicle(g,n)&&!effectiveOs(g,n)" :search="t=>search('vehicles',t)" :local-search="t=>local('vehicles',t)" placeholder="Placa ou frota" /></label>
       <label>OS<SearchPick :model-value="effectiveOs(g,n)" :options="noteOsOpts(g,n)" :search="searchOs" @update:model-value="o=>noteOs(g,n,o)" :need="!effectiveOs(g,n)&&!canCreateOs(g,n)" :placeholder="canCreateOs(g,n)?'Nenhuma: cria OS nova':'Escolher OS aberta'" /></label>
       <label v-if="!effectiveOs(g,n)&&!n.override.completar" class="inline span2"><input type="checkbox" :checked="canCreateOs(g,n)" @change="n.override.criarOs=$event.target.checked" /> Criar OS nova se o veículo não tiver OS aberta</label>
       <small v-if="n.osErr" class="msg span2">{{ n.osErr }}</small>
      </div>
      <div v-if="n.p&&editable(n)&&n.tipo==='servicos'" class="classify">
       <label>Serviço do catálogo<SearchPick v-model="n.servico.produto" :need="!(n.servico.produto||cfgOf(g,n).produto)" :options="n.p.classificacao?.service?.options||[]" :search="t=>search('products:service',t)" :local-search="t=>local('products:service',t)" :placeholder="cfgOf(g,n).produto?.text?'Padrão: '+cfgOf(g,n).produto.text:'Escolher serviço'" /></label>
       <label>Conjunto / item<SearchPick v-model="n.servico.setItem" :need="!(n.servico.setItem||setFallback(g,n))" :options="n.p.classificacao?.set?.options||[]" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)" :placeholder="setFallback(g,n)?.text?'Padrão: '+setFallback(g,n).text:'Escolher conjunto / item'" /></label>
      </div>
      <div v-if="n.p&&editable(n)&&n.tipo==='pecas'" class="item-list">
       <p v-if="n.itens.length>attn(n).length" class="ok-line small">✓ {{ n.itens.length-attn(n).length }} peça(s) já cadastrada(s) no ESL</p>
       <div v-for="it in attn(n)" :key="it.nItem" class="item-row">
        <div class="item-title"><span class="small"><b>{{ it.nItem }}.</b> {{ it.descricao }} <span class="muted">· {{ it.quantidade }} {{ it.unidade }}</span></span>
         <select v-model="it.acao" class="mini" :class="{need:!it.acao}" aria-label="O que fazer com a peça"><option value="">Escolher…</option><option value="existente">Já existe no ESL</option><option value="cadastrar">Cadastrar peça nova</option></select></div>
        <div v-if="it.acao==='existente'" class="classify one"><label>Peça no ESL<SearchPick v-model="it.produto" :need="!it.produto" :options="it.sugestoes||[]" :search="t=>search('products:part',t)" :local-search="t=>local('products:part',t)" placeholder="Escolher a peça cadastrada" /></label></div>
        <div v-if="it.acao==='cadastrar'" class="classify">
         <label>Conjunto / item<SearchPick :model-value="it.setItem" @update:model-value="v=>{it.setItem=v;useSetForAll(g,n,v)}" :need="!(it.setItem||setFallback(g,n))" :options="it.classificacao?.set?.options||[]" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)" :placeholder="setFallback(g,n)?.text?'Padrão: '+setFallback(g,n).text:'Escolher conjunto / item'" /></label>
         <label>Grupo da peça<SearchPick :model-value="it.group" @update:model-value="v=>{it.group=v;useGroupForAll(g,n,v)}" :need="!(it.group||cfgOf(g,n).grupo)" :options="it.classificacao?.group?.options||[]" :search="t=>search('groups',t)" :local-search="t=>local('groups',t)" :placeholder="cfgOf(g,n).grupo?.text?'Padrão: '+cfgOf(g,n).grupo.text:'Escolher grupo'" /></label>
         <label v-if="!it.novo.unitId">Unidade<select v-model="it.novo.unitId" class="need"><option :value="null">Escolher…</option><option v-for="u in units" :key="u.id" :value="u.id">{{ u.nome }}</option></select></label>
        </div>
       </div>
      </div>
      <small v-if="n.p&&skip(n)" class="muted block">{{ n.duplicadoLocal?'O mesmo XML já está nesta bancada. Não será enviado de novo.':n.p.duplicidade?.completavel&&dest(g,n,prefs)==='os'?'A entrada no estoque já foi feita. Para aplicar na OS e dar baixa, use o botão abaixo; senão ela fica de fora do envio.':((n.p.duplicidade?.motivos||[]).join(' ')||'Esta nota já foi lançada.')+' Não será enviada de novo.' }}</small>
      <small v-else-if="n.p&&editable(n)&&issues(g,n,prefs).length" class="warnc block">Falta: {{ issues(g,n,prefs).join(' · ') }}</small>
      <button v-if="skip(n)&&n.p?.duplicidade?.completavel&&dest(g,n,prefs)==='os'&&!n.duplicadoLocal&&!active(g)" class="ghost small" @click="recover(g,n,'completar')">Aplicar na OS e dar baixa (sem nova entrada)</button>
       <small v-if="n.override?.completar" class="block muted">Entrada já feita: {{ n.override.novaOs?'cria OS nova e dá baixa':'aplica na OS e dá baixa' }}.</small>
       <button v-if="skip(n)&&n.p?.duplicidade?.refazivel&&!n.duplicadoLocal&&!active(g)" class="ghost small" @click="recover(g,n,'refazer')">Refazer como Pedido</button>
      <button v-if="skip(n)&&n.p?.duplicidade?.corrigivel&&!n.duplicadoLocal&&!active(g)" class="ghost small" @click="recover(g,n,'corrigir')">Corrigir pedido</button>
      <button v-if="!n.p&&n.estado==='erro'&&n.tipo&&!active(g)" class="ghost small" @click="preview(g,n,n.tipo)">Tentar leitura novamente</button>
     </article></template>
    </div>
    <p v-if="g.error" class="msg" role="alert">{{ g.error }}</p>
    <div v-if="g.job" class="group-progress">
     <progress :value="g.job.feitos" :max="g.job.total||1"/><small>{{ g.job.feitos }}/{{ g.job.total }} · {{ g.job.estado }} {{ g.job.pausado||'' }}</small>
     <button class="ghost small" @click="showLive(g.job)">Tela / resultado</button><button v-if="active(g)" class="ghost small" @click="cancel(g)">Cancelar</button>
    </div>
    <footer class="group-footer"><div><b>{{ money(g.notas.reduce((s,n)=>s+value(n),0)) }}</b><small>{{ g.notas.length }} nota(s) · {{ hint(g) }}</small></div><button :disabled="!canSend(g)||!commitEnabled" @click="launch(g)">{{ active(g)?'Em processamento':'Lançar grupo '+g.id }}</button></footer>
   </article>
  </div>
  <details v-if="jobs.length" class="past-jobs"><summary>Execuções desta sessão ({{ jobs.length }})</summary><div v-for="j in jobs" :key="j.id" class="row"><b>{{ j.nome||j.loteId }}</b><span>{{ j.estado }} · {{ j.feitos }}/{{ j.total }}</span><button class="ghost" @click="showLive(j)">Ver resultado</button><button v-if="!j.fim" class="ghost" @click="cancel({job:j})">Cancelar</button></div></details>
  <Teleport to="body">
   <div v-if="editor" class="bench-overlay" @click.self="editor=null">
    <section class="bench-dialog" role="dialog" aria-modal="true" aria-label="Editar nota fiscal">
     <header><div><h2>Editar {{ editor.draft.tipo==='pecas'?'NF-e':'NFS-e' }} {{ editor.draft.doc.numero }}</h2><p class="muted">{{ editor.draft.doc.emitente?.nome||editor.draft.doc.prestador?.nome }} · {{ money(value(editor.draft)) }}</p></div><button class="ghost" @click="editor=null" aria-label="Fechar">×</button></header>
     <div class="dialog-body">
      <div class="invoice-meta"><span>Série: {{ editor.draft.doc.serie||'—' }}</span><span>Emissão: {{ editor.draft.p.date||editor.draft.doc.date }}</span><span>CNPJ: {{ editor.draft.doc.emitente?.cnpj||editor.draft.doc.prestador?.cnpj }}</span><span>Chave: {{ editor.draft.doc.chave||'—' }}</span></div>
      <h3>Conferência</h3>
      <div class="edit-grid">
       <label>Tipo de lançamento<select :value="editor.draft.tipo" :disabled="editor.busy||!!editor.draft.p?.duplicidade?.bloqueado||!!editor.draft.override.completar||!editor.draft.xml?.includes('infNFe')" @change="changeEditorType($event.target.value);$event.target.value=editor.draft.tipo"><option value="pecas">Peça</option><option value="servicos">Serviço</option></select></label>
       <p v-if="editor.busy" class="muted">Reclassificando XML…</p><p v-if="editor.typeError" class="msg">{{ editor.typeError }}</p>
       <label>Fornecedor no ESL<SearchPick v-model="editor.draft.fornecedor" :search="t=>search('people',t)" :local-search="t=>local('people',t)" /></label>
       <p v-if="editor.draft.override.completar" class="muted">Entrada existente conferida no lançamento. Somente aplicação na OS e baixa; confirme o almoxarifado nas configurações.</p>
        <label v-if="editor.draft.tipo==='pecas'&&!editor.draft.override.completar">Destino desta NF<select :value="dest(editor.g,editor.draft,prefs)" @change="editor.draft.override.destino=$event.target.value"><option value="estoque">Somente entrada em estoque</option><option value="os">Entrada + OS + baixa</option></select></label>
        <template v-if="dest(editor.g,editor.draft,prefs)==='os'">
        <label>Veículo<SearchPick :model-value="effectiveVehicle(editor.g,editor.draft)" @update:model-value="v=>editVehicle(editor,v)" :search="t=>search('vehicles',t)" :local-search="t=>local('vehicles',t)" /></label>
       <label v-if="editor.draft.override.completar&&!editor.draft.p.duplicidade?.completavel?.osId" class="inline"><input type="checkbox" :checked="!!editor.draft.override.novaOs" @change="editor.draft.override.novaOs=$event.target.checked;editor.draft.override.criarOs=$event.target.checked;if($event.target.checked)editor.draft.override.os=null"/> Criar uma OS nova (mesmo se houver outra aberta)</label>
        <label v-if="!editor.draft.override.novaOs">OS existente<SearchPick :model-value="effectiveOs(editor.g,editor.draft)" :options="editor.osOptions" :search="searchOs" @update:model-value="o=>selectNoteOs(editor,o)" placeholder="Buscar pelo número da OS"/><button type="button" v-if="effectiveOs(editor.g,editor.draft)" class="text-btn" @click="editor.draft.override.os=null">Limpar OS</button></label>
        <label v-if="!editor.draft.override.completar" class="inline"><input type="checkbox" :checked="canCreateOs(editor.g,editor.draft)" @change="editor.draft.override.criarOs=$event.target.checked"/> Permitir criar OS se necessário</label>
       <label v-if="canCreateOs(editor.g,editor.draft)&&!effectiveOs(editor.g,editor.draft)">Hodômetro (opcional)<input :value="editor.draft.override.km??(editor.draft.kmCorrecao?editor.draft.km:editor.g.km)" inputmode="numeric" @input="editor.draft.override.km=$event.target.value;editor.draft.kmConfirmado=false" placeholder="Não informado" /></label>
        </template>
      </div>
      <p v-if="dest(editor.g,editor.draft,prefs)==='os'&&editor.osError" class="msg">{{ editor.osError }}</p>
      <div v-if="dest(editor.g,editor.draft,prefs)==='os'&&editor.draft.kmCorrecao" class="note-card"><p class="warnc">{{ editor.draft.kmCorrecao.mensagem }}</p><button v-if="editor.draft.kmCorrecao.sugestao!=null" class="ghost" @click="editor.draft.override.km=String(editor.draft.kmCorrecao.sugestao);editor.draft.kmConfirmado=false">Usar sugestão {{ editor.draft.kmCorrecao.sugestao }} km</button><label class="inline"><input type="checkbox" v-model="editor.draft.kmConfirmado" /> Confirmo a leitura real na data da OS</label></div>
      <h3>{{ editor.draft.tipo==='pecas'?'Peças da NF':'Serviço do catálogo' }}</h3>
      <template v-if="editor.draft.tipo==='pecas'">
       <article v-for="it in editor.draft.itens" :key="it.nItem" class="edit-item">
        <div class="note-top"><b>{{ it.nItem }}. {{ it.descricao }}</b><strong>{{ money(it.valorTotal) }}</strong></div>
        <small class="muted">Código {{ it.cProd }} · {{ it.quantidade }} {{ it.unidade }} × {{ money(it.valorUnitario) }}</small>
        <div class="edit-grid">
         <label>Ação<select v-model="it.acao"><option value="">Conferir</option><option value="existente">Produto existente</option><option value="cadastrar">Cadastrar nova peça</option></select></label>
         <label v-if="it.acao==='existente'">Produto / peça<SearchPick v-model="it.produto" :options="it.sugestoes||[]" :search="t=>search('products:part',t)" :local-search="t=>local('products:part',t)" /></label>
         <template v-if="it.acao==='cadastrar'">
          <label>Código<input v-model="it.novo.code"/></label><label>Nome<input v-model="it.novo.name"/></label>
          <label>Unidade<select v-model="it.novo.unitId"><option :value="null">Selecionar</option><option v-for="u in units" :key="u.id" :value="u.id">{{ u.nome }}</option></select></label>
          <label>Conjunto / item<SearchPick v-model="it.setItem" :options="it.classificacao?.set?.options||[]" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)" :placeholder="editor.draft.override.setItem?.text||editor.g.setItem?.text||editorCfg.setItem?.text||'Selecionar classificação'" /></label>
          <label>Grupo<SearchPick v-model="it.group" :options="it.classificacao?.group?.options||[]" :search="t=>search('groups',t)" :local-search="t=>local('groups',t)" :placeholder="editorCfg.grupo?.text||'Selecionar grupo'" /></label>
         </template>
        </div>
       </article>
      </template>
      <template v-else>
       <p v-for="it in editor.draft.doc.itens||[]" :key="it.nItem" class="small">{{ it.codigo }} · {{ it.descricao }} · {{ it.quantidade }} × {{ money(it.valorUnitario) }}</p>
       <div class="edit-grid">
        <label>Serviço<SearchPick v-model="editor.draft.servico.produto" :options="editor.draft.p.classificacao?.service?.options||[]" :search="t=>search('products:service',t)" :local-search="t=>local('products:service',t)" :placeholder="editorCfg.produto?.text||'Selecionar serviço'" /></label>
        <label>Conjunto / item<SearchPick v-model="editor.draft.servico.setItem" :options="editor.draft.p.classificacao?.set?.options||[]" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)" :placeholder="editor.draft.override.setItem?.text||editor.g.setItem?.text||editorCfg.setItem?.text||'Selecionar classificação'" /></label>
        <label>Valor do serviço<input type="number" step="0.01" v-model.number="editor.draft.servico.valor"/></label>
        <label>Status<select v-model="editor.draft.servico.status"><option :value="null">Padrão</option><option v-for="[v,t] in statuses" :key="v" :value="v">{{ t }}</option></select></label>
       </div>
      </template>
      <details class="advanced" :open="issues(editor.g,editor.draft,prefs).some(x=>/Responsável|Filial|Almoxarifado/.test(x))"><summary>Avançado · padrões e configurações individuais</summary>
       <p class="muted small">Os campos já mostram os padrões salvos. Alterações aqui valem apenas para esta NF.</p>
       <div class="edit-grid">
        <label>Responsável pela recepção<input :value="editorCfg.responsavel" @input="setEditorDefault('responsavel',$event.target.value)" placeholder="Nome do responsável"/></label>
        <label>Filial da OS<select :value="editorCfg.filialOs?.id??''" @change="setEditorBranch($event.target.value)"><option value="">Usar padrão</option><option v-for="f in filiais" :key="f.id" :value="f.id">{{ f.nome }}</option></select></label>
        <label v-if="editor.draft.tipo==='pecas'">Almoxarifado<SearchPick :model-value="editorCfg.almoxarifado" @update:model-value="v=>setEditorDefault('almoxarifado',v)" :search="t=>search('warehouses',t)" :local-search="t=>local('warehouses',t)"/></label>
        <label v-if="editor.draft.tipo==='pecas'">Solicitante da baixa<SearchPick :model-value="editorCfg.solicitante" @update:model-value="v=>setEditorDefault('solicitante',v)" :search="t=>search('employees',t)" :local-search="t=>local('employees',t)"/></label>
        <label v-if="editor.draft.tipo==='pecas'">Oficina<select :value="editorCfg.oficina" @change="setEditorDefault('oficina',$event.target.value)"><option value="outsourced">Terceirizada</option><option value="own">Própria</option></select></label>
        <label>Conjunto / item padrão<SearchPick :model-value="editorCfg.setItem" @update:model-value="v=>setEditorDefault('setItem',v)" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)"/></label>
        <label v-if="editor.draft.tipo==='pecas'">Grupo de peças padrão<SearchPick :model-value="editorCfg.grupo" @update:model-value="v=>setEditorDefault('grupo',v)" :search="t=>search('groups',t)" :local-search="t=>local('groups',t)"/></label>
        <label v-if="editor.draft.tipo==='pecas'">Correspondência duvidosa<select :value="editorCfg.duvida" @change="setEditorDefault('duvida',$event.target.value)"><option value="conferir">Conferir</option><option value="cadastrar">Cadastrar como nova</option></select></label>
        <label v-if="editor.draft.tipo==='pecas'">Comentário da OS<input :value="editorCfg.comentarioOs" @input="setEditorDefault('comentarioOs',$event.target.value)"/></label>
        <template v-if="editor.draft.tipo==='pecas'">
         <label>Tipo de entrada<select :value="setting(editor.g,editor.draft,prefs,'tipoNf')" @change="editor.draft.override.tipoNf=$event.target.value"><option value="pedido">Pedido</option><option value="avulsa">Avulsa</option></select></label>
         <label>Condição de pagamento<select :value="editorCfg.condicao" @change="setEditorDefault('condicao',$event.target.value)"><option value="auto">Automática (XML)</option><option v-for="c in payments" :key="c">{{ c }}</option></select></label>
         <label>Filial da NF<select :value="editorCfg.filial" @change="editor.draft.override.filial=$event.target.value"><option value="">Padrão</option><option v-for="f in filiais" :key="f.id" :value="f.nome">{{ f.nome }}</option></select></label>
        </template>
        <label>Tipo de manutenção<select :value="setting(editor.g,editor.draft,prefs,'tipo')" @change="editor.draft.override.tipo=$event.target.value"><option v-for="[v,t] in types" :key="v" :value="v">{{ t }}</option></select></label>
        <label>Comentário<textarea :value="editorCfg.comentario||''" @input="setEditorDefault('comentario',$event.target.value)" rows="2"/></label>
       </div>
      </details>
      <p v-if="issues(editor.g,editor.draft,prefs).length" class="warnc">Pendências: {{ issues(editor.g,editor.draft,prefs).join(' · ') }}</p>
     </div>
     <footer><button class="ghost" @click="editor=null">Cancelar</button><button :disabled="editor.busy" @click="saveEditor">Salvar alterações</button></footer>
    </section>
   </div>
   <div v-if="settings" class="bench-overlay" @click.self="settings=null">
    <section class="bench-dialog" role="dialog" aria-modal="true" aria-label="Configurações padrão">
     <header><h2>Configurações padrão</h2><button class="ghost" @click="settings=null">×</button></header>
     <div class="dialog-body">
      <h3>Peças</h3><div class="edit-grid">
       <p class="muted small">Na bancada, o destino é definido em cada grupo. Peças iniciam em modo estoque.</p>
       <label>Tipo de entrada<select v-model="settings.pecas.tipoNf"><option value="pedido">Pedido</option><option value="avulsa">Avulsa</option></select></label>
       <label>Pagamento<select v-model="settings.pecas.condicao"><option value="auto">Automático XML</option><option v-for="c in payments" :key="c">{{c}}</option></select></label>
       <label>Filial NF<select v-model="settings.pecas.filial"><option value="">Selecione</option><option v-for="f in filiais" :key="f.id" :value="f.nome">{{f.nome}}</option></select></label>
       <label>Almoxarifado<SearchPick v-model="settings.pecas.almoxarifado" :search="t=>search('warehouses',t)" :local-search="t=>local('warehouses',t)"/></label>
       <label>Solicitante baixa<SearchPick v-model="settings.pecas.solicitante" :search="t=>search('employees',t)" :local-search="t=>local('employees',t)"/></label>
       <label>Conjunto / item<SearchPick v-model="settings.pecas.setItem" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)"/></label>
       <label>Grupo de peças<SearchPick v-model="settings.pecas.grupo" :search="t=>search('groups',t)" :local-search="t=>local('groups',t)"/></label>
       <label>Correspondência duvidosa<select v-model="settings.pecas.duvida"><option value="conferir">Conferir</option><option value="cadastrar">Cadastrar como nova</option></select></label>
       <label>Oficina<select v-model="settings.pecas.oficina"><option value="outsourced">Terceirizada</option><option value="own">Própria</option></select></label>
       <label>Filial da OS<select v-model="settings.pecas.filialOs"><option :value="null">Selecionar</option><option v-for="f in filiais" :key="f.id" :value="{id:f.id,text:f.nome}">{{f.nome}}</option></select></label>
       <label>Responsável recepção<input v-model="settings.pecas.responsavel"/></label>
       <label>Manutenção<select v-model="settings.pecas.tipo"><option v-for="[v,t] in types" :key="v" :value="v">{{t}}</option></select></label>
       <label>Comentário OS<input v-model="settings.pecas.comentarioOs"/></label>
       
      </div>
      <h3>Serviços</h3><div class="edit-grid">
       <label>Conjunto / item<SearchPick v-model="settings.servicos.setItem" :search="t=>search('set-items',t)" :local-search="t=>local('set-items',t)"/></label>
       <label>Serviço padrão<SearchPick v-model="settings.servicos.produto" :search="t=>search('products:service',t)" :local-search="t=>local('products:service',t)"/></label>
       <label>Status<select v-model="settings.servicos.status"><option v-for="[v,t] in statuses" :key="v" :value="v">{{t}}</option></select></label>
       <label>Filial OS<select v-model="settings.servicos.filial"><option :value="null">Selecionar</option><option v-for="f in filiais" :key="f.id" :value="{id:f.id,text:f.nome}">{{f.nome}}</option></select></label>
       <label>Responsável recepção<input v-model="settings.servicos.responsavel"/></label>
       <label>Manutenção<select v-model="settings.servicos.tipo"><option v-for="[v,t] in types" :key="v" :value="v">{{t}}</option></select></label>
       <label>Comentário<input v-model="settings.servicos.comentario"/></label>
       
      </div>
     </div>
     <footer><button class="ghost" @click="settings=null">Cancelar</button><button @click="saveSettings">Salvar padrões</button></footer>
    </section>
   </div>
   <div v-if="live" class="bench-overlay" @click.self="live=null"><section class="bench-dialog" role="dialog" aria-modal="true" aria-label="Execução do grupo"><header><h2>{{ live.nome||live.loteId }}</h2><button class="ghost" @click="live=null">×</button></header><div class="dialog-body"><TelaAoVivo :job="live"/><article v-for="r in live.resultados" :key="r.ref" class="note-card"><b>{{ live.documentos?.find(d=>d.ref===r.ref)?.numero||r.ref }} · {{ r.status }}</b><p v-if="r.error" class="msg">{{ r.error }}</p><TelasEsl v-if="r.qtdTelas" :job-id="live.id" :nref="r.ref" :qtd="r.qtdTelas" /></article><img v-if="live.fim&&live.ultimaTela" :src="'data:image/jpeg;base64,'+live.ultimaTela.img" style="max-width:100%"/></div><footer><button class="ghost" @click="live=null">Fechar</button></footer></section></div>
  </Teleport>
 </section>
</template>
<style>
.workbench{display:grid;gap:12px}.bench-common{padding:12px;border:1px solid #2a3546;border-radius:8px;background:#111722}.bench-header,.group-head,.group-footer,.note-top,.bench-dialog>header,.bench-dialog>footer{display:flex;align-items:center;justify-content:space-between;gap:12px}
.bench-header h2,.group-head h3,.bench-dialog h2{margin:0}.bench-header p,.catalog-state{margin:3px 0}.bench-tools,.note-actions,.group-progress{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.bench-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.work-group{min-width:0;display:flex;flex-direction:column;gap:12px;background:#111722;border:1px solid #2a3546;border-radius:10px;padding:15px}
.group-fields{border:0;margin:0;padding:0;min-width:0}.group-fields,.edit-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.group-fields .os-toggle{grid-column:1/-1;margin:0}.group-fields label.inline{display:flex;align-items:center;gap:8px}.group-fields input[type=checkbox],.edit-grid input[type=checkbox]{width:auto}.group-fields label,.edit-grid label{min-width:0;display:grid;gap:5px}.edit-grid .inline{display:flex}.group-fields input,.group-fields select,.edit-grid input,.edit-grid select{width:100%}
.upload-mini{display:grid;place-items:center;gap:4px;border:1px dashed #536478;border-radius:7px;padding:16px;cursor:pointer;background:#151e2b}.upload-mini:hover{background:#202c3d}.locked{pointer-events:none;opacity:.65}
.notes-list{display:grid;gap:7px;flex:1;align-content:start;min-height:64px}.empty-notes{text-align:center;padding:16px;margin:0}
.note-card,.edit-item{border:1px solid #2c3747;border-radius:7px;padding:10px;background:#151e2b;display:grid;gap:7px;min-width:0}.note-top{justify-content:flex-start;flex-wrap:wrap}.note-top strong{margin-left:auto}.note-type{font-size:11px;background:#253a55;color:#b5d1ff;padding:3px 6px;border-radius:4px}.note-sub{font-size:12px;color:#a9b7c8;overflow-wrap:anywhere}
.group-footer{border-top:1px solid #2a3546;padding-top:12px;margin-top:auto}.group-footer small{display:block;color:#a9b7c8}.group-progress progress{width:100%;accent-color:#528de4}.text-btn{border:0;background:none!important;box-shadow:none!important;padding:0!important;color:#a8c5f8!important;font-size:11px;text-align:left}
.bench-overlay{position:fixed;inset:0;background:#000b;display:grid;place-items:center;padding:18px;z-index:100}.bench-dialog{width:min(940px,100%);max-height:92vh;background:#131b27;border:1px solid #35445a;border-radius:12px;display:flex;flex-direction:column;overflow:hidden;color:#edf2f9}
.bench-dialog>header,.bench-dialog>footer{padding:16px 20px;background:#172130}.bench-dialog>footer{justify-content:flex-end;border-top:1px solid #35445a}.dialog-body{padding:18px 20px;overflow:auto;display:grid;gap:12px}.dialog-body h3{margin:5px 0}.invoice-meta{display:flex;flex-wrap:wrap;gap:10px;color:#aab9ce;font-size:12px;overflow-wrap:anywhere}.advanced summary,.past-jobs summary{cursor:pointer;padding:8px 0}.pick-pop.solto{z-index:150!important}.sec-head{display:flex;gap:8px;align-items:center;margin:6px 0 0;font-size:13px}.note-type.pecas{background:#2f4a2a;color:#c6f0b5}.note-type.servicos{background:#4a3a1f;color:#ffd99a}.note-card.need{border-color:#6b5a2a}.classify{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.classify.one{grid-template-columns:1fr}.classify label{display:grid;gap:4px;font-size:12px;min-width:0}.item-list{display:grid;gap:6px}.item-row{display:grid;gap:6px;border-top:1px solid #253042;padding-top:6px}.item-title{display:flex;gap:8px;align-items:center;justify-content:space-between}.item-title>span{min-width:0;overflow-wrap:anywhere}.item-title select.mini{width:auto;max-width:190px;font-size:12px;padding:4px 6px}.ok-line{color:#8fd88a;margin:0}.note-card>button{justify-self:start}.classify .span2{grid-column:1/-1}.classify label.inline{display:flex;align-items:center;gap:8px}.classify input[type=checkbox]{width:auto}.same-os summary{cursor:pointer}.same-os .classify{margin-top:8px}select.need{border-color:var(--warn)}.seg{display:flex;gap:0;border:1px solid #39495f;border-radius:7px;overflow:hidden}.workbench .seg button{flex:1;background:#1a2636;color:#c2cfe2;border-radius:0;padding:8px 6px;font-size:12px}.workbench .seg button.on{background:#2c65b4;color:#fff;font-weight:600}.workbench .seg button:disabled{opacity:.45;cursor:not-allowed}.tipo-envio{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.tipo-envio .seg{min-width:280px}.tipo-nota{max-width:220px}.workbench .pick-value.empty,.bench-dialog .pick-value.empty{color:var(--muted)}.workbench .pick-value.need,.bench-dialog .pick-value.need{border-color:var(--warn);color:var(--warn)}.catalog-state{overflow-wrap:anywhere}.workbench button,.bench-dialog button{box-shadow:none;background:#2c65b4;border-radius:6px;transition:none}.workbench button.ghost,.bench-dialog button.ghost,.workbench .pick-value,.bench-dialog .pick-value{background:#1a2636;border:1px solid #39495f;color:#d8e3f3}.workbench button:hover,.bench-dialog button:hover{transform:none;box-shadow:none}
@media(max-width:950px){.bench-grid{grid-template-columns:1fr}.bench-header{flex-wrap:wrap}}@media(max-width:500px){.classify,.group-fields,.edit-grid{grid-template-columns:1fr}.bench-overlay{padding:5px}.bench-tools{font-size:12px}}
</style>
