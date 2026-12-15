// Marlon's private owner page: every sign-up, its plan, trial or payment state, PayPal connection and the demo video.
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var PREVIEW = !!window.MT_PREVIEW;
  var data = null;
  var filter = 'all';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(c) { return '$' + ((c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: (c || 0) % 100 ? 2 : 0, maximumFractionDigits: 2 }); }
  function day(d) { return d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''; }
  function when(ms) { return ms ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function api(method, path, body) {
    return fetch(path, {
      method: method, credentials: 'same-origin',
      headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || 'Something went wrong'); e.status = r.status; e.code = d.code; throw e; }
        return d;
      });
    }, function () { throw new Error('No connection. Try again.'); });
  }
  function view(which) {
    $('#o-login').classList.toggle('hidden', which !== 'login');
    $('#o-main').classList.toggle('hidden', which !== 'main');
  }

  var STANDING = {
    trial: ['On trial', 't-trial', 'PayPal not set up yet'],
    trial_paypal: ['On trial', 't-trial', 'PayPal set up'],
    paying: ['Paying', 't-paying', ''],
    not_paying: ['Not paying', 't-not', 'Trial over, no payment'],
    stopped: ['Payment stopped', 't-not', 'Cancelled or paused in PayPal'],
  };
  var APP_ACCESS = { trial: 'trial', paid: 'paid', grace: 'grace days', locked: 'paused', off: 'switched off' };

  function render() {
    var t = data.totals;
    $('#o-today').textContent = 'Today ' + day(data.today) + (PREVIEW ? ' · Sample data (preview)' : '');
    $('#o-stats').innerHTML = [
      ['hl', t.signups, 'Sign-ups'], ['', t.trial, 'On free trial'], ['', t.paying, 'Paying'], ['', t.not_paying, 'Not paying'],
      ['hl', money(t.monthly_cents), 'Monthly income'], ['', money(t.collected_month_cents), 'Paid this month'], ['', money(t.collected_all_cents), 'Paid in total'],
      ['', t.trial_paypal, 'On trial, PayPal set'],
    ].map(function (s) { return '<div class="stat ' + s[0] + '"><b>' + esc(s[1]) + '</b><span>' + esc(s[2]) + '</span></div>'; }).join('');
    $('#o-plans').innerHTML = '<span>Solo: ' + t.plans.solo + '</span><span>Fleet: ' + t.plans.fleet + '</span><span>Enterprise: ' + t.plans.enterprise + '</span>';

    var rows = data.signups.filter(function (s) {
      if (filter === 'trial') return s.standing === 'trial' || s.standing === 'trial_paypal';
      if (filter === 'paying') return s.standing === 'paying';
      if (filter === 'not') return s.standing === 'not_paying' || s.standing === 'stopped';
      return true;
    });
    $('#o-list').innerHTML = rows.length ? rows.map(function (s) {
      var st = STANDING[s.standing] || ['', 't-grey', ''];
      var facts = [
        ['Signed up', when(s.created_at)],
        ['Country', s.country],
        ['Phone', s.phone || '-'],
        [s.standing.indexOf('trial') === 0 ? 'Trial ends' : 'Trial ended', day(s.trial_ends)],
        ['Paid in total', money(s.paid_total_cents)],
        ['Last paid', s.last_paid_at ? when(s.last_paid_at) : '-'],
      ];
      if (s.app) facts.push(['In the app', APP_ACCESS[s.app.access] || s.app.access], ['Tows, last 30 days', s.app.jobs_30d]);
      return '<div class="su"><div class="su-top"><b>' + esc(s.company_name) + '</b><span class="tag2 ' + st[1] + '">' + esc(st[0]) + '</span></div>' +
        '<div class="who">' + esc(s.contact_name) + ' · ' + esc(s.email) + '</div>' +
        '<div class="meta"><span class="tag2 t-plan">' + esc(s.plan_name) + ' ' + money(s.price_cents) + '/mo</span>' +
        (st[2] ? '<span class="tag2 t-grey">' + esc(st[2]) + '</span>' : '') +
        (!s.plan_in_app && !PREVIEW ? '<button class="tag2 t-not linkish" data-retry="' + esc(s.id) + '">Plan not set in app: retry</button>' : '') +
        '</div><div class="facts">' + facts.map(function (f) { return '<span>' + esc(f[0]) + '<br><b>' + esc(f[1]) + '</b></span>'; }).join('') + '</div></div>';
    }).join('') : '<div class="empty">' + (data.signups.length ? 'No sign-ups here.' : 'No sign-ups yet. They show here as soon as someone starts a free trial.') + '</div>';

    renderPaypal();
    renderVideo();
    $('#o-app-owner').href = data.app_owner_url || $('#o-app-owner').href;
    $('#o-app-link').textContent = data.app_link
      ? 'Connected to the app: plans and PayPal payments go into it by themselves.'
      : 'Not connected to the app yet: plans and payments are not going into the app by themselves.';
    if (data.unmarked_payments) $('#o-app-link').textContent += ' ' + data.unmarked_payments + ' PayPal payment(s) still need to go into the app: tap retry on the company.';
  }

  function renderPaypal() {
    var p = data.paypal;
    var box = $('#o-paypal');
    if (p.connected) {
      box.innerHTML = '<h2 class="h3"><span class="ok-dot"></span>PayPal is connected</h2>' +
        '<p class="soft">' + (p.mode === 'live' ? 'Live payments' : 'Sandbox (test) payments') + ', app ending ' + esc(p.client_id_end) + '. ' +
        (p.webhook ? 'Monthly payments and cancels come in by themselves.' : 'The payment alerts (webhook) could not be set up: connect again.') + '</p>' +
        '<button class="btn btn-light btn-sm" id="pp-again" type="button">Connect a different PayPal</button> ' +
        '<button class="btn btn-light btn-sm" id="pp-off" type="button">Switch PayPal off</button>';
      $('#pp-again').onclick = function () { paypalForm(box); };
      $('#pp-off').onclick = function () {
        if (!confirm('Switch PayPal off? New sign-ups will not be able to pay online until you connect it again. Payments already set up keep running in PayPal.')) return;
        api('POST', '/api/owner/paypal/off', {}).then(load).catch(function (e) { alert(e.message); });
      };
    } else paypalForm(box);
  }

  function paypalForm(box) {
    box.innerHTML = '<h2 class="h3"><span class="off-dot"></span>Connect your PayPal</h2>' +
      '<p class="soft">Customers pay you monthly by PayPal. Connect your PayPal business account once and the site sets up the three plans and the payment alerts by itself.</p>' +
      '<ol class="howto"><li>On your phone, open developer.paypal.com and log in with your PayPal business account.</li><li>Tap Apps &amp; Credentials, then switch to Live.</li><li>Open your app (or tap Create App), then copy the Client ID and the Secret.</li><li>Paste them here and tap Connect.</li></ol>' +
      '<form id="pp-form" class="form" novalidate>' +
      '<div class="field"><label for="pp-id">Client ID</label><input id="pp-id" name="client_id" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="field"><label for="pp-secret">Secret</label><input id="pp-secret" name="secret" type="password" autocomplete="off"></div>' +
      '<div class="seg"><label><input type="radio" name="mode" value="live" checked>Live</label><label><input type="radio" name="mode" value="sandbox">Sandbox (test)</label></div>' +
      '<div class="err hidden" id="pp-err" role="alert"></div>' +
      '<button class="btn btn-dark btn-lg btn-block" type="submit">Connect PayPal</button></form>';
    $('#pp-form').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      var btn = f.querySelector('button[type=submit]');
      var errBox = $('#pp-err');
      errBox.classList.add('hidden');
      if (PREVIEW) return;
      btn.disabled = true; btn.textContent = 'Connecting…';
      api('POST', '/api/owner/paypal', { client_id: $('#pp-id').value.trim(), secret: $('#pp-secret').value.trim(), mode: (f.querySelector('input[name=mode]:checked') || {}).value || 'live' })
        .then(function () { load(); })
        .catch(function (x) { btn.disabled = false; btn.textContent = 'Connect PayPal'; errBox.textContent = x.message; errBox.classList.remove('hidden'); });
    };
  }

  function renderVideo() {
    var box = $('#o-video');
    box.innerHTML = '<h2 class="h3">Demo video on the home page</h2>' +
      '<p class="soft">Paste a YouTube or Vimeo link, or a link to an .mp4 file. Leave it empty to show "Demo video, coming soon".</p>' +
      '<form id="v-form" class="form" novalidate><div class="field"><label for="v-link">Video link</label><input id="v-link" name="link" inputmode="url" autocomplete="off" value="' + esc(data.video_link || '') + '"></div>' +
      '<div class="err hidden" id="v-err" role="alert"></div><div class="ok-box hidden" id="v-ok">Saved. The home page shows it now.</div>' +
      '<button class="btn btn-light btn-lg btn-block" type="submit">Save video</button></form>';
    $('#v-form').onsubmit = function (e) {
      e.preventDefault();
      if (PREVIEW) return;
      $('#v-err').classList.add('hidden'); $('#v-ok').classList.add('hidden');
      api('POST', '/api/owner/video', { link: $('#v-link').value.trim() })
        .then(function () { $('#v-ok').classList.remove('hidden'); data.video_link = $('#v-link').value.trim(); })
        .catch(function (x) { $('#v-err').textContent = x.message; $('#v-err').classList.remove('hidden'); });
    };
  }

  function load() {
    if (PREVIEW) { data = window.MT_PREVIEW_OWNER; view('main'); render(); return Promise.resolve(); }
    return api('GET', '/api/owner/overview').then(function (d) { data = d; view('main'); render(); }).catch(function (e) {
      if (e.status === 401) view('login');
      else { view('main'); $('#o-list').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
    });
  }

  $('#login-form').onsubmit = function (e) {
    e.preventDefault();
    var box = $('#login-err');
    box.classList.add('hidden');
    api('POST', '/api/owner/login', { key: $('#o-key').value }).then(function () { $('#o-key').value = ''; load(); })
      .catch(function (x) { box.textContent = x.message; box.classList.remove('hidden'); });
  };
  $('#o-filters').onclick = function (e) {
    var b = e.target.closest('button[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
    render();
  };
  $('#o-list').onclick = function (e) {
    var b = e.target.closest('[data-retry]');
    if (!b) return;
    b.disabled = true; b.textContent = 'Trying…';
    api('POST', '/api/owner/signups/' + b.dataset.retry + '/retry', {}).then(load).catch(function (x) { alert(x.message); load(); });
  };
  $('#o-refresh').onclick = function () { load(); };
  $('#o-logout').onclick = function () { api('POST', '/api/owner/logout', {}).then(function () { view('login'); }).catch(function () { view('login'); }); };
  load();
})();
