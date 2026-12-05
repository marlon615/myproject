/** Sends this phone's changes and brings back the store's: on open, every 15 s, when the signal returns, after each save. */
import { applySync, meta, outbox, waiting } from "./db.js";

let running = null, listener = () => {};
export const onSync = (fn) => { listener = fn; };

export function syncNow() {
  if (running) return running;
  running = (async () => {
    const key = await meta.get("key");
    if (!key || navigator.onLine === false) return { ok: false, offline: true };
    let brought = 0, last = { ok: true };
    for (let round = 0; round < 50; round++) {
      const sent = await outbox();
      let res, data;
      try {
        res = await fetch("/api/sync", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
          body: JSON.stringify({ key, cursor: await meta.get("cursor", 0), products: sent.products.slice(0, 500), moves: sent.moves.slice(0, 500) }) });
        data = await res.json();
      } catch { return { ok: false, offline: true }; }
      if (!res.ok) { last = { ok: false, reason: data.reason, error: data.error }; break; }
      await applySync({ products: sent.products.slice(0, 500), moves: sent.moves.slice(0, 500) }, data);
      brought += data.changes.products.length + data.changes.moves.length;
      await meta.set("cursor", data.cursor);
      await meta.set("lastSync", new Date().toISOString());
      if (data.store?.name) await meta.set("storeName", data.store.name);
      if (!data.more && sent.products.length <= 500 && sent.moves.length <= 500) break;
    }
    if (brought) document.dispatchEvent(new Event("inv:changed"));
    if (last.reason) document.dispatchEvent(new CustomEvent("inv:blocked", { detail: last }));
    return last;
  })().finally(async () => { running = null; listener(await waiting().catch(() => 0)); });
  return running;
}

export function startSync() {
  const kick = () => { if (document.visibilityState !== "hidden") syncNow(); };
  kick();
  setInterval(kick, 15000);
  window.addEventListener("online", kick);
  window.addEventListener("offline", () => waiting().then(listener));
  document.addEventListener("visibilitychange", kick);
  window.__invSync = () => syncNow(); // (used by the tests)
}
