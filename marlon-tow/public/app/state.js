// What every screen of the phone app shares: who is signed in, the company, the offline store and the page shell.
import { esc } from '../common.js';

export const S = {
  me: null, // { user, company, access, trucks, places, team, now }
  off: null, // Offline store
  route: '',
  get company() { return this.me?.company; },
  get user() { return this.me?.user; },
  get boss() { return this.me?.user?.role === 'boss'; },
  get cur() { return this.me?.company?.currency || 'USD'; },
  get tz() { return this.me?.company?.timezone || 'UTC'; },
};

/** Draw a screen: top bar (with back arrow when asked) + body. Returns the body element. */
export function screen({ title, back = null, actions = '', body = '', nav = true }) {
  const app = document.getElementById('app');
  app.innerHTML = `
    <header class="top"><div class="in">
      ${back ? `<button class="back" data-back="${esc(back)}" aria-label="Back">‹</button>` : '<span class="brand"><span class="dot">T</span></span>'}
      <div class="title">${esc(title)}</div>
      ${actions}
      <button class="sync" id="sync" type="button">…</button>
    </div></header>
    <main class="wrap" id="main">${body}</main>`;
  document.body.classList.toggle('no-nav', !nav);
  document.getElementById('nav')?.classList.toggle('hidden', !nav);
  app.querySelector('[data-back]')?.addEventListener('click', (e) => {
    const to = e.currentTarget.dataset.back;
    if (history.length > 1 && sessionStorage.getItem('mt-in-app') === '1') history.back(); else location.hash = to;
  });
  S.paintSync?.();
  window.scrollTo(0, 0);
  return document.getElementById('main');
}

export function go(hash) {
  if (location.hash === hash) S.reroute?.(); else location.hash = hash;
}

export function money(minor) {
  // Imported lazily to keep this file tiny.
  return S.fmt(minor);
}
