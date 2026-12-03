import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-complement-'));
process.chdir(dir);
const L = await import('../src/ledger.js');
const { checkPartsDuplicate, lancarPecas } = await import('../src/lancamento-pecas.js');
after(() => { process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true }); });
let seq = 0;
function fixture({ complete = false, divergent = false } = {}) {
  const nf = { numero: String(++seq), serie: '1', emitente: { cnpj: '12345678901234' }, valorNota: 640, items: [{ quantidade: 1, valorTotal: 640 }] };
  const key = L.docKey({ cnpj: nf.emitente.cnpj, numero: nf.numero, serie: nf.serie, tipo: 'nfe' });
  L.begin(key, { tipo: 'pecas' });
  L.step(key, 'entrada', { invoiceId: 55, ok: true });
  if (complete) { L.step(key, 'os', { id: 44, ok: true }); L.step(key, 'baixa', { withdrawalId: 33, ok: true }); }
  L.finish(key, 'concluido', { resultado: { somenteEntrada: !complete } });
  const calls = [];
  const s = { email: 'teste', context: { request: { get: async (url) => {
    calls.push(url);
    const p = new URL(url).pathname;
    const result = p === '/storage/invoices/55/movements' ? [{ id: 1, purchase_product_id: 7, purchase_product_code: 'X', amount: 1, unitary_value: divergent ? 1 : 640, total_value: divergent ? 1 : 640, locale: 'Peças' }] : p === '/storage/invoice/products/55.json' ? { invoice_type: 'order' } : p === '/fleet/service_orders/44.json' ? { id: 44, sequence_code: 1, status: 'pending', vehicle: { license_plate: 'ABC1D23' } } : [];
    return { url: () => url, text: async () => JSON.stringify(result), status: () => 200 };
  } } } };
  return { nf, key, s, calls };
}
test('entrada concluída permanece bloqueada sem autorização e admite complemento explícito', async () => {
 const { nf, s } = fixture();
 const preview = await checkPartsDuplicate(s, nf, 1);
 assert.equal(preview.bloqueado, true);
 assert.equal(preview.completavel.invoiceId, 55);
 const launch = await checkPartsDuplicate(s, nf, 1, { completar: true });
 assert.equal(launch.bloqueado, false);
 assert.equal(launch.retomavel.status, 'complemento');
});
test('não oferece complemento para nota já aplicada e baixada ou entrada divergente', async () => {
 for (const options of [{ complete: true }, { divergent: true }]) {
  const { nf, s } = fixture(options);
  assert.equal((await checkPartsDuplicate(s, nf, 1, { completar: true })).completavel, undefined);
 }
});
test('complemento rejeita almoxarifado diferente sem escrever no ESL e preserva entrada para retomada', async () => {
 const { nf, s, key } = fixture();
 const result = await lancarPecas(s, { nf, fornecedor: { id: 1, nome: 'F' }, filial: 'SP', almoxarifado: { id: 8, nome: 'Outro' }, date: '19/11/2026', os: { modo: 'existente', id: 44 }, completarOsBaixa: true, itens: [{ nItem: 1, cProd: 'X', acao: 'existente', produto: { id: 7, text: 'X - Peça' }, quantidade: 1, valorUnitario: 640 }] }, { commit: true });
 assert.equal(result.ok, false);
 assert.match(result.error, /almoxarifado/);
 assert.equal(L.get(key).etapas.entrada.invoiceId, 55);
 assert.equal(L.get(key).etapas.os, undefined);
 const preview = await checkPartsDuplicate(s, nf, 1);
 assert.equal(preview.bloqueado, true);
 assert.equal(preview.completavel.invoiceId, 55);
});

test('movimento real do ESL preserva o ID, código e total_value', async () => {
 const { s } = fixture();
 const { storageInvoiceMovements } = await import('../src/lookups.js');
 const rows = await storageInvoiceMovements(s, 55);
 assert.equal(rows[0].produtoId, 7);
 assert.equal(rows[0].codigo, 'X');
 assert.equal(rows[0].total, 640);
});
