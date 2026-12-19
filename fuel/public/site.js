// The website's small helpers: search the questions, open them all, and the demo request form.
{
  const search = document.getElementById('qsearch');
  const none = document.getElementById('qnone');
  const all = [...document.querySelectorAll('#qlist details.q')];
  search?.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const d of all) { const hit = !q || d.textContent.toLowerCase().includes(q); d.hidden = !hit; if (hit) shown++; if (q && hit) d.open = true; }
    for (const g of document.querySelectorAll('#qlist .qgroup')) g.hidden = ![...g.querySelectorAll('details.q')].some((d) => !d.hidden);
    none.hidden = shown > 0;
  });
  const openAll = document.getElementById('qall');
  openAll?.addEventListener('click', () => { const open = openAll.textContent === 'Open all'; for (const d of all) d.open = open; openAll.textContent = open ? 'Close all' : 'Open all'; });

  const form = document.getElementById('leadform');
  const msg = document.getElementById('formmsg');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    msg.className = 'msg';
    if ((data.name || '').trim().length < 2) { msg.textContent = 'Please put your name.'; msg.classList.add('bad'); return; }
    if (!(data.email || '').trim() && !(data.phone || '').trim()) { msg.textContent = 'Please give an email or a phone number so we can reach you.'; msg.classList.add('bad'); return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const res = await fetch('/api/leads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That did not go through. Please try again.');
      form.reset();
      msg.textContent = 'Thank you. Your request is in, and The Marlon Team will get back to you.';
      msg.classList.add('ok');
    } catch (err) {
      msg.textContent = window.FUEL_PREVIEW ? 'This is a preview of the website, so the form is not connected yet. It works once the site is live.' : err.message === 'Failed to fetch' ? 'No connection. Please try again.' : err.message;
      msg.classList.add('bad');
    } finally { btn.disabled = false; }
  });
}
