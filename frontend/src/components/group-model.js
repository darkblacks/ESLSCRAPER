// Modelo de trabalho independente da interface. Conserva os contratos dos lançadores existentes.
export const copy = v => JSON.parse(JSON.stringify(v));
export const plate = v => String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export const money = v => Number(v||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
export const defaults = {
 pecas:{destino:'os',tipoNf:'pedido',condicao:'auto',filial:'',almoxarifado:null,solicitante:null,setItem:null,grupo:null,duvida:'conferir',criarOs:true,filialOs:null,responsavel:'',tipo:'corrective',oficina:'outsourced',comentarioOs:''},
 servicos:{setItem:null,produto:null,status:'fixed',comentario:'',criarOs:true,filial:null,responsavel:'',tipo:'corrective'}
};
export function createGroup(id) { return {id,aplicarOs:false,criarOs:false,veiculo:null,os:null,osOptions:[],setItem:null,km:'',notas:[],job:null,loading:false,sending:false,error:''}; }
export function detectXml(root) {
 const tags=Array.from(root.getElementsByTagName('*'));
 const has=n=>tags.some(t=>t.localName.toLowerCase()===n.toLowerCase());
 if(has('parsererror')) throw Error('XML inválido.');
 if(has('infNFe')) {
   if(has('ISSQN')) return 'ambiguous';
   return 'pecas';
 }
 if(has('infNFSe')||has('CompNfse')||has('Nfse')||has('ValorServicos')||has('DPS')) return 'servicos';
 throw Error('Layout de XML não reconhecido.');
}
const osRef=o=>({id:o.id,text:'OS '+o.numero,placa:o.placa});
export function hydrate(n,tipo,p) {
 const d=tipo==='pecas'?p.nf:p.doc;
 const v=p.veiculoSugerido;
 const os=(p.osSugeridas||[]).filter(o=>o.status==='pending');
 const exact=os.find(o=>d.osNoTexto && String(o.numero)===String(d.osNoTexto));
 const same=os.filter(o=>v?.placa&&plate(o.placa)===plate(v.placa));
 const suggested=exact || (same.length===1?same[0]:null);
 const supplier=p.fornecedor?{id:p.fornecedor.id,text:p.fornecedor.nome}:null;
 Object.assign(n,{tipo,p,doc:d,fornecedor:supplier,veiculo:v?{id:v.id,text:v.placa,placa:v.placa}:null,osSugerida:suggested?osRef(suggested):null,km:'',kmCorrecao:p.duplicidade?.hodometroCorrecao||null,kmConfirmado:false,estado:p.duplicidade?.bloqueado?'bloqueada':'conferir',erro:'',override:{},resultado:null});
 if(tipo==='pecas') n.itens=(p.itens||[]).map(it=>({...it,acao:it.situacao==='certo'?'existente':it.situacao==='nenhum'?'cadastrar':'',produto:it.produto?{id:it.produto.id,text:it.produto.text}:null,setItem:it.classificacao?.set?.selected||null,group:it.classificacao?.group?.selected||null,novo:{...it.novo}}));
 else {
   const c=p.classificacao||{}, a=p.aprendido||{};
   n.servico={setItem:c.set?.selected||(!c.set?.options?.length?a.setItem:null)||null,produto:c.service?.selected||(!c.service?.options?.length?a.produto:null)||null,valor:d.valorServicos,status:a.status||null};
 }
 return n;
}
export const effectiveVehicle=(g,n)=>n.override.veiculo!==undefined?n.override.veiculo:g.veiculo||n.veiculo;
export function effectiveOs(g,n) {
 if(n.override.novaOs===true)return null;
 const v=effectiveVehicle(g,n);
 const os=n.override.os!==undefined?n.override.os:(g.os||n.osSugerida);
 return os&&(!v||plate(v.placa||v.text)===plate(os.placa))?os:null;
}
// Mesma resolução para exibição, validação e payload: nota > padrões do tipo > padrão compartilhado.
export const setting=(g,n,p,k)=>n.override[k]??p[n.tipo][k];
export function effectiveConfig(g,n,p) {
 const base=p[n.tipo], o=n.override||{};
 const responsavel=String(o.responsavel??(base.responsavel||p[n.tipo==='pecas'?'servicos':'pecas']?.responsavel||'')).trim();
 const filialOs=o.filialOs??((n.tipo==='pecas'?base.filialOs:base.filial)||p.pecas.filialOs||p.servicos.filial||null);
 return {...base,...o,responsavel,filialOs,filial:n.tipo==='pecas'?(o.filial||n.p?.filial||base.filial||filialOs?.text||''):filialOs};
}
export const dest=(g,n,p)=>n.tipo==='servicos'?'os':n.override.destino??(g.aplicarOs?'os':'estoque');
export const needsOs=(g,p)=>g.aplicarOs||g.notas.some(n=>n.p&&n.estado!=='lançada'&&dest(g,n,p)==='os');
export const canCreateOs=(g,n)=>n.override.criarOs??g.criarOs;
export const value=n=>Number(n.doc?.valorNota??n.doc?.valorServicos??0);
export const editable=n=>['conferir','erro','pendente','cancelado'].includes(n.estado);
export function kmFor(g,n) { return String((n.override.km??(n.kmCorrecao?n.km:g.km))||'').trim(); }
export function issues(g,n,p) {
 if(!n.p) return [n.erro||'Aguardando leitura'];
 if(n.duplicadoLocal) return ['XML repetido na bancada'];
 if(n.estado==='bloqueada'&&!n.override.refazer&&!n.override.corrigir&&!n.override.completar) return [n.p.duplicidade?.motivos?.join(' ')||'Nota já lançada'];
 const f=[], d=n.doc, cfg=effectiveConfig(g,n,p), os=effectiveOs(g,n), v=effectiveVehicle(g,n), km=kmFor(g,n);
 if(n.override.completar){
   if(n.tipo!=='pecas'||!n.p.duplicidade?.completavel||n.override.refazer||n.override.corrigir)f.push('Complemento não autorizado');
   if(dest(g,n,p)!=='os'||(!os&&!(n.override.novaOs&&canCreateOs(g,n))))f.push('Selecionar OS existente ou criar nova para o complemento');
   if(n.p.duplicidade?.completavel?.osId&&String(os?.id)!==String(n.p.duplicidade.completavel.osId))f.push('Retomar na mesma OS');
   if(n.itens?.some(it=>it.acao!=='existente'))f.push('Usar apenas peças já cadastradas da entrada');
 }
 if(!d.numero)f.push('Número da nota');if(!(n.tipo==='pecas'?n.p.date:d.date))f.push('Data de emissão');
 if(!n.fornecedor?.id)f.push('Fornecedor');
 if(dest(g,n,p)==='os'){
   if(!os&&!v?.placa)f.push('Veículo ou OS');
   if(!os&&!canCreateOs(g,n))f.push('Selecionar OS existente ou autorizar criação');
   const options=(n.p.osSugeridas||[]).filter(o=>o.status==='pending'&&plate(o.placa)===plate(v?.placa));
   if(!os&&!n.override.novaOs&&(options.length>1||(g.veiculo&&plate(g.veiculo.placa)===plate(v?.placa)&&g.osOptions.length>1)))f.push('Escolher OS aberta');
   if(!os&&canCreateOs(g,n)&&!cfg.responsavel)f.push('Responsável (topo da tela)');
   if(!os&&canCreateOs(g,n)&&!cfg.filialOs?.id)f.push('Filial (topo da tela)');
   if(!os&&km&&(!/^\d+$/.test(km)||!Number.isSafeInteger(Number(km))))f.push('Hodômetro inválido');
   if(!os&&n.kmCorrecao){const r=n.kmCorrecao;if(!km||!n.kmConfirmado||r.conflitante||(r.min!=null&&Number(km)<r.min)||(r.max!=null&&Number(km)>r.max))f.push('Conferir hodômetro solicitado pelo ESL');}
 }
 if(n.tipo==='pecas'){
   if(!cfg.filial)f.push('Filial da NF');
   if(!d.emitente?.cnpj)f.push('CNPJ do fornecedor');
   if(!cfg.almoxarifado?.id)f.push('Almoxarifado das peças (topo da tela)');
   if(!n.itens.length)f.push('Itens da nota');
   for(const it of n.itens){
     const acao=it.acao||(cfg.duvida==='cadastrar'?'cadastrar':'');
     if(acao==='existente'&&!it.produto?.id||!acao)f.push('Peça '+it.nItem+': escolher');
     if(acao==='cadastrar'&&(!it.novo.code||!it.novo.name||!it.novo.unitId||!(it.setItem||n.override.setItem||g.setItem||cfg.setItem)?.id||!(it.group||cfg.grupo)?.id))f.push('Peça '+it.nItem+': conjunto/grupo/unidade');
   }
 } else {
   if(!d.prestador?.cnpj)f.push('CNPJ do prestador');
   if(!(n.servico.setItem||n.override.setItem||g.setItem||cfg.setItem)?.id)f.push('Conjunto / item do serviço');
   if(!(n.servico.produto||cfg.produto)?.id)f.push('Serviço do catálogo');
   if(!(Number(n.servico.valor)>0))f.push('Valor do serviço');
 }
 return f;
}
export function build(g,n,p,units=[]) {
 const f=issues(g,n,p);if(f.length)throw Error('NF '+n.doc?.numero+': '+f.join(', '));
 const cfg=effectiveConfig(g,n,p),d=n.doc, v=effectiveVehicle(g,n), selected=effectiveOs(g,n), km=kmFor(g,n);
 const fornecedor={id:n.fornecedor.id,nome:n.fornecedor.text};
 const filialOs=cfg.filialOs;
 const os=dest(g,n,p)==='estoque'?{modo:'nenhuma'}:selected?{modo:'existente',id:selected.id}:{
   modo:'auto',placa:plate(v.placa),criarSeNaoHouver:canCreateOs(g,n),novaForcada:n.override.novaOs===true,
   nova:{odometer:km||null,corporationId:filialOs?.id,corporationText:filialOs?.text,maintenanceType:cfg.tipo,date:n.tipo==='pecas'?n.p.date:d.date,time:n.tipo==='pecas'?n.p.time:d.time,workshopType:cfg.oficina||'outsourced',oficinaId:fornecedor.id,oficinaText:fornecedor.nome,receptionResponsible:cfg.responsavel,description:(n.tipo==='pecas'?'Peças - ':'Serviços - ')+fornecedor.nome}
 };
 let payload;
 if(n.tipo==='pecas')payload={nf:d,date:n.p.date,time:n.p.time,fornecedor,os,filial:cfg.filial,almoxarifado:{id:cfg.almoxarifado.id,nome:cfg.almoxarifado.text},tipoEntrada:n.override.refazer?'pedido':setting(g,n,p,'tipoNf'),refazerComoPedido:!!n.override.refazer,corrigirPedido:!!n.override.corrigir,completarOsBaixa:!!n.override.completar,condicaoPagamento:(cfg.condicao!=='auto'?cfg.condicao:n.p.pagamento?.condicao)||'A PRAZO',baixa:{employeeId:cfg.solicitante?.id,employeeText:cfg.solicitante?.text},comentarioOs:cfg.comentarioOs,comentarioNf:cfg.comentario||'',itens:n.itens.map(it=>{
   const acao=it.acao||(cfg.duvida==='cadastrar'?'cadastrar':'');
   const set=it.setItem||n.override.setItem||g.setItem||cfg.setItem,grp=it.group||cfg.grupo;
   return {nItem:it.nItem,cProd:it.cProd,descricao:it.descricao,quantidade:it.quantidade,valorUnitario:it.valorUnitario,desconto:it.desconto,frete:it.frete,acao,produto:acao==='existente'?it.produto:null,novo:acao==='cadastrar'?{...it.novo,unitText:units.find(u=>String(u.id)===String(it.novo.unitId))?.nome||it.novo.unitText,setItemId:set.id,setItemText:set.text,groupId:grp.id,groupText:grp.text}:null};
 })};
 else {const set=n.servico.setItem||n.override.setItem||g.setItem||cfg.setItem,prod=n.servico.produto||cfg.produto;
 payload={doc:d,fornecedor,os,comentario:n.override.comentario??cfg.comentario,servicos:[{nItem:1,setItemId:set.id,setItemText:set.text,status:n.servico.status||cfg.status,productId:prod.id,productText:prod.text,valor:Number(n.servico.valor),descricao:d.discriminacao||d.itens?.[0]?.descricao||''}]};}
 return copy({ref:n.ref,tipo:n.tipo,payload});
}
export function reconcile(g,j) {
 g.job=j;
 for(const r of j.resultados||[]){
   const n=g.notas.find(x=>x.ref===r.ref);if(!n)continue;
   if(n.resultado?.status===r.status&&JSON.stringify(n.resultado)===JSON.stringify(r))continue;
   n.estado=({'na fila':'na fila','lançando':'lançando','lançado':'lançada','erro':'erro','pendente':'pendente','cancelado':'cancelado'})[r.status]||n.estado;
   n.resultado=r;n.erro=r.error||'';
   if(r.osAbertas?.length) n.p.osSugeridas=r.osAbertas;
   if(r.hodometroCorrecao){n.kmCorrecao=r.hodometroCorrecao;n.kmConfirmado=false;n.km='';delete n.override.km;}
 }
}
