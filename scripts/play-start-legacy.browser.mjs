import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const {chromium,webkit}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE||"playwright");
const engine=process.env.PW_BROWSER==="webkit"?webkit:chromium;
const origin="https://chameleonjp-lab.github.io", same=origin+"/tomatooku/";
const keyPrefix="chameleonjp-lab:pre-client-start:v1:tomatoku_competition_v1:";
const expected=1796914799000;
const mime={js:"text/javascript",html:"text/html",json:"application/json",css:"text/css",svg:"image/svg+xml",png:"image/png"};
const browser=await engine.launch(engine===chromium&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]}:{});
try {
 const context=await browser.newContext({serviceWorkers:"block"});
 const seen=[];
 let receiver="offline", blockedImports=0, oldImports=0, oldCalls=0;
 await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==="/chameleonjp_lab/play-start.js"){
    if(receiver==="offline"){blockedImports++;return route.abort();}
    if(receiver==="old"){
      oldImports++;
      return route.fulfill({contentType:"text/javascript",body:"export const recordPlayStart=(...args)=>globalThis.oldReceive(args);"});
    }
    return route.fulfill({contentType:"text/javascript",body:`
      export const recordPlayStart=Object.assign(()=>{throw Error("Expected async ownership");},{
        batchOnlyProtocol:1,durable:(slug,o)=>globalThis.receive({slug,...o})
      });`});
   }
   if(url.pathname==="/not-tomatooku/")return route.fulfill({
     contentType:"text/html",body:`<script type="module">import {createTomatoLegacyStartCapture} from "/tomatooku/src/start-capture.js";window.capture=createTomatoLegacyStartCapture();</script>`
   });
   if(url.pathname.startsWith("/tomatooku/")){
    const file=url.pathname.slice("/tomatooku/".length)||"index.html";
    if(!/^[a-zA-Z0-9_./-]+$/.test(file)||file.split("/").includes(".."))return route.abort();
    try {return route.fulfill({contentType:mime[file.split(".").at(-1)]||"application/octet-stream",body:await readFile(new URL("../"+file,import.meta.url))});}
    catch {return route.abort();}
   }
   return route.abort();
 });
 await context.exposeFunction("receive",x=>{seen.push(x);return true;});
 await context.exposeFunction("oldReceive",()=>{oldCalls++;});
 await context.addInitScript(now=>{
   Date.now=()=>now;
   if(new URLSearchParams(location.search).has("offlineStores")){
     Object.defineProperty(navigator,"onLine",{configurable:true,value:false});
     const native=window.indexedDB;
     Object.defineProperty(window,"indexedDB",{configurable:true,get(){
       if(!window.allowStartBackup)throw new DOMException("fixture denies backup","SecurityError");
       return native;
     }});
     Object.defineProperty(crypto,"randomUUID",{configurable:true,value:()=>"67d781cb-7568-45de-ac48-1353b9c17621"});
   }
   const set=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){
    if(!window.allowStartStorage&&k.startsWith("chameleonjp-lab:pre-client-start:"))throw new DOMException("Test quota","QuotaExceededError");
    return set.call(this,k,v);
   };
 },expected);
 const foreign=await context.newPage();
 await foreign.goto(origin+"/not-tomatooku/");await foreign.waitForFunction(()=>window.capture);
 assert.equal(await foreign.evaluate(()=>window.capture.enabled),false);
 await foreign.close();
 const first=await context.newPage();await first.goto(same);
 const playing=()=>first.waitForFunction(()=>{
   const cell=document.querySelector("#screen-game.active #board .cell");
   return cell&&!cell.disabled;
 });
 await first.locator("#start-practice-btn").click();
 await playing();
 assert.equal(blockedImports,0,"practice must not attempt to report a start");
 await first.reload();
 await first.locator("#start-official-btn").click();
 await first.locator("#screen-countdown.active").waitFor();
 assert.equal(blockedImports,0,"countdown must not attempt to report a start");
 await playing();
 await first.waitForFunction(async prefix=>{
   const result=await new Promise((resolve,reject)=>{
    const open=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:tomatoku_competition_v1");
    open.onupgradeneeded=()=>open.transaction.abort();
    open.onerror=()=>resolve(false);
    open.onsuccess=()=>{
     const r=open.result.transaction("receipts").objectStore("receipts").getAllKeys();
     r.onerror=()=>{open.result.close();reject(r.error)};
     r.onsuccess=()=>{open.result.close();resolve(r.result.length===1&&r.result[0].startsWith(prefix));};
    };
   });
   return result;
 },keyPrefix);
 const saved=await first.evaluate(async ()=>{
   const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:tomatoku_competition_v1");
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
   });
   try {
    return await new Promise((resolve,reject)=>{
     const read=db.transaction("receipts").objectStore("receipts").getAll();
     read.onsuccess=()=>resolve(read.result.map(raw=>JSON.parse(raw)));read.onerror=()=>reject(read.error);
    });
   } finally {db.close();}
 });
 assert.equal(saved.length,1);
 assert.deepEqual(saved[0],{slug:"tomatoku_competition_v1",id:saved[0].id,startedAt:expected});
 for(let i=0;i<100&&!blockedImports;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,1,"shared module must actually fail before the tab is closed");
 await first.close();
 receiver="old";
 const oldTab=await context.newPage();await oldTab.goto(same);await oldTab.locator("#start-official-btn").waitFor();
 for(let i=0;i<100&&!oldImports;i++)await new Promise(r=>setTimeout(r,20));
 assert.ok(oldImports>0,"the old shared reader must actually be loaded");
 await oldTab.close();
 assert.equal(oldCalls,0,"the old reader cannot take ownership of the queued record");
 receiver="current";
 const second=await context.newPage();await second.goto(same);await second.locator("#start-official-btn").waitFor();
 for(let i=0;i<100&&seen.length===0;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,1);
 assert.deepEqual(seen[0],{slug:"tomatoku_competition_v1",id:saved[0].id,startedAt:expected,legacyOwned:true});
 assert.match(seen[0].id,/^[0-9a-f-]{36}$/);
 // A receiver acknowledgement is not proof that the local removal
 // transaction committed. Require the exact row to be gone before reloading.
 await second.waitForFunction(prefix=>new Promise((resolve,reject)=>{
   const open=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:tomatoku_competition_v1");
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
     const db=open.result, req=db.transaction("receipts").objectStore("receipts").get(prefix);
     req.onsuccess=()=>{db.close();resolve(req.result===undefined);};
     req.onerror=()=>{db.close();reject(req.error);};
   };
 }),keyPrefix+saved[0].id,{timeout:5000});
 await second.reload();await second.locator("#start-official-btn").waitFor();
 await second.evaluate(()=>window.dispatchEvent(new Event("online")));
 await second.waitForTimeout(150);
 assert.equal(seen.length,1,"the acknowledged start must not be handed off again after reload");
 console.log(engine.name()+": failed import + blocked local journal + close/reopen, original one legacy start recovered");

 await second.close();
 const stale=await context.newPage();
 await stale.goto(same+"?offlineStores");
 const trafficBefore=[seen.length,blockedImports,oldImports];
 await stale.locator("#start-official-btn").click();
 await stale.locator("#screen-countdown.active").waitFor();
 const key=keyPrefix+"67d781cb-7568-45de-ac48-1353b9c17621";
 assert.equal(await stale.evaluate(key=>localStorage.getItem(key),key),null);
 await stale.waitForFunction(()=>{
   const cell=document.querySelector("#screen-game.active #board .cell");
   return cell&&!cell.disabled;
 });
 await stale.evaluate(now=>{window.allowStartStorage=true;Date.now=()=>now+30000;},expected);
 await stale.waitForFunction(key=>!!localStorage.getItem(key),key,{timeout:5000});
 const savedAfter=await stale.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 assert.deepEqual(savedAfter,{id:key.split(":").at(-1),slug:"tomatoku_competition_v1",startedAt:expected});
 await stale.close();
 const localRead=await context.newPage();
 await localRead.goto(same+"?offlineStores");
 await localRead.locator("#start-official-btn").waitFor();
 assert.deepEqual(await localRead.evaluate(key=>JSON.parse(localStorage.getItem(key)),key),savedAfter);
 assert.deepEqual([seen.length,blockedImports,oldImports],trafficBefore);
 await localRead.close();
} finally {await browser.close();}
