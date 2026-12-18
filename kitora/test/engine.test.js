import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, SAFETY_LINE } from '../public/shared/menu-ai.js';
import { DEMO } from '../src/lib/demo.js';

// Build the demo menu in the same shape the server sends.
let id = 1;
const sections = [], dishes = [];
DEMO.sections.forEach(([name, list], si) => {
  sections.push({ id: si + 1, name });
  for (const [n, description, price_cents, ingredients, tags, featured] of list) dishes.push({ id: id++, section_id: si + 1, name: n, description, price_cents, ingredients, tags, featured, available: 1 });
});
const menu = { restaurant: { name: 'The Copper Pot' }, sections, dishes, popular: [] };
const names = (r) => r.dishes.map((i) => dishes.find((d) => d.id === i).name);
const ask = (q, ctx) => answer(q, menu, ctx);

test('"what type of chicken do you have" shows only the chicken', () => {
  const r = ask('What type of chicken do you have?');
  assert.equal(r.intent, 'search');
  assert.deepEqual(names(r).sort(), ['Chicken Alfredo', 'Jerk Chicken', 'Lemon Herb Chicken', 'Southern Fried Chicken'].sort());
});

test('special request: chicken that is not fried', () => {
  const r = ask("I want chicken that's not fried");
  assert.ok(!names(r).includes('Southern Fried Chicken'));
  assert.ok(!names(r).includes('Kids Chicken Strips'));
  assert.ok(names(r).includes('Jerk Chicken') && names(r).includes('Lemon Herb Chicken'));
});

test('allergy: a named dish that lists nuts says so, with the ingredient', () => {
  const r = ask('Does the rum cake have nuts?');
  assert.equal(r.intent, 'allergy');
  assert.match(r.text, /Rum Cake: yes, it lists walnut/);
  assert.ok(r.text.includes(SAFETY_LINE));
});

test('allergy: a dish without nuts in its ingredients is reported as not listing them', () => {
  const r = ask('does the jerk chicken contain nuts');
  assert.match(r.text, /Jerk Chicken: it doesn't list any nuts/);
});

test('allergy: never guesses when the kitchen has not listed ingredients', () => {
  const r = ask('Is there gluten in the soup of the day?');
  assert.match(r.text, /Soup of the Day: the kitchen hasn't listed its ingredients yet/);
});

test('allergy: whole-menu dairy question splits clear, has dairy, and unknown', () => {
  const r = ask("I'm lactose intolerant, what can I eat?");
  assert.equal(r.intent, 'allergy');
  const clear = names(r);
  for (const bad of ['Chicken Alfredo', 'Classic Cheeseburger', 'Veggie Rasta Pasta', 'Mango Smoothie', 'Southern Fried Chicken']) assert.ok(!clear.includes(bad), bad);
  assert.ok(clear.includes('Jerk Chicken') && clear.includes('Mango Sorbet'));
  assert.match(r.text, /DO list dairy: .*Chicken Alfredo/);
  assert.match(r.text, /ask your server about: Soup of the Day/);
});

test('allergy: coconut is flagged for a nut question', () => {
  const r = ask('any nut free starters?');
  assert.match(r.text, /Coconut Shrimp has coconut/);
});

test('shellfish question flags the shrimp', () => {
  const r = ask('I have a shellfish allergy');
  assert.match(r.text, /DO list shellfish: Coconut Shrimp/);
});

test('ordering in words adds to the tray with quantities', () => {
  const r = ask("I'll have the jerk chicken and two mango smoothies");
  assert.equal(r.intent, 'order');
  const add = Object.fromEntries(r.add.map((a) => [dishes.find((d) => d.id === a.dish_id).name, a.qty]));
  assert.deepEqual(add, { 'Jerk Chicken': 1, 'Mango Smoothie': 2 });
});

test('kitchen notes like "less salt" are picked up', () => {
  const r = ask('Can I get the oxtail stew, less salt please');
  assert.equal(r.intent, 'order');
  assert.deepEqual(r.notes, ['less salt']);
});

test('recommendation suggests a featured dish in the "what do you think about our..." style', () => {
  const r = ask("I don't know what to get");
  assert.equal(r.intent, 'recommend');
  assert.match(r.text, /^What do you think about our /);
});

test('vegetarian only shows dishes the ingredients show have no meat', () => {
  const r = ask('vegetarian options?');
  const n = names(r);
  assert.ok(n.includes('Ital Stew') && n.includes('Garden Salad'));
  assert.ok(!n.some((x) => /Chicken|Burger|Salmon|Oxtail|Shrimp|Calamari|Ribs|Tacos/.test(x)), n.join(', '));
  assert.ok(!n.includes('Soup of the Day'));
});

test('a section by another word: drinks / something to drink', () => {
  assert.deepEqual(names(ask('what drinks do you have')).sort(), ['Fresh Lemonade', 'Fresh Sorrel', 'Mango Smoothie']);
  assert.deepEqual(names(ask('show me the appetizers')).length, 4);
});

test('greets returning diners by name, and "same as last time" refills the tray', () => {
  assert.match(ask('hi', { name: 'Susan' }).text, /^Hi Susan!/);
  const r = ask('same as last time', { lastOrderDishIds: [5] });
  assert.deepEqual(r.add, [{ dish_id: 5, qty: 1 }]);
});

test('asking for the bill', () => {
  assert.equal(ask('can we get the bill please').intent, 'bill');
});

test('a count or a please with a dish is an order; a question is not', () => {
  const r = ask('two mango smoothies please');
  assert.equal(r.intent, 'order');
  assert.deepEqual(r.add.map((a) => a.qty), [2]);
  assert.equal(ask('1 jerk chicken').intent, 'order');
  assert.notEqual(ask('two mango smoothies?').intent, 'order');
  assert.notEqual(ask('is the jerk chicken spicy please').intent, 'order');
});
