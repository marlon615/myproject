// Where is the truck? A map when there is signal (OpenStreetMap through the vendored Leaflet), and always the
// distance, when it was last seen, and a link to open the spot in the phone's own maps.
import { h, sheet, isLocal, timeAgo } from './common.js';

export function km(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return null;
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(q));
}

let leaflet = null;
function loadLeaflet() {
  if (leaflet) return leaflet;
  leaflet = new Promise((ok, bad) => {
    if (window.L) return ok(window.L);
    const css = h('link', { rel: 'stylesheet', href: '/public/vendor/leaflet/leaflet.css' });
    const js = h('script', { src: '/public/vendor/leaflet/leaflet.js' });
    js.onload = () => ok(window.L); js.onerror = bad;
    document.head.append(css, js);
  });
  return leaflet;
}

/** points: [{ lat, lng, label, kind: 'truck' | 'station' }] */
export function mapBox(points) {
  const pts = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const box = h('div', { class: 'mapbox' });
  if (!pts.length) { box.append(h('p', { class: 'muted' }, 'No location yet.')); return box; }
  if (isLocal() || navigator.onLine === false) { box.append(sketch(pts)); return box; }
  loadLeaflet().then((L) => {
    const m = L.map(box, { zoomControl: true, attributionControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap' }).addTo(m);
    for (const p of pts) L.circleMarker([p.lat, p.lng], { radius: p.kind === 'truck' ? 10 : 8, color: p.kind === 'truck' ? '#e08a00' : '#0b5d7a', fillOpacity: 0.9 }).addTo(m).bindTooltip(p.label, { permanent: true, direction: 'top' });
    m.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])).pad(0.3), { maxZoom: 14 });
  }).catch(() => box.replaceChildren(sketch(pts)));
  return box;
}

/** A simple drawing of the points (no map pictures needed): used offline and in the demo. */
function sketch(pts) {
  const xs = pts.map((p) => p.lng), ys = pts.map((p) => p.lat);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 320, H = 180, pad = 40;
  const sx = (x) => pad + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * pad);
  const sy = (y) => H - pad - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * pad);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'sketch'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Where the truck is');
  const add = (tag, a, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); return e; };
  if (pts.length > 1) add('polyline', { points: pts.map((p) => `${sx(p.lng)},${sy(p.lat)}`).join(' '), fill: 'none', stroke: '#9aa7b1', 'stroke-width': 3, 'stroke-dasharray': '6 6' });
  for (const p of pts) {
    add('circle', { cx: sx(p.lng), cy: sy(p.lat), r: p.kind === 'truck' ? 11 : 9, fill: p.kind === 'truck' ? '#e08a00' : '#0b5d7a' });
    add('text', { x: sx(p.lng), y: sy(p.lat) - 16, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: 'currentColor' }, p.label);
  }
  return svg;
}

export function trackView(trip, station, s) {
  const d = km({ lat: trip.lat, lng: trip.lng }, station);
  sheet('Where is the truck?',
    mapBox([{ lat: trip.lat, lng: trip.lng, label: `Truck ${trip.truck || ''}`.trim(), kind: 'truck' }, { lat: station.lat, lng: station.lng, label: station.name, kind: 'station' }]),
    h('p', {}, h('b', {}, d !== null ? `About ${d < 1 ? 'less than 1' : Math.round(d)} km away in a straight line.` : 'Distance not known yet.')),
    h('p', { class: 'small muted' }, trip.loc_at ? `Last seen ${timeAgo(trip.loc_at)}. The location updates while the driver's app is open.` : 'The location shows once the driver\'s app shares it.'),
    Number.isFinite(trip.lat) ? h('a', { class: 'btn btn-soft btn-block', href: `https://www.google.com/maps?q=${trip.lat},${trip.lng}`, target: '_blank', rel: 'noopener' }, 'Open in maps') : null);
}
