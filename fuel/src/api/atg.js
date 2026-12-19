// Readings from an electronic tank gauge, sent by a small bridge at the station with the station's gauge key.
// Each tank is matched by the gauge's tank number (set on the tank in the app). Saved as ordinary readings.
import { HttpError, json, nowMs, sha256, randomToken } from '../lib/util.js';
import { ADAPTERS } from '../lib/atg.js';

export async function readings(req, env) {
  const key = String(req.headers.get('x-key') || '');
  const st = key.length >= 16 ? await env.STORE.stationByAtgKey(await sha256(key)) : null;
  if (!st || st.status !== 'active') throw new HttpError(401, 'That gauge key is not right.');
  const url = new URL(req.url);
  const make = url.searchParams.get('make') || 'json';
  const adapter = ADAPTERS[make];
  if (!adapter) throw new HttpError(400, `Unknown gauge make. Use one of: ${Object.keys(ADAPTERS).join(', ')}.`);
  const unit = url.searchParams.get('unit') === 'gal' ? 'gal' : 'L';
  const text = await req.text();
  if (text.length > 100000) throw new HttpError(413, 'Too big.');
  let parsed;
  try { parsed = adapter.parse(make === 'json' ? JSON.parse(text || '{}') : text, { volume_unit: unit }); } catch (e) { throw new HttpError(400, e.message || 'The gauge report could not be read.'); }
  const tanks = (await env.STORE.stationDocs(st.id, 0)).filter((d) => d.kind === 'tank' && !d.deleted);
  const now = nowMs(env);
  const saved = [], unmatched = [];
  for (const g of parsed.tanks) {
    const t = tanks.find((x) => Number(x.data.atg_no) === g.tank_no);
    if (!t) { unmatched.push(g.tank_no); continue; }
    const id = 'atg_' + randomToken(9);
    await env.STORE.putDoc({ id, account_id: st.account_id, station_id: st.id, kind: 'reading', data: { tank_id: t.id, litres: g.litres, source: 'atg', water: g.water ?? null, temperature: g.temperature ?? null }, at: now, updated_at: now, deleted: false });
    saved.push({ tank: t.data.name, litres: g.litres });
  }
  return json({ saved, unmatched });
}
