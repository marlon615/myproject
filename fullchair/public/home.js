// Landing page: sign up and log in. Already signed in? Go straight to the app.
import { h, mount, api, field, input, select, busy, registerSW } from '/common.js';

const box = document.getElementById('auth');

const TRADES = [
  ['barber', 'Barber'], ['hair', 'Hairdresser / stylist'], ['makeup', 'Makeup artist'], ['hair_makeup', 'Hair and makeup'],
  ['nails', 'Nails'], ['lashes', 'Lashes and brows'], ['other', 'Something else'],
];
const CURRENCIES = [['JMD', 'J$ Jamaican dollar'], ['USD', 'US$ US dollar'], ['CAD', 'C$ Canadian dollar'], ['GBP', '£ Pound'], ['TTD', 'TT$ Trinidad dollar'], ['BBD', 'Bds$ Barbados dollar'], ['XCD', 'EC$ East Caribbean dollar'], ['EUR', '€ Euro']];

function show(mode) {
  box.classList.remove('hidden');
  const err = h('div.err.hidden');
  const fail = (e) => { err.textContent = e.message; err.classList.remove('hidden'); };
  if (mode === 'signup') {
    const f = {
      business_name: input({ autocomplete: 'organization', placeholder: 'e.g. Sharp Cuts Barbershop', required: true }),
      trade: select(TRADES, 'barber'),
      phone: input({ type: 'tel', autocomplete: 'tel', placeholder: '876 555 1234', required: true }),
      email: input({ type: 'email', autocomplete: 'email', placeholder: 'you@example.com', required: true }),
      password: input({ type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters', minlength: 8, required: true }),
      currency: select(CURRENCIES, 'JMD'),
    };
    const btn = h('button.btn.primary.block', { type: 'submit' }, 'Create my account');
    const form = h('form.card.stack', {
      onsubmit: (e) => {
        e.preventDefault();
        err.classList.add('hidden');
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        busy(btn, async () => {
          try {
            await api('POST', '/api/auth/signup', {
              business_name: f.business_name.value, trade: f.trade.value, phone: f.phone.value, email: f.email.value,
              password: f.password.value, currency: f.currency.value, timezone: tz,
            });
            location.href = '/app#/welcome';
          } catch (e) { fail(e); }
        });
      },
    },
    h('h2', 'Start your free 14 days'),
    h('p.muted.small', 'Set up takes two minutes. Your starter service menu and hours are ready for you to change.'),
    field('Business name', f.business_name), field('What you do', f.trade),
    field('Your WhatsApp number', f.phone, 'Clients see this to reach you. Include the country code if you are outside Jamaica.'),
    field('Email', f.email), field('Password', f.password), field('Money shown in', f.currency),
    err, btn,
    h('p.small.muted.center', 'Have an account? ', h('a', { href: '#login', onclick: (e) => { e.preventDefault(); show('login'); } }, 'Log in')));
    mount(box, form);
  } else {
    const email = input({ type: 'email', autocomplete: 'email', required: true });
    const password = input({ type: 'password', autocomplete: 'current-password', required: true });
    const btn = h('button.btn.primary.block', { type: 'submit' }, 'Log in');
    mount(box, h('form.card.stack', {
      onsubmit: (e) => {
        e.preventDefault();
        err.classList.add('hidden');
        busy(btn, async () => {
          try {
            await api('POST', '/api/auth/login', { email: email.value, password: password.value });
            location.href = '/app';
          } catch (e) { fail(e); }
        });
      },
    },
    h('h2', 'Welcome back'), field('Email', email), field('Password', password), err, btn,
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
