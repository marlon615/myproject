// Landing page: sign up and log in, each on one screen. Already signed in? Go straight to the app.
import { h, mount, api, field, input, select, busy, registerSW, toCents } from '/common.js';
import { COUNTRIES, DEFAULT_COUNTRY, CURRENCY_SYMBOL, country, phoneExample } from '/countries.js';

const box = document.getElementById('auth');

// Service suggestions. Durations are only defaults; prices are always the barber's own.
const STARTERS = [['Haircut', 45], ['Haircut and beard', 60], ['Beard trim', 20], ['Kids cut', 30], ['Lineup', 15]];

const detectedZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

/** The country this phone seems to be in, from its time zone. Falls back to the US. */
function guessCountry() {
  const z = detectedZone();
  const hit = COUNTRIES.find((c) => c.zones.includes(z));
  return hit ? hit.code : DEFAULT_COUNTRY;
}

const countryOptions = () => COUNTRIES.map((c) => [c.code, `${c.name} (+${c.dial})`]);

function serviceRow(name = '', duration = 30, symbol = '$') {
  const nameIn = input({ value: name, placeholder: 'Service', maxlength: 60, 'aria-label': 'Service name' });
  const priceIn = input({ type: 'text', inputmode: 'decimal', placeholder: 'Price', 'aria-label': `Price for ${name || 'this service'}` });
  const sym = h('span.price-sym', symbol);
  const row = h('div.svc-row', nameIn, h('div.price-in', sym, priceIn),
    h('button.btn.ghost.xs', { type: 'button', 'aria-label': 'Remove service', onclick: () => row.remove() }, '✕'));
  row._read = () => ({ name: nameIn.value.trim(), duration_min: duration, price_cents: priceIn.value.trim() === '' ? null : toCents(priceIn.value) });
  row._sym = sym;
  return row;
}

function show(mode) {
  box.classList.remove('hidden');
  const err = h('div.err.hidden');
  const fail = (e) => { err.textContent = e.message; err.classList.remove('hidden'); err.scrollIntoView({ block: 'center' }); };
  if (mode === 'signup') {
    const start = guessCountry();
    const f = {
      country: select(countryOptions(), start),
      business_name: input({ autocomplete: 'organization', placeholder: 'e.g. Sharp Cuts Barbershop', required: true, maxlength: 60 }),
      phone: input({ type: 'tel', autocomplete: 'tel', placeholder: phoneExample(start), required: true }),
      location: input({ autocomplete: 'street-address', placeholder: 'e.g. 120 Main Street, Brooklyn, NY', required: true, maxlength: 120 }),
      password: input({ type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters', minlength: 8, required: true }),
    };
    const symbolFor = (code) => CURRENCY_SYMBOL[country(code).currency] || '$';
    const rows = h('div.svc-list', ...STARTERS.map(([n, d]) => serviceRow(n, d, symbolFor(start))));
    const addBtn = h('button.btn.ghost.sm', { type: 'button', onclick: () => { const r = serviceRow('', 30, symbolFor(f.country.value)); rows.append(r); r.querySelector('input').focus(); } }, '+ Add a service');
    f.country.addEventListener('change', () => {
      f.phone.placeholder = phoneExample(f.country.value);
      for (const r of rows.children) r._sym.textContent = symbolFor(f.country.value);
    });
    const btn = h('button.btn.primary.block', { type: 'submit' }, 'Create my account');
    const form = h('form.card.stack', {
      onsubmit: (e) => {
        e.preventDefault();
        err.classList.add('hidden');
        const services = [...rows.children].map((r) => r._read()).filter((s) => s.name || s.price_cents !== null);
        if (!services.some((s) => s.name && s.price_cents > 0)) { fail(new Error('Add a price to at least one service. Leave a price blank to skip that service.')); return; }
        busy(btn, async () => {
          try {
            await api('POST', '/api/auth/signup', {
              country: f.country.value, business_name: f.business_name.value, phone: f.phone.value, location: f.location.value,
              services, password: f.password.value, timezone: detectedZone(),
            });
            location.href = '/app#/welcome';
          } catch (e) { fail(e); }
        });
      },
    },
    h('h2', 'Start your free 14 days'),
    h('p.muted.small', 'One screen and you are ready. You can change anything later.'),
    field('Country', f.country),
    field('Business name', f.business_name),
    field('WhatsApp number', f.phone, 'Clients use this to reach you. You also log in with it.'),
    field('Shop address', f.location, 'Shown to clients on your booking page and receipts.'),
    h('div.field', h('span', 'Your services and prices'),
      h('p.small.muted', 'Set your own prices. Leave a price blank to skip that service.'), rows, addBtn),
    field('Password', f.password),
    err, btn,
    h('p.small.muted.center', 'By signing up you agree to the ', h('a', { href: '/terms' }, 'Terms'), ' and ', h('a', { href: '/privacy' }, 'Privacy'), '.'),
    h('p.small.muted.center', 'Have an account? ', h('a', { href: '#login', onclick: (e) => { e.preventDefault(); show('login'); } }, 'Log in')));
    mount(box, form);
  } else {
    const start = guessCountry();
    const ctry = select(countryOptions(), start);
    const login = input({ type: 'tel', autocomplete: 'username', placeholder: phoneExample(start), required: true });
    ctry.addEventListener('change', () => { login.placeholder = phoneExample(ctry.value); });
    const password = input({ type: 'password', autocomplete: 'current-password', required: true });
    const btn = h('button.btn.primary.block', { type: 'submit' }, 'Log in');
    mount(box, h('form.card.stack', {
      onsubmit: (e) => {
        e.preventDefault();
        err.classList.add('hidden');
        busy(btn, async () => {
          try {
            await api('POST', '/api/auth/login', { login: login.value, country: ctry.value, password: password.value });
            location.href = '/app';
          } catch (e) { fail(e); }
        });
      },
    },
    h('h2', 'Welcome back'), field('Country', ctry),
    field('WhatsApp number', login, 'Or the email on your account, if you added one.'),
    field('Password', password), err, btn,
    h('p.small.muted.center', 'Forgot your password? Message us on WhatsApp and we will reset it for you.'),
    h('p.small.muted.center', 'New here? ', h('a', { href: '#signup', onclick: (e) => { e.preventDefault(); show('signup'); } }, 'Start free'))));
  }
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.querySelectorAll('[data-auth]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); show(a.dataset.auth); }));
if (location.hash === '#signup' || location.hash === '#login') show(location.hash.slice(1));

// Signed in already (for example opened from the home screen icon)? Open the app.
api('GET', '/api/me').then(() => { location.replace('/app'); }).catch(() => {});
registerSW();
