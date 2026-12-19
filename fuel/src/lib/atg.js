// Electronic tank gauges (ATG). A small bridge at the station (a mini PC, a gauge's own network port, or the gauge
// maker's cloud) reads the gauge and posts what it says to /api/atg/readings. Each make has an adapter here that turns
// its report into litres per tank. Adding a make = adding one adapter.
//
// Veeder-Root TLS (TLS-350, TLS-450, TLS4, and gauges that speak the same "computer format", which several other makes
// copy): the In-Tank Inventory report, command i201 (i20100 = all tanks). Built from the published format; not yet
// tried against a real gauge, so the first station with one should be checked side by side with a stick dip.
//   <SOH>i20100 YYMMDDHHmm  then for each tank: TT p ssss NN and NN eight-character hex floats
//   (volume, temperature-corrected volume, ullage, height, water, temperature, water volume), then && checksum <ETX>.
import { L_PER_GAL } from '../../public/shared/core.js';

export function hexFloat(h) {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setUint32(0, parseInt(h, 16) >>> 0);
  return dv.getFloat32(0);
}

export function parseVeederRoot(raw, { volume_unit = 'gal' } = {}) {
  let text = String(raw || '').replace(/[\u0001\u0003\r\n\s]/g, '');
  const at = text.indexOf('i201');
  if (at < 0) throw new Error('This is not a Veeder-Root in-tank inventory report (i201).');
  text = text.slice(at + 6); // after i201 + 2-digit tank selector
  const amp = text.indexOf('&&');
  if (amp >= 0) text = text.slice(0, amp);
  const stamp = text.slice(0, 10);
  let p = 10;
  const tanks = [];
  const conv = (v) => (volume_unit === 'gal' ? v * L_PER_GAL : v);
  while (p + 9 <= text.length) {
    const tank_no = Number(text.slice(p, p + 2));
    const product = text.slice(p + 2, p + 3);
    const status = text.slice(p + 3, p + 7);
    const nf = parseInt(text.slice(p + 7, p + 9), 16);
    p += 9;
    if (!Number.isFinite(tank_no) || !(nf >= 0)) throw new Error('The gauge report could not be read.');
    const f = [];
    for (let i = 0; i < nf; i++, p += 8) f.push(hexFloat(text.slice(p, p + 8)));
    if (f.length < 1 || f.some((x) => !Number.isFinite(x))) throw new Error('The gauge report could not be read.');
    tanks.push({ tank_no, product, status, litres: Math.round(conv(f[0]) * 10) / 10, tc_litres: f[1] !== undefined ? Math.round(conv(f[1]) * 10) / 10 : null, ullage: f[2] ?? null, height: f[3] ?? null, water: f[4] ?? null, temperature: f[5] ?? null });
  }
  return { stamp, tanks };
}

/** A plain JSON bridge: { tanks: [{ tank_no, litres }] } or gallons. For gauge clouds and anything else. */
export function parseJson(body, { volume_unit = 'L' } = {}) {
  const list = Array.isArray(body?.tanks) ? body.tanks : [];
  return {
    stamp: null,
    tanks: list.map((t) => ({ tank_no: Number(t.tank_no), litres: Math.round((volume_unit === 'gal' ? Number(t.volume) * L_PER_GAL : Number(t.litres ?? t.volume)) * 10) / 10 })).filter((t) => Number.isFinite(t.tank_no) && Number.isFinite(t.litres)),
  };
}

export const ADAPTERS = {
  'veeder-root': { name: 'Veeder-Root TLS (and gauges that use its computer format)', parse: parseVeederRoot },
  // Franklin Fueling (EVO / TS-550): its consoles can answer in the same computer format; confirm on the first site.
  franklin: { name: 'Franklin Fueling EVO / TS-550 (Veeder-Root compatible format, to be confirmed on site)', parse: parseVeederRoot },
  json: { name: 'Any gauge or gauge cloud through a small bridge sending JSON', parse: parseJson },
};
