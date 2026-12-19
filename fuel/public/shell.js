// The frame around every screen: the top bar, the screen itself and the bottom tabs.
import { h, $, put } from './common.js';
import { APP_NAME } from './shared/brand.js';

let tabsDef = [], onTab = null;

export function frame({ title, sub, tabs = [], tab, onNav, right } = {}) {
  tabsDef = tabs; onTab = onNav;
  const app = $('#app');
  app.replaceChildren();
  put(app,
    h('header', { class: 'top' }, h('div', { class: 'inner' },
      h('div', { class: 'logo', 'aria-hidden': 'true' }, h('svg', { viewBox: '0 0 24 24', width: 22, height: 22, html: '<path fill="currentColor" d="M5 3h8a2 2 0 0 1 2 2v6h1a2 2 0 0 1 2 2v4a1 1 0 0 0 2 0V9.4l-2.7-2.7 1.4-1.4L21.4 8A2 2 0 0 1 22 9.4V17a3 3 0 0 1-6 0v-4h-1v8H3V5a2 2 0 0 1 2-2Zm0 2v5h8V5H5Z"/>' })),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, title || APP_NAME), sub ? h('div', { class: 'sub' }, sub) : null),
      right || null)),
    h('main', { id: 'main', class: 'wrap' }),
    tabs.length ? h('nav', { class: 'tabs', 'aria-label': 'Main' }, tabs.map((t) => h('button', { class: t.key === tab ? 'on' : '', 'aria-current': t.key === tab ? 'page' : null, onclick: () => onTab?.(t.key) }, h('span', { class: 'ti', 'aria-hidden': 'true', html: ICONS[t.icon] || '' }), h('span', {}, t.label)))) : null,
  );
  return $('#main');
}

export function setTab(key) {
  document.querySelectorAll('nav.tabs button').forEach((b, i) => { const on = tabsDef[i]?.key === key; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
}

export function screen(main, title, ...kids) {
  main.replaceChildren();
  put(main, title ? h('h1', {}, title) : null, ...kids);
  window.scrollTo?.(0, 0);
  return main;
}

export function back(label, fn) { return h('button', { class: 'btn-plain btn-small back', onclick: fn }, '‹ ', label); }

const svg = (d) => `<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="${d}"/></svg>`;
export const ICONS = {
  home: svg('M12 3 2 11h3v9h6v-6h2v6h6v-9h3L12 3Z'),
  order: svg('M7 4h10l1 3H6l1-3Zm-2 5h14v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9Zm4 3v2h6v-2H9Z'),
  truck: svg('M2 6h11v8h1V9h4l4 4v4h-2a2.5 2.5 0 0 1-5 0H9a2.5 2.5 0 0 1-5 0H2V6Zm16 5v2h3l-2-2h-1ZM6.5 16.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm11 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z'),
  list: svg('M4 5h2v2H4V5Zm4 0h12v2H8V5Zm-4 6h2v2H4v-2Zm4 0h12v2H8v-2Zm-4 6h2v2H4v-2Zm4 0h12v2H8v-2Z'),
  more: svg('M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z'),
  station: svg('M4 3h9v18H4V3Zm2 2v5h5V5H6Zm9 4h2l3 3v6a2 2 0 0 1-4 0v-4h-1V9Z'),
  gear: svg('M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm8.5 3-.1 2 2 1.6-2 3.4-2.4-1-1.7 1-.3 2.4h-4l-.3-2.4-1.7-1-2.4 1-2-3.4 2-1.6V11l-2-1.6 2-3.4 2.4 1 1.7-1L10 3.6h4l.3 2.4 1.7 1 2.4-1 2 3.4-2 1.6Z'),
  users: svg('M9 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm-7 9a7 7 0 0 1 14 0H2Zm15-9a3 3 0 1 0 0-6v6Zm1 2.2A6.5 6.5 0 0 1 22 20h-4.5a8.6 8.6 0 0 0-2.3-6 6 6 0 0 1 2.8-.8Z'),
  alert: svg('M12 2 1 21h22L12 2Zm1 15h-2v-2h2v2Zm0-4h-2V9h2v4Z'),
  map: svg('M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 2.2 6 2v11.6l-6-2V6.2Z'),
};
