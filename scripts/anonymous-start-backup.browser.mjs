import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
const engine=process.env.BROWSER_ENGINE==='webkit'?webkit:chromium;
const origin='https://chameleonjp-lab.github.io', home=origin+'/tomatooku/';
const a='33333333-3333-4333-8333-333333333333',b='44444444-4444-4444-8444-444444444444';
const startedAt=Date.parse('2026-12-06T14:59:59Z'), due=startedAt+60000;
const browser=await engine.launch(engine===chromium?{args:['--no-sandbox']}:{});
try{
 const c=await browser.newContext({serviceWorkers:'block'});
 const files=Object.fromEntries(await Promise.all(['anonymous-start-batch.js','anonymous-start-backup.js'].map(async path=>
  ['/tomatooku/'+path,await readFile(new URL('../src/'+path,import.meta.url),'utf8')])));
 const unexpected=[];
 await c.routeWebSocket('**/*',s=>{unexpected.push(s.url());void s.close();});
 await c.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin===origin&&u.pathname==='/tomatooku/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>isolated fixture</title>'});
  if(u.origin===origin&&u.pathname==='/favicon.ico')return r.fulfill({status:204});
  if(u.origin===origin&&files[u.pathname])return r.fulfill({contentType:'text/javascript',body:files[u.pathname]});
  unexpected.push(u.href);return r.abort();
 });
 const open=async(now,originalResponse)=>{
  const p=await c.newPage();await p.goto(home);
  await p.evaluate(async({now,originalResponse})=>{
   const {createGuestStartBackup}=await import('./anonymous-start-backup.js');
   const {createAnonymousStarts}=await import('./anonymous-start-batch.js');
   window.requests=[];window.now=now;window.backup=createGuestStartBackup(indexedDB);
   const storage={get length(){throw new DOMException('fixture denies LS','SecurityError');},getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
   window.service=createAnonymousStarts({
    storage,backup,locks:navigator.locks,clock:()=>window.now,jitter:()=>0,
    send:async body=>{
     requests.push(body);
     if(originalResponse)return originalResponse;
     return {status:'processed',items:Object.fromEntries(body.p_receipts.map(x=>[x.id,'accepted']))};
    },
   });
  },{now,originalResponse});
  return p;
 };
 const writer=await open(startedAt);
 await writer.evaluate(()=>service.flush());
 assert.deepEqual(await writer.evaluate(()=>backup.list()),[]);
 await writer.evaluate(async id=>{service.record(id);await service.flush();},a);
 assert.deepEqual(await writer.evaluate(()=>requests),[]);
 assert.ok((await writer.evaluate(()=>backup.list())).some(([,x])=>x.id===a&&x.at===startedAt));
 await writer.close();
 const limited=await open(due,{status:'deferred',transportRetry:true,retry_after_seconds:600});
 await limited.evaluate(()=>service.flush());
 assert.deepEqual(await limited.evaluate(()=>requests),[{p_receipts:[{id:a,play_day:'2026-12-06'}]}]);
 await limited.close();
 const next=await open(due+1000);
 await next.evaluate(async id=>{service.record(id);await service.flush(true);},b);
 await next.evaluate(async t=>{window.now=t;await service.flush(true);},due+599_999);
 assert.deepEqual(await next.evaluate(()=>requests),[]);
 await next.close();
 const recover=await open(due+600_000);
 await recover.evaluate(()=>service.flush());
 assert.deepEqual(await recover.evaluate(()=>requests),[{p_receipts:[{id:a,play_day:'2026-12-06'},{id:b,play_day:'2026-12-07'}]}]);
 await recover.close();
 const verify=await open(due+660_000);
 await verify.evaluate(()=>service.flush(true));
 assert.deepEqual(await verify.evaluate(()=>requests),[]);
 assert.deepEqual(unexpected,[]);
 console.log(engine.name()+': guest starts survive denied LocalStorage, two reopenings, 600s rate limit, original JST dates, and exact acknowledgements.');
}finally{await browser.close();}
