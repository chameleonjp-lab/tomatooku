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

export function createAnonymousStarts({ storage, send, clock = Date.now, locks, jitter = Math.random, report = () => {} }) {
  const unsaved = new Map();
  let inFlight, lastAcceptedAt, transportHoldUntil;
  function write(record) {
    try {
      if (!storage) throw Error('storage unavailable');
      const key = guestPrefix + record.id, raw = JSON.stringify(record);
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) throw Error('receipt write did not persist');
      unsaved.delete(record.id);
      return true;
    } catch {
      unsaved.set(record.id, record);
      report('guest_receipt_not_durable');
      return false;
    }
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
    // A failed durable write stays in memory and is not transmitted. Retry the
    // write before any network operation; never switch to the legacy endpoint.
    for (const entry of [...unsaved.values()]) {
      const persisted = load(guestPrefix + entry.id);
      if (valid(persisted) && persisted.status !== 'pending') unsaved.delete(entry.id);
      else write(entry);
    }
    let keys;
    try { keys = Array.from({ length: storage?.length ?? 0 }, (_, i) => storage.key(i)); }
    catch { report('guest_receipt_unreadable'); return; }
    // Do not let another tab's close skip the interval after a successful batch.
    const storedAccepted = load(acceptedKey);
    const latestAccepted = Math.max(lastAcceptedAt ?? -1, Number.isSafeInteger(storedAccepted) && storedAccepted >= 0 ? storedAccepted : -1);
    if (latestAccepted >= 0 && clock() < latestAccepted + minute) return;
    const heldUntil = load(retryHoldKey);
    if (clock() < Math.max(transportHoldUntil ?? 0, Number.isSafeInteger(heldUntil) ? heldUntil : 0)) return;
    const candidates = keys.filter(k => k?.startsWith(guestPrefix)).map(load).filter(valid)
      .filter(x => x.status === 'pending' && (x.due <= clock() || (urgent && !x.fails)))
      .sort((a, b) => a.at - b.at).slice(0, 24);
    if (!candidates.length) return;
    let reply;
    try {
      reply = await send({ p_receipts: candidates.map(x => ({ id:x.id, play_day:tokyoDay(x.at) })) }, urgent);
    } catch { /* unknown outcome: same receipts stay queued */ }
    const retryWait = Number.isSafeInteger(reply?.retry_after_seconds) && reply.retry_after_seconds > 0
      ? 1000 * Math.min(3600, reply.retry_after_seconds) : 0;
    if (reply?.transportRetry === true && retryWait > 0) {
      transportHoldUntil = Math.max(transportHoldUntil ?? 0, clock() + retryWait);
      try { storage.setItem(retryHoldKey, JSON.stringify(transportHoldUntil)); }
      catch { report('guest_receipt_transport_hold_not_durable'); }
    }
    if (reply?.status === 'processed' && candidates.some(entry => reply.items?.[entry.id] === 'accepted')) {
      lastAcceptedAt = clock();
      try { storage.setItem(acceptedKey, JSON.stringify(lastAcceptedAt)); }
      catch { report('guest_receipt_interval_not_durable'); }
    }
    for (const entry of candidates) {
      const latest = load(guestPrefix + entry.id);
      if (!valid(latest) || latest.status !== 'pending' || latest.at !== entry.at) continue;
      const outcome = reply?.items?.[entry.id];
      if (reply?.status === 'processed' && outcome === 'accepted') write({ ...latest, status:'confirmed' });
      else if (reply?.status === 'processed' && outcome === 'invalid') write({ ...latest, status:'held' });
      else {
        const fails = Math.min(8, latest.fails + 1);
        const backoff = Math.min(900000, minute * 2 ** (fails - 1)) * (1 + 0.25 * jitter());
        write({ ...latest, fails, due: Math.ceil(clock() + Math.max(retryWait, backoff)) });
      }
    }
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
  return location?.origin === 'https://chameleonjp-lab.github.io' && location.pathname.startsWith('/tomatooku/');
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
  const service = createAnonymousStarts({ storage, locks: window.navigator.locks,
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
