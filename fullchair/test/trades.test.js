// FullChair is for anyone who works by appointment: the kind of work on sign-up, its services, and no barber-only words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, signup, services } from './helpers.js';
import { TRADES, tradeName, rebookWeeksFor } from '../public/trades.js';
import { handleFetch } from '../src/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = (f) => readFileSync(join(root, 'public', f), 'utf8');

test('the sign-up list has every kind of work asked for, plus Other, each with services and no prices', () => {
  const labels = TRADES.map((t) => t.label);
  for (const l of ['Barber', 'Hairstylist', 'Braider', 'Nail tech', 'Lash artist', 'Makeup artist', 'Tattoo artist', 'Massage therapist',
    'Personal trainer', 'Tutor', 'Cleaner', 'Doctor', 'Dentist', 'Therapist', 'Other (type your own)']) assert.ok(labels.includes(l), l);
  assert.equal(TRADES.at(-1).key, 'other');
  for (const t of TRADES) {
    assert.ok(t.starters.length >= 3, t.key);
    for (const [name, mins, weeks] of t.starters) {
      assert.ok(name && mins >= 5 && mins <= 720, `${t.key} ${name}`);
      assert.ok(weeks === null || (weeks >= 1 && weeks <= 52), `${t.key} ${name} weeks`);
    }
  }
});

test('sign up as a massage therapist: the kind of work is saved and services get its rebook times', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env, {
    trade: 'massage', services: [{ name: '60-minute massage', duration_min: 60, price_cents: 8000 }, { name: 'Couples massage', duration_min: 90, price_cents: 15000 }],
  });
  assert.equal(worker.trade, 'massage');
  assert.equal(tradeName(worker.trade, worker.trade_label), 'Massage therapist');
  const list = await services(env, client);
  assert.equal(list.find((s) => s.name === '60-minute massage').rebook_weeks, 4);
  assert.equal(list.find((s) => s.name === 'Couples massage').rebook_weeks, 4, 'a renamed or new service gets the usual gap for that work');
});

test('sign up as Other with your own words; Other with no words is refused', async () => {
  const env = makeEnv();
  const bad = await call(env, 'POST', '/api/auth/signup', { client: { ip: '10.9.9.1' }, body: {
    trade: 'other', trade_label: ' ', business_name: 'Paws Place', phone: '2125559911', password: 'correct-horse-9', country: 'US',
    location: '1 Main Street, Austin, TX', services: [{ name: 'Groom', duration_min: 60, price_cents: 5000 }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /kind of work/);
  const { client, worker } = await signup(env, { trade: 'other', trade_label: 'Dog groomer', services: [{ name: 'Full groom', duration_min: 90, price_cents: 6000 }] });
  assert.equal(worker.trade, 'other');
  assert.equal(worker.trade_label, 'Dog groomer');
  assert.equal(tradeName(worker.trade, worker.trade_label), 'Dog groomer');
  assert.equal((await services(env, client))[0].rebook_weeks, null, 'no rebook nudges unless the business sets them');
});

test('an unknown kind of work is refused, and it can be changed later in settings', async () => {
  const env = makeEnv();
  const bad = await call(env, 'POST', '/api/auth/signup', { client: { ip: '10.9.9.2' }, body: {
    trade: 'astronaut', business_name: 'Moon Co', phone: '2125559912', password: 'correct-horse-9', country: 'US',
    location: '1 Main Street, Austin, TX', services: [{ name: 'Trip', duration_min: 60, price_cents: 5000 }] } });
  assert.equal(bad.status, 400);
  const { client } = await signup(env, { trade: 'tutor' });
  const r = await call(env, 'PATCH', '/api/me', { client, body: { trade: 'other', trade_label: 'Music teacher' } });
  assert.ok(r.status < 300, JSON.stringify(r.data));
  const me = await call(env, 'GET', '/api/me', { client });
  assert.equal(me.data.worker.trade_label, 'Music teacher');
});

test('rebook times follow the kind of work', () => {
  assert.equal(rebookWeeksFor('Haircut', 'barber'), 3);
  assert.equal(rebookWeeksFor('Lash fill', 'lashes'), 2);
  assert.equal(rebookWeeksFor('Something new', 'trainer'), 1);
  assert.equal(rebookWeeksFor('Something new', 'doctor'), null);
  assert.equal(rebookWeeksFor('Something new', 'other'), null);
});

test('sign-up page: "What kind of work do you do?" comes first, United States is the default, and US$ has room', () => {
  const home = pub('home.js');
  const form = home.slice(home.indexOf("if (mode === 'signup')"), home.indexOf('} else {'));
  const fields = [...form.matchAll(/field\('([^']+)'/g)].map((m) => m[1]);
  assert.equal(fields[0], 'What kind of work do you do?');
  assert.match(form, /const start = DEFAULT_COUNTRY;/);
  assert.match(pub('countries.js'), /DEFAULT_COUNTRY = 'US'/);
  const css = pub('ui.css');
  const pad = Number(/\.price-in \.input \{ padding-left: (\d+)px/.exec(css)[1]);
  assert.ok(pad >= 44, 'room for "US$" before the price');
});

test('no barber-only words left in the app, booking page, owner page or website', async () => {
  const env = makeEnv();
  const strip = (s) => s.replace(/Full<b>Chair<\/b>|FullChair|fullchair/gi, '');
  const pages = ['/', '/terms', '/privacy'];
  for (const path of pages) {
    const res = await handleFetch(new Request('https://x.test' + path), env, { waitUntil() {} });
    const html = strip(await res.text());
    assert.doesNotMatch(html, /barber|haircut|\bchair\b|beard|stylists?\b/i, path);
  }
  // Screens: only words people see (code comments aside), and the kind-of-work list itself is allowed to say Barber.
  for (const f of ['app.js', 'book.js', 'owner.js', 'home.js', 'app.html', 'book.html', 'owner.html']) {
    let src;
    try { src = pub(f); } catch { continue; }
    const visible = strip(src).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    assert.doesNotMatch(visible, /barber|haircut|in the chair|the chair|beard/i, f);
  }
});
