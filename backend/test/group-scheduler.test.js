import test from 'node:test';
import assert from 'node:assert/strict';
import { GroupScheduler } from '../src/group-scheduler.js';
const tick = () => new Promise(r=>setImmediate(r));
test('quatro grupos simultâneos, quinto espera', async () => {
 const s=new GroupScheduler(), active=[], release=[];
 const jobs=Array.from({length:5},(_,i)=>s.run(['k'+i],slot=>new Promise(r=>{active.push(slot);release[i]=r;})));
 await tick(); assert.equal(active.length,4); assert.equal(new Set(active).size,4);
 release[0](); await tick(); assert.equal(active.length,5);
 release.slice(1).forEach(r=>r()); await Promise.all(jobs);
});
test('recursos conflitantes ficam em ordem; grupo independente avança',async()=>{
 const s=new GroupScheduler(), order=[];let done;
 const a=s.run(['placa:X'],()=>new Promise(r=>{order.push('a');done=r;}));
 const b=s.run(['placa:X'],()=>order.push('b'));
 const c=s.run(['placa:Y'],()=>order.push('c'));
 await tick();assert.deepEqual(order,['a','c']);done();await Promise.all([a,b,c]);assert.deepEqual(order,['a','c','b']);
});
test('cancelar grupo aguardando não executa tarefa',async()=>{
 const s=new GroupScheduler();let done;let cancelled=false;
 const a=s.run(['x'],()=>new Promise(r=>{done=r;}));
 const b=s.run(['x'],()=>assert.fail('executou cancelado'),()=>cancelled);
 await tick();cancelled=true;s.pump();await b;done();await a;
});
