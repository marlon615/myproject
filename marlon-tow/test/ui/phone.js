// A pretend phone for click-through tests: a jsdom browser window that runs the real page scripts,
// talks to the real worker code in-process, keeps cookies, has its own IndexedDB, and can lose signal.
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { buildSync } from 'esbuild';
import { join } from 'node:path';
import { handleFetch } from '../../src/index.js';
import { root } from '../helpers.js';

const ORIGIN = 'https://tow.test';
const bundles = new Map();

/** Bundle a page script the way the browser would load it (all its imports), so each page load runs fresh code. */
function bundle(src) {
  if (!bundles.has(src)) {
    let code = buildSync({ entryPoints: [join(root, 'public', src)], bundle: true, format: 'iife', write: false, target: 'es2022', logLevel: 'silent' }).outputFiles[0].text;
    // jsdom can't leave the page, so record where the page wanted to go instead.
    code = code.replace(/location\.href\s*=\s*([^;\n]+);/g, '__nav($1);').replace(/location\.reload\(\)/g, '__nav(location.href)');
    bundles.set(src, code);
  }
  return bundles.get(src);
}

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

export class Phone {
  constructor(env, name) {
    this.env = env;
    this.name = name;
    this.cookies = new Map();
    this.idb = new IDBFactory();
    this.offline = false;
    this.navs = [];
    this.opened = [];
    this.errors = [];
    this.inflight = 0;
    this.requests = [];
    this.clipboard = null;
    this.spoken = []; // what the phone's built-in voice said
    this.shared = []; // what was handed to the phone's share sheet
    this.canShareFiles = false; // most phones: true; a computer browser: false
    this.geoDenied = false; // the person blocked location for the site
    this.iphone = false;
    this.watchers = new Map(); // GPS watches the page started
    this.where = { latitude: 17.9971, longitude: -76.7936, accuracy: 12 };
    this.listens = false; // the phone has built-in speech recognition (Chrome, Safari) or not (some browsers)
    this.speech = null; // what the driver says next: { pieces: ['Toyota', ['plate 1234 HJ', 'plate 1234 AJ']] } or { error: 'network' }
    this.recognisers = [];
  }

  /** Move the truck: every GPS watch the page started hears about it. */
  moveTo(latitude, longitude, accuracy = 10) {
    this.where = { latitude, longitude, accuracy };
    for (const [, w] of this.watchers) w.ok({ coords: { ...this.where, speed: null, heading: null }, timestamp: Date.now() });
  }

  /** Talk to the worker like a browser: cookies, same-origin header, no network when offline. */
  async request(path, { method = 'GET', headers = {}, body } = {}) {
    const h = new Headers(headers);
    if (this.cookies.size) h.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (!['GET', 'HEAD'].includes(method)) h.set('origin', ORIGIN);
    h.set('cf-connecting-ip', `10.200.${this.name.length}.${this.name.charCodeAt(0) % 250}`);
    const pending = [];
    const res = await handleFetch(new Request(ORIGIN + path, { method, headers: h, body }), this.env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) this.cookies.delete(name); else this.cookies.set(name, value);
    }
    this.requests.push(`${method} ${path} ${res.status}`);
    return res;
  }

  /** Open a page (like typing the address or tapping a link). */
  async open(path) {
    if (this.dom) this.close();
    const u = new URL(path, ORIGIN);
    if (this.offline) throw new Error('A phone with no signal can only open pages the offline worker kept (tested separately)');
    const res = await this.request(u.pathname + u.search);
    let html = await res.text();
    // Very weak signal: the page itself never arrives, so the phone opens its own kept copy, which never carries
    // the signed-in details the server writes into a fresh page.
    if (this.hang) html = html.replace(/<script type="application\/json" id="boot">[\s\S]*?<\/script>\n?/, '');
    this.status = res.status;
    const vc = new VirtualConsole();
    vc.on('error', (...a) => this.errors.push(a.map((x) => (x?.stack || x?.message || String(x))).join(' ')));
    vc.on('jsdomError', (e) => { if (!/Not implemented: (navigation|HTMLCanvasElement|window\.scrollTo|HTMLMediaElement)/.test(e.message)) this.errors.push('jsdom: ' + e.message); });
    const dom = new JSDOM(html, { url: u.href, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
    const w = dom.window;
    this.dom = dom;
    this.w = w;
    this.doc = w.document;
    this.setup(w);
    this.changes = 0;
    new w.MutationObserver(() => { this.changes++; }).observe(w.document, { subtree: true, childList: true, attributes: true, characterData: true });
    const m = /<script type="module" src="\/([^"]+)"><\/script>/.exec(html);
    if (m) w.eval(bundle(m[1]));
    await this.settle();
    return this;
  }

  setup(w) {
    const phone = this;
    w.fetch = async (input, init = {}) => {
      if (phone.offline) { await tick(1); throw new w.TypeError('Failed to fetch'); }
      // Very weak signal: the request never answers (until the page gives up and aborts it).
      if (phone.hang) {
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new w.DOMException('The operation was aborted.', 'AbortError'))));
      }
      phone.inflight++;
      try {
        const url = new URL(typeof input === 'string' ? input : input.url, w.location.href);
        let body = init.body;
        if (body && typeof body === 'object' && typeof body.arrayBuffer === 'function') body = new Uint8Array(await body.arrayBuffer());
        return await phone.request(url.pathname + url.search, { method: init.method || 'GET', headers: init.headers || {}, body });
      } finally { phone.inflight--; }
    };
    w.indexedDB = this.idb;
    w.IDBKeyRange = IDBKeyRange;
    w.structuredClone = (v) => structuredClone(v);
    Object.defineProperty(w.navigator, 'onLine', { get: () => !phone.offline, configurable: true });
    Object.defineProperty(w.navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (ok, fail) => setTimeout(() => (phone.geoDenied
          ? fail({ code: 1, message: 'User denied Geolocation' })
          : ok({ coords: { ...phone.where } })), 5),
        watchPosition: (ok, fail) => {
          const id = phone.watchers.size + 1 + Math.floor(Math.random() * 1e6);
          phone.watchers.set(id, { ok, fail });
          setTimeout(() => (phone.geoDenied ? fail({ code: 1, message: 'User denied Geolocation' }) : ok({ coords: { ...phone.where, speed: null, heading: null }, timestamp: Date.now() })), 5);
          return id;
        },
        clearWatch: (id) => { phone.watchers.delete(id); },
      },
    });
    if (this.iphone) {
      Object.defineProperty(w.navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
    }
    // The phone's built-in speech recognition (Chrome calls it webkitSpeechRecognition). It "hears" phone.speech.
    if (this.listens) {
      w.webkitSpeechRecognition = class {
        constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; this.maxAlternatives = 1; phone.recognisers.push(this); }
        start() {
          if (this.started) throw new w.DOMException('already started', 'InvalidStateError');
          this.started = true;
          const plan = phone.speech || {};
          setTimeout(() => {
            if (this.stopped) return;
            if (plan.error) { this.onerror?.({ error: plan.error }); this.onend?.(); return; }
            const results = [];
            // { sessions: [[...], [...]] }: the phone stops after each sentence (some Androids do) and is started again.
            const pieces = plan.sessions ? plan.sessions.shift() || [] : plan.pieces || [];
            const more = plan.sessions && plan.sessions.length > 0;
            if (more) setTimeout(() => { if (!this.stopped) this.onend?.(); }, 20);
            for (const piece of pieces) {
              const alts = (Array.isArray(piece) ? piece : [piece]).slice(0, this.maxAlternatives).map((t) => ({ transcript: t, confidence: 0.9 }));
              alts.isFinal = true;
              results.push(alts);
              this.onresult?.({ resultIndex: results.length - 1, results: results.slice() });
            }
          }, 5);
        }
        stop() { if (this.stopped) return; this.stopped = true; setTimeout(() => this.onend?.(), 1); }
        abort() { this.stopped = true; }
      };
    }
    // The phone's built-in voice.
    w.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    w.speechSynthesis = { speak: (u) => phone.spoken.push(u.text), cancel: () => phone.spoken.push('(stopped)') };
    // The share sheet (WhatsApp, Messages ...) with files, like a phone. A computer browser has none.
    if (this.canShareFiles) {
      w.navigator.canShare = (d) => Boolean(d?.files?.length);
      w.navigator.share = async (d) => { phone.shared.push(d); };
    }
    Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { phone.clipboard = t; } } });
    w.open = (url) => { phone.opened.push(String(url)); return null; };
    w.scrollTo = () => {};
    w.Element.prototype.scrollIntoView = function () {};
    w.Element.prototype.setPointerCapture = function () {}; // a real finger always has a pointer id
    w.URL.createObjectURL = () => 'blob:' + ORIGIN + '/x';
    w.URL.revokeObjectURL = () => {};
    w.__nav = (to) => { phone.navs.push(String(to)); };
    w.HTMLCanvasElement.prototype.getContext = function () {
      return { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, clearRect() {}, drawImage() {}, set lineWidth(v) {}, set lineCap(v) {}, set lineJoin(v) {}, set strokeStyle(v) {} };
    };
    w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  }

  close() {
    this.dom?.window.close();
    this.dom = null;
  }

  /** Wait until the page has finished talking to the server and drawing. */
  async settle(max = 4000) {
    const start = Date.now();
    let quiet = 0;
    let seen = this.changes;
    while (Date.now() - start < max) {
      await tick();
      const still = this.inflight === 0 && this.changes === seen;
      seen = this.changes;
      if (still) { if (++quiet >= 6) return; } else quiet = 0;
    }
  }

  $(sel) { return this.doc.querySelector(sel); }
  $$(sel) { return [...this.doc.querySelectorAll(sel)]; }
  /** The words on screen, with a space between separate pieces (like reading the screen). */
  text(sel = 'body') {
    const el = typeof sel === 'string' ? this.$(sel) : sel;
    if (!el) return '';
    const w = this.doc.createTreeWalker(el, 4);
    const out = [];
    while (w.nextNode()) if (!['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(w.currentNode.parentNode.nodeName)) out.push(w.currentNode.data);
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }
  /** The last sheet on screen. */
  sheet() { const all = this.$$('.sheet'); return all[all.length - 1] || null; }
  toast() { return this.text('.toast'); }

  find(text, sel = 'button, a, label, .chip, .row, tr') {
    const els = this.$$(sel).filter((e) => e.textContent.replace(/\s+/g, ' ').includes(text));
    if (!els.length) throw new Error(`[${this.name}] nothing to tap with "${text}". Screen: ${this.text().slice(0, 600)}`);
    return els[els.length - 1];
  }

  async tap(target) {
    const el = typeof target === 'string' ? (this.$(target) || this.find(target)) : target;
    if (!el) throw new Error(`[${this.name}] nothing at ${target}`);
    if (el.disabled) throw new Error(`[${this.name}] ${target} is switched off (disabled)`);
    const href = el.closest('a')?.getAttribute('href');
    const ev = new this.w.MouseEvent('click', { bubbles: true, cancelable: true });
    const go = el.dispatchEvent(ev);
    // jsdom doesn't follow links: do what the phone would for an in-page link.
    if (go && href && href.startsWith('#') && this.w.location.hash !== href) this.w.location.hash = href;
    await this.settle();
    return el;
  }

  async fill(target, value, root = this.doc) {
    const el = typeof target === 'string' ? (root.querySelector(target) || root.querySelector(`[name="${target}"]`)) : target;
    if (!el) throw new Error(`[${this.name}] no box ${target}`);
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!value; else el.value = value;
    el.dispatchEvent(new this.w.Event('input', { bubbles: true }));
    el.dispatchEvent(new this.w.Event('change', { bubbles: true }));
    return el;
  }

  /** Tap into a box (the keyboard comes up) and type. */
  async type(target, value, root = this.doc) {
    const el = typeof target === 'string' ? (root.querySelector(target) || root.querySelector(`[name="${target}"]`)) : target;
    el.focus();
    await this.fill(el, value);
    await this.settle();
    return el;
  }

  /** Close the keyboard (tap Done, or tap outside the box). */
  async closeKeyboard() {
    this.doc.activeElement?.blur();
    await tick(200);
    await this.settle();
  }

  async submit(form) {
    const f = typeof form === 'string' ? this.$(form) : form;
    f.requestSubmit();
    await this.settle();
  }

  async go(hash) {
    this.w.location.hash = hash;
    await this.settle();
  }

  async loseSignal() {
    this.offline = true;
    this.w?.dispatchEvent(new this.w.Event('offline'));
    await this.settle();
  }

  async getSignal() {
    this.offline = false;
    this.w?.dispatchEvent(new this.w.Event('online'));
    await this.settle();
    await tick(100);
    await this.settle();
  }
}
