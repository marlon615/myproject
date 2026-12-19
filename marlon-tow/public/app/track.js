// Live truck tracking. While a driver has a job on the road, the phone notes where the truck is (a point when it has
// moved about 50 metres, or every minute), keeps the points with no signal and sends them when there is signal.
// The boss sees every truck on a free OpenStreetMap map, with its job and the road it took today.
// It only runs while Marlon Tow is open on the phone: phones stop web apps from using GPS in the background.
import { api, esc, fmtWhen, ago } from '../common.js';
import { S, screen } from './state.js';

const QUEUE = 'locq';
const MAX_QUEUE = 1000; // about 16 hours at one point a minute
const MIN_MOVE_M = 50;
const MIN_GAP_MS = 60000;
const SEND_EVERY_MS = 30000;

// ---------- the driver's phone ----------
const T = { watch: null, job: null, last: null, state: 'idle', error: null, sending: false, timer: null };

function metres(a, b) {
  const R = 6371000;
  const r = (x) => (x * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Whether this phone should be sharing where the truck is: the person has a job on the road. */
async function jobOnTheRoad() {
  const jobs = await S.off.jobs();
  return jobs.find((j) => j.status === 'towing' && !(j.share && j.share.status === 'open') && (j.driver_id === S.user.id || j.created_by === S.user.id || j.local)) || null;
}

async function addPoint(pos) {
  const c = pos.coords;
  const p = { lat: c.latitude, lng: c.longitude, acc: c.accuracy != null ? Math.round(c.accuracy) : null, at: Math.round(pos.timestamp || Date.now()) };
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return;
  if (c.speed != null && Number.isFinite(c.speed)) p.speed = Math.round(c.speed * 10) / 10;
  if (c.heading != null && Number.isFinite(c.heading)) p.heading = Math.round(c.heading);
  if (p.acc != null && p.acc > 2000) return; // too rough to show
  const last = T.last;
  if (last && metres(last, p) < MIN_MOVE_M && p.at - last.at < MIN_GAP_MS) return;
  if (last && p.at <= last.at) return;
  if (T.job) p.job_id = T.job.id;
  T.last = p;
  const q = (await S.off.getKv(QUEUE).catch(() => null)) || [];
  q.push(p);
  await S.off.setKv(QUEUE, q.slice(-MAX_QUEUE));
}

/** Send the points saved on this phone. They are only removed once the office has them. */
export async function sendPoints() {
  if (T.sending || !navigator.onLine) return;
  T.sending = true;
  try {
    for (let i = 0; i < 10; i++) {
      const q = (await S.off.getKv(QUEUE).catch(() => null)) || [];
      if (!q.length) return;
      const batch = q.slice(0, 300);
      try {
        await api('POST', '/api/location', { points: batch });
      } catch (e) {
        if (e.status === 0 || e.status >= 500 || e.status === 401 || e.status === 402) return; // try again later
        // The office refused these points (bad data): drop them rather than retry forever.
      }
      const now = (await S.off.getKv(QUEUE).catch(() => null)) || [];
      const sent = new Set(batch.map((p) => p.at));
      await S.off.setKv(QUEUE, now.filter((p) => !sent.has(p.at)));
    }
  } finally { T.sending = false; }
}

function startWatch() {
  if (T.watch !== null || !navigator.geolocation) {
    if (!navigator.geolocation) { T.state = 'off'; T.error = 'off'; }
    return;
  }
  T.state = 'starting';
  try {
    T.watch = navigator.geolocation.watchPosition(
      (pos) => { const was = T.state; T.state = 'on'; T.error = null; if (was !== 'on') paint(); addPoint(pos).catch(() => {}); },
      (e) => {
        T.error = e && e.code === 1 ? 'denied' : 'off';
        T.state = 'off';
        if (T.error === 'denied') stopWatch(); // asking again would only fail; checked again on the next screen
        paint();
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 60000 },
    );
  } catch { T.state = 'off'; T.error = 'off'; T.watch = null; }
}

function stopWatch() {
  if (T.watch !== null) { try { navigator.geolocation.clearWatch(T.watch); } catch { /* fine */ } }
  T.watch = null;
  if (T.state !== 'off') T.state = 'idle';
}

/** Start or stop sharing the truck's place to match whether there is a job on the road. Safe to call often. */
export async function checkTracking() {
  if (!S.me || S.locked) { stopWatch(); return; }
  let j = null;
  try { j = await jobOnTheRoad(); } catch { /* keep going */ }
  T.job = j;
  if (j && document.visibilityState === 'visible') {
    if (T.error === 'denied' && T.watch === null) T.error = null; // try once more when the screen shows again
    startWatch();
  } else {
    stopWatch();
    if (!j) T.error = null;
  }
  paint();
  sendPoints().catch(() => {});
}

export function startTracking() {
  if (T.timer) return;
  T.timer = setInterval(() => { checkTracking(); }, SEND_EVERY_MS);
  document.addEventListener('visibilitychange', () => { checkTracking(); });
  window.addEventListener('online', () => { sendPoints().catch(() => {}); });
  S.off.subscribe(() => { checkTracking(); });
  checkTracking();
}

/** Update the line on the driver's home screen, if it is showing. */
function paint() {
  const el = document.getElementById('track-note');
  if (el) el.innerHTML = trackingBanner();
}

/** A line on the driver's home screen saying whether the boss can see the truck. */
export function trackingBanner() {
  if (!T.job) return '';
  if (T.error === 'denied') return '<div class="banner amber">📍 Location is blocked, so your boss can\'t see your truck on the map. Allow location for Marlon Tow in your phone\'s settings.</div>';
  if (T.error === 'off') return '<div class="banner amber">📍 This phone can\'t find where it is, so your boss can\'t see your truck on the map. Check that Location is on.</div>';
  return '<p class="soft center" style="margin:6px 0 0">📍 While you are on a job, your boss can see your truck on the map. Keep Marlon Tow open.</p>';
}

export const trackingState = () => ({ ...T });

// ---------- the boss's map ----------
let leaflet = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leaflet) return leaflet;
  leaflet = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = '/vendor/leaflet/leaflet.css';
      css.dataset.leaflet = '1';
      document.head.appendChild(css);
    }
    const js = document.createElement('script');
    js.src = '/vendor/leaflet/leaflet.js';
    const fail = () => { clearTimeout(give); leaflet = null; js.remove(); reject(new Error('no map')); };
    const give = setTimeout(fail, 15000); // very weak signal: show the list instead of waiting for ever
    js.onload = () => { clearTimeout(give); if (window.L) resolve(window.L); else fail(); };
    js.onerror = fail;
    document.head.appendChild(js);
  });
  return leaflet;
}

const COLOURS = ['#e8590c', '#1971c2', '#2f9e44', '#9c36b5', '#c2255c', '#0c8599', '#5c940d', '#d9480f'];
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const mapsLink = (t) => `https://www.google.com/maps/search/?api=1&query=${t.lat},${t.lng}`;

function truckLine(t) {
  const status = t.job ? `Towing ${t.job.vehicle}${t.job.pickup_location ? ` from ${t.job.pickup_location}` : ''}` : 'No job on the road';
  return `${status} · seen ${t.mins_ago < 1 ? 'just now' : t.mins_ago < 60 ? `${t.mins_ago} min ago` : `${Math.round(t.mins_ago / 60)} h ago`}`;
}

let refreshTimer = null;
export async function mapPage() {
  const main = screen({ title: 'Trucks on the map', back: '#/' });
  clearInterval(refreshTimer);
  main.innerHTML = '<div class="spin">Loading…</div>';
  let d;
  let offline = false;
  try {
    d = await api('GET', '/api/tracking');
    await S.off.setKv('tracking', { ...d, saved_at: Date.now() });
  } catch (e) {
    if (e.status !== 0) throw e;
    d = await S.off.getKv('tracking');
    offline = true;
    if (!d) { main.innerHTML = '<div class="empty"><div class="ic">📶</div>No signal. The map shows when you are online.</div>'; return; }
  }
  const trucks = d.trucks || [];
  main.innerHTML = `
    ${offline ? `<div class="banner amber">No signal: where the trucks were at ${esc(fmtWhen(d.saved_at, S.tz))}. The map needs signal.</div>` : ''}
    <div id="map" class="map" style="height:58vh;min-height:300px;border-radius:14px;overflow:hidden;background:#e9ecef"></div>
    <p class="soft" style="margin:6px 2px 0;font-size:12px">Trucks show while a driver has a job on the road and Marlon Tow open. Updates every 30 seconds.</p>
    <div class="section-title"><span>Trucks</span><span>${trucks.length}</span></div>
    ${trucks.length ? `<div class="card tight">${trucks.map((t, i) => `<div class="row" data-t="${i}">
      <span class="truck-dot" style="background:${COLOURS[i % COLOURS.length]}">${esc(initials(t.name))}</span>
      <div class="grow"><div class="t">${esc(t.name)}${t.truck_name ? ' · ' + esc(t.truck_name) : ''}</div><div class="s">${esc(truckLine(t))}</div></div>
      ${t.job ? `<a class="btn small" href="#/job/${esc(t.job.id)}">Job</a>` : ''}<a class="btn small" href="${mapsLink(t)}" target="_blank" rel="noopener">Maps</a></div>`).join('')}</div>`
    : '<div class="card soft">No trucks seen in the last 12 hours. A truck shows here when its driver has a job on the road with Marlon Tow open.</div>'}`;
  const box = main.querySelector('#map');
  let L;
  try { L = await loadLeaflet(); } catch {
    box.outerHTML = '<div class="card soft">The map could not load. The list below still shows each truck; tap Maps to see one on a map.</div>';
    return;
  }
  if (!main.isConnected) return;
  const map = L.map(box, { zoomControl: true, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const draw = (list, fit) => {
    layer.clearLayers();
    const pts = [];
    list.forEach((t, i) => {
      const colour = COLOURS[i % COLOURS.length];
      if (t.trail && t.trail.length > 1) L.polyline(t.trail.map((p) => [p[0], p[1]]), { color: colour, weight: 4, opacity: 0.55 }).addTo(layer);
      const icon = L.divIcon({ className: 'truck-pin', html: `<span style="background:${colour}">🚛<b>${esc(initials(t.name))}</b></span>`, iconSize: [46, 30], iconAnchor: [23, 15] });
      L.marker([t.lat, t.lng], { icon, title: t.name }).addTo(layer)
        .bindPopup(`<b>${esc(t.name)}</b>${t.truck_name ? ' · ' + esc(t.truck_name) : ''}<br>${esc(truckLine(t))}${t.job ? `<br><a href="#/job/${esc(t.job.id)}">Open the job</a>` : ''}`);
      pts.push([t.lat, t.lng]);
      for (const p of t.trail || []) pts.push([p[0], p[1]]);
    });
    if (fit) {
      if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
      else map.setView([S.company.country === 'JM' ? 18.0 : 39.0, S.company.country === 'JM' ? -76.8 : -95.0], S.company.country === 'JM' ? 9 : 4);
    }
  };
  let current = trucks;
  draw(trucks, true);
  for (const row of main.querySelectorAll('[data-t]')) row.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const t = current.find((x) => x.user_id === trucks[Number(row.dataset.t)]?.user_id);
    if (t) { map.setView([t.lat, t.lng], 15); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
  if (offline) return;
  // Keep the map moving while it is open.
  refreshTimer = setInterval(async () => {
    if (!box.isConnected) { clearInterval(refreshTimer); return; }
    if (!navigator.onLine || document.visibilityState !== 'visible') return;
    try {
      const fresh = await api('GET', '/api/tracking');
      await S.off.setKv('tracking', { ...fresh, saved_at: Date.now() });
      current = fresh.trucks || [];
      draw(current, false);
    } catch { /* keep the last picture */ }
  }, SEND_EVERY_MS);
}

export { ago };
