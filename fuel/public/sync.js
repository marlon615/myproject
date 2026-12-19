// The station's own copy of everything, kept on the phone so the app works with no signal.
// New readings, orders and deliveries go into an outbox and send themselves; photos wait in IndexedDB.
import { api, store, photoStore, randomId } from './common.js';
import { settingsWith } from './shared/core.js';

export class StationData {
  constructor(key) {
    this.key = key;
    this.ck = 'fuel:st:' + String(key).slice(0, 12);
    const saved = store.get(this.ck, null);
    this.s = saved || { station: null, account: null, docs: {}, trips: [], last: 0, outbox: [], photos: [] };
    this.listeners = new Set();
    this.syncing = null;
    this.lastError = null;
  }
  save() { store.set(this.ck, this.s); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) try { fn(); } catch (e) { console.error(e); } }

  get station() { return this.s.station; }
  get settings() { return settingsWith(this.s.account?.settings); }
  get pending() { return this.s.outbox.length + this.s.photos.length; }

  list(kind) { return Object.values(this.s.docs).filter((d) => d.kind === kind && !d.deleted); }
  tanks() { return this.list('tank').map((d) => ({ id: d.id, ...d.data })).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(b.name)); }
  readings() { return this.list('reading').map((d) => ({ id: d.id, ...d.data, at: d.at })); }
  deliveries() { return this.list('delivery').map((d) => ({ id: d.id, ...d.data, at: d.at })).sort((a, b) => (b.finished_at || b.started_at) - (a.finished_at || a.started_at)); }
  orders() { return this.list('order').map((d) => ({ id: d.id, ...d.data, at: d.at })).sort((a, b) => b.at - a.at); }
  doc(id) { const d = this.s.docs[id]; return d && !d.deleted ? { id: d.id, ...d.data, at: d.at } : null; }

  /** Save a record on the phone now and queue it for the server. */
  put(kind, data, { id, at } = {}) {
    id = id || randomId(kind.slice(0, 1) + '_');
    const old = this.s.docs[id];
    const doc = { id, kind, data: JSON.parse(JSON.stringify(data)), at: at ?? old?.at ?? Date.now(), updated_at: Math.max(Date.now(), (old?.updated_at || 0) + 1), deleted: false };
    this.s.docs[id] = doc;
    if (!this.s.outbox.includes(id)) this.s.outbox.push(id);
    this.save(); this.emit(); this.soon();
    return id;
  }
  remove(id) {
    const d = this.s.docs[id];
    if (!d) return;
    d.deleted = true; d.updated_at = Date.now();
    if (!this.s.outbox.includes(id)) this.s.outbox.push(id);
    this.save(); this.emit(); this.soon();
  }
  async addPhoto(dataUrl) {
    const id = randomId('p_');
    await photoStore.put(id, dataUrl);
    this.s.photos.push(id); this.save(); this.soon();
    return id;
  }

  soon() { clearTimeout(this.t); this.t = setTimeout(() => this.sync().catch(() => {}), 400); }

  async sync() {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      try {
        // 1. Records waiting in the outbox.
        if (this.s.outbox.length) {
          const ids = this.s.outbox.slice(0, 200);
          const docs = ids.map((id) => this.s.docs[id]).filter(Boolean);
          const r = await api('POST', '/api/station/sync', { docs }, this.key);
          const done = new Set([...r.saved, ...r.skipped]);
          this.s.outbox = this.s.outbox.filter((id) => !done.has(id) || this.s.docs[id]?.updated_at > (docs.find((d) => d.id === id)?.updated_at || 0));
          for (const [id, res] of Object.entries(r.results || {})) {
            const d = this.s.docs[id];
            if (d) { d.data.result = res.result; if (res.report_token) d.data.report_token = res.report_token; }
          }
          this.save();
        }
        // 2. Photos.
        for (const id of this.s.photos.slice(0, 20)) {
          const data = await photoStore.get(id);
          if (data) await api('POST', '/api/station/photos', { id, data }, this.key);
          this.s.photos = this.s.photos.filter((x) => x !== id);
          this.save();
        }
        // 3. Anything new from the server (another phone, the owner, the tank gauge).
        const st = await api('GET', `/api/station/state?since=${this.s.last || 0}`, undefined, this.key);
        this.s.station = st.station; this.s.account = st.account; this.s.trips = st.trips || []; this.s.supplier_on_app = !!st.supplier_on_app;
        for (const d of st.docs) {
          const mine = this.s.docs[d.id];
          if (this.s.outbox.includes(d.id) && mine && mine.updated_at > d.updated_at) continue;
          this.s.docs[d.id] = d;
        }
        this.s.last = Math.max(this.s.last || 0, ...st.docs.map((d) => d.updated_at), 0);
        this.lastError = null;
        this.s.synced_at = Date.now();
        this.save(); this.emit();
      } catch (e) {
        this.lastError = e;
        if (e.status === 401 || e.status === 403) throw e;
      } finally { this.syncing = null; }
    })();
    return this.syncing;
  }

  start() {
    this.sync().catch(() => {});
    this.timer = setInterval(() => { if (navigator.onLine !== false) this.sync().catch(() => {}); }, 30000);
    addEventListener('online', () => this.sync().catch(() => {}));
  }
}
