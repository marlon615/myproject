// The front page: what Marlon Tow does, sign up (country picker, US first) and log in.
import { api, $, toast, registerSw } from './common.js';

const params = new URLSearchParams(location.search);
const next = (() => { const n = params.get('next') || '/app'; return n.startsWith('/app') ? n : '/app'; })();

function show(tab) {
  $('#auth').classList.remove('hidden');
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  $('#signup').classList.toggle('hidden', tab !== 'signup');
  $('#login').classList.toggle('hidden', tab !== 'login');
  $('#auth').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $(`#${tab} input`)?.focus(), 250);
}

let countries = [];
async function loadCountries() {
  try {
    const d = await api('GET', '/api/countries');
    countries = d.countries;
    $('#country').innerHTML = d.countries.map((c) => `<option value="${c.code}">${c.name}</option>`).join('');
    $('#country').value = d.default;
    $('#currency').innerHTML = d.currencies.map((c) => `<option>${c}</option>`).join('');
    pickCountry();
  } catch { /* the US default stays */ }
}
function pickCountry() {
  const c = countries.find((x) => x.code === $('#country').value);
  if (!c) return;
  $('#currency').value = c.currency;
  $('#unit').value = c.unit;
}

async function signup(e) {
  e.preventDefault();
  const f = e.target;
  const err = $('#s-err');
  err.textContent = '';
  const v = (n) => f.elements[n].value.trim();
  if (!v('company_name') || !v('name')) { err.textContent = 'Fill in your company name and your name.'; return; }
  if (!v('email').includes('@')) { err.textContent = 'Enter your email.'; return; }
  if (f.elements.password.value.length < 8) { err.textContent = 'Password needs 8 or more characters.'; return; }
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('POST', '/api/auth/signup', {
      company_name: v('company_name'), name: v('name'), country: v('country'), currency: v('currency'), unit: v('unit'),
      phone: v('phone') || null, email: v('email'), password: f.elements.password.value,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    location.href = '/app#/settings/prices';
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
}

async function login(e) {
  e.preventDefault();
  const f = e.target;
  const err = $('#l-err');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('POST', '/api/auth/login', { email: f.elements.email.value.trim(), password: f.elements.password.value });
    location.href = next;
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
}

async function start() {
  registerSw();
  $('#signup').onsubmit = signup;
  $('#login').onsubmit = login;
  $('#country').onchange = pickCountry;
  for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => show(b.dataset.tab);
  $('#cta').onclick = (e) => { e.preventDefault(); show('signup'); };
  $('#top-login').onclick = (e) => { e.preventDefault(); show('login'); };
  loadCountries();
  if (params.get('login') || location.hash === '#login') show('login');
  else if (location.hash === '#signup') show('signup');
  // Already signed in on this phone? Offer the app.
  if (!params.get('login')) {
    try {
      await api('GET', '/api/me');
      const a = $('#top-login');
      a.textContent = 'Open app';
      a.onclick = null;
      a.href = '/app';
      toast('You are signed in');
    } catch { /* not signed in */ }
  }
}
start();
