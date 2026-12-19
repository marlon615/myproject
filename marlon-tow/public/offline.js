// Works with no signal. Every change a driver makes is saved on the phone first (IndexedDB),
// shown at once, and sent to the server when there is signal. Each change has its own id,
// so if the signal drops halfway the server never does it twice.
import { api } from './common.js';
import { computeBill, vehicleName, jobNo, JOB_TYPES } from './shared/core.js';

const DB_NAME = 'marlon-tow';
const STORES = ['outbox', 'jobs', 'photos', 'kv', 'failed'];
const KEYS = { outbox: 'op_id', jobs: 'id', photos: 'id', kv: 'k', failed: 'op_id' };
export const DB_OPEN_TIMEOUT_MS = 3000;
let dbPromise;

/**
 * Storage on this page only, used when the phone's database cannot be opened (iPhone Safari private mode, a storage
 * bug, or another tab holding an old version open): the app still opens and works; changes stay until the page closes.
 */
function memoryBackend() {
  const maps = Object.fromEntries(STORES.map((s) => [s, new Map()]));
  const copy = (v) => (v === undefined ? v : (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v))));
  return {
    persistent: false,
    get: async (store, key) => copy(maps[store].get(key)),
    all: async (store) => [...maps[store].values()].map(copy),
    put: async (store, value) => { maps[store].set(value[KEYS[store]], value); },
    del: async (store, key) => { maps[store].delete(key); },
    clear: async (store) => { maps[store].clear(); },
  };
}

function idbBackend(idb) {
  const tx = (store, mode, fn) => new Promise((resolve, reject) => {
    const t = idb.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return {
    persistent: true,
    get: (store, key) => tx(store, 'readonly', (s) => req2p(s.get(key))),
    all: (store) => tx(store, 'readonly', (s) => req2p(s.getAll())),
    put: (store, value) => tx(store, 'readwrite', (s) => { s.put(value); }),
    del: (store, key) => tx(store, 'readwrite', (s) => { s.delete(key); }),
    clear: (store) => tx(store, 'readwrite', (s) => { s.clear(); }),
  };
}

/** Opens the phone's database, or falls back to memory if it fails, is blocked, or takes more than 3 seconds. */
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      let done = false;
      const finish = (backend, why) => {
        if (done) return false;
        done = true;
        clearTimeout(timer);
        if (!backend.persistent) console.warn('Marlon Tow: saving on this page only:', why);
        resolve(backend);
        return true;
      };
      const timer = setTimeout(() => finish(memoryBackend(), 'the phone database did not open in time'), DB_OPEN_TIMEOUT_MS);
      let req;
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB) { finish(memoryBackend(), 'no phone database'); return; }
        req = indexedDB.open(DB_NAME, 1);
      } catch (e) { finish(memoryBackend(), e?.message || 'the phone database failed'); return; }
      req.onupgradeneeded = () => {
        const idb = req.result;
        for (const s of STORES) if (!idb.objectStoreNames.contains(s)) idb.createObjectStore(s, { keyPath: KEYS[s] });
      };
      req.onsuccess = () => {
        const idb = req.result;
        // Opened too late: memory is already in use for this page, so let this copy go.
        if (!finish(idbBackend(idb), '')) { try { idb.close(); } catch { /* fine */ } return; }
        idb.onversionchange = () => { try { idb.close(); } catch { /* fine */ } };
      };
      req.onerror = () => finish(memoryBackend(), req.error?.message || 'the phone database failed');
      req.onblocked = () => finish(memoryBackend(), 'the phone database is held open by another tab');
    });
  }
  return dbPromise;
}

/** Whether changes are kept on the phone (false in private mode: kept only while this page is open). */
export async function storageIsPersistent() {
  return (await openDb()).persistent;
}

const via = (fn) => async (...args) => {
  const b = await openDb();
  return fn(b, ...args);
};

export const db = {
  get: via((b, store, key) => b.get(store, key)),
  all: via((b, store) => b.all(store)),
  put: via((b, store, value) => b.put(store, value)),
  del: via((b, store, key) => b.del(store, key)),
  clear: via(async (b) => { for (const s of STORES) await b.clear(s); }),
};

let seq = 0;
const nextSeq = () => Date.now() * 1000 + (seq++ % 1000);

export class Offline {
  constructor() {
    this.ctx = null; // { company, user } from /api/me
    this.listeners = new Set();
    this.flushing = false;
    this.lastError = null;
    this.onAuth = null;
    this.onLocked = null;
    window.addEventListener('online', () => this.flush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.flush(); });
    setInterval(() => { if (navigator.onLine) this.flush(); }, 20000);
  }

  setContext(ctx) { this.ctx = ctx; }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  async emit() {
    const st = await this.status();
    for (const fn of this.listeners) fn(st);
  }

  async status() {
    const [ops, photos, failed] = await Promise.all([db.all('outbox'), db.all('photos'), db.all('failed')]);
    return { pending: ops.length + photos.length, ops: ops.length, photos: photos.length, failed, online: navigator.onLine, flushing: this.flushing, error: this.lastError };
  }

  /** Save a change on the phone and try to send it. */
  async enqueue(kind, data) {
    const op = { op_id: crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : String(nextSeq()) + Math.random().toString(36).slice(2, 10), seq: nextSeq(), kind, data, created_at: Date.now() };
    await db.put('outbox', op);
    this.emit();
    this.flush();
    return op;
  }

  async addPhoto(jobId, blob) {
    const id = (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : String(nextSeq()));
    await db.put('photos', { id, job_id: jobId, blob, type: blob.type || 'image/jpeg', created_at: Date.now() });
    this.emit();
    this.flush();
    return id;
  }

  async localPhotos(jobId) {
    return (await db.all('photos')).filter((p) => p.job_id === jobId);
  }

  /** The job as the phone should show it: the last copy from the server plus any changes not sent yet. */
  async job(id) {
    const server = await db.get('jobs', id);
    const ops = (await db.all('outbox')).filter((o) => (o.data.id === id || o.data.job_id === id)).sort((a, b) => a.seq - b.seq);
    let v = server ? structuredClone(server) : null;
    for (const op of ops) v = this.apply(v, op);
    if (v && ops.length) v.pending = ops.length;
    return v;
  }

  /** Every job saved on the phone, with changes not sent yet. */
  async jobs() {
    const [server, ops] = await Promise.all([db.all('jobs'), db.all('outbox')]);
    const map = new Map(server.map((j) => [j.id, j]));
    for (const op of ops.sort((a, b) => a.seq - b.seq)) {
      const id = op.data.id && op.kind !== 'payment.create' ? op.data.id : op.data.job_id;
      const v = this.apply(map.has(id) ? structuredClone(map.get(id)) : null, op);
      if (v) { v.pending = (v.pending || 0) + 1; map.set(id, v); }
    }
    return [...map.values()].sort((a, b) => b.picked_up_at - a.picked_up_at);
  }

  apply(v, op) {
    const c = this.ctx?.company;
    const d = op.data;
    if (op.kind === 'job.create' || op.kind === 'share.accept') {
      // A job taken from another company starts from the offer's details, as the server makes it.
      const base = op.kind === 'share.accept' ? { ...(d.offer || {}), id: d.job_id, shared_from: d.from_name || null } : d;
      v = {
        ...base, status: 'towing', job_no_text: 'Not sent yet', prices: c?.prices, extras: d.extras || {}, paid_minor: 0, adjust_minor: 0,
        picked_up_at: (op.kind === 'job.create' && d.picked_up_at) || op.created_at, created_at: op.created_at, local: true, pending_payments: [],
      };
    } else if (!v) {
      return null;
    } else if (op.kind === 'job.update') {
      const { id, ...rest } = d;
      Object.assign(v, rest);
    } else if (op.kind === 'job.dropoff') {
      const place = (this.ctx?.places || []).find((p) => p.id === d.place_id);
      v.dropped_at = d.dropped_at || op.created_at;
      v.dropoff_location = d.dropoff_location || (place ? place.name : v.dropoff_location);
      v.place_id = place?.id || null;
      v.held_kind = place?.kind || (d.held_kind === 'pound' ? 'pound' : null);
      v.status = v.held_kind ? 'held' : 'delivered';
      v.storage_from = place?.kind === 'yard' ? v.dropped_at : null;
      if (d.distance_x100 != null) v.distance_x100 = d.distance_x100;
    } else if (op.kind === 'share.offer') {
      v.share = { id: d.share_id, status: 'open', sent_to: (d.to || []).length, declined: 0, created_at: op.created_at, expires_at: op.created_at + 3 * 3600000, taken_by: null };
      v.offer_open = 1;
    } else if (op.kind === 'share.withdraw') {
      if (v.share) v.share = { ...v.share, status: 'withdrawn' };
      v.offer_open = 0;
    } else if (op.kind === 'payment.create') {
      v.paid_minor = (v.paid_minor || 0) + (d.amount_minor || 0);
      v.pending_payments = [...(v.pending_payments || []), { id: d.id, amount_minor: d.amount_minor, method: d.method, paid_at: d.paid_at }];
    }
    if (c) {
      v.bill = computeBill(v, c, Date.now());
      v.vehicle = vehicleName(v);
      v.type_label = JOB_TYPES[v.type];
      if (v.job_no) v.job_no_text = jobNo(v.job_no);
    }
    return v;
  }

  async saveServerJobs(list) {
    for (const j of list) await db.put('jobs', j);
  }

  /**
   * Send everything waiting, oldest first, then the photos. Calling it while a send is running waits
   * for that send and one more round, so a change saved a moment ago is always included.
   */
  flush() {
    if (!navigator.onLine) { this.emit(); return Promise.resolve(); }
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try {
        do { this.again = false; if (!(await this.send())) break; } while (this.again && navigator.onLine);
      } finally { this.running = null; }
    })();
    return this.running;
  }

  /** One round of sending. Returns false when the server or the signal stopped it. */
  async send() {
    this.flushing = true;
    this.emit();
    try {
      for (let round = 0; round < 20; round++) {
        const ops = (await db.all('outbox')).sort((a, b) => a.seq - b.seq).slice(0, 20);
        if (!ops.length) break;
        let res;
        try {
          res = await api('POST', '/api/sync', { ops: ops.map((o) => ({ op_id: o.op_id, kind: o.kind, data: o.data })) }, { timeoutMs: 25000 }); // each change has its own id, so a resend after a timeout is never done twice
        } catch (e) {
          this.lastError = e.status === 0 ? null : e.message;
          if (e.status === 401) this.onAuth?.();
          if (e.status === 402) this.onLocked?.(e.message);
          return false;
        }
        this.lastError = null;
        for (const r of res.results) {
          const op = ops.find((o) => o.op_id === r.op_id);
          if (!op) continue;
          if (r.job) await db.put('jobs', r.share !== undefined ? { ...r.job, share: r.share } : r.job);
          if (r.sharing) await db.put('kv', { k: 'sharing', v: r.sharing });
          if (r.payment) await db.put('kv', { k: 'payment:' + r.payment.id, v: r.payment });
          if (!r.ok) await db.put('failed', { op_id: op.op_id, kind: op.kind, data: op.data, error: r.error, at: Date.now() });
          await db.del('outbox', op.op_id);
        }
      }
      await this.uploadPhotos();
      return true;
    } finally {
      this.flushing = false;
      this.emit();
    }
  }

  async uploadPhotos() {
    const photos = await db.all('photos');
    const waiting = new Set((await db.all('outbox')).filter((o) => o.kind === 'job.create' || o.kind === 'share.accept').map((o) => o.data.id || o.data.job_id));
    for (const p of photos) {
      if (waiting.has(p.job_id)) continue;
      let res;
      try {
        res = await fetch(`/api/jobs/${encodeURIComponent(p.job_id)}/photos/${encodeURIComponent(p.id)}`, { method: 'PUT', headers: { 'content-type': p.type }, body: p.blob, credentials: 'same-origin' });
      } catch { return; }
      if (res.ok) { await db.del('photos', p.id); continue; }
      if (res.status === 401) { this.onAuth?.(); return; }
      if (res.status >= 500 || res.status === 402 || res.status === 404) continue; // try again later
      const data = await res.json().catch(() => ({}));
      await db.put('failed', { op_id: 'photo-' + p.id, kind: 'photo', data: { job_id: p.job_id }, error: data.error || 'Photo could not be saved', at: Date.now() });
      await db.del('photos', p.id);
    }
  }

  /** Forget a deleted job on this phone: its saved copy, changes not sent yet and photos waiting to go. */
  async removeJob(id) {
    for (const o of await db.all('outbox')) if (o.data.id === id || o.data.job_id === id) await db.del('outbox', o.op_id);
    for (const p of await db.all('photos')) if (p.job_id === id) await db.del('photos', p.id);
    await db.del('jobs', id);
    this.emit();
  }

  async dismissFailed(opId) { await db.del('failed', opId); this.emit(); }

  async getKv(k) { return (await db.get('kv', k))?.v; }
  async setKv(k, v) { await db.put('kv', { k, v }); }
}
