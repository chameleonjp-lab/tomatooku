import test from 'node:test';
import assert from 'node:assert/strict';
import { connectAnonymousStarts, createAnonymousStarts, startOwner, guestPrefix, inOfficialGame } from '../src/anonymous-start-batch.js';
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

test('another tab closing cannot send the next packet until one minute after acceptance', async () => {
  const map = new Map(), calls = [];
  let now = Date.parse('2026-12-07T14:59:59Z');
  const initial = now;
  const storage = {
    get length() { return map.size; }, key: i => [...map.keys()][i],
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
  };
  let held = false;
  const locks = { async request(_key, _options, callback) {
    if (held) return callback(null);
    held = true;
    try { return await callback({}); } finally { held = false; }
  } };
  const send = async body => {
    calls.push(body.p_receipts);
    return { status:'processed', items:Object.fromEntries(body.p_receipts.map(r => [r.id, 'accepted'])) };
  };
  const a = createAnonymousStarts({ storage, send, clock:() => now, locks });
  const reopen = () => createAnonymousStarts({ storage, send, clock:() => now, locks });
  const id = i => '10000000-0000-4000-8000-' + String(i).padStart(12, '0');
  for (let i = 0; i < 25; i++) assert.equal(a.record(id(i), initial + 100 * i), true);
  await a.flush(true);
  assert.equal(calls[0].length, 24);
  now = initial + 4_000;
  await reopen().flush(true);
  now = initial + 59_999;
  await reopen().flush(true);
  assert.equal(calls.length, 1);
  now = initial + 60_000;
  await reopen().flush(true);
  assert.deepEqual(calls[1], [{ id:id(24), play_day:'2026-12-08' }]);
  assert.equal(new Set(calls.flat().map(r => r.id)).size, 25);
});

test('fractional backoff does not strand current or already stored receipts',async()=>{
 const storage=memory(),key=guestPrefix+ident(3),t=1796569199000;
 let now=t,calls=[];
 const send=async body=>{
   calls.push(body.p_receipts);
   return calls.length===1?null:{status:'processed',items:Object.fromEntries(body.p_receipts.map(x=>[x.id,'accepted']))};
 };
 const open=()=>createAnonymousStarts({storage,send,clock:()=>now,jitter:()=>0.1234567});
 const first=open();first.record(ident(3));await first.flush(true);
 const saved=JSON.parse(storage.getItem(key));
 assert.equal(Number.isSafeInteger(saved.due),true);
 // Older browser builds wrote fractional due values. Keep those receipts.
 storage.setItem(key,JSON.stringify({...saved,due:saved.due-0.25}));
 now=saved.due-1;await open().flush();assert.equal(calls.length,1);
 now=saved.due;await open().flush();
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1],calls[0]);
 assert.equal(JSON.parse(storage.getItem(key)).status,'confirmed');
});
const officialWindow=(storage,fetch,extra={})=>({
 location:{origin:'https://chameleonjp-lab.github.io',pathname:'/tomatooku/'},
 localStorage:storage,fetch,navigator:{},document:{addEventListener(){}},
 addEventListener(){},setInterval(){},setTimeout,clearTimeout,AbortController,...extra,
});
for(const status of [429,503]){
 test('HTTP '+status+' Retry-After stays effective after reopening',async t=>{
   let now=Date.parse('2026-12-06T14:59:59Z');
   t.mock.method(Date,'now',()=>now);
   const storage=memory(),calls=[];
   const read=async(_endpoint,options)=>{
     calls.push(JSON.parse(options.body));
     if(calls.length===1)return {ok:false,status,headers:{get:name=>
       name==='Retry-After'?(status===429?'600':new Date(now+600000).toUTCString()):null}};
     return {ok:true,json:async()=>({status:'processed',items:{[ident(4)]:'accepted'}})};
   };
   const open=()=>connectAnonymousStarts(officialWindow(storage,read),'https://example.invalid/fixture','unused');
   const first=open();await first.flush();
   first.record(ident(4));await first.flush(true);
   const due=JSON.parse(storage.getItem(guestPrefix+ident(4))).due;
   assert.equal(due,now+600000);
   now=due-1;await open().flush(true);assert.equal(calls.length,1);
   now=due;await open().flush();
   assert.deepEqual(calls,[{p_receipts:[{id:ident(4),play_day:'2026-12-06'}]},{p_receipts:[{id:ident(4),play_day:'2026-12-06'}]}]);
 });
}
test('a response body timeout releases the sender and retains the unacknowledged receipt',async t=>{
 let now=1796569199000,expire,cleared=0,aborted=false;
 t.mock.method(Date,'now',()=>now);
 const storage=memory();
 let enterBody;
 const pending=new Promise(resolve=>{enterBody=resolve;});
 const fetch=async(_url,options)=>{
   options.signal.addEventListener('abort',()=>{aborted=true;});
   return {ok:true,json:()=>{enterBody();return new Promise(()=>{});}};
 };
 const service=connectAnonymousStarts(officialWindow(storage,fetch,{
   setTimeout(fn,ms){assert.equal(ms,8000);expire=fn;return 1;},
   clearTimeout(){cleared++;},
 }),'https://example.invalid/fixture','unused');
 await service.flush();service.record(ident(5));
 const wait=service.flush(true);await pending;
 now+=8000;expire();await wait;
 assert.equal(aborted,true);assert.equal(cleared,1);
 const row=JSON.parse(storage.getItem(guestPrefix+ident(5)));
 assert.equal(row.status,'pending');assert.equal(row.fails,1);assert.ok(row.due>now);
});

test('a new guest start in a second tab respects the active transport hold',async t=>{
 let now=Date.parse('2026-12-06T14:59:59Z');t.mock.method(Date,'now',()=>now);
 const initial=now,storage=memory(),calls=[];
 const fetch=async(_url,o)=>{
  const body=JSON.parse(o.body);calls.push(body.p_receipts);
  if(calls.length===1)return {ok:false,status:429,headers:{get:()=> '600'}};
  return {ok:true,json:async()=>({status:'processed',items:Object.fromEntries(body.p_receipts.map(r=>[r.id,'accepted']))})};
 };
 const open=()=>connectAnonymousStarts(officialWindow(storage,fetch),'https://example.invalid/fixture','unused');
 const a=open();await a.flush();a.record(ident(6));await a.flush(true);
 now=initial+1_000;
 const b=open();await b.flush();b.record(ident(7));await b.flush(true);
 now=initial+599_999;
 await open().flush(true);
 assert.deepEqual(calls,[[{id:ident(6),play_day:'2026-12-06'}]]);
 now=initial+600_000;
 await open().flush();
 assert.deepEqual(calls[1],[{id:ident(6),play_day:'2026-12-06'},{id:ident(7),play_day:'2026-12-07'}]);
});

test('an unreadable start date cannot defer all the valid new starts behind it',async()=>{
 const storage=memory(),now=Date.parse('2026-12-06T14:59:59Z'),calls=[];
 const wrong=ident(8),right=ident(9),wrongAt=Number.MAX_SAFE_INTEGER;
 const raw=JSON.stringify({id:wrong,at:wrongAt,due:0,status:'pending',fails:0});
 storage.setItem(guestPrefix+wrong,raw);
 const service=createAnonymousStarts({storage,clock:()=>now,send:async body=>{
   calls.push(body);return {status:'processed',items:{[right]:'accepted'}};
 }});
 assert.equal(service.record(ident(10),wrongAt),false);
 assert.equal(service.record(right),true);
 await service.flush(true);
 assert.deepEqual(calls,[{p_receipts:[{id:right,play_day:'2026-12-06'}]}]);
 assert.equal(storage.getItem(guestPrefix+wrong),raw);
});
test('a silent storage write failure retains the start until its exact record is readable',async()=>{
 const storage=memory(),write=storage.setItem,now=Date.parse('2026-12-06T14:59:59Z');
 let blocked=true,calls=[];
 storage.setItem=(key,value)=>{if(!blocked)write(key,value);};
 const service=createAnonymousStarts({storage,clock:()=>now,send:async body=>{
   calls.push(body);return {status:'processed',items:{[ident(11)]:'accepted'}};
 }});
 assert.equal(service.record(ident(11)),false);
 await service.flush(true);assert.deepEqual(calls,[]);
 blocked=false;await service.flush(true);
 assert.deepEqual(calls,[{p_receipts:[{id:ident(11),play_day:'2026-12-06'}]}]);
});


test('a restored storage writer cannot replace another tab’s later retry deadline',async()=>{
 const storage=memory(),write=storage.setItem,id=ident(12),key=guestPrefix+id;
 const at=Date.parse('2026-12-06T14:59:59Z');let denied=true,now=at+60000;const calls=[];
 storage.setItem=(key,value)=>{if(denied)throw Error('temporary write failure');write(key,value);};
 const service=createAnonymousStarts({storage,clock:()=>now,jitter:()=>0,send:async body=>{
   calls.push(body);return {status:'processed',items:{[id]:'accepted'}};
 }});
 assert.equal(service.record(id,at),false);
 denied=false;
 const durable={id,at,status:'pending',fails:2,due:at+600000};
 storage.setItem(key,JSON.stringify(durable));
 await service.flush(true);
 assert.deepEqual(calls,[]);
 assert.deepEqual(JSON.parse(storage.getItem(key)),durable);
 now=durable.due;await service.flush();
 assert.deepEqual(calls,[{p_receipts:[{id,play_day:'2026-12-06'}]}]);
 assert.equal(JSON.parse(storage.getItem(key)).status,'confirmed');
});

test('a discoverable but temporarily unreadable deadline blocks sends including close-time flush',async()=>{
 const storage=memory(), calls=[], warnings=[];
 const id=ident(63),at=Date.parse('2026-12-06T14:59:59Z'),due=at+60000, deadline=due+600000;
 let now=due+1000, blocked=true;
 const marker=guestPrefix+'transport-retry-not-before',key=guestPrefix+id;
 storage.setItem(marker,JSON.stringify(deadline));storage.setItem(key,JSON.stringify({id,at,due,fails:0,status:'pending'}));
 const read=storage.getItem;
 storage.getItem=k=>{if(k===marker&&blocked)throw Error('temporary marker denial');return read(k);};
 const s=createAnonymousStarts({storage,clock:()=>now,report:x=>warnings.push(x),send:async body=>{
   calls.push(body);return {status:'processed',items:{[id]:'accepted'}};
 }});
 await s.flush(true);assert.deepEqual(calls,[]);
 assert.equal(JSON.parse(read(marker)),deadline);
 assert.ok(warnings.includes('guest_receipt_deadline_unreadable'));
 blocked=false;now=deadline-1;await s.flush(true);assert.deepEqual(calls,[]);
 now=deadline;await s.flush(true);
 assert.deepEqual(calls,[{p_receipts:[{id,play_day:'2026-12-06'}]}]);
});
