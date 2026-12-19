// Optional photo reading. When ANTHROPIC_API_KEY is set, Claude reads a delivery ticket, a depot loading ticket or a
// dip stick from a photo. The manager always sees what was read and fixes it before anything is saved.
// With no key, or if the reading fails or is slow, the app simply asks for the numbers to be typed.
import { matchFuel, fromUnit } from '../../public/shared/core.js';

const PROMPTS = {
  ticket: `This is a photo of a fuel delivery ticket (also called a delivery note, bill of lading or loading ticket) from a fuel truck.
Read it carefully. Reply ONLY with JSON:
{"supplier": string|null, "ticket_number": string|null, "date": string|null, "time": string|null, "truck": string|null, "driver": string|null,
 "volume_unit": "L"|"gal", "compartments": [{"no": number, "product": string, "volume": number}], "seals": [string], "notes": string|null, "readable": boolean}
Use the gross volume for each compartment if both gross and net are shown. Never guess a number you cannot read: leave it out and set readable to false.`,
  dip: `This is a photo of a fuel tank dip stick (gauge stick) pulled out of a tank. Find where the wet fuel line ends and read the depth on the stick's scale there.
Reply ONLY with JSON: {"depth": number|null, "unit": "cm"|"in"|"mm", "water_depth": number|null, "confident": boolean}
Never guess: if the wet line or the numbers are not clear, set depth to null and confident to false.`,
};

export async function readPhoto(env, kind, image, settings) {
  if (!env.ANTHROPIC_API_KEY || !PROMPTS[kind]) return null;
  const m = /^data:(image\/(jpeg|png|webp));base64,(.+)$/.exec(String(image || ''));
  if (!m) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await (env.__fetch || fetch)('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 900, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: m[1], data: m[3] } },
        { type: 'text', text: PROMPTS[kind] },
      ] }] }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    return kind === 'ticket' ? tidyTicket(j, settings) : tidyDip(j);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function tidyTicket(j, settings) {
  const unit = j.volume_unit === 'gal' ? 'gal' : 'L';
  const comps = (Array.isArray(j.compartments) ? j.compartments : []).slice(0, 12).map((c, i) => ({
    no: Number(c.no) || i + 1,
    product: String(c.product || '').slice(0, 60),
    fuel: matchFuel(c.product, settings),
    litres: Number.isFinite(Number(c.volume)) ? Math.round(fromUnit(Number(c.volume), unit) * 10) / 10 : null,
  }));
  return {
    supplier: j.supplier ? String(j.supplier).slice(0, 80) : '', number: j.ticket_number ? String(j.ticket_number).slice(0, 40) : '',
    truck: j.truck ? String(j.truck).slice(0, 40) : '', driver: j.driver ? String(j.driver).slice(0, 60) : '',
    date: j.date ? String(j.date).slice(0, 30) : '', time: j.time ? String(j.time).slice(0, 20) : '',
    seals: (Array.isArray(j.seals) ? j.seals : []).map((s) => String(s).slice(0, 30)).slice(0, 20),
    compartments: comps, readable: j.readable !== false, unit_on_ticket: unit,
  };
}

export function tidyDip(j) {
  const d = Number(j.depth);
  if (!Number.isFinite(d) || j.confident === false) return { depth_cm: null, confident: false };
  const cm = j.unit === 'in' ? d * 2.54 : j.unit === 'mm' ? d / 10 : d;
  return { depth_cm: Math.round(cm * 10) / 10, confident: true };
}
