// Counts a visit to the FullChair website for the owner's dashboard. Private and light: a random number kept in this
// browser only (no cookies, nothing from other companies), sent once per page in the background so the page never waits.
(() => {
  try {
    let v = localStorage.getItem('fc-visitor');
    if (!v) {
      v = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join(''));
      localStorage.setItem('fc-visitor', v);
    }
    const q = new URLSearchParams(location.search);
    const body = JSON.stringify({ v, page: location.pathname, hash: location.hash, ref: document.referrer, src: q.get('utm_source') || q.get('ref') || '' });
    const send = () => fetch('/api/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true, credentials: 'omit' }).catch(() => {});
    if ('requestIdleCallback' in window) requestIdleCallback(send, { timeout: 3000 }); else setTimeout(send, 800);
  } catch { /* counting is never allowed to break the page */ }
})();
