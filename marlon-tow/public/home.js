// The front page: what Marlon Tow does, sign up (country search box, US first) and log in.
import { api, $, toast, registerSw } from './common.js';
import { countriesForPicker, CURRENCIES, DEFAULT_COUNTRY } from './shared/countries.js';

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

// ---------- country: a type-to-search box (typing "J" shows Jamaica) ----------
const countries = countriesForPicker();
const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const ALIASES = { uk: 'GB', 'great britain': 'GB', england: 'GB', usa: 'US', america: 'US', 'united states of america': 'US', uae: 'AE' };
let picked = countries.find((c) => c.code === DEFAULT_COUNTRY) || countries[0];
let active = -1;
let shown = [];

/** Countries matching what was typed: names starting with it first, then a word starting with it, then anywhere. */
export function matchCountries(q, list = countries, limit = 8) {
  const f = fold(q);
  if (!f) return list.slice(0, limit);
  const alias = ALIASES[f];
  const scored = [];
  for (const c of list) {
    const n = fold(c.name);
    let score = -1;
    if (alias === c.code || f === c.code.toLowerCase()) score = 0;
    else if (n.startsWith(f)) score = 1;
    else if (n.split(/[\s,()-]+/).some((w) => w.startsWith(f))) score = 2;
    else if (n.includes(f)) score = 3;
    if (score >= 0) scored.push([score, c]);
  }
  return scored.sort((x, y) => x[0] - y[0] || x[1].name.localeCompare(y[1].name)).slice(0, limit).map((x) => x[1]);
}

function drawList(open) {
  const list = $('#country-list');
  const q = $('#country-q');
  if (!open) { list.classList.add('hidden'); q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); return; }
  shown = matchCountries(q.value === picked.name ? '' : q.value);
  list.innerHTML = shown.length
    ? shown.map((c, i) => `<li role="option" id="cty-${c.code}" data-code="${c.code}" class="${i === active ? 'on' : ''}" aria-selected="${c.code === picked.code}">${c.name}</li>`).join('')
    : '<li class="none" role="option" aria-disabled="true">No country matches</li>';
  list.classList.remove('hidden');
  q.setAttribute('aria-expanded', 'true');
  if (shown[active]) q.setAttribute('aria-activedescendant', `cty-${shown[active].code}`);
}

function choose(c) {
  if (!c) return;
  picked = c;
  $('#country').value = c.code;
  $('#country-q').value = c.name;
  $('#currency').value = c.currency;
  $('#unit').value = c.unit;
  active = -1;
  drawList(false);
}

function setupCountry() {
  $('#currency').innerHTML = CURRENCIES.map((c) => `<option>${c}</option>`).join('');
  const q = $('#country-q');
  choose(picked);
  q.addEventListener('focus', () => { q.select(); active = -1; drawList(true); });
  q.addEventListener('input', () => { active = 0; drawList(true); });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if ($('#country-list').classList.contains('hidden')) drawList(true);
      active = Math.max(0, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
      drawList(true);
    } else if (e.key === 'Enter' && !$('#country-list').classList.contains('hidden')) {
      e.preventDefault();
      choose(shown[Math.max(0, active)]);
    } else if (e.key === 'Escape') { q.value = picked.name; drawList(false); }
  });
  // Leaving the box: an exact name (or the only match) is picked; anything else goes back to the last country picked.
  q.addEventListener('blur', () => setTimeout(() => {
    if ($('#country-list').classList.contains('hidden')) return;
    const typed = fold(q.value);
    const m = matchCountries(q.value);
    choose(countries.find((c) => fold(c.name) === typed) || (m.length === 1 ? m[0] : picked));
  }, 150));
  const list = $('#country-list');
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep the box focused while tapping a country
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-code]');
    if (li) choose(countries.find((c) => c.code === li.dataset.code));
  });
}

async function signup(e) {
  e.preventDefault();
  warmApp();
  const f = e.target;
  const err = $('#s-err');
  err.textContent = '';
  $('#s-taken').classList.add('hidden');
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
    if (ex.code === 'email_taken' || ex.status === 409) {
      err.textContent = 'This email already has an account. Log in instead';
      $('#s-taken').classList.remove('hidden');
      $('#s-login').onclick = () => {
        show('login');
        $('#login').elements.email.value = v('email');
        setTimeout(() => $('#login').elements.password.focus(), 260);
      };
    } else err.textContent = ex.message;
    btn.disabled = false;
  }
}

/** Fetch the app's one file quietly so it is already on the phone when log-in or sign-up opens the app. */
let warmed = false;
function warmApp() {
  const file = document.querySelector('meta[name="mt-app-bundle"]')?.content;
  if (warmed || !file) return;
  warmed = true;
  fetch(file).catch(() => { warmed = false; });
}

async function login(e) {
  e.preventDefault();
  warmApp();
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
  if (document.readyState === 'complete') setTimeout(warmApp, 800);
  else window.addEventListener('load', () => setTimeout(warmApp, 800));
  $('#signup').onsubmit = signup;
  $('#login').onsubmit = login;
  setupCountry();
  for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => show(b.dataset.tab);
  $('#cta').onclick = (e) => { e.preventDefault(); show('signup'); };
  $('#top-login').onclick = (e) => { e.preventDefault(); show('login'); };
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
