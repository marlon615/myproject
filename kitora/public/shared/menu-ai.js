// The menu assistant's brain. Plain JavaScript with no outside calls, so it runs on the server and,
// when the restaurant's internet drops, right on the diner's phone with the menu it already has.
//
// The one hard rule: food and allergy answers come ONLY from the ingredients the owner typed in.
// If a dish has no ingredients listed, the assistant says it can't tell and sends them to their server.

const STOP = new Set('a an and are any anything as at be but by can could do does dish dishes don\'t eat food for from get give got have having he her here how i i\'d i\'ll i\'m if in into is it it\'s just like look looking me menu more my no not of on one or our please show some something that the them there these they this to today tonight up us want was we what what\'s whats which with without would you your yours really very much maybe also got want wanna gonna'.split(' '));

// Allergy groups. A dish "lists" a group when one of these words is in its ingredients.
export const ALLERGENS = {
  nuts: { label: 'nuts', ask: ['nut', 'nuts', 'tree nut', 'tree nuts', 'nut allergy'], words: ['nut', 'peanut', 'almond', 'cashew', 'walnut', 'pecan', 'hazelnut', 'pistachio', 'macadamia', 'brazil nut', 'pine nut', 'praline', 'marzipan', 'nutella'] },
  peanuts: { label: 'peanuts', ask: ['peanut', 'peanuts', 'groundnut'], words: ['peanut', 'groundnut', 'peanut butter'] },
  dairy: { label: 'dairy', ask: ['dairy', 'milk', 'lactose', 'cheese', 'butter', 'cream'], words: ['milk', 'cheese', 'butter', 'cream', 'yogurt', 'yoghurt', 'parmesan', 'mozzarella', 'cheddar', 'ghee', 'whey', 'condensed milk', 'evaporated milk', 'buttermilk', 'custard', 'ice cream', 'feta', 'ricotta'] },
  gluten: { label: 'gluten', ask: ['gluten', 'wheat', 'celiac', 'coeliac', 'flour'], words: ['wheat', 'flour', 'bread', 'breadcrumb', 'breadcrumbs', 'pasta', 'barley', 'rye', 'semolina', 'couscous', 'bun', 'dough', 'pastry', 'crust', 'batter', 'noodle', 'noodles', 'cracker', 'biscuit', 'dumpling', 'dumplings', 'roti', 'tortilla', 'malt'] },
  egg: { label: 'egg', ask: ['egg', 'eggs'], words: ['egg', 'eggs', 'mayonnaise', 'mayo', 'aioli', 'meringue'] },
  shellfish: { label: 'shellfish', ask: ['shellfish', 'seafood', 'shrimp', 'prawn', 'lobster', 'crab'], words: ['shrimp', 'prawn', 'lobster', 'crab', 'crayfish', 'scallop', 'clam', 'mussel', 'oyster', 'conch'] },
  fish: { label: 'fish', ask: ['fish', 'seafood'], words: ['fish', 'salmon', 'tuna', 'cod', 'snapper', 'tilapia', 'mahi', 'anchovy', 'saltfish', 'sardine', 'mackerel', 'kingfish', 'grouper', 'escovitch'] },
  soy: { label: 'soy', ask: ['soy', 'soya'], words: ['soy', 'soya', 'tofu', 'edamame', 'soybean', 'miso'] },
  sesame: { label: 'sesame', ask: ['sesame'], words: ['sesame', 'tahini'] },
  pork: { label: 'pork', ask: ['pork', 'pig', 'bacon', 'ham'], words: ['pork', 'bacon', 'ham', 'lard', 'prosciutto', 'pepperoni', 'chorizo'] },
};
const MEAT = ['squid', 'calamari', 'octopus', 'chicken', 'beef', 'pork', 'bacon', 'ham', 'lamb', 'goat', 'mutton', 'turkey', 'oxtail', 'duck', 'sausage', 'veal', 'steak', 'lard', 'gelatin', 'anchovy', 'fish sauce', ...ALLERGENS.fish.words, ...ALLERGENS.shellfish.words];
const ANIMAL = [...MEAT, ...ALLERGENS.dairy.words, ...ALLERGENS.egg.words, 'honey'];

const SECTION_SYNONYMS = {
  drink: ['drink', 'drinks', 'beverage', 'beverages', 'juice', 'juices', 'smoothie', 'thirsty', 'soda'],
  dessert: ['dessert', 'desserts', 'sweet', 'sweets', 'cake', 'pudding'],
  starter: ['starter', 'starters', 'appetizer', 'appetizers', 'appetiser', 'small plates', 'snack', 'snacks', 'side', 'sides'],
  main: ['main', 'mains', 'entree', 'entrees', 'dinner', 'lunch', 'plates'],
  salad: ['salad', 'salads'],
  soup: ['soup', 'soups'],
  kids: ['kids', 'kid', 'children', 'child'],
  breakfast: ['breakfast', 'brunch'],
};

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1 };

export const SAFETY_LINE = "I only go by the ingredients the kitchen entered. If it's a serious allergy, please also tell your server so the kitchen can double-check.";

const low = (s) => String(s || '').toLowerCase();
const words = (s) => low(s).replace(/[^a-z0-9'\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
const stem = (w) => { let x = w.replace(/'s$/, ''); if (x.length > 3) x = x.replace(/s$/, ''); if (x.length > 3) x = x.replace(/e$/, ''); return x.replace(/y$/, 'i'); };
const NEG = /\b(not|no|nothing|without|isn'?t|non)[\s-]+(?:too\s+)?([a-z]+)/g;
const stripNegated = (s) => low(s).replace(NEG, ' ');
const hasWord = (text, w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(e?s)?([^a-z]|$)`).test(low(text));
const listItems = (s) => String(s || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
const tagsOf = (d) => listItems(d.tags).map(low);
export const dollars = (c) => '$' + (Number(c || 0) / 100).toFixed(2).replace(/\.00$/, '');

function joinNames(names) {
  if (names.length <= 1) return names[0] || '';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** Which allergy groups does a dish's ingredient list mention, and with which words. */
export function allergensIn(dish, groupKeys = Object.keys(ALLERGENS)) {
  const found = {};
  const ing = low(dish.ingredients);
  if (!ing.trim()) return null; // nothing listed: unknown, never guess
  for (const g of groupKeys) {
    const hits = ALLERGENS[g].words.filter((w) => hasWord(ing, w));
    if (hits.length) found[g] = hits;
  }
  return found;
}

function askedGroups(msg) {
  const m = low(msg);
  const out = new Set();
  for (const [k, g] of Object.entries(ALLERGENS)) if (g.ask.some((w) => hasWord(m, w))) out.add(k);
  if (out.has('peanuts')) out.add('nuts');
  if (/sea ?food/.test(m)) { out.add('fish'); out.add('shellfish'); }
  return [...out];
}

function isVegetarian(d, vegan = false) {
  const t = tagsOf(d);
  if (vegan) { if (t.includes('vegan')) return true; } else if (t.includes('vegetarian') || t.includes('vegan')) return true;
  if (!low(d.ingredients).trim()) return null;
  return !(vegan ? ANIMAL : MEAT).some((w) => hasWord(d.ingredients, w));
}
const isFried = (d) => tagsOf(d).includes('fried') || /\bfried\b|\bfry\b|\bcrispy\b|\bbattered\b/.test(low(d.name + ' ' + d.description));
const isSpicy = (d) => tagsOf(d).some((t) => /spicy|hot/.test(t)) || /\bjerk\b|\bspicy\b|scotch bonnet|\bchil+i\b|hot pepper|pepper sauce|habanero|cayenne/.test(low(d.name + ' ' + d.description + ' ' + d.ingredients));

/** Dishes named in the message, best match first. */
export function mentionedDishes(msg, dishes) {
  const mw = new Set(words(stripNegated(msg)).map(stem));
  const counts = new Map();
  for (const d of dishes) for (const w of new Set(words(d.name).filter((x) => !STOP.has(x)).map(stem))) counts.set(w, (counts.get(w) || 0) + 1);
  const scored = [];
  for (const d of dishes) {
    const dw = [...new Set(words(d.name).filter((x) => !STOP.has(x)).map(stem))];
    if (!dw.length) continue;
    const hit = dw.filter((w) => mw.has(w));
    const score = hit.length / dw.length;
    const unique = hit.some((w) => counts.get(w) === 1 && w.length >= 4);
    if (score >= 0.6 || unique) scored.push({ d, score: score + (unique ? 0.3 : 0) + hit.length * 0.01 });
  }
  scored.sort((a, b) => b.score - a.score);
  // When one dish matches fully, drop weaker partial matches (e.g. "jerk chicken" vs "jerk pork").
  if (scored.length > 1 && scored[0].score >= 1) return scored.filter((s) => s.score >= scored[0].score - 0.05).map((s) => s.d);
  return scored.map((s) => s.d);
}

function sectionMatch(msg, sections) {
  const m = low(msg);
  const mw = new Set(words(m).map(stem));
  for (const s of sections) {
    const sw = words(s.name).filter((x) => !STOP.has(x)).map(stem);
    if (sw.length && sw.some((w) => mw.has(w))) return s;
    for (const syn of Object.values(SECTION_SYNONYMS)) {
      if (syn.some((w) => sw.includes(stem(w))) && syn.some((w) => hasWord(m, w))) return s;
    }
  }
  return null;
}

function kitchenNotes(msg) {
  const m = low(msg);
  const notes = [];
  const pats = [/\b(less|low|light|no|extra)\s+(salt|sugar|ice|pepper|spice|sauce|gravy|oil|cheese|onions?|garlic|butter|mayo)\b/g, /\b(no|without)\s+(onions?|tomato(?:es)?|cilantro|pepper|peppers|mushrooms?|pickles?|cheese|nuts|gravy|sauce|ice|sugar|salt)\b/g, /\b(sauce|dressing|gravy) on the side\b/g, /\bwell done\b|\bmedium rare\b|\bmedium well\b|\bextra (?:spicy|hot)\b|\bnot too (?:spicy|hot|salty|sweet)\b/g];
  for (const p of pats) for (const x of m.matchAll(p)) notes.push(x[0].replace(/^without /, 'no '));
  return [...new Set(notes)];
}

function parseFilters(msg) {
  const m = low(msg);
  const f = {};
  if (/\b(not|no|nothing|isn'?t|without|non)[\s-]+(fried|fry)\b|\bnot deep fried\b|\bgrilled\b|\bbaked\b|\bsteamed\b|\bhealthy\b|\bhealthier\b|\blight\b|\blighter\b/.test(m)) f.notFried = true;
  if (/\b(not|no|isn'?t|without|non)[\s-]+(spicy|hot|pepper)\b|\bmild\b/.test(m)) f.mild = true;
  else if (/\bspicy\b|\bhot\b|\bkick\b|\bpepper\b/.test(m)) f.spicy = true;
  if (/\bvegan\b|plant[\s-]based/.test(m)) f.vegan = true;
  else if (/\bvegetarian\b|\bveggie\b|\bno meat\b|\bmeat[\s-]?free\b/.test(m)) f.veg = true;
  if (/\bkids?\b|\bchild(ren)?\b|\btoddler\b/.test(m)) f.kids = true;
  const under = m.match(/\bunder\s*\$?\s*(\d+)/) || m.match(/\bless than\s*\$?\s*(\d+)/);
  if (under) f.maxCents = Number(under[1]) * 100;
  else if (/\bcheap\b|\bcheapest\b|\bbudget\b|\baffordable\b|\binexpensive\b/.test(m)) f.cheap = true;
  return f;
}

function applyFilters(list, f) {
  let out = list;
  if (f.notFried) out = out.filter((d) => !isFried(d));
  if (f.mild) out = out.filter((d) => !isSpicy(d));
  if (f.spicy) out = out.filter((d) => isSpicy(d));
  if (f.veg) out = out.filter((d) => isVegetarian(d) === true);
  if (f.vegan) out = out.filter((d) => isVegetarian(d, true) === true);
  if (f.kids) out = out.filter((d) => tagsOf(d).some((t) => /kid/.test(t)) || /kid/.test(low(d.section_name)));
  if (f.maxCents) out = out.filter((d) => d.price_cents <= f.maxCents);
  if (f.cheap) out = [...out].sort((a, b) => a.price_cents - b.price_cents).slice(0, 5);
  return out;
}
const filterWords = (f) => [f.notFried && 'not fried', f.mild && 'mild', f.spicy && 'spicy', f.veg && 'vegetarian', f.vegan && 'vegan', f.kids && 'for kids', f.maxCents && `under ${dollars(f.maxCents)}`, f.cheap && 'easy on the wallet'].filter(Boolean);

/** Words in the message that match something on the menu (chicken, pasta, mango...). */
function keywordDishes(msg, dishes) {
  const terms = words(stripNegated(msg)).filter((w) => !STOP.has(w) && w.length >= 3 && !/^(fried|fry|spicy|hot|mild|grilled|baked|healthy|light|cheap|vegetarian|veggie|vegan|kids?|recommend|suggest|best|good|nice|hungry|order|under|less|than|salt|sugar|need|options?|choices?|type|types|kind|kinds|allergy|allergic|please|thanks)$/.test(w));
  if (!terms.length) return { terms: [], list: [] };
  const hits = [];
  const used = [];
  for (const t of terms) {
    const st = stem(t);
    const match = dishes.filter((d) => words(`${d.name} ${d.description} ${d.ingredients} ${d.tags} ${d.section_name || ''}`).some((w) => stem(w) === st));
    if (match.length) { used.push(t); hits.push(...match); }
  }
  return { terms: used, list: [...new Map(hits.map((d) => [d.id, d])).values()] };
}

function pitch(d) {
  const why = d.description ? d.description.replace(/\.$/, '') + '.' : "It's one of our favorites.";
  return `What do you think about our ${d.name}? ${why} It's ${dollars(d.price_cents)}.`;
}

function pickSuggestion(list, menu, avoid = new Set()) {
  const pop = menu.popular || [];
  let pool = list.filter((d) => !avoid.has(d.id));
  const mains = pool.filter((d) => !/drink|beverage|dessert|sweet|juice|kid/i.test(d.section_name || ''));
  if (mains.length && new Set(pool.map((d) => d.section_id)).size > 1) pool = mains;
  return pool.find((d) => d.featured) || pool.find((d) => pop.includes(d.id)) || pool[0] || null;
}

function sectionChips(menu) {
  return menu.sections.filter((s) => menu.dishes.some((d) => d.section_id === s.id && d.available !== 0)).map((s) => s.name);
}

/**
 * Answer one message. menu = { restaurant: { name }, sections: [{id, name}], dishes: [...], popular: [ids] }.
 * ctx = { name, lastOrderDishIds: [] }. Returns { text, dishes: [ids], chips, add: [{dish_id, qty}], notes, intent }.
 */
export function answer(message, menu, ctx = {}) {
  const sections = menu.sections || [];
  const secName = new Map(sections.map((s) => [s.id, s.name]));
  const all = (menu.dishes || []).filter((d) => d.available !== 0).map((d) => ({ ...d, section_name: d.section_name || secName.get(d.section_id) || '' }));
  const msg = String(message || '').trim().slice(0, 500);
  const m = low(msg);
  const chips = sectionChips(menu);
  const out = (o) => ({ dishes: [], chips: [], add: [], notes: [], ...o, dishes: (o.dishes || []).slice(0, 12) });
  const restaurant = menu.restaurant?.name || 'us';

  if (!msg || /^(hi|hello|hey|good (morning|afternoon|evening)|yo|hiya|howdy)\b[!. ]*$/.test(m)) {
    const s = pickSuggestion(all, menu);
    return out({ intent: 'greet', text: `${ctx.name ? `Hi ${ctx.name}!` : 'Hi there!'} I'm the menu assistant at ${restaurant}. Ask me for anything, like "show me the chicken", "anything not fried?" or "anything without dairy?"${s ? `\n\n${pitch(s)}` : ''}`, dishes: s ? [s.id] : [], chips });
  }

  if (/\b(the )?(bill|check|cheque|pay|payment|tab)\b/.test(m) && !/\bpay(ing)? (for|attention)\b/.test(m) && !mentionedDishes(msg, all).length) {
    return out({ intent: 'bill', text: 'Of course. Tap "Get the bill" and your server will bring it over with the card machine.' });
  }
  if (/^(thanks|thank you|thx|ty|cheers|great|perfect|awesome|ok|okay|cool)\b[!. ]*$/.test(m)) {
    return out({ intent: 'thanks', text: "You're very welcome. I'm right here if you'd like anything else." });
  }

  const named = mentionedDishes(msg, all);
  const groups = askedGroups(msg);
  const allergyCue = /allerg|intoleran|contain|celiac|coeliac|\bfree\b|safe|\bany\b|\bhave\b|\bhas\b|\bwith\b|\bwithout\b|\bno\b|\?|cooked in|made with|can i eat|can't eat|cannot eat|\bavoid/.test(m);

  // 1. Allergy and "is there X in it" questions: answered from the owner's ingredients only.
  if (groups.length && allergyCue && !/^(i'?ll have|i want|can i (get|have)|order)\b/.test(m)) {
    const label = joinNames(groups.map((g) => ALLERGENS[g].label));
    const lines = [];
    if (named.length) {
      for (const d of named.slice(0, 4)) {
        const found = allergensIn(d, groups);
        if (found === null) lines.push(`${d.name}: the kitchen hasn't listed its ingredients yet, so I can't tell you. Please ask your server.`);
        else if (Object.keys(found).length) lines.push(`${d.name}: yes, it lists ${joinNames([...new Set(Object.values(found).flat())])} (${joinNames(Object.keys(found).map((g) => ALLERGENS[g].label))}).`);
        else lines.push(`${d.name}: it doesn't list any ${label} in its ingredients${groups.includes('nuts') && hasWord(d.ingredients, 'coconut') ? ', but it does have coconut, which some people with nut allergies avoid' : ''}.`);
      }
      return out({ intent: 'allergy', text: `${lines.join('\n')}\n\n${SAFETY_LINE}`, dishes: named.slice(0, 4).map((d) => d.id), safety: true });
    }
    let pool = all;
    const sec = sectionMatch(msg, sections);
    if (sec) pool = pool.filter((d) => d.section_id === sec.id);
    const kw = keywordDishes(msg.replace(new RegExp(groups.flatMap((g) => ALLERGENS[g].ask).join('|'), 'gi'), ' '), pool);
    if (kw.list.length && kw.list.length < pool.length) pool = kw.list;
    const flagged = [], clear = [], unknown = [];
    for (const d of pool) {
      const f = allergensIn(d, groups);
      if (f === null) unknown.push(d); else if (Object.keys(f).length) flagged.push(d); else clear.push(d);
    }
    let text = clear.length ? `These don't list any ${label} in their ingredients:` : `I couldn't find a dish that's clear of ${label} from the ingredients listed.`;
    if (flagged.length) text += `\n\nThese DO list ${label}: ${joinNames(flagged.map((d) => d.name))}.`;
    if (unknown.length) text += `\n\nNo ingredients listed yet, so please ask your server about: ${joinNames(unknown.map((d) => d.name))}.`;
    if (groups.includes('nuts')) { const coco = clear.filter((d) => hasWord(d.ingredients, 'coconut')); if (coco.length) text += `\n\n${joinNames(coco.map((d) => d.name))} ${coco.length > 1 ? 'have' : 'has'} coconut, which some people with nut allergies avoid.`; }
    return out({ intent: 'allergy', text: `${text}\n\n${SAFETY_LINE}`, dishes: clear.map((d) => d.id), safety: true });
  }

  // 2. "What's in the curry goat?"
  if (named.length && /what'?s in|what is in|ingredients?|made (of|with)|what comes (with|in)|tell me about|describe|how is .* (made|cooked)/.test(m)) {
    const d = named[0];
    const ing = listItems(d.ingredients);
    const text = ing.length ? `${d.name}${d.description ? `: ${d.description}` : ''}\n\nThe kitchen lists: ${ing.join(', ')}.` : `${d.name}${d.description ? `: ${d.description}` : ''}\n\nThe kitchen hasn't listed its ingredients yet, so for anything about allergies, please ask your server.`;
    return out({ intent: 'ingredients', text, dishes: [d.id] });
  }

  const notes = kitchenNotes(msg);

  // 3. Ordering in words: "I'll have the jerk chicken and two mango juices".
  const wantsToOrder = /\b(i'?ll have|i will have|i'?ll take|i want|i'?d like|i would like|can i (get|have)|could i (get|have)|give me|get me|let me (get|have)|order|add)\b/.test(m)
    // "two mango smoothies please", "1 jerk chicken": a count or a please with a dish, and not a question.
    || (named.length && !/\?\s*$/.test(m) && !/^(what|which|how|is|are|does|do|can|could|any)\b/.test(m) && (/^(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s/.test(m) || /\bplease[.!]?\s*$/.test(m)));
  if (/\b(same as last time|the usual|same again|what i had last time)\b/.test(m) && ctx.lastOrderDishIds?.length) {
    const ds = all.filter((d) => ctx.lastOrderDishIds.includes(d.id));
    if (ds.length) return out({ intent: 'order', text: `Lovely, I've put last time's order in your tray: ${joinNames(ds.map((d) => d.name))}. Tap "Send to kitchen" when you're ready.`, dishes: ds.map((d) => d.id), add: ds.map((d) => ({ dish_id: d.id, qty: 1 })), notes });
  }
  if (wantsToOrder && named.length) {
    const add = named.slice(0, 6).map((d) => {
      const first = stem(words(d.name).filter((x) => !STOP.has(x))[0] || '');
      const q = m.match(new RegExp(`\\b(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:x\\s+)?(?:of\\s+)?(?:the\\s+)?(?:[a-z]+\\s+){0,2}?${first}`));
      const qty = q ? (Number(q[1]) || NUMBERS[q[1]] || 1) : 1;
      return { dish_id: d.id, qty: Math.max(1, Math.min(20, qty)) };
    });
    const names = add.map((a) => { const d = named.find((x) => x.id === a.dish_id); return `${a.qty > 1 ? a.qty + ' x ' : ''}${d.name}`; });
    return out({ intent: 'order', text: `Great choice. I've added ${joinNames(names)} to your tray${notes.length ? `, with a note for the kitchen: ${notes.join(', ')}` : ''}. Tap "Send to kitchen" when you're ready.`, dishes: add.map((a) => a.dish_id), add, notes });
  }

  // 4. Search with special requests: section, keywords and filters together.
  const f = parseFilters(msg);
  const fw = filterWords(f);
  let sec = sectionMatch(stripNegated(msg), sections);
  if (sec && (f.veg || f.vegan) && /vegetarian|vegan|veggie/i.test(sec.name)) sec = null;
  let pool = sec ? all.filter((d) => d.section_id === sec.id) : all;
  const kw = keywordDishes(msg, pool);
  const recommend = /recommend|suggest|what'?s good|what is good|best|popular|favou?rite|special|don'?t know|not sure|can'?t decide|surprise me|help me (choose|pick|decide)|what should i/.test(m);
  if (kw.list.length) pool = kw.list;
  const hasFilter = fw.length > 0;
  const filtered = applyFilters(pool, f);

  if (recommend) {
    const base = (sec || kw.list.length || hasFilter) ? filtered : all;
    const s = pickSuggestion(base, menu);
    if (!s) return out({ intent: 'recommend', text: "I couldn't find a match for that one. Here's what we've got tonight. Tap a section to have a look.", chips });
    const second = pickSuggestion(base.filter((d) => d.id !== s.id && d.section_id === s.section_id), menu);
    return out({ intent: 'recommend', text: `${pitch(s)}${second ? `\n\nIf you'd like something different, the ${second.name} is lovely too.` : ''}${notes.length ? `\n\nI'll remember your note for the kitchen: ${notes.join(', ')}.` : ''}`, dishes: [s.id, ...(second ? [second.id] : [])], notes });
  }

  if (sec || kw.list.length || hasFilter || notes.length) {
    if (!filtered.length) {
      const what = [kw.terms.join(' '), sec?.name].filter(Boolean)[0] || 'dishes';
      return out({ intent: 'search', text: `I couldn't find ${fw.length ? `${what} that ${fw.length > 1 ? 'are' : 'is'} ${joinNames(fw)}` : what} on the menu right now. Here's what we do have. Tap a section to have a look.`, chips, notes });
    }
    const title = sec ? low(sec.name) : kw.terms.join(' ');
    let text = title ? `Here's what we have for ${title}${fw.length ? `, ${joinNames(fw)}` : ''} (${filtered.length}):` : `Here's what we have that's ${joinNames(fw)} (${filtered.length}):`;
    if (f.veg || f.vegan) text = text.replace(/ \((\d+)\):$/, ', going by the ingredients the kitchen listed ($1):');
    if (notes.length) text += `\n\nI'll add your note for the kitchen when you order: ${notes.join(', ')}.`;
    const s = filtered.length > 2 ? pickSuggestion(filtered, menu) : null;
    if (s) text += `\n\nIf you'd like my pick, go for the ${s.name}.`;
    return out({ intent: 'search', text, dishes: filtered.map((d) => d.id), notes });
  }

  if (named.length) {
    const d = named[0];
    return out({ intent: 'dish', text: `${d.name}${d.description ? `: ${d.description}` : ''} It's ${dollars(d.price_cents)}. Want me to add it to your order?`, dishes: named.slice(0, 3).map((x) => x.id) });
  }

  if (/\b(full |whole |the )?menu\b|\beverything\b|\ball (the )?(food|dishes)\b|\bwhat (do|have) you (have|got)\b/.test(m)) {
    return out({ intent: 'menu', text: 'Here are our sections. Tap one and I\'ll show you just that part of the menu.', chips });
  }

  return out({ intent: 'unknown', text: 'Sorry, I didn\'t quite catch that. You can ask me things like "show me the chicken", "anything not fried?", "what do you recommend?" or "anything without nuts?"', chips });
}
