// Opens the right app for the link: station manager, owner, fuel company, driver, Marlon's dashboard, or the demo.
import { h, $, linkKey, useLocal, registerSW, watchOnline, store } from './common.js';
import { APP_NAME } from './shared/brand.js';
import { DEMO_KEYS } from './shared/sample.js';
import { emptyState, faqView } from './views.js';
import { frame, screen } from './shell.js';
import { say, hush } from './guide.js';
import { WELCOME_LINE } from './shared/brand.js';

const path = location.pathname.replace(/\/+$/, '');
const role = window.FUEL_LOCAL || /\/demo$/.test(path) ? 'demo' : (path.match(/^\/(station|owner|fleet|driver|admin)$/) || [])[1];

async function open(which, key) {
  if (which === 'station') return (await import('./station.js')).startStation(key);
  if (which === 'owner') return (await import('./owner.js')).startOwner(key);
  if (which === 'fleet') return (await import('./fleet.js')).startFleet(key);
  if (which === 'driver') return (await import('./fleet.js')).startDriver(key);
  if (which === 'admin') return (await import('./admin.js')).startAdmin(key);
}

async function boot() {
  document.title = APP_NAME;
  if (role === 'demo') {
    const { localApi } = await import('./local.js');
    useLocal(localApi);
    watchOnline();
    try { for (const k of Object.keys(localStorage)) if (/^fuel:(st|own|drv):demo/.test(k)) store.del(k); } catch { /* storage blocked: nothing saved to clear */ }
    return chooser();
  }
  watchOnline();
  registerSW();
  if (!role) { location.replace('/'); return; }
  const key = linkKey(`fuel:key:${role}`);
  if (!key) {
    $('#app').replaceChildren(h('div', { class: 'wrap' }, emptyState('🔑', 'Please open your private link', role === 'station' ? 'Your station owner sends each station its own link. Open it on this phone once and it is remembered.' : 'Open the private link you were given. It is remembered on this device after that.')));
    return;
  }
  open(role, key);
}

function demoBar() {
  document.querySelector('.demo-bar')?.remove();
  document.body.append(h('div', { class: 'demo-bar' }, h('span', {}, 'Demo · sample data'), h('button', { class: 'btn-small btn-soft', onclick: () => { hush(); chooser(); } }, 'Switch view')));
}

function chooser() {
  document.querySelector('.demo-bar')?.remove();
  document.querySelector('.guide-bg')?.remove();
  const main = frame({ title: APP_NAME, sub: 'Try it with sample stations' });
  const card = (title, text, btn, fn, tag) => h('button', { class: 'card choice', onclick: () => { demoBar(); fn(); } }, h('div', { class: 'row between' }, h('b', {}, title), tag ? h('span', { class: 'pill' }, tag) : null), h('p', { class: 'small muted' }, text), h('span', { class: 'link' }, btn, ' ›'));
  screen(main, 'See it in action',
    h('p', { class: 'muted' }, 'Everything here is sample data: three stations, a month of morning readings and deliveries, three short deliveries, and a fuel truck on the way. Nothing you do here is sent to anyone.'),
    card('Station manager', 'Northgate Service Station: tanks, the "Diesel runs out" warning, ordering, and the full guided delivery with the STOP check. Tap "Truck\'s here" to try a delivery.', 'Open the station app', () => open('station', DEMO_KEYS.stations[0])),
    card('Owner', 'All three stations on one screen: shortages this week and this month in litres and dollars, every delivery, low tanks and orders.', 'Open the owner dashboard', () => open('owner', DEMO_KEYS.owner)),
    card('Fuel company', 'Orders from stations, giving them to drivers, trucks on the way. Built and ready; switched off on real accounts for now.', 'Open the fuel company side', () => open('fleet', DEMO_KEYS.fleet), 'Coming'),
    card('Driver', 'Loading ticket, "Loaded, leaving now", and recording a drop at a station that isn\'t on the app.', 'Open the driver app', () => open('driver', DEMO_KEYS.driver), 'Coming'),
    h('div', { class: 'card' }, h('b', {}, 'The voice setup guide'), h('p', { class: 'small muted' }, 'New stations and owners are welcomed and set up step by step with a friendly voice.'), h('button', { class: 'btn-soft btn-small', onclick: () => say(WELCOME_LINE) }, 'Hear the welcome')),
    h('h2', { class: 'sec' }, 'Questions and answers'), faqView());
}

boot();
