// Read a car from one photo (front or back, plate showing): plate, make, model and colour.
// Uses Claude when the ANTHROPIC_API_KEY secret is set. With no key, or if anything goes wrong, it answers
// { available: false } and the driver types the details: the photo is still saved as the first damage photo.
import Anthropic from '@anthropic-ai/sdk';
import { HttpError, json } from '../lib/util.js';
import { rateLimit } from '../lib/auth.js';

const MAX_BYTES = 4 * 1024 * 1024;
const PER_HOUR = 120; // per company: about US$1.20 an hour at most

const SCHEMA = {
  type: 'object',
  properties: {
    plate: { type: ['string', 'null'], description: 'Licence plate exactly as printed, letters and digits, or null if not readable' },
    make: { type: ['string', 'null'], description: 'Maker, for example Toyota' },
    model: { type: ['string', 'null'], description: 'Model, for example Corolla' },
    colour: { type: ['string', 'null'], description: 'Main body colour in one or two plain words, for example Silver or Dark blue' },
  },
  required: ['plate', 'make', 'model', 'colour'],
  additionalProperties: false,
};

const PROMPT = 'This photo was taken by a tow truck driver at a pickup. Read the vehicle: licence plate, make, model and body colour. '
  + 'Give only what you can see. Use null for anything you cannot read or tell. Do not guess a plate.';

const clean = (v, max) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'null' ? v.trim().slice(0, max) : null);

/** What came back, tidied: plates upper case without odd characters, words in title case. */
export function tidyCar(r) {
  const plate = clean(r?.plate, 16)?.toUpperCase().replace(/[^A-Z0-9 -]/g, '').trim() || null;
  const word = (v) => clean(v, 40)?.replace(/\b([a-z])/g, (m) => m.toUpperCase()) || null;
  return { plate, make: word(r?.make), model: clean(r?.model, 40), colour: word(r?.colour) };
}

async function claudeReadCar(env, base64, mediaType) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20000 });
  const response = await client.messages.create({
    model: env.AI_MODEL || 'claude-opus-5-5',
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
        { type: 'text', text: PROMPT },
      ],
    }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
  });
  if (response.stop_reason === 'refusal') return null;
  const block = response.content.find((b) => b.type === 'text');
  return block ? JSON.parse(block.text) : null;
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function readCar({ request, env, company }) {
  const reader = env.__ai || (env.ANTHROPIC_API_KEY ? (b64, type) => claudeReadCar(env, b64, type) : null);
  if (!reader) return json({ available: false });
  const type = (request.headers.get('content-type') || '').split(';')[0].trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new HttpError(400, 'The photo must be JPEG, PNG or WebP', 'bad_type');
  const body = await request.arrayBuffer();
  if (!body.byteLength) throw new HttpError(400, 'The photo is empty', 'empty');
  if (body.byteLength > MAX_BYTES) throw new HttpError(413, 'Photo is too big', 'too_big');
  if (!(await rateLimit(env, `vision:${company.id}`, PER_HOUR, 3600000))) return json({ available: false, busy: true });
  try {
    const r = await reader(toBase64(body), type);
    if (!r) return json({ available: true, found: false });
    const car = tidyCar(r);
    return json({ available: true, found: !!(car.plate || car.make || car.model || car.colour), ...car });
  } catch (e) {
    console.error('vision', e?.message || e);
    return json({ available: false });
  }
}
