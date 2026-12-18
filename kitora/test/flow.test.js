import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, scheduled, OWNER, KITCHEN, DAY } from './helpers.js';

const device = () => 'dev-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
async function scan(env, opts = {}) {
  const r = await call(env, 'POST', '/api/r/demo/start', { body: { table: opts.table || '3', device: opts.device, invite: opts.invite } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
async function signUp(env, s, over = {}) {
  return call(env, 'POST', '/api/r/demo/signup', { body: { visit_id: s.visit_id, name: 'Susan Brown', phone: '(212) 555-0101', email: 'susan@example.com', bday_month: 12, bday_day: 28, consent: true, offer_id: s.menu.offers[0].id, ...over } });
}

test('scan: first screen data has the restaurant, the menu with ingredients, and three free treats', async () => {
  const env = makeEnv();
  const s = await scan(env, { device: device() });
  assert.equal(s.menu.restaurant.name, 'The Copper Pot');
  assert.equal(s.menu.offers.length, 3);
  assert.ok(s.menu.dishes.length >= 20);
  assert.equal(s.diner, null);
  assert.match(s.consent_text, /Reply STOP/);
});

test('sign-up gives a one-time code valid 21 days, recognises the diner next scan, and holds the welcome text', async () => {
  const env = makeEnv();
  const dev = device();
  const s = await scan(env, { device: dev });
  const r = await signUp(env, s, { device: dev });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.code.code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  assert.equal(r.data.code.reward, 'A fresh-baked muffin');
  assert.equal(r.data.code.expires_at - env.__now, 21 * DAY);
  const texts = env.DB.raw.prepare('SELECT * FROM texts').all();
  assert.equal(texts.length, 1);
  assert.equal(texts[0].status, 'held');
  // Next day, same phone: greeted by name, visit counted, friend offer unlocked on the second visit.
  env.__now += DAY;
  const s2 = await scan(env, { device: dev });
  assert.equal(s2.diner.first_name, 'Susan');
  assert.equal(s2.diner.visits, 2);
  assert.equal(s2.diner.codes.length, 1);
  assert.match(s2.diner.invite_url, /^https:\/\/kitora\.test\/r\/demo\/i\//);
});

test('sign-up checks the form and needs no texting consent to get the treat', async () => {
  const env = makeEnv();
  const s = await scan(env, {});
  const bad = await signUp(env, s, { phone: '123', bday_month: 2, bday_day: 31 });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.errors.phone && bad.data.errors.birthday);
  const ok = await signUp(env, s, { consent: false, phone: '3105550100' });
  assert.equal(ok.status, 201);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM texts').get().n, 0, 'no consent, no texts');
});

test('a number that is already signed up gets no second treat and sees nothing of that person', async () => {
  const env = makeEnv();
  const s = await scan(env, { device: device() });
  await signUp(env, s);
  const other = await scan(env, { device: device() });
  const r = await signUp(env, other, { name: 'Someone Else' });
  assert.equal(r.status, 200);
  assert.equal(r.data.already, true);
  assert.equal(r.data.diner, null);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM codes').get().n, 1);
});

test('chat answers from the menu, order goes to the kitchen, kitchen moves it, the phone sees "ready"', async () => {
  const env = makeEnv();
  const s = await scan(env, { table: '5' });
  const c = await call(env, 'POST', '/api/r/demo/chat', { body: { visit_id: s.visit_id, message: 'does the rum cake have nuts?' } });
  assert.match(c.data.text, /walnut/);
  const jerk = s.menu.dishes.find((d) => d.name === 'Jerk Chicken');
  const o = await call(env, 'POST', '/api/r/demo/order', { body: { visit_id: s.visit_id, table: '5', client_ref: 'ref-12345678', items: [{ dish_id: jerk.id, qty: 2, price_cents: 1 }], note: 'less salt' } });
  assert.equal(o.status, 201);
  assert.equal(o.data.order.total_cents, 2 * 1695, 'price comes from the menu, not the phone');
  assert.equal(o.data.order.number, 1);
  const again = await call(env, 'POST', '/api/r/demo/order', { body: { visit_id: s.visit_id, table: '5', client_ref: 'ref-12345678', items: [{ dish_id: jerk.id, qty: 2 }] } });
  assert.equal(again.data.order.id, o.data.order.id, 'a retry after being offline does not double the order');
  const k = await call(env, 'GET', '/api/kitchen/orders', KITCHEN);
  assert.equal(k.data.orders.length, 1);
  assert.equal(k.data.orders[0].table, '5');
  assert.equal(k.data.orders[0].note, 'less salt');
  await call(env, 'POST', `/api/kitchen/orders/${o.data.order.id}/status`, { ...KITCHEN, body: { status: 'cooking' } });
  await call(env, 'POST', `/api/kitchen/orders/${o.data.order.id}/status`, { ...KITCHEN, body: { status: 'ready' } });
  const v = await call(env, 'GET', `/api/r/demo/visit/${s.visit_id}`);
  assert.equal(v.data.orders[0].status, 'ready');
  const chats = await call(env, 'GET', '/api/owner/chats', OWNER);
  assert.equal(chats.data.chat.length, 2);
});

test('"get the bill" alerts the owner, then rating 4-5 sends to Google and 1-3 goes privately to the owner', async () => {
  const env = makeEnv();
  const s = await scan(env, { table: '3' });
  await call(env, 'POST', '/api/r/demo/bill', { body: { visit_id: s.visit_id } });
  await call(env, 'POST', '/api/r/demo/bill', { body: { visit_id: s.visit_id } });
  const ov = await call(env, 'GET', '/api/owner/overview', OWNER);
  assert.deepEqual(ov.data.bills.map((b) => b.table_no), ['3'], 'one alert, even if tapped twice');
  await call(env, 'POST', `/api/owner/bills/${ov.data.bills[0].id}/done`, OWNER);
  assert.equal((await call(env, 'GET', '/api/owner/bills', OWNER)).data.bills.length, 0);
  const good = await call(env, 'POST', '/api/r/demo/rating', { body: { visit_id: s.visit_id, stars: 5 } });
  assert.match(good.data.google_url, /^https:\/\//);
  const s2 = await scan(env, { table: '4' });
  const bad = await call(env, 'POST', '/api/r/demo/rating', { body: { visit_id: s2.visit_id, stars: 2, comment: 'Food was cold' } });
  assert.equal(bad.data.google_url, null);
  const ratings = (await call(env, 'GET', '/api/owner/ratings', OWNER)).data.ratings;
  assert.equal(ratings.find((x) => x.stars === 2).comment, 'Food was cold');
});

test('codes: owner checks a code, marks it used once; a friend who came through an invite link earns the inviter a bigger reward', async () => {
  const env = makeEnv();
  const ana = await scan(env, { device: device() });
  const a = await signUp(env, ana, { name: 'Ana Lee', phone: '6465550111' });
  const inviteToken = a.data.diner.invite_url.split('/i/')[1];
  const friendScan = await scan(env, { device: device(), invite: inviteToken });
  assert.equal(friendScan.inviter, 'Ana');
  const f = await signUp(env, friendScan, { name: 'Ben Cole', phone: '6465550222', invite: inviteToken });
  const check = await call(env, 'POST', '/api/owner/codes/check', { ...OWNER, body: { code: f.data.code.code.toLowerCase().replace('-', ' ') } });
  assert.equal(check.status, 200);
  assert.equal(check.data.code.diner, 'Ben Cole');
  assert.equal(check.data.code.status, 'ready');
  const used = await call(env, 'POST', `/api/owner/codes/${check.data.code.id}/use`, OWNER);
  assert.equal(used.status, 200);
  assert.equal(used.data.friend_reward.to, 'Ana Lee');
  const twice = await call(env, 'POST', `/api/owner/codes/${check.data.code.id}/use`, OWNER);
  assert.equal(twice.status, 409);
  const anaCodes = env.DB.raw.prepare("SELECT * FROM codes WHERE kind = 'friend'").all();
  assert.equal(anaCodes.length, 1);
  assert.match(anaCodes[0].reward, /free main course/);
  const cust = (await call(env, 'GET', '/api/owner/customers', OWNER)).data.customers;
  assert.equal(cust.find((c) => c.name === 'Ana Lee').friends_brought, 1);
});

test('nightly jobs: one 7-day extension two days before expiry, then it runs out on day 29', async () => {
  const env = makeEnv();
  const s = await scan(env, {});
  const r = await signUp(env, s, { bday_month: 6, bday_day: 1 });
  env.__now += 19 * DAY + 3600000;
  assert.equal((await scheduled(env)).extended, 1);
  assert.equal((await scheduled(env)).extended, 0, 'only once');
  const c = env.DB.raw.prepare('SELECT * FROM codes').get();
  assert.equal(c.expires_at - r.data.code.expires_at, 7 * DAY);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM texts WHERE kind = 'extension'").get().n, 1);
  env.__now = c.expires_at + 1;
  const check = await call(env, 'POST', '/api/owner/codes/check', { ...OWNER, body: { code: r.data.code.code } });
  assert.equal(check.data.code.status, 'expired');
  assert.equal((await call(env, 'POST', `/api/owner/codes/${c.id}/use`, OWNER)).status, 409);
});

test('birthday: a text a week before with a birthday code, and a follow-up 3 days before if they have not come in', async () => {
  const env = makeEnv(); // Dec 14
  const s = await scan(env, {});
  await signUp(env, s, { bday_month: 12, bday_day: 21 });
  const r1 = await scheduled(env);
  assert.equal(r1.birthday, 1);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM codes WHERE kind = 'birthday'").get().n, 1);
  env.__now += 4 * DAY;
  await scheduled(env);
  const kinds = env.DB.raw.prepare('SELECT kind FROM texts ORDER BY id').all().map((t) => t.kind);
  assert.deepEqual(kinds, ['welcome', 'birthday_week', 'birthday_followup']);
  await scheduled(env);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM texts').get().n, 3, 'no repeats');
});

test('owner edits the menu; the assistant only uses ingredients the owner typed', async () => {
  const env = makeEnv();
  const menu = (await call(env, 'GET', '/api/owner/menu', OWNER)).data;
  const sec = menu.sections[0].id;
  const add = await call(env, 'POST', '/api/owner/dishes', { ...OWNER, body: { section_id: sec, name: 'Peanut Punch', price: '6.50', ingredients: 'peanut butter, milk, nutmeg', tags: 'drink' } });
  assert.equal(add.status, 201);
  assert.equal(add.data.dish.price_cents, 650);
  const s = await scan(env, {});
  const c = await call(env, 'POST', '/api/r/demo/chat', { body: { visit_id: s.visit_id, message: 'does the peanut punch have nuts' } });
  assert.match(c.data.text, /Peanut Punch: yes, it lists peanut/);
  await call(env, 'PATCH', `/api/owner/dishes/${add.data.dish.id}`, { ...OWNER, body: { available: false } });
  const after = (await call(env, 'GET', '/api/r/demo/menu')).data;
  assert.ok(!after.dishes.some((d) => d.name === 'Peanut Punch'), 'sold-out dishes leave the diner menu');
});

test('links are private: wrong owner or kitchen key is refused; admin makes a new restaurant with its own links', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'GET', '/api/owner/overview', { headers: { 'x-key': 'wrong-key-123456' } })).status, 401);
  assert.equal((await call(env, 'GET', '/api/kitchen/orders', OWNER)).status, 401);
  assert.equal((await call(env, 'GET', '/api/admin/restaurants', OWNER)).status, 401);
  const r = await call(env, 'POST', '/api/admin/restaurants', { headers: { 'x-key': env.ADMIN_KEY }, body: { name: "Mama's Kitchen", sample_menu: true } });
  assert.equal(r.status, 201);
  const ownerKey = r.data.links.owner.split('#key=')[1];
  const ov = await call(env, 'GET', '/api/owner/overview', { headers: { 'x-key': ownerKey } });
  assert.equal(ov.data.restaurant.name, "Mama's Kitchen");
  assert.equal(ov.data.restaurant.setup_done, false);
  const list = await call(env, 'GET', '/api/admin/restaurants', { headers: { 'x-key': env.ADMIN_KEY } });
  assert.ok(list.data.restaurants.some((x) => x.slug === 'mamas-kitchen'));
});

test('pages are served with strict security headers and no mention of where the business is based', async () => {
  const env = makeEnv();
  for (const p of ['/', '/r/demo', '/r/demo/i/abc123', '/owner', '/kitchen', '/admin']) {
    const r = await call(env, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.doesNotMatch(r.data, /jamaica/i, p);
  }
});
