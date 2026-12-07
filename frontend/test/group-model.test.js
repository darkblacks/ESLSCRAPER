import test from 'node:test';
import assert from 'node:assert/strict';
import {copy,createGroup,detectXml,hydrate,issues,build,reconcile,defaults,effectiveVehicle,effectiveOs} from '../src/components/group-model.js';
const tags=(...names)=>({getElementsByTagName:()=>names.map(localName=>({localName}))});
const cfg=()=>{const p=copy(defaults);p.pecas.filial='SP';p.pecas.almoxarifado={id:8,text:'Peças'};p.pecas.responsavel='R';p.pecas.filialOs={id:1,text:'SP'};p.servicos.filial={id:1,text:'SP'};p.servicos.responsavel='R';return p;};
const part=()=>hydrate({ref:'p'},'pecas',{nf:{numero:'201',emitente:{cnpj:'123'},valorNota:10},date:'30/11/2026',fornecedor:{id:1,nome:'F'},duplicidade:{},itens:[{nItem:1,cProd:'X',descricao:'Óleo',quantidade:1,valorUnitario:10,situacao:'certo',produto:{id:5,text:'Óleo'},novo:{}}]});
const svc=()=>hydrate({ref:'s'},'servicos',{doc:{numero:'584',prestador:{cnpj:'123'},date:'30/11/2026',valorServicos:20},fornecedor:{id:2,nome:'P'},duplicidade:{},classificacao:{set:{selected:{id:7,text:'Motor'}},service:{selected:{id:9,text:'Troca'}}}});
test('detecção automática e confirmação em caso ambíguo',()=>{assert.equal(detectXml(tags('nfeProc','infNFe')),'pecas');assert.equal(detectXml(tags('Nfse','InfNfse')),'servicos');assert.equal(detectXml(tags('infNFe','ISSQN')),'ambiguous');assert.throws(()=>detectXml(tags('parsererror')));});
test('grupos independentes, mistura de tipos em sequência e km opcional',()=>{const a=createGroup(1),b=createGroup(2),p=cfg();a.aplicarOs=true;a.criarOs=true;b.aplicarOs=true;b.criarOs=true;a.veiculo={id:1,placa:'ABC1D23'};b.veiculo={id:2,placa:'DEF4G56'};a.notas.push(svc(),part());b.notas.push(part());assert.deepEqual(a.notas.map(n=>build(a,n,p).tipo),['servicos','pecas']);assert.equal(build(a,a.notas[1],p).payload.os.nova.odometer,null);assert.equal(build(b,b.notas[0],p).payload.os.placa,'DEF4G56');assert.equal(a.notas[1].doc.numero,'201');});
test('não usa OS de outro veículo, permite estoque e avulsa',()=>{const g=createGroup(1),n=part(),p=cfg();g.veiculo={placa:'ABC1D23'};g.os={id:3,placa:'DEF4G56'};assert.equal(effectiveOs(g,n),null);n.override.destino='estoque';n.override.tipoNf='avulsa';assert.equal(build(g,n,p).payload.os.modo,'nenhuma');assert.equal(build(g,n,p).payload.tipoEntrada,'avulsa');});
test('edição por cópia e correção de hodômetro não apagam notas',()=>{const g=createGroup(1),p=cfg(),n=part();g.aplicarOs=true;g.criarOs=true;g.veiculo={placa:'ABC1D23'};g.notas.push(n,svc());const draft=copy(n);draft.override.tipoNf='avulsa';assert.equal(n.override.tipoNf,undefined);reconcile(g,{resultados:[{ref:'p',status:'erro',hodometroCorrecao:{min:100,max:200,sugestao:100}}]});assert.equal(g.notas.length,2);assert.ok(issues(g,n,p).includes('Conferir hodômetro solicitado pelo ESL'));n.override.km='100';n.kmConfirmado=true;assert.equal(build(g,n,p).payload.os.nova.odometer,'100');});
test('XML repetido ou dados insuficientes bloqueiam o envio',()=>{const n=part(),g=createGroup(1),p=cfg();g.aplicarOs=true;assert.throws(()=>build(g,n,p));n.duplicadoLocal=true;assert.deepEqual(issues(g,n,p),['XML repetido na bancada']);});

test('estoque é padrão e ignora placa, OS e hodômetro mesmo com preferências antigas',()=>{const g=createGroup(1),n=part(),p=cfg();p.pecas.destino='os';p.pecas.criarOs=true;g.km='inválido';assert.deepEqual(issues(g,n,p),[]);assert.deepEqual(build(g,n,p).payload.os,{modo:'nenhuma'});});
test('grupo misto: serviço vai à OS existente e peça fica no estoque até autorização explícita',()=>{const g=createGroup(1),p=cfg(),n=part(),s=svc();g.os={id:200,placa:'ABC1D23'};assert.equal(build(g,s,p).payload.os.id,200);assert.equal(build(g,n,p).payload.os.modo,'nenhuma');g.aplicarOs=true;assert.equal(build(g,n,p).payload.os.id,200);n.override.destino='estoque';assert.equal(build(g,n,p).payload.os.modo,'nenhuma');});
test('criação de OS só com autorização, sem herdar preferências antigas',()=>{const g=createGroup(1),n=part(),p=cfg();g.aplicarOs=true;g.veiculo={placa:'ABC1D23'};assert.ok(issues(g,n,p).includes('Selecionar OS existente ou autorizar criação'));g.criarOs=true;assert.equal(build(g,n,p).payload.os.criarSeNaoHouver,true);});

test('complemento exige autorização específica, OS existente e peça cadastrada',()=>{
 const g=createGroup(1),n=part(),p=cfg();
 n.estado='bloqueada';n.p.duplicidade={bloqueado:true,motivos:['Já lançada'],completavel:{invoiceId:55}};
 assert.throws(()=>build(g,n,p),/Já lançada/);
 n.estado='conferir';n.override={completar:true,destino:'os',criarOs:false};
 assert.throws(()=>build(g,n,p),/OS existente/);
 g.os={id:3657,placa:'FPB7D72'};
 assert.equal(build(g,n,p).payload.completarOsBaixa,true);
 assert.equal(build(g,n,p).payload.os.id,3657);
 n.override.destino='estoque';assert.throws(()=>build(g,n,p),/OS existente/);
 n.override.destino='os';n.p.duplicidade.completavel.osId=123;assert.throws(()=>build(g,n,p),/mesma OS/);
});

test('complemento cria nova OS explicitamente mesmo com OS 3657 selecionada e outras abertas',()=>{
 const g=createGroup(1),n=part(),p=cfg();
 g.veiculo={id:99,placa:'FPB7D72'};g.os={id:3657,placa:'FPB7D72'};g.osOptions=[g.os,{id:3658,placa:'FPB7D72'}];
 n.p.duplicidade={bloqueado:true,completavel:{invoiceId:55}};
 n.override={completar:true,destino:'os',criarOs:true,novaOs:true};
 assert.equal(effectiveOs(g,n),null);
 const payload=build(g,n,p).payload;
 assert.equal(payload.completarOsBaixa,true);
 assert.equal(payload.os.modo,'auto');
 assert.equal(payload.os.novaForcada,true);
 assert.equal(payload.os.placa,'FPB7D72');
 n.p.duplicidade.completavel.osId=3657;
 assert.throws(()=>build(g,n,p),/mesma OS/);
});

test('padrões compartilhados de serviços preenchem nova OS de peças sem apagar preferências',()=>{
 const g=createGroup(1),n=part(),p=cfg();g.veiculo={placa:'FPB7D72'};g.aplicarOs=true;g.criarOs=true;
 p.pecas.responsavel='';p.pecas.filialOs=null;
 p.servicos.responsavel='Victor';p.servicos.filial={id:21,text:'SBC'};
 assert.deepEqual(issues(g,n,p),[]);
 const os=build(g,n,p).payload.os.nova;
 assert.equal(os.receptionResponsible,'Victor');assert.equal(os.corporationId,21);
 assert.equal(p.pecas.responsavel,'');
});
test('avançado da NF elimina as três pendências e envia exatamente os valores editados',()=>{
 const g=createGroup(1),n=part(),p=copy(defaults);
 g.veiculo={placa:'FPB7D72'};g.aplicarOs=true;g.criarOs=true;
 assert.ok(issues(g,n,p).includes('Responsável (topo da tela)'));
 assert.ok(issues(g,n,p).includes('Filial (topo da tela)'));
 assert.ok(issues(g,n,p).includes('Almoxarifado das peças (topo da tela)'));
 n.override={responsavel:'R',filialOs:{id:10,text:'SBC'},almoxarifado:{id:22,text:'PEÇAS SBC'},solicitante:{id:30,text:'Pessoa'},oficina:'own',condicao:'auto',comentarioOs:'OS test'};
 n.p.pagamento={condicao:'A VISTA'};
 assert.deepEqual(issues(g,n,p),[]);
 const x=build(g,n,p).payload;
 assert.equal(x.os.nova.receptionResponsible,'R');assert.equal(x.os.nova.corporationId,10);
 assert.equal(x.filial,'SBC');assert.deepEqual(x.almoxarifado,{id:22,nome:'PEÇAS SBC'});
 assert.equal(x.baixa.employeeId,30);assert.equal(x.os.nova.workshopType,'own');
 assert.equal(x.condicaoPagamento,'A VISTA');assert.equal(x.comentarioOs,'OS test');
 assert.equal(p.pecas.almoxarifado,null);
});
test('serviços usam nome e filial compartilhados de peças e aceitam override individual',()=>{
 const g=createGroup(1),n=svc(),p=cfg();g.veiculo={placa:'FPB7D72'};g.criarOs=true;
 p.servicos.responsavel='';p.servicos.filial=null;
 const a=build(g,n,p).payload;assert.equal(a.os.nova.receptionResponsible,'R');assert.equal(a.os.nova.corporationId,1);
 n.override.responsavel='Individual';n.override.filialOs={id:9,text:'Outra'};
 const b=build(g,n,p).payload;assert.equal(b.os.nova.receptionResponsible,'Individual');assert.equal(b.os.nova.corporationId,9);
});
