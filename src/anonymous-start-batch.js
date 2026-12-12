import { createGuestStartBackup } from './anonymous-start-backup.js';
export const competitionSlug = 'tomatoku_competition_v1';
export const guestPrefix = 'tomatooku:anonymous-start-batch:v1:';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const minute = 60000;
const acceptedKey = guestPrefix + 'last-accepted-at';
const retryHoldKey = guestPrefix + 'transport-retry-not-before';
const maxStartTime = Date.UTC(10000, 0, 1) - 9 * 3600000 - 1;
const validStartTime = time => Number.isSafeInteger(time) && time >= 0 && time <= maxStartTime;
const tokyoDay = time => new Date(time + 9 * 3600000).toISOString().slice(0, 10);
const valid = record => record && uuid.test(record.id) && validStartTime(record.at) &&
  Number.isFinite(record.due) && record.due >= 0 && Number.isSafeInteger(Math.ceil(record.due)) &&
  Number.isSafeInteger(record.fails) && record.fails >= 0 && record.fails <= 8 && ['pending','confirmed','held'].includes(record.status);

export function startOwner({ enabled = false, official, stage, runToken, name }) {
  if (!official || stage !== 1) return 'none';
  if (!enabled) return 'legacy';
  if (runToken) return 'verified';
  return name ? 'none' : 'guest';
}

export function createAnonymousStarts({ storage, backup, send, clock = Date.now, locks, jitter = Math.random, report = () => {} }) {
  const unsaved = new Map(), pendingWrites = new Map(), backed = new Set();
  let inFlight, lastAcceptedAt, transportHoldUntil;
  function mergeReceipt(current,incoming){
    if(!valid(current)||current.id!==incoming.id||current.at!==incoming.at)return null;
    if(current.status!=='pending')return current;
    if(incoming.status!=='pending')return incoming;
    return {...current,due:Math.max(current.due,incoming.due),fails:Math.max(current.fails,incoming.fails)};
  }
  function write(record) {
    let durable=false;
    const key=guestPrefix+record.id;
    try {
      if(!storage)throw Error('storage unavailable');
      const raw=JSON.stringify(record);
      storage.setItem(key,raw);
      if(storage.getItem(key)!==raw)throw Error('receipt write did not persist');
      durable=true;
    }catch{report('guest_receipt_not_durable');}
    if(backup&&(!durable||backed.has(key))){
      unsaved.set(record.id,record);
      const preceding=pendingWrites.get(key);
      const writing=Promise.resolve(preceding).then(()=>backup.update(key,record,mergeReceipt)).then(saved=>{
        if(saved){
          backed.add(key);
          if(unsaved.get(record.id)===record)unsaved.delete(record.id);
        }else report('guest_receipt_identity_conflict');
      }).catch(()=>report('guest_receipt_backup_failed')).finally(()=>{
        if(pendingWrites.get(key)===writing)pendingWrites.delete(key);
      });
      pendingWrites.set(key,writing);
    } else if(durable)unsaved.delete(record.id);
    else unsaved.set(record.id,record);
    return durable;
  }
  async function writeMeta(key,value){
    let durable=false;
    try{
      const raw=JSON.stringify(value);
      storage.setItem(key,raw);durable=storage.getItem(key)===raw;
    }catch{}
    if(backup)try{await backup.update(key,value,(old,next)=>Number.isSafeInteger(old)?Math.max(old,next):next);durable=true;}catch{}
    if(!durable)report('guest_receipt_interval_not_durable');
  }
  const load = key => {
    try { return JSON.parse(storage?.getItem(key) ?? 'null'); }
    catch { report('guest_receipt_unreadable'); return null; }
  };
  function record(id, at = clock()) {
    if (!uuid.test(id) || !validStartTime(at)) { report('guest_receipt_identity_invalid'); return false; }
    id = id.toLowerCase();
    const previous = load(guestPrefix + id) ?? unsaved.get(id);
    if (valid(previous)) return true;
    return write({ id, at, due: at + minute, fails: 0, status:'pending' });
  }
  async function oneBatch(urgent) {
    // Save volatile attempts before forming any packet; only durable rows
    // may reach the receiver. Cross-route disagreement is kept for review.
    for(const entry of [...unsaved.values()]){
      const persisted=load(guestPrefix+entry.id);
      if(valid(persisted)&&(persisted.status!=='pending'||persisted.at!==entry.at)){
        if(persisted.at===entry.at)unsaved.delete(entry.id);
        else report('guest_receipt_identity_conflict');
      }else if(!pendingWrites.has(guestPrefix+entry.id)) {
        // A recovered writer may still hold a pre-backoff copy in memory.
        // Never move a durable same-ID receipt's retry deadline backwards.
        write(valid(persisted)?mergeReceipt(persisted,entry):entry);
      }
    }
    await Promise.all([...pendingWrites.values()]);
    let keys=[];
    try{keys=Array.from({length:storage?.length??0},(_,i)=>storage.key(i));}
    catch{report('guest_receipt_unreadable');}
    const records=new Map(), conflicts=new Set(), markers=new Map();
    const put=(key,value)=>{
      if(key===acceptedKey||key===retryHoldKey){
        if(Number.isSafeInteger(value)&&value>=0)markers.set(key,Math.max(markers.get(key)??0,value));
      }else if(valid(value)&&key===guestPrefix+value.id&&!conflicts.has(key)){
        const prior=records.get(key);
        const row=prior?mergeReceipt(prior,value):value;
        if(row)records.set(key,row);
        else{conflicts.add(key);records.delete(key);report('guest_receipt_identity_conflict');}
      }
    };
    for (const key of keys) {
      if (!key?.startsWith(guestPrefix)) continue;
      let raw;
      try { raw=storage.getItem(key); }
      catch {
        if (key===acceptedKey || key===retryHoldKey) {
          report('guest_receipt_deadline_unreadable');
          return;
        }
        // A known but unreadable local key may disagree with its backup twin.
        conflicts.add(key);
        report('guest_receipt_unreadable');
        continue;
      }
      try { put(key,JSON.parse(raw??'null')); }
      catch { report('guest_receipt_unreadable'); }
    }
    if(backup){
      try{
        for(const [key,value] of await backup.list()){
          backed.add(key);put(key,value);
        }
      }catch{report('guest_receipt_backup_unreadable');return;}
    }
    // A different tab cannot bypass an accepted batch or an explicit HTTP hold.
    const latestAccepted=Math.max(lastAcceptedAt??-1,markers.get(acceptedKey)??-1);
    if(latestAccepted>=0&&clock()<latestAccepted+minute)return;
    if(clock()<Math.max(transportHoldUntil??0,markers.get(retryHoldKey)??0))return;
    const candidates=[...records.values()]
      .filter(x=>x.status==='pending'&&(x.due<=clock()||(urgent&&!x.fails)))
      .sort((a,b)=>a.at-b.at).slice(0,24);
    if (!candidates.length) return;
    let reply;
    try {
      reply = await send({ p_receipts: candidates.map(x => ({ id:x.id, play_day:tokyoDay(x.at) })) }, urgent);
    } catch { /* unknown outcome: same receipts stay queued */ }
    const retryWait = Number.isSafeInteger(reply?.retry_after_seconds) && reply.retry_after_seconds > 0
      ? 1000 * Math.min(3600, reply.retry_after_seconds) : 0;
    if (reply?.transportRetry === true && retryWait > 0) {
      transportHoldUntil = Math.max(transportHoldUntil ?? 0, clock() + retryWait);
      await writeMeta(retryHoldKey,transportHoldUntil);
    }
    if (reply?.status === 'processed' && candidates.some(entry => reply.items?.[entry.id] === 'accepted')) {
      lastAcceptedAt = clock();
      await writeMeta(acceptedKey,lastAcceptedAt);
    }
    for (const entry of candidates) {
      const local = load(guestPrefix + entry.id);
      // Don't change a newer terminal receipt or another recovered identity.
      if (valid(local) && (local.status !== 'pending' || local.at !== entry.at)) continue;
      const latest = valid(local) ? mergeReceipt(entry,local) : entry;
      const outcome = reply?.items?.[entry.id];
      if (reply?.status === 'processed' && outcome === 'accepted') write({ ...latest, status:'confirmed' });
      else if (reply?.status === 'processed' && outcome === 'invalid') write({ ...latest, status:'held' });
      else {
        const fails = Math.min(8, latest.fails + 1);
        const backoff = Math.min(900000, minute * 2 ** (fails - 1)) * (1 + 0.25 * jitter());
        write({ ...latest, fails, due: Math.ceil(clock() + Math.max(retryWait, backoff)) });
      }
    }
    await Promise.all([...pendingWrites.values()]);
  }
  function flush(urgent = false) {
    if (inFlight) return inFlight;
    inFlight = Promise.resolve().then(() => locks
      ? locks.request(guestPrefix, {ifAvailable:true}, lock => lock ? oneBatch(urgent) : undefined)
      : oneBatch(urgent)).catch(() => report('guest_receipt_deferred')).finally(() => { inFlight = undefined; });
    return inFlight;
  }
  return { record, flush };
}

export function inOfficialGame(location) {
  return (location?.origin === "https://chameleonjp-lab.github.io" || location?.origin === "https://chameleonjp.com") && location.pathname.startsWith('/tomatooku/');
}

function retryAfterSeconds(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const text = value.trim();
  const seconds = /^\d+$/.test(text) ? Number(text) : Math.ceil((Date.parse(text) - now) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(3600, seconds) : 0;
}

async function sendAnonymousStartBatch(window, endpoint, publishableKey, body, urgent) {
  if (!endpoint) throw Error('Guest receipt endpoint unavailable');
  const controller = typeof window.AbortController === 'function' ? new window.AbortController() : null;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = window.setTimeout(() => {
      reject(Error('Guest receipt deadline'));
      controller?.abort();
    }, 8000);
  });
  try {
    return await Promise.race([deadline, (async () => {
      const response = await window.fetch(endpoint, {
        method:'POST', keepalive:urgent, redirect:'error', credentials:'omit',
        headers:{ apikey:publishableKey, 'content-type':'application/json', accept:'application/json' },
        signal:controller?.signal, body:JSON.stringify(body),
      });
      if (!response.ok) {
        const wait = [429, 503].includes(response.status) ? retryAfterSeconds(response.headers?.get('Retry-After')) : 0;
        if (wait) return {status:'deferred',retry_after_seconds:wait,transportRetry:true};
        throw Error('Guest receipt request failed');
      }
      return response.json();
    })()]);
  } finally {
    window.clearTimeout(timer);
  }
}

export function connectAnonymousStarts(window, endpoint, publishableKey) {
  if (!inOfficialGame(window?.location)) return;
  let storage; try { storage = window.localStorage; } catch { /* report deferred storage */ }
  // A temporary getter denial is not proof that no durable cooldown exists.
  const backup='indexedDB' in window?createGuestStartBackup(()=>window.indexedDB):undefined;
  const service = createAnonymousStarts({ storage, backup, locks: window.navigator.locks,
    report: code => window.dispatchEvent(new CustomEvent('tomatoku-start-count-warning',{detail:{code}})),
    send: (body, urgent) => sendAnonymousStartBatch(window, endpoint, publishableKey, body, urgent),
  });
  const visible = () => { if (!window.document.hidden) void service.flush(); };
  window.addEventListener('online',visible);
  window.addEventListener('pageshow',visible);
  window.addEventListener('pagehide',() => void service.flush(true));
  window.document.addEventListener('visibilitychange',() => window.document.hidden ? void service.flush(true) : visible());
  window.setInterval(visible,10000);
  visible();
  return service;
}
