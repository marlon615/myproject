// The shareable proof page for a delivery: anyone with the link (the fuel company, an accountant) can see the
// readings, the ticket, the photos and the signatures. Nothing else of the station's is shown.
import { HttpError, json } from '../lib/util.js';
import { settingsWith } from '../../public/shared/core.js';

async function load(env, token) {
  const rep = await env.STORE.report(String(token || ''));
  if (!rep) throw new HttpError(404, 'This report link is not right, or the report was removed.');
  const d = await env.STORE.doc(rep.delivery_id);
  const st = await env.STORE.station(rep.station_id);
  const acc = await env.STORE.account(rep.account_id);
  if (!d || !st || !acc) throw new HttpError(404, 'This report is no longer available.');
  return { rep, d, st, acc };
}

const photoIds = (data) => {
  const ids = new Set([...(data.photos || []), data.ticket?.photo_id, data.signatures?.driver?.photo_id, data.signatures?.manager?.photo_id].filter(Boolean));
  for (const v of Object.values(data.dips || {})) for (const k of ['before', 'after']) if (v?.[k]?.photo_id) ids.add(v[k].photo_id);
  return ids;
};

export async function get(req, env, { token }) {
  const { d, st, acc } = await load(env, token);
  const s = settingsWith(acc.settings);
  const tankIds = new Set((d.data.result?.tanks || []).map((t) => t.tank_id));
  const tanks = (await env.STORE.stationDocs(st.id, 0)).filter((x) => x.kind === 'tank' && tankIds.has(x.id)).map((x) => ({ id: x.id, name: x.data.name, fuel: x.data.fuel, capacity: x.data.capacity }));
  const { by, ...delivery } = d.data;
  return json({
    station: { name: st.name, address: st.address }, business: acc.name.replace(/ \(sample\)$/, ''),
    settings: { unit: s.unit, currency: s.currency, timezone: s.timezone, fuels: s.fuels, tolerance_pct: s.tolerance_pct, tolerance_min: s.tolerance_min },
    delivery: { id: d.id, ...delivery, received_by: by || '' }, tanks,
  });
}

export async function photo(req, env, { token, id }) {
  const { d } = await load(env, token);
  if (!photoIds(d.data).has(id)) throw new HttpError(404, 'Photo not found.');
  const p = await env.STORE.photo(id);
  if (!p) throw new HttpError(404, 'Photo not found.');
  return json({ id, data: p.data }, 200, { 'cache-control': 'private, max-age=86400' });
}
