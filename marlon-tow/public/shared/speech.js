// The talking job slip: turns what a driver says ("Toyota Corolla, plate 1234 HJ, Spanish Town to the pound,
// owner John Brown 876 555 0199, no key") into the boxes of the new-tow form. Plain JavaScript with no outside
// service, so it runs on the phone (and is tested on the server). It only fills boxes: the driver always checks
// them on the Check page before anything is saved.
//
// It understands numbers said as words ("twelve thirty four", "double five", "oh"), plates said letter by letter
// ("H J", "aitch jay", "H for Hotel", "hotel juliet"), Jamaican ways of saying things ("tek it go a di pound",
// "him name John", "from down a Half Way Tree") and US ones ("tag number", "impound lot", "fender bender").

// ---------- words ----------
const ONES = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Letter names as speech recognisers write them, and the radio alphabet.
const LETTER = {
  a: 'A', ay: 'A', alpha: 'A', alfa: 'A', b: 'B', bee: 'B', be: 'B', bravo: 'B', c: 'C', see: 'C', sea: 'C', cee: 'C', charlie: 'C',
  d: 'D', dee: 'D', delta: 'D', e: 'E', ee: 'E', echo: 'E', f: 'F', ef: 'F', eff: 'F', foxtrot: 'F', g: 'G', gee: 'G', golf: 'G',
  h: 'H', aitch: 'H', haitch: 'H', age: 'H', each: 'H', hotel: 'H', i: 'I', eye: 'I', india: 'I', j: 'J', jay: 'J', juliet: 'J', juliett: 'J',
  k: 'K', kay: 'K', kilo: 'K', l: 'L', el: 'L', ell: 'L', lima: 'L', m: 'M', em: 'M', mike: 'M', n: 'N', en: 'N', november: 'N',
  o: 'O', oscar: 'O', p: 'P', pee: 'P', pea: 'P', papa: 'P', q: 'Q', cue: 'Q', queue: 'Q', quebec: 'Q', r: 'R', are: 'R', ar: 'R', romeo: 'R',
  s: 'S', ess: 'S', es: 'S', sierra: 'S', t: 'T', tee: 'T', tea: 'T', tango: 'T', u: 'U', you: 'U', uniform: 'U', v: 'V', vee: 'V', victor: 'V',
  w: 'W', whiskey: 'W', whisky: 'W', x: 'X', ex: 'X', xray: 'X', y: 'Y', why: 'Y', wye: 'Y', yankee: 'Y', z: 'Z', zed: 'Z', zee: 'Z', zulu: 'Z',
};
// Letter names that are also everyday words: only read as letters next to other plate letters or numbers.
const WEAK_LETTER = new Set(['a', 'be', 'see', 'sea', 'are', 'you', 'why', 'i', 'eye', 'each', 'age', 'tea', 'pea', 'queue', 'es', 'ar', 'el', 'en', 'em', 'ex', 'o']);

const COLOURS = ['off white', 'dark blue', 'light blue', 'navy blue', 'sky blue', 'dark grey', 'dark gray', 'light grey', 'light gray', 'dark green', 'lime green',
  'white', 'black', 'silver', 'grey', 'gray', 'red', 'blue', 'green', 'yellow', 'gold', 'brown', 'beige', 'orange', 'purple', 'maroon', 'burgundy',
  'champagne', 'tan', 'navy', 'wine', 'cream', 'bronze', 'pink', 'teal', 'charcoal'];

const MAKES = {
  toyota: 'Toyota', honda: 'Honda', nissan: 'Nissan', mitsubishi: 'Mitsubishi', suzuki: 'Suzuki', mazda: 'Mazda', subaru: 'Subaru', hyundai: 'Hyundai',
  kia: 'Kia', bmw: 'BMW', beemer: 'BMW', bimmer: 'BMW', mercedes: 'Mercedes-Benz', mercedesbenz: 'Mercedes-Benz', benz: 'Mercedes-Benz', merc: 'Mercedes-Benz',
  audi: 'Audi', volkswagen: 'Volkswagen', volkswagon: 'Volkswagen', vw: 'Volkswagen', ford: 'Ford', chevrolet: 'Chevrolet', chevy: 'Chevrolet',
  dodge: 'Dodge', jeep: 'Jeep', gmc: 'GMC', chrysler: 'Chrysler', tesla: 'Tesla', lexus: 'Lexus', isuzu: 'Isuzu', daihatsu: 'Daihatsu',
  landrover: 'Land Rover', volvo: 'Volvo', peugeot: 'Peugeot', infiniti: 'Infiniti', acura: 'Acura', cadillac: 'Cadillac', buick: 'Buick',
  lincoln: 'Lincoln', mini: 'Mini', fiat: 'Fiat', jaguar: 'Jaguar', porsche: 'Porsche', renault: 'Renault', hino: 'Hino', geely: 'Geely', byd: 'BYD',
  chery: 'Chery', changan: 'Changan', jac: 'JAC', mg: 'MG', haval: 'Haval', genesis: 'Genesis', pontiac: 'Pontiac', saturn: 'Saturn', scion: 'Scion',
};

// Models: the key is the model said with no spaces or dashes.
const MODELS = {
  Toyota: 'Corolla Axio Fielder Camry Yaris Vitz Belta Premio Allion Probox Succeed Hiace Hilux Prado Land_Cruiser RAV4 Highlander 4Runner Tacoma Tundra Sienna Noah Voxy Wish Isis Mark_X Crown Avensis Rush Fortuner Prius Aqua Passo Raize C-HR Coaster Sequoia Venza Avalon Harrier Starlet Corona Carina Tercel Echo',
  Honda: 'Civic Accord Fit CR-V HR-V Stream Odyssey Pilot Insight Vezel Freed Ridgeline City Grace Airwave Integra',
  Nissan: 'Tiida Sylphy Note X-Trail Navara Frontier Sunny Bluebird AD_Wagon Wingroad Caravan Urvan Altima Sentra Rogue Leaf Juke Kicks Murano Pathfinder Titan Versa Maxima Patrol Serena March Cube Teana Qashqai Almera Latio Pulsar Skyline',
  Mitsubishi: 'Lancer Outlander Pajero L200 Galant Mirage ASX Eclipse_Cross Montero Canter Space_Wagon Triton',
  Suzuki: 'Swift Vitara Grand_Vitara Alto Jimny Ertiga Baleno Celerio SX4 Every Carry Dzire Ciaz',
  Mazda: 'Demio Axela Atenza 2 3 6 BT-50 CX-3 CX-5 CX-9 Tribute Premacy Bongo MX-5 Familia',
  Subaru: 'Impreza Forester Legacy Outback WRX XV Crosstrek Ascent',
  Hyundai: 'Elantra Tucson Santa_Fe Accent Sonata Creta Kona i10 i20 H1 Palisade Venue',
  Kia: 'Sportage Sorento Rio Picanto Soul Optima Cerato Forte Seltos K5 Carnival Telluride',
  Ford: 'F-150 F-250 F-350 Focus Fusion Escape Explorer Ranger Mustang Expedition Edge Fiesta Transit Bronco Taurus',
  Chevrolet: 'Silverado Malibu Equinox Tahoe Cruze Impala Camaro Colorado Suburban Traverse Spark Sonic Trax Blazer Corvette Aveo Express',
  Dodge: 'Ram Charger Challenger Durango Journey Grand_Caravan Dart Caravan',
  Jeep: 'Wrangler Cherokee Grand_Cherokee Compass Renegade Gladiator Liberty Patriot',
  BMW: 'X1 X3 X5 X6 3_Series 5_Series 7_Series 320i 328i',
  'Mercedes-Benz': 'C-Class E-Class S-Class GLE GLC ML Sprinter C200 C300 E300',
  Lexus: 'RX ES IS GX LX NX',
  Tesla: 'Model_3 Model_Y Model_S Model_X',
  Isuzu: 'D-Max Trooper Rodeo NPR',
  'Land Rover': 'Range_Rover Defender Discovery Evoque',
  Volkswagen: 'Golf Jetta Passat Tiguan Polo Beetle Atlas',
  Audi: 'A3 A4 A6 Q3 Q5 Q7',
  GMC: 'Sierra Yukon Acadia Canyon Terrain',
  Daihatsu: 'Terios Mira Hijet Move',
  Hino: 'Ranger Dutro',
};
const MODEL_ALIAS = { forrunner: '4runner', fourrunner: '4runner', markex: 'markx', crv: 'cr-v', hrv: 'hr-v', xtrail: 'x-trail', extrail: 'x-trail', dmax: 'd-max',
  f150: 'f-150', f250: 'f-250', f350: 'f-350', chr: 'c-hr', bt50: 'bt-50', cx5: 'cx-5', cx3: 'cx-3', cx9: 'cx-9', mx5: 'mx-5', rav: 'rav4', ravfour: 'rav4',
  cclass: 'c-class', eclass: 'e-class', sclass: 's-class', hiaces: 'hiace', highace: 'hiace', highlux: 'hilux', probox: 'probox', axeo: 'axio', axial: 'axio',
  landcruiser: 'land_cruiser', rangerover: 'range_rover', santafe: 'santa_fe', grandcherokee: 'grand_cherokee', grandvitara: 'grand_vitara', adwagon: 'ad_wagon',
  model3: 'model_3', modely: 'model_y', models: 'model_s', modelx: 'model_x', '3series': '3_series', '5series': '5_series', '7series': '7_series',
  threeseries: '3_series', fiveseries: '5_series', grandcaravan: 'grand_caravan', spacewagon: 'space_wagon', eclipsecross: 'eclipse_cross' };
const key = (s) => s.toLowerCase().replace(/[\s_-]/g, '');
const MODEL_INDEX = new Map(); // key -> [{ make, model }]
for (const [make, list] of Object.entries(MODELS)) {
  for (const m of list.split(' ')) {
    const k = key(m);
    if (!MODEL_INDEX.has(k)) MODEL_INDEX.set(k, []);
    MODEL_INDEX.get(k).push({ make, model: m.replace(/_/g, ' ') });
  }
}
// Models distinct enough to name the make on their own ("a white Corolla" is a Toyota).
const SOLO_MODELS = new Set(['corolla', 'axio', 'fielder', 'camry', 'yaris', 'vitz', 'belta', 'premio', 'allion', 'probox', 'hiace', 'hilux', 'prado', 'landcruiser', 'rav4',
  'highlander', '4runner', 'tacoma', 'tundra', 'sienna', 'voxy', 'markx', 'fortuner', 'prius', 'civic', 'crv', 'hrv', 'odyssey', 'vezel', 'tiida', 'sylphy', 'xtrail', 'navara',
  'altima', 'sentra', 'pathfinder', 'qashqai', 'lancer', 'outlander', 'pajero', 'l200', 'vitara', 'grandvitara', 'jimny', 'demio', 'axela', 'atenza', 'impreza', 'forester',
  'elantra', 'tucson', 'santafe', 'sportage', 'sorento', 'picanto', 'f150', 'f250', 'mustang', 'silverado', 'malibu', 'equinox', 'tahoe', 'camaro', 'wrangler',
  'grandcherokee', 'dmax', 'rangerover', 'jetta', 'tiguan', 'cx5', 'wingroad', 'succeed', 'noah', 'premacy', 'sprinter', 'adwagon']);

const BODY = { car: 'car', van: 'van', truck: 'truck', pickup: 'pickup', bus: 'bus', minibus: 'minibus', motorbike: 'motorbike', motorcycle: 'motorbike', bike: 'motorbike',
  suv: 'SUV', wagon: 'wagon', sedan: 'car', coupe: 'car', taxi: 'taxi', trailer: 'trailer', lorry: 'truck', tractor: 'tractor', cyar: 'car', kyaar: 'car', vehicle: 'vehicle' };

// Words that end a name, a place or a plate.
const STOP = new Set(['to', 'from', 'going', 'gone', 'heading', 'headed', 'owner', 'owners', 'driver', 'drivers', 'customer', 'belongs', 'belonging', 'plate', 'plates',
  'number', 'phone', 'cell', 'mobile', 'contact', 'tel', 'telephone', 'call', 'police', 'crash', 'crashed', 'accident', 'impound', 'impounded', 'winch', 'winching',
  'winched', 'with', 'and', 'but', 'its', 'is', 'was', 'he', 'she', 'him', 'her', 'they', 'his', 'their', 'them', 'badge', 'officer', 'insurance', 'claim', 'tek', 'take',
  'taking', 'took', 'carry', 'carrying', 'bring', 'bringing', 'tow', 'towing', 'towed', 'drop', 'dropping', 'dropped', 'dropoff', 'pickup', 'picked', 'make', 'model',
  'colour', 'color', 'tag', 'licence', 'license', 'registration', 'reg', 'keys', 'key', 'no', 'not', 'need', 'needs', 'needed', 'then', 'also', 'please', 'after',
  'name', 'named', 'called', 'reason', 'station', 'it', 'job', 'today', 'now', 'right', 'okay', 'ok', 'so', 'yeah', 'yes']);
const COMMON = new Set(['to', 'the', 'and', 'is', 'it', 'at', 'on', 'in', 'of', 'for', 'from', 'he', 'she', 'his', 'her', 'him', 'my', 'me', 'we', 'us', 'so', 'or', 'an',
  'as', 'by', 'go', 'no', 'yes', 'ok', 'its', 'do', 'up', 'if', 'di', 'da', 'de', 'dem', 'mi', 'fi', 'inna', 'pon', 'was', 'has', 'had', 'got', 'get', 'out', 'off', 'all',
  'new', 'old', 'big', 'one', 'two', 'car', 'van', 'bus', 'job', 'key', 'tow', 'not', 'but', 'with', 'this', 'that', 'there', 'here', 'what', 'just', 'like', 'some', 'very',
  'well', 'yeah', 'okay', 'right', 'then', 'now', 'today', 'please', 'thanks', 'number', 'plate', 'owner', 'driver', 'name', 'phone', 'cell']);
const FILLER = new Set(['is', 'was', 'are', 'its', 'it', 'the', 'di', 'a', 'an', 'of', 'number', 'no', 'num', 'reads', 'says', 'say', 'on', 'at', 'that', 'be']);

const TITLE_SMALL = new Set(['of', 'and', 'the', 'de', 'la', 'by', 'on']);
function titleCase(words) {
  return words.map((w, i) => {
    if (/\d/.test(w)) return w.toUpperCase();
    if (/[A-Z]/.test(w.slice(1))) return w; // already cased by the recogniser (McDonald, JN)
    const l = w.toLowerCase();
    if (i > 0 && TITLE_SMALL.has(l)) return l;
    if (l === 'st' || l === 'st.') return 'St';
    return l.charAt(0).toUpperCase() + l.slice(1);
  }).join(' ');
}

// ---------- tokens ----------
/**
 * Split what was said into words. Each word keeps how the recogniser wrote it (o), a plain form (w), whether a
 * comma or full stop came after it (brk), and later whether it has been used for a box (used).
 */
function tokenize(text) {
  const out = [];
  const raw = String(text || '').replace(/[“”"]/g, ' ').replace(/(\d),(\d{3})\b/g, '$1$2').replace(/(\d)\.(?=\d)/g, '$1 ').split(/\s+/).filter(Boolean);
  for (const r of raw) {
    let w = r;
    const brk = /[,.;!?:]+$/.test(w) ? (/[.;!?]+$/.test(w) ? 2 : 1) : 0;
    w = w.replace(/^[^\w']+|[^\w']+$/g, '');
    if (!w) { if (brk && out.length) out[out.length - 1].brk = Math.max(out[out.length - 1].brk, brk); continue; }
    w = w.replace(/'s$/i, '').replace(/^'+|'+$/g, '');
    // 876-555-0199 and (876)555 split into numbers; CR-V, X-Trail, F-150 are kept as one word.
    const parts = /^\d+([-/)(]+\d+)+$/.test(w) ? w.split(/[-/)(]+/) : [w.replace(/[()]/g, '')];
    parts.forEach((p, i) => {
      const plain = p.toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!plain) return;
      out.push({ o: p.replace(/-/g, '-'), w: plain.replace(/-/g, ''), dash: plain.includes('-'), brk: i === parts.length - 1 ? brk : 0, used: false });
    });
  }
  return numberWords(out);
}

/** "twelve thirty four" -> 12 34, "double five" -> 55, "oh" between numbers -> 0, "8 7 6" stays as numbers. */
function numberWords(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const w = t.w;
    const next = toks[i + 1];
    const isNum = (x) => x && (ONES[x.w] !== undefined || TENS[x.w] !== undefined || /^\d+$/.test(x.w));
    if ((w === 'double' || w === 'triple') && next && (ONES[next.w] !== undefined && ONES[next.w] < 10 || /^\d$/.test(next.w))) {
      const d = String(ONES[next.w] ?? next.w);
      out.push({ ...next, w: d.repeat(w === 'double' ? 2 : 3), o: d.repeat(w === 'double' ? 2 : 3), num: true });
      i++;
      continue;
    }
    if ((w === 'oh' || w === 'o') && !(isNum(out[out.length - 1]) || isNum(next))) { out.push(t); continue; }
    if (TENS[w] !== undefined) {
      let v = TENS[w];
      let said = t.o;
      if (next && ONES[next.w] !== undefined && ONES[next.w] > 0 && ONES[next.w] < 10 && next.w !== 'oh') { v += ONES[next.w]; i++; t.brk = next.brk; said = `${t.o} ${next.o}`; }
      out.push({ ...t, w: String(v), o: String(v), num: true, said });
      continue;
    }
    if (ONES[w] !== undefined) {
      if (next && next.w === 'hundred') { out.push({ ...t, w: String(ONES[w] * 100), o: String(ONES[w] * 100), num: true, brk: next.brk }); i++; continue; }
      out.push({ ...t, w: String(ONES[w]), o: String(ONES[w]), num: true, said: t.o });
      continue;
    }
    if (/^\d+$/.test(w)) { out.push({ ...t, num: true }); continue; }
    out.push(t);
  }
  return out;
}

const wordAt = (toks, i) => (toks[i] ? toks[i].w : '');
const isDigits = (t) => !!t && /^\d+$/.test(t.w);
const phrase = (toks, i, words) => words.every((w, k) => wordAt(toks, i + k) === w);

// ---------- the plate ----------
/** A word that can be part of a plate, and what it adds. */
function plateBit(toks, i, started) {
  const t = toks[i];
  if (!t || t.used) return null;
  const w = t.w;
  if (/^\d+$/.test(w)) return w.length <= 8 ? w : null;
  if (LETTER[w] !== undefined && (!WEAK_LETTER.has(w) || started)) {
    if (w === 'o' || w === 'oh') return started && /\d$/.test(started) && isDigits(toks[i + 1]) ? '0' : 'O';
    return LETTER[w];
  }
  if (w === 'xray') return 'X';
  // A word with numbers and letters (1234HJ, ABC123), or 2 to 3 letters that aren't a word (HJ, PP, ABC).
  if (/^[a-z0-9]+$/.test(w) && /\d/.test(w) && /[a-z]/.test(w) && w.length <= 8) return w.toUpperCase();
  if (/^[a-z]{2,3}$/.test(w) && !COMMON.has(w) && !STOP.has(w) && !MAKES[w] && !COLOURS.includes(w) && (started || /^[A-Z]{2,3}$/.test(t.o))) return w.toUpperCase();
  return null;
}

function formatPlate(p) {
  const s = p.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let m;
  if ((m = /^(\d{4})([A-Z]{2})$/.exec(s))) return `${m[1]} ${m[2]}`; // Jamaica: 1234 HJ
  if ((m = /^([A-Z]{2})(\d{4})$/.exec(s))) return `${m[1]} ${m[2]}`; // Jamaica: PP 1234
  if ((m = /^([A-Z]{3})(\d{3,4})$/.exec(s))) return `${m[1]} ${m[2]}`; // ABC 1234
  if ((m = /^([A-Z]{2})(\d{3})$/.exec(s))) return `${m[1]} ${m[2]}`; // WX 123
  if ((m = /^(\d{3})([A-Z]{3})$/.exec(s))) return `${m[1]} ${m[2]}`; // 123 ABC
  return s;
}

/** Read a plate starting at token i: digits and letters until a word that can't be part of one. */
function readPlate(toks, i, firstIsLetter = false) {
  let s = '';
  const at = [];
  let j = i;
  if (firstIsLetter && toks[j] && LETTER[toks[j].w]) { s = LETTER[toks[j].w]; at.push(j); j++; }
  while (j < toks.length && s.length < 8) {
    // "H for Hotel", "H as in Harry": the letter only.
    const bit = plateBit(toks, j, s);
    if (bit == null) break;
    s += bit;
    at.push(j);
    if (toks[j].brk === 2) { j++; break; }
    j++;
    if (wordAt(toks, j) === 'for' && LETTER[wordAt(toks, j - 1)] && toks[j + 1] && /^[a-z]+$/.test(toks[j + 1].w) && !isDigits(toks[j + 1])) { at.push(j, j + 1); j += 2; continue; }
    if (wordAt(toks, j) === 'as' && wordAt(toks, j + 1) === 'in' && toks[j + 2]) { at.push(j, j + 1, j + 2); j += 3; continue; }
    if (toks[j - 1].brk === 1 && s.length >= 5) break;
  }
  // A plate ends in a number or letter, never a lone weak letter word picked up after it.
  while (at.length && s.length > 2 && WEAK_LETTER.has(wordAt(toks, at[at.length - 1])) && !LETTER[toks[at[at.length - 1]].o]) {
    const last = at.pop();
    s = s.slice(0, s.length - 1);
    void last;
  }
  return s.length >= 2 ? { plate: formatPlate(s), at } : null;
}

const PLATE_KEYS = ['plate', 'plates', 'reg', 'registration', 'rego', 'tag', 'licence', 'license'];
function findPlate(toks) {
  for (let i = 0; i < toks.length; i++) {
    if (!PLATE_KEYS.includes(toks[i].w) || toks[i].used) continue;
    if (toks[i].w === 'licence' || toks[i].w === 'license') { if (!['plate', 'plates', 'number', 'tag'].includes(wordAt(toks, i + 1))) continue; }
    if (toks[i].w === 'tag' && !['number', 'is', 'no'].includes(wordAt(toks, i + 1)) && !isDigits(toks[i + 1]) && !LETTER[wordAt(toks, i + 1)]) continue;
    // "no plates": nothing to read.
    if (['no', 'without', 'any'].includes(wordAt(toks, i - 1)) || (wordAt(toks, i - 1) === 'licence' && wordAt(toks, i - 2) === 'no') || (wordAt(toks, i - 1) === 'license' && wordAt(toks, i - 2) === 'no')) continue;
    let j = i + 1;
    let lead = false;
    while (j < toks.length && (FILLER.has(toks[j].w) || PLATE_KEYS.includes(toks[j].w) || toks[j].w === 'hash') && !isDigits(toks[j])) {
      if (toks[j].w === 'a' && plateBit(toks, j + 1, 'A')) { lead = true; break; } // "plate A 1234", "tag A B C 123"
      j++;
    }
    const r = readPlate(toks, j, lead);
    if (r) { for (let k = i; k <= r.at[r.at.length - 1]; k++) toks[k].used = true; return r.plate; }
  }
  // No word "plate": look for something shaped like one (1234 HJ, PP 1234, ABC123).
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.used) continue;
    const w = t.w;
    const before = wordAt(toks, i - 1);
    if (['badge', 'claim', 'job', 'number', 'phone', 'cell', 'call'].includes(before)) continue;
    // Spoken numbers come in pieces ("twelve thirty four" -> 12 34): join them to see the shape.
    let k = i;
    let digits = '';
    while (k < toks.length && isDigits(toks[k]) && !toks[k].used && digits.length < 5) { digits += toks[k].w; if (toks[k].brk) { k++; break; } k++; }
    const joinedShape = k > i + 1 && /^\d{3,4}$/.test(digits) && !toks[k - 1].brk && toks[k] && !toks[k].used && LETTER[toks[k].w] && !WEAK_LETTER.has(toks[k].w)
      && toks[k + 1] && LETTER[toks[k + 1].w] !== undefined;
    const shaped = joinedShape || (/^\d{3,4}$/.test(w) && toks[i + 1] && !toks[i + 1].used && LETTER[toks[i + 1].w] && !WEAK_LETTER.has(toks[i + 1].w))
      || (/^\d{3,4}$/.test(w) && toks[i + 1] && /^[a-z]{2,3}$/.test(toks[i + 1].w) && /^[A-Z]{2,3}$/.test(toks[i + 1].o))
      || (/^[a-z0-9]{5,8}$/.test(w) && /\d/.test(w) && /[a-z]/.test(w))
      || (/^[a-z]{2,3}$/.test(w) && /^[A-Z]{2,3}$/.test(t.o) && !MAKES[w] && isDigits(toks[i + 1]) && /^\d{3,4}$/.test(toks[i + 1].w));
    if (!shaped) continue;
    const r = readPlate(toks, i);
    if (r && /\d/.test(r.plate) && /[A-Z]/.test(r.plate)) { for (const k of r.at) toks[k].used = true; return r.plate; }
  }
  return null;
}

// ---------- phone ----------
function formatPhone(d) {
  if (d.length === 11 && d[0] === '1') return `1 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  if (d.length === 7) return `${d.slice(0, 3)} ${d.slice(3)}`;
  return d;
}
function digitsFrom(toks, i) {
  let d = '';
  const at = [];
  let j = i;
  while (j < toks.length && d.length < 15) {
    const t = toks[j];
    if (t.used) break;
    if (isDigits(t)) { d += t.w; at.push(j); j++; continue; }
    if ((t.w === 'oh' || t.w === 'o') && d) { d += '0'; at.push(j); j++; continue; }
    if (t.w === 'plus' && !d) { at.push(j); j++; continue; }
    break;
  }
  return { d, at, end: j };
}
const PHONE_KEYS = new Set(['phone', 'number', 'cell', 'mobile', 'contact', 'tel', 'telephone', 'call', 'digits', 'whatsapp', 'numba', 'reach']);
function findPhone(toks) {
  for (let i = 0; i < toks.length; i++) {
    if (!PHONE_KEYS.has(toks[i].w) || toks[i].used) continue;
    if (['plate', 'badge', 'claim', 'job', 'tag', 'licence', 'license', 'policy', 'registration', 'reg', 'house', 'lot'].includes(wordAt(toks, i - 1))) continue;
    let j = i + 1;
    while (j < toks.length && j <= i + 4 && !isDigits(toks[j]) && ['is', 'number', 'numba', 'the', 'his', 'her', 'him', 'their', 'at', 'on', 'it', 'its', 'phone', 'cell', 'be', 'a', 'me', 'them'].includes(toks[j].w)) j++;
    const r = digitsFrom(toks, j);
    if (r.d.length >= 7 && r.d.length <= 15) { for (const k of r.at) toks[k].used = true; toks[i].used = true; return formatPhone(r.d); }
  }
  // Any run of 7 to 11 numbers not used for anything else (876 555 0199).
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].used || !isDigits(toks[i])) continue;
    if (['badge', 'claim', 'job', 'lot', 'house'].includes(wordAt(toks, i - 1))) continue;
    const r = digitsFrom(toks, i);
    if (r.d.length >= 7 && r.d.length <= 11) { for (const k of r.at) toks[k].used = true; return formatPhone(r.d); }
    i = Math.max(i, r.end - 1);
  }
  return null;
}

// ---------- names, places ----------
const NAME_STOP = new Set([...STOP, 'ran', 'run', 'gone', 'went', 'fled', 'disappeared', 'took', 'walked', 'nah', 'nuh', 'missing', 'away', 'with', 'at', 'on', 'in', 'the', 'di', 'car', 'vehicle', 'van', 'truck', 'here', 'there', 'not', 'unknown', 'absent', 'left', 'said', 'say', 'says',
  'from', 'for', 'a', 'an', 'of', 'tell', 'told', 'wants', 'want', 'will', 'has', 'have', 'had', 'did', 'does', 'can', 'cant', 'couldnt', 'isnt', 'wasnt', 'dont', 'didnt']);
const NAME_LEAD = new Set(['is', 'was', 'name', 'names', 'named', 'called', 'the', 'di', 'a', 'mister', 'by']);
function readName(toks, j) {
  while (j < toks.length && NAME_LEAD.has(toks[j].w) && !/^[A-Z]/.test(toks[j].o === 'A' ? '' : toks[j].o.replace(/^(Mister|Name|Named|Called|By|The|Is|Was)$/, ''))) j++;
  const words = [];
  const at = [];
  for (; j < toks.length && words.length < 4; j++) {
    const t = toks[j];
    if (t.used || t.num || /\d/.test(t.w) || NAME_STOP.has(t.w) || MAKES[t.w]) break;
    if (!/^[a-z']+$/.test(t.w) && !['mr', 'mrs', 'ms', 'miss', 'dr'].includes(t.w)) break;
    words.push(t.o);
    at.push(j);
    if (t.brk) break;
  }
  if (!words.length) return null;
  if (words.length === 1 && ['mr', 'mrs', 'ms', 'miss', 'dr', 'mister'].includes(words[0].toLowerCase())) return null;
  return { name: titleCase(words.map((w) => w.replace(/^mr$/i, 'Mr').replace(/^mrs$/i, 'Mrs').replace(/^ms$/i, 'Ms'))), at };
}

function findOwner(toks) {
  const text = toks.map((t) => t.w).join(' ');
  const noOwner = /\b(no owner|owner (ran|run|gone|left|went|fled|disappeared|took off|walked off|nah deh|nuh deh|not around)|(nobody|no one|no body) (with|inna|in) (the |di )?(car|vehicle|van|truck)|owner (is |was )?(not|nowhere) (here|there|around|present|on scene|on the scene)|owner (unknown|absent|not known)|abandoned|nobody (was )?(there|here|around)|no one (was )?(there|here|around)|no driver)\b/.test(text);
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].w;
    let j = -1;
    if (['owner', 'owners', 'driver', 'drivers', 'customer', 'customers', 'client'].includes(w)) j = i + 1;
    else if (w === 'belongs' && wordAt(toks, i + 1) === 'to') j = i + 2;
    else if (w === 'owned' && wordAt(toks, i + 1) === 'by') j = i + 2;
    else if (['him', 'her', 'his', 'she', 'he', 'their'].includes(w) && wordAt(toks, i + 1) === 'name') j = i + 2;
    else if (w === 'name' && ['is', 'named'].includes(wordAt(toks, i + 1)) && i === 0) j = i + 2;
    if (j < 0 || toks[i].used) continue;
    if (['tow', 'truck', 'the'].includes(wordAt(toks, i - 1)) && wordAt(toks, i - 1) !== 'the' && w === 'driver') continue; // "tow truck driver"
    if (['not', 'unknown', 'absent', 'nowhere'].includes(wordAt(toks, j)) || (wordAt(toks, j) === 'is' && ['not', 'nowhere', 'unknown', 'absent'].includes(wordAt(toks, j + 1)))) continue;
    const r = readName(toks, j);
    if (r) { toks[i].used = true; for (const k of r.at) toks[k].used = true; return { name: r.name, noOwner: false }; }
  }
  return { name: null, noOwner };
}

const PLACE_STOP = new Set([...STOP, 'he', 'she', 'it', 'they', 'him', 'her', 'we', 'i', 'cause', 'because', 'cuz', 'where', 'when', 'by', 'for', 'about', 'around', 'yesterday', 'tonight',
  'this', 'morning', 'evening', 'afternoon', 'minutes', 'mins', 'ago', 'unu', 'mek', 'fi', 'got', 'had', 'has', 'have', 'did', 'will', 'would', 'should', 'could']);
const PLACE_LEAD = new Set(['the', 'di', 'a', 'inna', 'down', 'up', 'over', 'out', 'at', 'by', 'in', 'on', 'pon', 'round', 'near', 'side']);
const PLACE_MOVE_STOP = new Set(['go', 'going', 'goin', 'gone', 'heading', 'headed', 'take', 'taking', 'tek', 'carry', 'carrying', 'tow', 'towing', 'drop', 'dropping', 'bring', 'bringing', 'deliver', 'delivering', 'need', 'needs', 'seized', 'impounded', 'crashed']);
function readPlace(toks, j, { stopAtTo = true } = {}) {
  // Skip "down a", "up at", "the".
  let lead = 0;
  while (j < toks.length && PLACE_LEAD.has(toks[j].w) && lead < 3) {
    if (['near', 'by', 'side'].includes(toks[j].w)) break; // keep "near the market" / "by the plaza"
    j++; lead++;
  }
  const words = [];
  const at = [];
  for (; j < toks.length && words.length < 7; j++) {
    const t = toks[j];
    if (t.used || (stopAtTo && t.w === 'to') || PLACE_STOP.has(t.w)) {
      if (t.w === 'no' && wordAt(toks, j + 1) !== 'key' && wordAt(toks, j + 1) !== 'keys' && wordAt(toks, j + 1) !== 'plate' && wordAt(toks, j + 1) !== 'plates' && wordAt(toks, j + 1) !== 'owner') { /* fine */ } else break;
    }
    if (t.w === 'and' || (t.w === 'the' && wordAt(toks, j + 1) === 'owner')) break;
    if (words.length && PLACE_MOVE_STOP.has(t.w)) break;
    if (words.length && (COLOURS.includes(t.w) && (MAKES[wordAt(toks, j + 1)] || MODEL_INDEX.has(wordAt(toks, j + 1))))) break;
    if (MAKES[t.w] && words.length) break;
    words.push(t.said || t.o);
    at.push(j);
    if (t.brk) break;
  }
  while (words.length && ['the', 'di', 'a', 'please', 'now', 'today', 'right', 'there', 'here', 'area'].includes(words[words.length - 1].toLowerCase()) && words.length > 1) { words.pop(); at.pop(); }
  if (!words.length) return null;
  if (words.length === 1 && ['here', 'there', 'it', 'the'].includes(words[0].toLowerCase())) return null;
  return { place: titleCase(words), at, end: at[at.length - 1] + 1 };
}

// "crash on Hope Road", "broke down at the plaza", "stopped on Spanish Town Road": where it was picked up.
const PICKUP_AFTER = new Set(['crash', 'crashed', 'accident', 'collision', 'wreck', 'wrecked', 'stopped', 'stop', 'down', 'parked', 'abandoned', 'impounded', 'seized', 'over',
  'flipped', 'overturned', 'happened', 'located', 'sitting', 'stuck', 'stranded', 'job', 'car', 'vehicle', 'it', 'lick', 'licked', 'smash', 'smashed', 'pickup', 'is', 'up', 'there']);
const MOVE_VERBS = new Set(['going', 'go', 'goin', 'gone', 'heading', 'headed', 'take', 'taking', 'took', 'tek', 'carry', 'carrying', 'carried', 'bring', 'bringing', 'brought',
  'tow', 'towing', 'towed', 'drop', 'dropping', 'dropped', 'haul', 'hauling', 'move', 'moving', 'send', 'sending', 'it', 'deliver', 'delivering', 'back', 'straight', 'off',
  'reach', 'run', 'running', 'leave', 'leaving', 'put']);
const NOT_A_DROP = new Set(['belongs', 'belong', 'talk', 'talked', 'spoke', 'speak', 'next', 'want', 'wants', 'need', 'needs', 'needed', 'has', 'have', 'had', 'used', 'got', 'due', 'close',
  'according', 'listen', 'said', 'say', 'says', 'went', 'up']);

function findPlaces(toks) {
  let pickup = null;
  let drop = null;
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].w;
    if (toks[i].used) continue;
    // pickup: "from X", "pick up at X", "picked up from X", "pickup is X", "location is X", "collect at X"
    let pj = -1;
    if (w === 'from' && !['away', 'calling', 'call', 'officer', 'police'].includes(wordAt(toks, i - 1)) && !['the'].includes(wordAt(toks, i + 1)) || (w === 'from' && wordAt(toks, i + 1) === 'the' && !['owner', 'police', 'driver', 'insurance'].includes(wordAt(toks, i + 2)))) pj = i + 1;
    else if ((w === 'pick' || w === 'picked' || w === 'picking' || w === 'collect' || w === 'collected' || w === 'collecting') && ['up', 'it'].includes(wordAt(toks, i + 1))) {
      pj = i + 2;
      if (wordAt(toks, pj) === 'up') pj++;
      if (['at', 'from', 'on', 'in', 'by'].includes(wordAt(toks, pj))) pj++;
    } else if (['on', 'at', 'in', 'along', 'pon', 'inna'].includes(w) && PICKUP_AFTER.has(wordAt(toks, i - 1)) && !['the'].includes(wordAt(toks, i + 1)) || (['on', 'at', 'in', 'along', 'pon'].includes(w) && PICKUP_AFTER.has(wordAt(toks, i - 1)) && wordAt(toks, i + 1) === 'the' && !['owner', 'police', 'pound', 'yard', 'way'].includes(wordAt(toks, i + 2)))) {
      pj = i + 1;
    } else if (['at', 'on'].includes(w) && i > 0 && (toks[i - 1].used || MODEL_INDEX.has(wordAt(toks, i - 1))) && toks[i + 1] && !toks[i + 1].used && /^[A-Z]/.test(toks[i + 1].o) && !['The'].includes(toks[i + 1].o)) {
      pj = i + 1; // "seized a red Honda Fit 2020 GT at Portmore Mall"
    } else if ((w === 'pickup' || (w === 'location' && wordAt(toks, i - 1) !== 'drop')) && ['is', 'at', 'from', 'in', 'on', 'location', 'place'].includes(wordAt(toks, i + 1))) {
      pj = i + 2;
      if (['is', 'at'].includes(wordAt(toks, pj))) pj++;
    }
    if (pj >= 0 && !pickup) {
      const r = readPlace(toks, pj);
      if (r) {
        pickup = r.place;
        toks[i].used = true;
        for (const k of r.at) toks[k].used = true;
        // "from X to Y": the drop-off follows.
        if (wordAt(toks, r.end) === 'to' && !drop) {
          const d = readPlace(toks, r.end + 1, { stopAtTo: true });
          if (d) { drop = d.place; toks[r.end].used = true; for (const k of d.at) toks[k].used = true; }
        }
        continue;
      }
    }
    // drop-off: "(going|take it|tek it go|tow it) to X", "drop it off at X", "drop-off is X", Jamaican "go a di pound"
    if (!drop) {
      let dj = -1;
      if (w === 'to' && !NOT_A_DROP.has(wordAt(toks, i - 1)) && (MOVE_VERBS.has(wordAt(toks, i - 1)) || MOVE_VERBS.has(wordAt(toks, i - 2)) || ['pound', 'yard', 'impound'].some((p) => toks.slice(i + 1, i + 5).some((t) => t.w === p)))) dj = i + 1;
      else if ((w === 'dropoff' || (w === 'drop' && wordAt(toks, i + 1) === 'off')) && ['at', 'is', 'to', 'in', 'off'].includes(wordAt(toks, i + (w === 'drop' ? 2 : 1)))) dj = i + (w === 'drop' ? 3 : 2);
      else if (w === 'drop' && wordAt(toks, i + 1) === 'it' && ['at', 'to', 'off'].includes(wordAt(toks, i + 2))) dj = i + (wordAt(toks, i + 3) === 'at' || wordAt(toks, i + 3) === 'to' ? 4 : 3);
      else if (w === 'a' && ['go', 'gone', 'going', 'goin', 'carry', 'tek'].includes(wordAt(toks, i - 1)) && toks[i + 1]) dj = i + 1; // Jamaican "go a di pound"
      else if (w === 'taken' && wordAt(toks, i + 1) === 'to') dj = i + 2;
      else if (['go', 'gone'].includes(w) && ['it', 'carry', 'tek', 'take', 'fi'].includes(wordAt(toks, i - 1)) && toks[i + 1] && !['to', 'a', 'back', 'home', 'now'].includes(wordAt(toks, i + 1))) dj = i + 1; // "carry it go our y
      if (dj >= 0) {
        if (wordAt(toks, dj) === 'off') dj++;
        if (['at', 'to'].includes(wordAt(toks, dj))) dj++;
        const r = readPlace(toks, dj);
        if (r) {
          drop = r.place; toks[i].used = true; for (const k of r.at) toks[k].used = true;
          // "Spanish Town to the pound": the words just before "to" are where it was picked up.
          if (!pickup && w === 'to') {
            const words = [];
            const at = [];
            for (let k = i - 1; k >= 0 && words.length < 5; k--) {
              const t = toks[k];
              if (t.used || PLACE_STOP.has(t.w) || MOVE_VERBS.has(t.w) || t.num || COLOURS.includes(t.w) || MAKES[t.w] || MODEL_INDEX.has(t.w) || (t.brk && k !== i - 1)) break;
              words.unshift(t.said || t.o); at.unshift(k);
            }
            while (words.length && PLACE_LEAD.has(words[0].toLowerCase())) { words.shift(); at.shift(); }
            if (words.length) { pickup = titleCase(words); for (const k of at) toks[k].used = true; }
          }
        }
      }
    }
  }
  return { pickup, drop };
}

// ---------- the car ----------
function findCar(toks) {
  let make = null;
  let model = null;
  const tryModel = (i, forMake) => {
    for (let n = 3; n >= 1; n--) {
      const span = toks.slice(i, i + n);
      if (span.length < n || span.some((t) => t.used)) continue;
      let k = key(span.map((t) => t.w).join(''));
      k = MODEL_ALIAS[k] ? key(MODEL_ALIAS[k]) : k;
      const hits = MODEL_INDEX.get(k);
      if (!hits) continue;
      const hit = (forMake && hits.find((h) => h.make === forMake)) || (!forMake && hits.length === 1 && SOLO_MODELS.has(k) ? hits[0] : null);
      if (hit) return { ...hit, n };
    }
    return null;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.used) continue;
    let mk = MAKES[t.w];
    let n = 1;
    if (!mk && t.w === 'land' && wordAt(toks, i + 1) === 'rover') { mk = 'Land Rover'; n = 2; }
    if (!mk && t.w === 'range' && wordAt(toks, i + 1) === 'rover') { make = 'Land Rover'; model = 'Range Rover'; t.used = true; toks[i + 1].used = true; break; }
    if (!mk && t.w === 'mercedes' && wordAt(toks, i + 1) === 'benz') { mk = 'Mercedes-Benz'; n = 2; }
    if (!mk && t.w === 'b' && wordAt(toks, i + 1) === 'm' && wordAt(toks, i + 2) === 'w') { mk = 'BMW'; n = 3; }
    if (!mk && t.w === 'v' && wordAt(toks, i + 1) === 'w') { mk = 'Volkswagen'; n = 2; }
    if (!mk) continue;
    if (mk === 'Jeep' && make) continue;
    make = mk;
    for (let k = 0; k < n; k++) toks[i + k].used = true;
    const m = tryModel(i + n, mk);
    if (m) { model = m.model; for (let k = 0; k < m.n; k++) toks[i + n + k].used = true; break; }
    // An unknown model word straight after the make ("Toyota Sai", "Honda Vamos").
    const nx = toks[i + n];
    if (nx && !nx.used && /^[a-z0-9-]{2,12}$/.test(nx.w) && !STOP.has(nx.w) && !COMMON.has(nx.w) && !COLOURS.includes(nx.w) && !BODY[nx.w] && !PLATE_KEYS.includes(nx.w)
      && !MAKES[nx.w] && !['from', 'with', 'plate', 'car', 'going', 'that', 'which', 'who', 'motor', 'vehicle', 'pickup'].includes(nx.w) && !nx.num) {
      model = /\d/.test(nx.o) ? nx.o.toUpperCase() : titleCase([nx.o]);
      nx.used = true;
    }
    break;
  }
  if (!make) {
    for (let i = 0; i < toks.length; i++) {
      const m = tryModel(i, null);
      if (m) { make = m.make; model = m.model; for (let k = 0; k < m.n; k++) toks[i + k].used = true; break; }
    }
  }
  return { make, model };
}

function findColour(toks) {
  // "colour is red" first, then the first colour word not used for a name or place.
  for (let i = 0; i < toks.length; i++) {
    if (['colour', 'color'].includes(toks[i].w)) {
      let j = i + 1;
      while (['is', 'was', 'a', 'kind', 'of'].includes(wordAt(toks, j))) j++;
      for (const c of COLOURS) {
        const parts = c.split(' ');
        if (phrase(toks, j, parts)) { for (let k = 0; k < parts.length; k++) toks[j + k].used = true; toks[i].used = true; return titleCase(parts); }
      }
    }
  }
  for (let i = 0; i < toks.length; i++) {
    for (const c of COLOURS) {
      const parts = c.split(' ');
      if (phrase(toks, i, parts) && !toks.slice(i, i + parts.length).some((t) => t.used)) {
        for (let k = 0; k < parts.length; k++) toks[i + k].used = true;
        return titleCase(parts.map((p) => (p === 'gray' ? 'grey' : p)));
      }
    }
  }
  return null;
}

// ---------- kind of job, extras, police and crash details ----------
const IMPOUND_WORDS = { police: 2, cop: 2, cops: 2, officer: 2, constable: 2, corporal: 2, sergeant: 2, cpl: 2, sgt: 2, inspector: 2, impound: 3, impounded: 3, seized: 3,
  seize: 3, pound: 2, jcf: 2, traffic: 1, unlicensed: 1, uninsured: 1, abandoned: 1, unregistered: 1, warrant: 1, repo: 1, repossession: 1 };
const CRASH_WORDS = { crash: 3, crashed: 3, accident: 3, collision: 3, collided: 3, wreck: 3, wrecked: 3, smash: 2, smashed: 2, rollover: 3, flipped: 2, overturned: 2,
  hit: 1, licked: 1, lick: 1, bender: 2, totaled: 2, totalled: 2, writeoff: 2, insurance: 1, claim: 1, damaged: 1, mashup: 2, mash: 1, broke: 1, breakdown: 1 };
function findType(toks) {
  let imp = 0;
  let cr = 0;
  const text = toks.map((t) => t.w).join(' ');
  for (const t of toks) { imp += IMPOUND_WORDS[t.w] || 0; cr += CRASH_WORDS[t.w] || 0; }
  if (/\bno (insurance|licen[cs]e|registration|fitness)\b|\bexpired\b|\billegal(ly)? park/.test(text)) imp += 2;
  if (/\bran (off|into)\b|\bjumped the curb\b|\bmash up\b|\bbuck up\b|\boff the road\b/.test(text)) cr += 2;
  if (/\binsurance (company|is)\b/.test(text)) cr += 1;
  if (imp === cr) return null;
  if (Math.max(imp, cr) < 2) return null;
  return imp > cr ? 'impound' : 'crash';
}

const NEG = new Set(['no', 'not', 'without', 'didnt', 'dont', 'doesnt', 'never', 'nah', 'neva', 'never']);
function negated(toks, i) {
  for (let k = Math.max(0, i - 3); k < i; k++) if (NEG.has(toks[k].w) && !(toks[k].w === 'no' && ['key', 'keys'].includes(wordAt(toks, k + 1)))) return true;
  return false;
}
function findExtras(toks, extrasList) {
  const out = {};
  const text = toks.map((t) => t.w).join(' ');
  const codes = new Set(extrasList.map((e) => e.code));
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].w;
    if (codes.has('winching') && /^winch(ed|ing|es)?$/.test(w)) out.winching = !negated(toks, i);
  }
  if (codes.has('no_key')) {
    if (/\bkeys? (is |are |was |were |got )?(locked|lock) (in|inside)|\blocked (the |his |her |their |di )?keys? (in|inside)/.test(text)) out.no_key = true;
    if (/\b(no keys?|without (the |any )?keys?|keys? (is |are |was |were )?(missing|lost|gone)|lost (the |his |her |their )?keys?|cant find (the |his |her )?keys?|no key fi|dolly|dollies|on dollies|locked up)\b/.test(text)) out.no_key = true;
    if (out.no_key === undefined && /\b(has|have|got|had|with) (the |its )?keys?\b|\bkeys? (is |are )?(in it|inside|in the car|here)\b/.test(text) && !/\blocked\b/.test(text)) out.no_key = false;
  }
  if (codes.has('after_hours') && /\bafter ?hours?\b|\bafterhours\b|\blate (night|nite)\b|\bmidnight\b|\bmiddle of the night\b|\bovernight\b|\bnight (job|call|tow)\b/.test(text)) out.after_hours = !/\b(not|no|isnt|nt) after ?hours?\b/.test(text);
  // The company's own extras, by their name ("Flatbed", "Waiting time").
  for (const e of extrasList) {
    if (['winching', 'no_key', 'after_hours'].includes(e.code)) continue;
    const words = String(e.label || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((x) => x.length > 2);
    if (!words.length) continue;
    const re = new RegExp(`\\b${words.join('\\s+')}\\b`);
    const m = re.exec(text);
    if (m) {
      const before = text.slice(0, m.index).trim().split(' ').slice(-2);
      out[e.code] = !before.some((b) => NEG.has(b));
    }
  }
  return out;
}

const REASON_RULES = [
  [/\bno insurance\b|\buninsured\b|\binsurance (expired|run out|ran out)\b/, 'No insurance'],
  [/\b(expired|no) (licen[cs]e|registration|reg)\b|\b(licen[cs]e|registration) (expired|run out|ran out)\b|\bno fitness\b|\bfitness (expired|run out)\b/, 'Expired licence or registration'],
  [/\bunlicen[cs]ed\b|\bno driver'?s? licen[cs]e\b|\bdriving without a licen[cs]e\b/, 'Unlicensed driver'],
  [/\babandoned\b/, 'Abandoned'],
  [/\billegal(ly)? park(ed|ing)?\b|\bno parking\b|\bparked illegal/, 'Illegal parking'],
  [/\bnot (road ?worthy|fit)\b|\bunroadworthy\b|\bnot fit for the road\b/, 'Not fit for the road'],
  [/\bevidence\b/, 'Evidence hold'],
];

function findPolice(toks) {
  const text = toks.map((t) => t.w).join(' ');
  const out = {};
  for (const [re, r] of REASON_RULES) if (re.test(text)) { out.reason = r; break; }
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].w;
    if (w === 'badge' || (w === 'regimental' && wordAt(toks, i + 1) === 'number')) {
      let j = i + 1;
      while (['number', 'no', 'num', 'is', 'hash'].includes(wordAt(toks, j))) j++;
      const r = digitsFrom(toks, j);
      if (r.d.length >= 2 && r.d.length <= 8) { out.badge_no = r.d; toks[i].used = true; for (const k of r.at) toks[k].used = true; }
    }
    const RANK = { officer: 'Officer', constable: 'Constable', const: 'Constable', corporal: 'Cpl', cpl: 'Cpl', sergeant: 'Sgt', sgt: 'Sgt', inspector: 'Inspector', detective: 'Detective', deputy: 'Deputy', trooper: 'Trooper' };
    if (RANK[w] && !out.officer_name) {
      let j = i + 1;
      if (wordAt(toks, j) === 'name' || wordAt(toks, j) === 'is' || wordAt(toks, j) === 'named') j++;
      const r = readName(toks, j);
      if (r && r.at.length <= 2) { out.officer_name = `${RANK[w]} ${r.name}`; toks[i].used = true; for (const k of r.at) toks[k].used = true; }
    }
    if (w === 'station' && wordAt(toks, i - 1) === 'police' && !out.police_station) {
      const words = [];
      for (let k = i - 2; k >= 0 && words.length < 3; k--) {
        const t = toks[k];
        if (t.used || STOP.has(t.w) || COMMON.has(t.w) || t.num) break;
        words.unshift(t.o);
      }
      if (words.length) out.police_station = `${titleCase(words)} Police Station`;
    }
  }
  return out;
}

function findInsurance(toks) {
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].w !== 'insurance' && toks[i].w !== 'insurer' && toks[i].w !== 'insured') continue;
    let j = i + 1;
    while (['company', 'is', 'with', 'by', 'was', 'the', 'its'].includes(wordAt(toks, j))) j++;
    if (toks[i].w === 'insured' && wordAt(toks, i + 1) !== 'with' && wordAt(toks, i + 1) !== 'by') continue;
    const words = [];
    for (; j < toks.length && words.length < 3; j++) {
      const t = toks[j];
      if (t.used || STOP.has(t.w) || t.num || ['from', 'at', 'the', 'claim'].includes(t.w)) break;
      words.push(t.o);
      if (t.brk) break;
    }
    if (words.length) { toks[i].used = true; return titleCase(words.map((w) => (/^(icwi|bcic|jn|gk|usaa|geico)$/i.test(w) ? w.toUpperCase() : w))); }
  }
  return null;
}

function findClaim(toks) {
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].w !== 'claim') continue;
    let j = i + 1;
    while (['number', 'no', 'num', 'is', 'hash'].includes(wordAt(toks, j))) j++;
    const r = readPlate(toks, j); // a claim number is letters and numbers, said like a plate
    if (r && /\d/.test(r.plate)) { toks[i].used = true; for (const k of r.at) toks[k].used = true; return r.plate.replace(/\s/g, ''); }
  }
  return null;
}

/** Match a spoken drop-off ("the pound", "Spanish Town pound", "our yard") to the company's own places. */
function matchPlace(spoken, places, type) {
  if (!spoken) return null;
  const s = spoken.toLowerCase();
  const exact = (places || []).find((p) => String(p.name).toLowerCase().replace(/^the /, '') === s.replace(/^(the|di) /, ''));
  if (exact) return exact.name;
  const words = s.split(/\s+/).filter((w) => !['the', 'di', 'our', 'we', 'a', 'police'].includes(w));
  let best = null;
  let bestScore = 0;
  for (const p of places || []) {
    const pw = String(p.name).toLowerCase().split(/\s+/);
    const score = words.filter((w) => w.length > 2 && pw.includes(w) && !['pound', 'yard', 'lot'].includes(w)).length;
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (best) return best.name;
  const generic = /^(the |our |di |police |impound )*(pound|yard|impound|impound lot|impound yard|tow yard|lot|base|compound)$/.test(s);
  if (generic) {
    const want = /yard|base|compound/.test(s) && !/impound/.test(s) ? 'yard' : (/pound|impound|lot/.test(s) ? 'pound' : null);
    const list = (places || []).filter((p) => p.kind === want);
    if (list.length === 1) return list[0].name;
    if (want === 'pound' && type === 'impound' && (places || []).filter((p) => p.kind === 'pound').length === 0) return null;
  }
  return spoken;
}

/**
 * Read a spoken job. `ctx` has the company's extras ([{ code, label }]) and places ([{ name, kind }]).
 * Returns { type, fields: { plate, make, model, colour, ... }, extras: { code: true|false }, no_owner, found: [names of boxes filled] }.
 */
export function parseSpeech(text, ctx = {}) {
  const toks = tokenize(text);
  const fields = {};
  const plate = findPlate(toks);
  const noPlate = /\bno (licen[cs]e |number )?plates?\b|\bwithout (a |any )?(licen[cs]e )?plates?\b|\bplates? (missing|gone|off)\b/.test(toks.map((t) => t.w).join(' '));
  const police = findPolice(toks);
  const phone = findPhone(toks);
  const owner = findOwner(toks);
  const insurance = findInsurance(toks);
  const claim = findClaim(toks);
  const { pickup, drop } = findPlaces(toks);
  const car = findCar(toks);
  const colour = findColour(toks);
  const type = findType(toks) || null;
  const extras = findExtras(toks, ctx.extras || [{ code: 'winching' }, { code: 'no_key' }, { code: 'after_hours' }]);

  if (plate) fields.plate = plate;
  if (car.make) fields.make = car.make;
  if (car.model) fields.model = car.model;
  if (colour) fields.colour = colour;
  if (!plate && noPlate) {
    let body = null;
    for (const t of toks) if (BODY[t.w]) { body = BODY[t.w]; break; }
    fields.vehicle_desc = [colour, car.make, car.model, body && !(car.make && body === 'car') ? body : (car.make ? null : 'vehicle'), 'no plates'].filter(Boolean).join(' ').replace(/^./, (c) => c.toUpperCase());
  }
  if (owner.name) fields.owner_name = owner.name;
  if (phone) fields.owner_phone = phone;
  if (pickup) fields.pickup_location = pickup;
  const t = type || ctx.type || null;
  let typeOut = type;
  if (drop) {
    const placeName = matchPlace(drop, ctx.places, t);
    if (placeName) {
      let kind = t;
      if (!kind) {
        const known = (ctx.places || []).find((p) => p.name === placeName);
        const low = drop.toLowerCase();
        if ((known && known.kind === 'pound') || /\b(pound|impound)\b/.test(low)) kind = 'impound';
        else if ((known && known.kind === 'yard') || /\b(yard|body ?shop|garage|mechanic|dealer|dealership|workshop|shop|repair)\b/.test(low)) kind = 'crash';
        if (kind) typeOut = kind; // a pound means police job; a yard or body shop means a crash
      }
      if (kind === 'crash') fields.taken_to = placeName;
      else if (kind === 'impound') fields.pound_name = placeName;
      else { fields.taken_to = placeName; fields.pound_name = placeName; } // the type the driver picks decides which one is kept
    }
  }
  Object.assign(fields, police);
  if (insurance) fields.insurance_company = insurance;
  if (claim) fields.claim_no = claim;
  // Police details only belong on a police job; insurance only on a crash.
  if (t === 'crash') { delete fields.officer_name; delete fields.badge_no; delete fields.police_station; if (fields.reason) delete fields.reason; }
  if (t === 'impound') { delete fields.insurance_company; delete fields.claim_no; }
  return {
    type: typeOut,
    fields,
    extras,
    no_owner: !owner.name && !phone && owner.noOwner,
    found: Object.keys(fields),
  };
}

/** Of several things the phone may have heard, the one that reads best (fills the most boxes). */
export function bestOf(alternatives, ctx) {
  let best = null;
  for (const a of alternatives) {
    if (!a || !String(a).trim()) continue;
    const r = parseSpeech(a, ctx);
    const score = r.found.length + Object.keys(r.extras).length * 0.5 + (r.type ? 0.5 : 0) + (r.fields.plate ? 1 : 0);
    if (!best || score > best.score) best = { text: a, result: r, score };
  }
  return best;
}

/**
 * Join the pieces a recogniser hands back. Some phones repeat the whole sentence so far in each piece
 * ("Toyota", "Toyota Corolla", "Toyota Corolla plate"); keep the longest version instead of adding them up.
 */
export function joinPieces(pieces) {
  const out = [];
  for (const raw of pieces) {
    const p = String(raw || '').trim();
    if (!p) continue;
    const last = out[out.length - 1];
    if (last && p.toLowerCase().startsWith(last.toLowerCase())) { out[out.length - 1] = p; continue; }
    if (last && last.toLowerCase().startsWith(p.toLowerCase())) continue;
    // "Toyota Corolla plate" then "plate 1234 HJ": the second piece starts with the end of the first.
    // Only a word overlap counts, and never one made only of numbers, so "one two" then "two three" keeps both twos.
    if (last) {
      const a = last.split(/\s+/);
      const b = p.split(/\s+/);
      let cut = 0;
      for (let n = Math.min(a.length, b.length - 1); n >= 1; n--) {
        const tail = a.slice(-n).join(' ').toLowerCase();
        if (tail === b.slice(0, n).join(' ').toLowerCase() && /[a-z]{3,}/.test(tail) && !/^(one|two|three|four|five|six|seven|eight|nine|zero|oh|double|triple)( |$)/.test(tail)) { cut = n; break; }
      }
      if (cut) { out.push(b.slice(cut).join(' ')); continue; }
    }
    out.push(p);
  }
  return out.join(' ');
}

export const _test = { tokenize, formatPlate, formatPhone };
