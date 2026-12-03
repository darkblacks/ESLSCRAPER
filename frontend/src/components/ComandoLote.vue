<script setup>
// Aba "Comando (fotos)": cola o texto ESL1 gerado a partir das fotos/PDF das notas → confere no ESL → lança.
// Cada nota vira um lote próprio no backend: até 4 rodam ao mesmo tempo (uma OS por nota, fechada no fim).
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../api.js';
const props = defineProps({ commitEnabled: Boolean });
const texto = ref(localStorage.getItem('cmd_texto') || '');
const previa = ref(null), erro = ref(''), conferindo = ref(false), lancando = ref(false);
const lotes = ref(JSON.parse(localStorage.getItem('cmd_lotes') || '[]')); // [{ref, id, numero, placa}]
const status = ref({}); // id -> job
let timer;
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const prontas = computed(() => (previa.value?.notas || []).filter((n) => !n.pendencias.length));
function salvarTexto() { localStorage.setItem('cmd_texto', texto.value); }
async function conferir() {
  erro.value = ''; previa.value = null; conferindo.value = true; salvarTexto();
  try { previa.value = await api.comandoPrevia(texto.value); } catch (e) { erro.value = e.message; } finally { conferindo.value = false; }
}
async function lancar() {
  if (!prontas.value.length || !props.commitEnabled) return;
  if (!confirm(`Lançar ${prontas.value.length} nota(s) no ESL agora? (pedido, entrada, OS, baixa e fechamento)`)) return;
  lancando.value = true; erro.value = '';
  try {
    const r = await api.comandoLancar(texto.value, prontas.value.map((n) => n.ref));
    const info = Object.fromEntries((previa.value?.notas || []).map((n) => [n.ref, n.resumo]));
    lotes.value = [...r.lotes.map((l) => ({ ...l, numero: info[l.ref]?.numero, placa: info[l.ref]?.placa, tipo: info[l.ref]?.tipo })), ...lotes.value].slice(0, 60);
    localStorage.setItem('cmd_lotes', JSON.stringify(lotes.value));
    previa.value = { ...previa.value, notas: r.notas.map((n) => ({ ...n, enviada: r.lotes.some((l) => l.ref === n.ref) })) };
    await poll();
  } catch (e) { erro.value = e.message; } finally { lancando.value = false; }
}
async function poll() {
  try { const js = await api.lotes(); status.value = Object.fromEntries(js.map((j) => [j.id, j])); } catch {}
}
const res = (l) => status.value[l.id]?.resultados?.[0] || null;
const estado = (l) => { const j = status.value[l.id]; if (!j) return 'sem acompanhamento'; const r = res(l); return r?.status || j.estado; };
const cor = (l) => ({ 'lançado': 'ok', erro: 'err', pendente: 'warn', cancelado: 'err' })[estado(l)] || 'ready';
function limpar() { lotes.value = lotes.value.filter((l) => !['lançado'].includes(estado(l))); localStorage.setItem('cmd_lotes', JSON.stringify(lotes.value)); }
onMounted(() => { poll(); timer = setInterval(poll, 2500); });
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <section class="workbench">
    <header class="bench-header">
      <div><h2>Comando</h2><p class="muted">Mande as fotos/PDF das notas ao Claude, cole aqui o texto <b>ESL1 {…}</b> que ele devolver, confira e lance.</p></div>
    </header>
    <textarea v-model="texto" rows="9" spellcheck="false" placeholder='ESL1 {"notas":[ ... ]}' style="width:100%;font-family:monospace;font-size:12px" @change="salvarTexto" />
    <div class="note-actions" style="margin:8px 0">
      <button :disabled="!texto.trim() || conferindo" @click="conferir">{{ conferindo ? 'Conferindo no ESL…' : 'Conferir' }}</button>
      <button :disabled="!prontas.length || lancando || !commitEnabled" @click="lancar">{{ lancando ? 'Enviando…' : `Lançar ${prontas.length} pronta(s)` }}</button>
      <span v-if="!commitEnabled" class="muted small">Gravação desligada no /admin.</span>
    </div>
    <p v-if="erro" class="msg" role="alert">{{ erro }}</p>

    <table v-if="previa" class="table">
      <thead><tr><th>Nota</th><th>Fornecedor</th><th>Placa</th><th>Valor</th><th>O que vai ser feito</th><th>Situação</th></tr></thead>
      <tbody>
        <tr v-for="n in previa.notas" :key="n.ref">
          <td>{{ n.tipo === 'pecas' ? 'NF-e' : 'NFS-e' }} {{ n.resumo.numero }}<br><small class="muted">{{ n.resumo.data }}</small></td>
          <td>{{ n.resumo.fornecedor }}</td>
          <td>{{ n.resumo.placa }}</td>
          <td>{{ money(n.resumo.valor) }}</td>
          <td><small>
            <template v-if="n.tipo === 'pecas'">Pedido + entrada ({{ n.resumo.almoxarifado || '?' }}) + OS nova + baixa + fecha OS<br><span v-for="i in n.resumo.itens || []" :key="i">{{ i }}<br></span></template>
            <template v-else>OS nova + serviço {{ n.resumo.servico || '?' }} ({{ n.resumo.classe || '?' }}) + fecha OS</template>
          </small></td>
          <td>
            <span class="badge" :class="n.enviada ? 'ready' : n.pendencias.length ? 'err' : 'ok'">{{ n.enviada ? 'Enviada' : n.pendencias.length ? 'Pendência' : 'Pronta' }}</span>
            <small v-for="p in n.pendencias" :key="p" class="msg block">{{ p }}</small>
            <small v-for="a in n.avisos" :key="a" class="warnc block">{{ a }}</small>
          </td>
        </tr>
      </tbody>
    </table>

    <template v-if="lotes.length">
      <h3 style="margin-top:16px">Andamento <button class="ghost small" @click="limpar">limpar concluídas</button></h3>
      <p class="muted small">Até 4 notas rodam juntas; notas da mesma placa esperam a anterior. O hodômetro é corrigido sozinho.</p>
      <table class="table">
        <thead><tr><th>Nota</th><th>Placa</th><th>Situação</th><th>Resultado</th></tr></thead>
        <tbody>
          <tr v-for="l in lotes" :key="l.id">
            <td>{{ l.tipo === 'pecas' ? 'NF-e' : 'NFS-e' }} {{ l.numero }}</td>
            <td>{{ l.placa }}</td>
            <td><span class="badge" :class="cor(l)">{{ estado(l) }}</span><small v-if="status[l.id]?.pausado" class="warnc block">{{ status[l.id].pausado }}</small></td>
            <td><small>
              <template v-if="res(l)?.osNumero">OS {{ res(l).osNumero }}<template v-if="res(l).invoiceId"> · entrada {{ res(l).invoiceId }}</template><template v-if="res(l).withdrawalId"> · baixa {{ res(l).withdrawalId }}</template><br></template>
              <span v-if="res(l)?.error" class="msg">{{ res(l).etapa ? res(l).etapa + ': ' : '' }}{{ res(l).error }}</span>
              <span v-else-if="status[l.id]?.atual" class="muted">{{ (res(l)?.passos || []).slice(-1)[0]?.msg || 'trabalhando…' }}</span>
            </small></td>
          </tr>
        </tbody>
      </table>
    </template>
  </section>
</template>
