// Builds a static preview copy of the site for checking how it looks (not the live site): links made relative,
// no server calls, and sample data on the owner page clearly marked as sample. Usage: node scripts/build-preview.cjs <outdir>
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'preview'));
const pages = { index: 'index.html', start: 'start.html', pay: 'pay.html', terms: 'terms.html', privacy: 'privacy.html', owner: 'owner.html' };
const preview = `window.MT_PREVIEW = true;
document.addEventListener('DOMContentLoaded', function () {
  var n = document.createElement('div');
  n.textContent = 'Preview copy: sign-up and PayPal are switched off here. Nothing is saved or sent.';
  var st = n.style; st.position = 'fixed'; st.left = '8px'; st.right = '8px'; st.bottom = '8px'; st.zIndex = '99'; st.padding = '8px 12px'; st.borderRadius = '10px'; st.background = 'rgba(11,18,32,.92)'; st.color = '#fff'; st.font = '13px/1.4 system-ui, sans-serif'; st.textAlign = 'center';
  document.body.appendChild(n);
});
window.MT_PREVIEW_OWNER = {
  today: '2026-12-14',
  totals: { signups: 4, trial: 2, trial_paypal: 1, paying: 1, not_paying: 1, monthly_cents: 9000, collected_month_cents: 9000, collected_all_cents: 18000, plans: { solo: 1, fleet: 2, enterprise: 1 } },
  signups: [
    { id: 's1', company_name: 'Sample: Quick Hook Towing', contact_name: 'Sample owner', email: 'owner@example.com', phone: '+1 555 0101', country: 'US', plan: 'fleet', plan_name: 'Fleet', price_cents: 9000, trial_ends: '2026-11-20', standing: 'paying', last_paid_at: 1765700000000, paid_total_cents: 18000, created_at: 1762000000000, plan_in_app: true, app: { access: 'paid', jobs_30d: 64 } },
    { id: 's2', company_name: 'Sample: Big Rig Recovery', contact_name: 'Sample owner', email: 'boss@example.com', phone: '', country: 'CA', plan: 'enterprise', plan_name: 'Enterprise', price_cents: 23500, trial_ends: '2026-12-24', standing: 'trial_paypal', last_paid_at: null, paid_total_cents: 0, created_at: 1764900000000, plan_in_app: true, app: { access: 'trial', jobs_30d: 12 } },
    { id: 's3', company_name: 'Sample: Southside Wrecker', contact_name: 'Sample owner', email: 'tow@example.com', phone: '+1 555 0103', country: 'US', plan: 'solo', plan_name: 'Solo', price_cents: 3400, trial_ends: '2026-12-27', standing: 'trial', last_paid_at: null, paid_total_cents: 0, created_at: 1765600000000, plan_in_app: true, app: { access: 'trial', jobs_30d: 3 } },
    { id: 's4', company_name: 'Sample: Harbor Tow', contact_name: 'Sample owner', email: 'harbor@example.com', phone: '', country: 'JM', plan: 'fleet', plan_name: 'Fleet', price_cents: 9000, trial_ends: '2026-12-02', standing: 'not_paying', last_paid_at: null, paid_total_cents: 0, created_at: 1763700000000, plan_in_app: true, app: { access: 'locked', jobs_30d: 0 } }
  ],
  paypal: { connected: false }, app_link: true, app_owner_url: '#', unmarked_payments: 0, video_link: ''
};
`;
const SEARCH = '<meta name="claude:search" content="A preview of the Marlon Tow website: a sales site for software that runs a tow and wrecker company from a phone. It has a dark navy and amber design with a phone mock-up, problem and fix cards, three steps, features, three monthly plans, a demo video space, FAQ, contact, a free-trial sign-up with PayPal, terms, privacy and a private owner page with sample data.">';
function rel(html) {
  return html
    .replace(/(<\/title>)/, '$1\n' + SEARCH)
    .replace(/(href|src)="\/(start|pay|terms|privacy|owner)(\?[^"#]*)?(#[^"]*)?"/g, (m, a, p, q, h) => `${a}="${p}.html${q || ''}${h || ''}"`)
    .replace(/href="\/"/g, 'href="index.html"')
    .replace(/(href|src)="\/([\w.-]+\.(css|js|svg))"/g, '$1="$2"')
    .replace('<script src="', '<script src="preview.js"></script>\n<script src="');
}
fs.rmSync(out, { recursive: true, force: true });
for (const [name, file] of Object.entries(pages)) {
  const dir = path.join(out, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'public'))) {
    const src = fs.readFileSync(path.join(root, 'public', f));
    fs.writeFileSync(path.join(dir, f), f.endsWith('.html') ? rel(src.toString()) : src);
  }
  fs.writeFileSync(path.join(dir, 'preview.js'), preview);
  fs.copyFileSync(path.join(dir, file), path.join(dir, 'index.html.tmp'));
  fs.renameSync(path.join(dir, 'index.html.tmp'), path.join(dir, 'index.html'));
  fs.unlinkSync(path.join(dir, 'robots.txt'));
}
console.log('preview built in', out);
