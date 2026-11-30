// Exercita a aplicação Vue real em Chromium, interceptando TODAS as requisições ao backend.
// Não usa credenciais, rede ESL ou operações de gravação reais.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../frontend');
const origin='http://127.0.0.1:4173';
const fake='http://127.0.0.1:3333';
const proc=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort'],{cwd:root,stdio:'ignore'});
let browser;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try {
 let up=false;
 for(let i=0;i<100;i++){try{if((await fetch(origin)).ok){up=true;break;}}catch{}await delay(100);}
 assert.ok(up,'Vite preview indisponível');
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 page.setDefaultTimeout(12000);
 const errors=[],sent=[],jobs=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>d.accept());
 const placa1='ABC1D23',placa2='DEF4G56';
 const v1={id:1,placa:placa1,modelo:'Volvo',frota:'F01'},v2={id:2,placa:placa2,modelo:'Scania',frota:'F02'};
 const products=[{id:15,text:'Óleo',nome:'Óleo',codigo:'X'},{id:16,text:'Motor completo',nome:'Motor',codigo:'M'}];
 const set={id:11,nome:'Motor'};
 const catalog={
 vehicles:[v1,v2],'products:part':products,'products:service':[{id:9,text:'Troca de motor'}],'set-items':[set],groups:[{id:13,nome:'Mecânica'}],warehouses:[{id:8,nome:'Peças'}],people:[],employees:[],units:[{id:3,nome:'UN'}],filiais:[{id:1,nome:'SP'}]
 };
 await page.addInitScript(({fake})=>{
   sessionStorage.setItem('esl_session','test-session');
   localStorage.setItem('esl_api_url',fake);
   localStorage.setItem('esl_api_key','test');
   localStorage.setItem('lote_pec_padroes',JSON.stringify({filial:'SP',almoxarifado:{id:8,text:'Peças'},responsavel:'Operador',filialOs:{id:1,text:'SP'}}));
   localStorage.setItem('lote_srv_padroes',JSON.stringify({filial:{id:1,text:'SP'},responsavel:'Operador'}));
 },{fake});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===origin)return route.continue();
  if(url.origin!==fake)return route.abort();
  const headers={'access-control-allow-origin':origin,'access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'content-type,x-api-key,x-session-id'};
  const reply=body=>route.fulfill({status:200,contentType:'application/json',headers,body:JSON.stringify(body)});
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  const p=url.pathname;
  if(p==='/api/health')return reply({ok:true,commitEnabled:true,versao:'mock'});
  if(p==='/api/auth/status')return reply({status:'ok',email:'teste@example.invalid'});
  if(p==='/api/catalog')return reply({catalogs:Object.fromEntries(Object.entries(catalog).map(([k,rows])=>[k,{rows,updated:Date.now(),complete:false}])),errors:{}});
  if(p==='/api/lookup/service-orders')return reply([]);
  if(p.startsWith('/api/lookup/'))return reply(catalog[p.split('/').at(-1)]||[]);
  if(p==='/api/xml/pecas/preview'){
   const n=req.postDataJSON().file.name.includes('201')?'201':'202';
   return reply({ok:true,nf:{numero:n,serie:'1',emitente:{cnpj:'123',nome:'Fornecedor'},valorNota:10},date:'30/11/2026',filial:'SP',fornecedor:{id:5,nome:'Fornecedor'},duplicidade:{docKey:n},pagamento:{condicao:'A PRAZO'},itens:[{nItem:1,cProd:'X',descricao:'Óleo',quantidade:1,valorUnitario:10,valorTotal:10,situacao:'certo',produto:{id:15,text:'Óleo'},novo:{}}]});
  }
  if(p==='/api/xml/servicos/preview')return reply({ok:true,doc:{numero:'584',prestador:{cnpj:'123',nome:'Oficina'},date:'30/11/2026',valorServicos:20},fornecedor:{id:6,nome:'Oficina'},duplicidade:{docKey:'584'},classificacao:{set:{selected:{id:11,text:'Motor'}},service:{selected:{id:9,text:'Troca de motor'}}}});
  if(p==='/api/xml/lote'&&req.method()==='POST'){
   const body=req.postDataJSON();sent.push(body);
   const job={id:'job'+sent.length,nome:body.nome,estado:'executando',worker:sent.length,total:body.notas.length,feitos:0,resultados:body.notas.map(n=>({ref:n.ref,status:'lançando'}))};
   jobs.push(job);return reply(job);
  }
  if(p==='/api/xml/lotes')return reply(jobs);
  if(p.startsWith('/api/xml/lote/'))return reply(jobs.find(j=>p.endsWith(j.id))||{});
  return reply([]);
 });
 await page.goto(origin);
 await page.locator('.work-group').first().waitFor();
 assert.equal(await page.locator('.work-group').count(),4);
 await page.getByText(/registros locais/).waitFor();
 const g1=page.locator('.work-group').nth(0),g2=page.locator('.work-group').nth(1);
 await g1.getByLabel('Aplicar peças na OS e dar baixa').check();
 await g1.getByLabel('Permitir criar OS se não houver aberta').check();
 await g1.locator('.group-fields .pick-value').first().click();
 await page.locator('.pick-pop li').filter({hasText:placa1}).first().click();
 assert.equal(await g2.getByText('OS existente',{exact:true}).count(),0);
 assert.equal(await g2.getByText('Veículo',{exact:true}).count(),0);
 const xml=(name,content)=>({name,mimeType:'application/xml',buffer:Buffer.from(content)});
 await g1.locator('input[type=file]').setInputFiles([xml('584.xml','<Nfse><InfNfse/></Nfse>'),xml('201.xml','<nfeProc><NFe><infNFe/></NFe></nfeProc>')]);
 await g1.getByRole('button',{name:'Editar',exact:true}).nth(1).waitFor();
 assert.equal(await g1.locator('.note-card').count(),2);
 await g1.getByRole('button',{name:'Editar',exact:true}).nth(1).click();
 let modal=page.getByRole('dialog',{name:'Editar nota fiscal'});
 await modal.getByText('Configurações individuais da NF').click();
 await modal.locator('label').filter({hasText:'Tipo de entrada'}).locator('select').selectOption('avulsa');
 await modal.getByRole('button',{name:'Cancelar',exact:true}).click();
 await g1.getByRole('button',{name:'Editar',exact:true}).nth(1).click();
 modal=page.getByRole('dialog',{name:'Editar nota fiscal'});
 await modal.getByText('Configurações individuais da NF').click();
 assert.equal(await modal.locator('label').filter({hasText:'Tipo de entrada'}).locator('select').inputValue(),'pedido');
 await modal.locator('label').filter({hasText:'Tipo de entrada'}).locator('select').selectOption('avulsa');
 await modal.getByRole('button',{name:'Salvar alterações'}).click();
 await g2.locator('input[type=file]').setInputFiles(xml('202.xml','<nfeProc><NFe><infNFe/></NFe></nfeProc>'));
 await g2.getByRole('button',{name:'Editar',exact:true}).waitFor();
 await g1.getByRole('button',{name:'Lançar grupo 1'}).click();
 await g2.getByRole('button',{name:'Lançar grupo 2'}).click();
 for(let i=0;i<30&&sent.length<2;i++)await delay(100);
 assert.equal(sent.length,2);
 assert.deepEqual(sent[0].notas.map(n=>n.tipo),['servicos','pecas']);
 assert.equal(sent[0].notas[1].payload.tipoEntrada,'avulsa');
 assert.equal(sent[0].notas[1].payload.os.placa,placa1);
 assert.equal(sent[0].notas[1].payload.os.nova.odometer,null);
 assert.deepEqual(sent[1].notas[0].payload.os,{modo:'nenhuma'});
 assert.equal(errors.length,0,errors.join('\n'));
 console.log('OK: bancada 2×2, cache, importação mista, cancelar/salvar modal, dois grupos simultâneos, um estoque sem placa e outro OS');
} finally {await browser?.close();proc.kill();}
