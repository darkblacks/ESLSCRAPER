# Comando ESL1 — lançar notas a partir de fotos/PDF

Fluxo: manda as fotos/PDF das notas ao Claude (skill **notas-para-esl**) → ele devolve **um único texto** `ESL1 {…}` →
cola na aba **Comando (fotos)** do site → **Conferir** (o backend procura tudo no ESL sem gravar) → **Lançar**.

Cada nota vira um lote próprio no backend: **até 4 rodam ao mesmo tempo**, uma OS nova por nota (notas da mesma placa
esperam a anterior, por causa do hodômetro). A IA só lê as notas; todo o resto é o robô:

| Nota | O que o robô faz |
|---|---|
| NFS-e (serviço) | OS nova → serviço (conjunto/item + serviço do catálogo) → conferência → **fecha a OS** |
| NF-e (peças) | cadastra peças que faltam (classificação pelas peças parecidas já cadastradas) → **pedido de compra** → entrada com pedido → OS nova → peças na OS → **baixa** (solicitante) → **fecha a OS** |

- **Hodômetro**: se o ESL recusar ("não pode ser maior/menor que o abastecimento/manifesto … (Hodômetro: N)"), o robô
  usa o limite indicado e salva de novo, sozinho (até 8 vezes). Sem km na nota, começa pelo km atual do veículo.
  Só para se as restrições do ESL se contradizem (mínimo > máximo).
- **Fechamento**: previsão/término/entrega = data e hora atuais; "quem retirou" = responsável.
- **Duplicidade**: NF-e já com entrada (pelo nº ou pelo comentário "NF: nº") e NFS-e já em OS da mesma placa
  (comentário "NFS-e nº …") viram pendência e não são lançadas.
- **Travas contra foto mal lida**: itens que não somam o total da nota, ou `qtd × vUnit ≠ vTotal`, viram pendência.
- CNPJ com até 2 dígitos errados é aceito quando o nome do fornecedor bate (aviso na conferência).

## Formato

```
ESL1 {"padroes":{...}, "notas":[ {...}, {...} ]}
```

JSON puro (números como número JSON: `19.915`, não `"19,915"`).

### padroes (todos opcionais)

| campo | padrão | uso |
|---|---|---|
| `responsavel` | `"EDUARDO"` | responsável pela recepção e "quem retirou" (nome de funcionário; precisa ser único) |
| `solicitante` | `"EDUARDO"` | solicitante da baixa de peças |
| `filialOs` | `"TRANSMASSA - SBC"` | filial da OS (é a que o usuário consegue escolher na OS) |
| `tipo` | `"corrective"` | tipo de manutenção: `preventive`, `corrective`, `preparation`, `damage`, `reform`, `help` (socorro) |
| `tipoNf` | `"pedido"` | entrada no estoque como `pedido` ou `avulsa` |
| `status` | `"fixed"` | status do serviço: `fixed`, `cleaned`, `regulated`, `changed`, `verified` |
| `fecharOs` | `true` | fechar a OS no fim |
| `novaOs` | `true` | sempre OS nova (mesmo se houver OS aberta na placa) |
| `almoxarifado` | — | força o almoxarifado (senão `PEÇAS <sufixo da filial da NF>`, ex. `PEÇAS RP`) |

### nota de serviço (`"tipo":"servico"`)

```json
{"tipo":"servico","numero":"32","serie":"70000","chave":"3548…","emissao":"30/11/2026 08:10",
 "cnpj":"15001693000104","fornecedor":"ROBSON AUGUSTO","placa":"FDB7941","km":null,"valor":4000.00,
 "descricao":"Serviço de guincho …","classe":"GUINCHO - .","servico":"GUINCHO","osTipo":"help","status":"fixed"}
```

`classe` (conjunto/item do ESL) e `servico` (serviço do catálogo) são **dicas pelo nome**; sem elas o robô classifica
pela descrição e pelo que já foi usado com o mesmo prestador. `valor` = valor do serviço (bruto, antes de retenções).

### nota de peças (`"tipo":"pecas"`)

```json
{"tipo":"pecas","numero":"47548","serie":"1","chave":"3526…","emissao":"30/11/2026 11:59",
 "cnpj":"10789064000258","fornecedor":"THERMO KLIMA REFRIGERACAO LTDA","destinatario":"05555431000138",
 "placa":"FFA9920","valor":10144.00,"valorProdutos":10144.00,"pagamento":"A PRAZO",
 "itens":[{"codigo":"033-2805","descricao":"JUNTA DE DESCARGA 1200A52H11","ncm":"48239099","un":"UN",
           "qtd":2,"vUnit":19.915,"vTotal":39.83,"classe":"REFRIGERAÇÃO - MOTOR"}]}
```

- `destinatario` (CNPJ do destinatário) define a filial do pedido/entrada/baixa e o almoxarifado.
- `pagamento`: `A PRAZO` (boleto/duplicatas), `A VISTA`, `CARTAO CREDITO`.
- Peça existente é achada pelo código (idêntico, código-base, código com prefixo, código citado no nome). Senão é
  cadastrada com o código do fornecedor; `classe` do item é dica para o conjunto/item (senão o robô vota pelas peças
  parecidas). Nome repetido no ESL → cadastra com o código no fim do nome.

## API

- `POST /api/comando/previa { texto }` → `{ notas: [{ ref, tipo, resumo, pendencias, avisos, payload }], prontas }`
- `POST /api/comando/lancar { texto, refs? }` → `{ lotes: [{ ref, id, loteId }], notas }` (só as sem pendência;
  progresso em `GET /api/xml/lotes`). Exige gravação ligada.
