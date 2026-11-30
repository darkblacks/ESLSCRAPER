# Bancada operacional 2.0

Quatro grupos mistos independentes, em grade responsiva, com importação direta e edição por cópia em modal. O backend conserva o agendador de quatro abas, checkpoints, validações de duplicidade e histórico. As telas legadas continuam disponíveis para recuperação de operações especiais.

- NF-e de modelo 55 com ISSQN requer escolha; NF-e de peças pode ser reinterpretada como serviço antes de lançar.
- Hodômetro vazio permite o preenchimento nativo do ESL; se houver erro, é necessário conferir a leitura real e confirmar a sugestão antes de reenviar. Não altera o cadastro do veículo.
- A importação utiliza os previews existentes. Para serviço, o lançador legado agrega os itens em um serviço; a discriminação original continua visível.
- Catálogo: snapshots em data/catalogs (24 h de retenção), IndexedDB por sessão e servidor, pré-carregamento e atualização a cada 10 min, busca local com consulta complementar. Os endpoints observados de autocomplete não têm paginação integral comprovada. Não declarar cobertura total; o cache não é reaproveitado após uma nova sessão autenticada, pois a equivalência das permissões não foi comprovada. Estoque, hodômetro e OS são consultados ao vivo.
- As notas permanecem na bancada durante a sessão do navegador; não persistimos XMLs fiscais no IndexedDB. Após recarregar a página, acompanhar execuções existentes na seção de sessão e no histórico.
- Validação: CI executa testes de modelo, build Vue e testes backend com ESL_BASE apontando para porta local fechada. Teste real autenticado, desempenho e paginação dependem de ambiente homologado; não lançar notas reais para testar.

## Destino por grupo
Peças iniciam em somente estoque, independentemente de preferências antigas. Marcar “Aplicar peças na OS e dar baixa” habilita veículo/OS; notas de serviço sempre exigem OS. Criar OS nova exige autorização explícita por grupo ou documento. Seleção direta de OS existente pelo número também é possível. Override de destino individual permanece disponível no modal.
