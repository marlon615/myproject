/** Sends this phone's changes and brings back the store's: on open, every 10 s, when the signal returns, after each change. */
import { applySync, meta, pendingOps } from "./db.js";

let running = null, listener = () => {};
export const onSync = (fn) => { listener = fn; };
let extra = {}; // the boss opening a store from the Power Dashboard: { store, dev } go with every call
export const setAuthExtra = (x) => { extra = x || {}; };
export async function api(path, body = {}) {
  const key = await meta.get("key");
  const r = await fetch(path, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, ...extra, ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || "That didn't work. Check the internet and try again."), { reason: d.reason });
  return d;
}
export function syncNow() {
  if (running) return running;
  running = (async () => {
    if (navigator.onLine === false) return { offline: true };
    let brought = 0, failed = [];
    for (let round = 0; round < 200; round++) {
      const ops = (await pendingOps()).slice(0, 300);
      let res;
      try { res = await api("/api/sync", { cursor: await meta.get("cursor", 0), ops: ops.map(({ fx, ...o }) => o) }); }
      catch (e) { if (e.reason) document.dispatchEvent(new CustomEvent("inv:blocked", { detail: e })); return { error: e.message }; }
      await applySync(res);
      failed = failed.concat(res.failed);
      brought += Object.values(res.changes).reduce((t, a) => t + a.length, 0) + (res.settings ? 1 : 0);
      if (res.store?.name) await meta.set("storeName", res.store.name);
      if (!res.more && ops.length < 300) break;
    }
    await meta.set("lastSync", new Date().toISOString());
    if (failed.length) document.dispatchEvent(new CustomEvent("inv:failed", { detail: failed }));
    if (brought || failed.length) document.dispatchEvent(new Event("inv:changed"));
    return { ok: true };
  })().finally(async () => { running = null; listener((await pendingOps().catch(() => [])).length); });
  return running;
}
export function startSync() {
  const kick = () => { if (document.visibilityState !== "hidden") syncNow(); };
  kick();
  setInterval(kick, 10000); // (a change made on the Power Dashboard or another phone shows within about 10 seconds)
  window.addEventListener("online", kick);
  window.addEventListener("offline", () => listener(-1));
  document.addEventListener("visibilitychange", kick);
  window.__invSync = () => syncNow(); // (used by the tests)
}
