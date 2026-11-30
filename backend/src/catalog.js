// Snapshot persistente da sessão autenticada. Autocompletes não garantem cobertura integral.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import * as LK from './lookups.js';
const dir=path.resolve('data/catalogs'),inflight=new Map(),TTL=10*60000;
const jobs={
 vehicles:s=>LK.searchVehicles(s,'').then(rows=>rows.map(({hodometro,...row})=>row)),
 'products:part':s=>LK.searchProducts(s,'','part'),'products:service':s=>LK.searchProducts(s,'','service'),
 'set-items':s=>LK.searchSetItems(s,''),groups:s=>LK.searchGroups(s,''),
 warehouses:s=>LK.searchWarehouses(s,'').then(rows=>rows.map(({saldo,...row})=>row)),
 people:s=>LK.searchPeople(s,''),employees:s=>LK.searchEmployees(s,''),units:s=>LK.listUnits(s),filiais:s=>LK.listFiliais(s)
};
export async function getCatalog(s,force=false){
 const key=createHash('sha256').update(String(s.id)).digest('hex');
 if(inflight.has(key))return inflight.get(key);
 const promise=(async()=>{
  await fs.mkdir(dir,{recursive:true,mode:0o700});const file=path.join(dir,key+'.json');let saved={catalogs:{}};
  try{saved=JSON.parse(await fs.readFile(file,'utf8'));}catch{}
  if(!force&&saved.updated&&Date.now()-saved.updated<TTL)return saved;
  const catalogs={...saved.catalogs},names=Object.keys(jobs),errors={};
  await Promise.all(Array.from({length:2},async()=>{while(names.length){
   const k=names.shift();try{const rows=await jobs[k](s);if(!Array.isArray(rows))throw Error('Resposta inválida');catalogs[k]={rows,updated:Date.now(),complete:false};}
   catch(e){errors[k]=e.message;}
  }}));
  if(s.status!=='ok')throw Object.assign(Error('Sessão ESL expirada'),{status:401});
  const snap={updated:Date.now(),catalogs,errors,complete:false};
  await fs.writeFile(file+'.tmp',JSON.stringify(snap),{mode:0o600});await fs.rename(file+'.tmp',file);
  for(const entry of await fs.readdir(dir)){
   if(!/^[a-f0-9]{64}\.json$/.test(entry)||entry===key+'.json')continue;
   const old=path.join(dir,entry);try{if(Date.now()-(await fs.stat(old)).mtimeMs>86400000)await fs.unlink(old);}catch{}
  }return snap;
 })().finally(()=>inflight.delete(key));inflight.set(key,promise);return promise;
}
