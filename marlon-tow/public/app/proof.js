// Proof pack: one tap makes a neat PDF of a job (photos, plate, places, times, police or insurance details, bill and
// history) to send to an insurer or the car's owner. The PDF is made by the office from what the app already has.
// With no signal the tap is remembered: the pack is made as soon as there is signal and the phone says it is ready.
// The last pack made is kept on the phone, so it can still be sent with no signal.
import { esc, toast, sheet, fmtWhen } from '../common.js';
import { S } from './state.js';

const fileName = (j) => `proof-of-tow-${(j.job_no_text || 'job').replace(/\s+/g, '')}.pdf`;
const WAIT = 'proof-wait';

export function proofButton(j) {
  if (['cancelled', 'passed'].includes(j.status)) return '';
  return `<div class="section-title">Proof pack</div><div class="card">
    <p class="soft mt0">One PDF with the photos, plate, places and times, to send to the insurer or the car owner.</p>
    <button class="btn block" id="proof">📄 Make the proof pack</button></div>`;
}

export function wireProof(main, j) {
  main.querySelector('#proof')?.addEventListener('click', (e) => makeProof(j, e.currentTarget));
}

async function fetchPdf(id) {
  const res = await fetch(`/api/jobs/${encodeURIComponent(id)}/proof.pdf`, { credentials: 'same-origin' });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    const e = new Error(d.error || 'The proof pack could not be made. Try again.');
    e.status = res.status;
    throw e;
  }
  return res.blob();
}

async function remember(id) {
  const list = ((await S.off.getKv(WAIT).catch(() => null)) || []).filter((x) => x !== id);
  await S.off.setKv(WAIT, [...list, id].slice(-20));
}

export async function makeProof(j, btn) {
  const saved = await S.off.getKv('proof:' + j.id).catch(() => null);
  const needsSend = j.local || j.pending;
  if (!navigator.onLine) {
    await remember(j.id);
    if (saved?.blob) return proofSheet(j, saved.blob, `No signal: this is the copy made ${fmtWhen(saved.at, S.tz)}. A new one is made when you have signal.`);
    toast('No signal. The proof pack is made as soon as you have signal, and this phone tells you when it is ready.');
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Making the proof pack…'; }
  try {
    if (needsSend) await S.off.flush(); // the office needs the job and its photos first
    const left = (await S.off.status()).pending;
    const blob = await fetchPdf(j.id);
    await S.off.setKv('proof:' + j.id, { blob, at: Date.now() }).catch(() => {});
    proofSheet(j, blob, left ? 'Some photos or changes are still sending. Make it again in a minute to include them.' : '');
  } catch (e) {
    if (e.status === 404 && needsSend) { await remember(j.id); toast('This job is still being sent. The proof pack is made when it arrives.'); return; }
    if (e instanceof TypeError || e.status === 0) { await remember(j.id); toast('Weak signal. The proof pack is made as soon as the signal is better.'); return; }
    toast(e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 Make the proof pack'; }
  }
}

function proofSheet(j, blob, note) {
  const name = fileName(j);
  const file = new File([blob], name, { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const canShare = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));
  const s = sheet(`<h2>Proof pack ready</h2>
    <p class="soft">${esc(j.vehicle)} · ${esc(j.job_no_text)}. Send it to the insurer or the owner.</p>
    ${note ? `<div class="banner amber">${esc(note)}</div>` : ''}
    ${canShare ? '<button class="btn primary block" id="pp-share">Send the PDF (WhatsApp, email…)</button><div style="height:8px"></div>' : ''}
    <div class="btns"><a class="btn" href="${url}" target="_blank" rel="noopener">Open PDF</a><a class="btn" href="${url}" download="${esc(name)}">Save PDF</a></div>
    <button class="btn block" data-close>Done</button>`, { onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000) });
  s.el.querySelector('#pp-share')?.addEventListener('click', () => {
    navigator.share({ files: [file], title: name, text: `Proof of tow for ${j.vehicle} from ${S.company.name}.` })
      .catch((e) => { if (e?.name !== 'AbortError') toast('Could not open sharing. Use Save PDF instead.', true); });
  });
}

/** Make the proof packs asked for with no signal, once everything on the phone has reached the office. */
let busy = false;
export async function makeWaitingProofs() {
  if (busy || !navigator.onLine) return;
  const wait = (await S.off.getKv(WAIT).catch(() => null)) || [];
  if (!wait.length) return;
  if ((await S.off.status()).pending) return; // jobs and photos first
  busy = true;
  try {
    const left = [];
    for (const id of wait) {
      try {
        const blob = await fetchPdf(id);
        await S.off.setKv('proof:' + id, { blob, at: Date.now() });
        const j = await S.off.job(id);
        toast(`Proof pack ready for ${j?.vehicle || 'the job'}. Open the job and tap Make the proof pack to send it.`);
      } catch (e) {
        if (e.status === 404 || e.status === 403) continue; // the job is gone
        left.push(id);
      }
    }
    await S.off.setKv(WAIT, left);
  } finally { busy = false; }
}
