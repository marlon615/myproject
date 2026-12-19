// Puts the sample owner, stations, fuel company and driver into the store, once. Turn off with DEMO=off.
import { sha256, nowMs } from './util.js';
import { buildSample, DEMO_KEYS } from '../../public/shared/sample.js';

const seeding = new WeakMap(); // one seeding at a time per store
export function seedDemo(env) {
  if (!seeding.has(env.STORE)) seeding.set(env.STORE, (async () => {
    if (await env.STORE.account('acc_demo')) return;
    const s = buildSample(nowMs(env));
    const [acc, fleet] = s.accounts;
    await env.STORE.addAccount({ ...fleet, key_hash: await sha256(DEMO_KEYS.fleet) });
    await env.STORE.addAccount({ ...acc, key_hash: await sha256(DEMO_KEYS.owner) });
    for (const [i, st] of s.stations.entries()) await env.STORE.addStation({ ...st, key_hash: await sha256(DEMO_KEYS.stations[i]) });
    for (const d of s.docs) await env.STORE.putDoc(d);
    for (const d of s.drivers) await env.STORE.addDriver({ ...d, key_hash: await sha256(DEMO_KEYS.driver) });
    for (const t of s.trips) { await env.STORE.addTrip(t); await env.STORE.updateTrip(t.id, { lat: t.lat, lng: t.lng, loc_at: t.loc_at }); }
  })().finally(() => { seeding.delete(env.STORE); }));
  return seeding.get(env.STORE);
}
