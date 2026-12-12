import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeStartHandoff} from '../src/start-handoff.js';

test('an offline official start retries local durability without contacting the collector',async()=>{
 const slug='tomatoku_competition_v1', id='67d781cb-7568-45de-ac48-1353b9c17621';
 const key='chameleonjp-lab:pre-client-start:v1:'+slug+':'+id;
 const at=1796914799000, original=JSON.stringify({id,slug,startedAt:at});
 for(const scenario of ['local','idb','conflict','dispose','continuous-denial']){
  let localReady=false, idbReady=false, stamp=at, loads=0;
  const local=new Map(), idb=new Map(), timers=new Map();
  const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:false},
   setTimeout(fn,ms){const key=Symbol();timers.set(key,{fn,ms});return key;},clearTimeout(key){timers.delete(key);}};
  const storage={
   getItem(k){if(!localReady)throw Error('local temporarily denied');return local.get(k)??null;},
   setItem(k,v){if(!localReady)throw Error('local temporarily denied');local.set(k,v);},
  };
  const backup={async put(k,v){if(!idbReady)throw Error('IDB temporarily denied');idb.set(k,v);}};
  const ctl=makeStartHandoff({slug,host,storage,backup,enabled:true,now:()=>stamp,newId:()=>id,
    load:async()=>{loads++;throw Error('collector must not start from a durability retry');}});
  assert.equal(ctl.recordStart(),null);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  if(scenario==='dispose')ctl.dispose();
  if(scenario==='local'||scenario==='conflict')localReady=true;
  if(scenario==='idb')idbReady=true;
  if(scenario==='conflict')local.set(key,'older exact row');
  stamp+=30000;
  for(const [key,r] of [...timers]){
   assert.equal(r.ms,1000);timers.delete(key);r.fn();
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(local.get(key),scenario==='local'?original:scenario==='conflict'?'older exact row':undefined);
  assert.equal(idb.get(key),scenario==='idb'?original:undefined);
  assert.equal(loads,0);
  assert.equal(timers.size,scenario==='continuous-denial'?1:0);
  if(scenario==='continuous-denial')assert.equal([...timers.values()][0].ms,2000);
  ctl.dispose();
 }
});
