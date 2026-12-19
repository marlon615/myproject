// The shareable proof report for one delivery (what the fuel company or an accountant sees).
import { h, $, api } from './common.js';
import { deliveryRecord } from './views.js';
import { APP_NAME } from './shared/brand.js';

const token = location.pathname.split('/').filter(Boolean)[1] || '';
(async () => {
  try {
    const r = await api('GET', `/api/report/${encodeURIComponent(token)}`);
    const d = r.delivery;
    $('#app').replaceChildren(h('div', { class: 'wrap' },
      h('div', { class: 'report-head' }, h('div', { class: 'small muted' }, 'Delivery report'), h('h1', {}, r.station.name), h('div', { class: 'muted' }, r.business)),
      deliveryRecord(r.settings, d, r.tanks, { reportToken: token, station: r.station }),
      h('p', { class: 'small muted' }, `Recorded with ${APP_NAME} at the station during the delivery: readings, photos and signatures as they were taken. This record cannot be changed after it was signed.`),
      h('button', { class: 'btn-plain no-print', onclick: () => window.print() }, 'Print or save as PDF')));
  } catch (e) {
    $('#app').replaceChildren(h('div', { class: 'wrap' }, h('h1', {}, 'Report not found'), h('p', {}, e.message)));
  }
})();
