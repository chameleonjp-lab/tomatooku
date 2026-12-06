import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnonymousStarts, startOwner, guestPrefix, inOfficialGame } from '../src/anonymous-start-batch.js';
const ident = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const memory = () => {
  const rows = new Map();
  return { get length(){return rows.size;},key:n=>[...rows.keys()][n],
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v) };
};
test('default off; named official token is the only count, practice/preparation/stages never count', () => {
  const set={official:true,stage:1};
  assert.equal(startOwner(set),'legacy');
  assert.equal(startOwner({...set,enabled:true,runToken:'verified',name:'Runner'}),'verified');
  assert.equal(startOwner({...set,enabled:true}),'guest');
  assert.equal(startOwner({...set,enabled:true,name:'missing-token'}),'none');
  assert.equal(startOwner({...set,enabled:true,official:false}),'none');
  assert.equal(startOwner({...set,enabled:true,stage:2}),'none');
  assert.equal(inOfficialGame({origin:'http://localhost',pathname:'/tomatooku/'}),false);
});
test('same play survives duplicate enqueue, new tab, lost response and JST midnight', async()=>{
  const storage=memory();const used=[];let now=Date.parse('2026-12-06T14:59:59.999Z');
  const mock=async (body,urgent)=>{
    used.push([body,urgent]);
    if(used.length===1) throw Error('reply lost after insert');
    return {status:'processed',items:{[ident(1)]:'accepted',[ident(2)]:'accepted'}};
  };
  const make=()=>createAnonymousStarts({storage,send:mock,clock:()=>now,jitter:()=>0});
  const p=make(), q=make();
  assert.equal(p.record(ident(1)),true);
  now++;
  assert.equal(q.record(ident(1)),true);
  q.record(ident(2));
  await p.flush();assert.equal(used.length,0);
  await p.flush(true);
  assert.deepEqual(used[0],[{p_receipts:[{id:ident(1),play_day:'2026-12-06'},{id:ident(2),play_day:'2026-12-07'}]},true]);
  const afterReload=make();
  await afterReload.flush(true);assert.equal(used.length,1);
  now+=60000;await afterReload.flush();assert.deepEqual(used[1],[used[0][0],false]);
  afterReload.record(ident(1));now+=60000;await afterReload.flush();
  assert.equal(used.length,2);
  assert.equal(JSON.parse(storage.getItem(guestPrefix+ident(1))).status,'confirmed');
});
test('no network on nondurable write, held invalid payload is not erased',async()=>{
  let now=200000, full=true, requests=0;const local=memory();
  const orig=local.setItem;local.setItem=(...a)=>{if(full) throw Error('capacity');orig(...a);};
  const service=createAnonymousStarts({storage:local,clock:()=>now,jitter:()=>0,
    send:async()=>{requests++;return {status:'processed',items:{[ident(1)]:'invalid'}};}});
  assert.equal(service.record(ident(1)),false);
  now+=60000;await service.flush();assert.equal(requests,0);
  full=false;await service.flush();assert.equal(requests,1);
  assert.equal(JSON.parse(local.getItem(guestPrefix+ident(1))).status,'held');
  await service.flush(true);assert.equal(requests,1);
});
