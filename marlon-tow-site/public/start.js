// Sign-up: 1 pick a plan, 2 company details (the free trial and the boss login start here), 3 PayPal monthly payment.
// /pay uses the same page to set up payment later, found by the sign-up email.
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var PREVIEW = !!window.MT_PREVIEW;
  var PLANS = [
    { id: 'solo', name: 'Solo', price_cents: 3400, trucks: '1 truck' },
    { id: 'fleet', name: 'Fleet', price_cents: 9000, trucks: 'Up to 10 trucks' },
    { id: 'enterprise', name: 'Enterprise', price_cents: 23500, trucks: 'Any number of trucks' },
  ];
  var state = { plan: 'fleet', config: null, signup: null, paypal: true, appUrl: '' };
  var params = new URLSearchParams(location.search);

  function money(c) { return '$' + (c / 100).toFixed(c % 100 ? 2 : 0); }
  function planOf(id) { return PLANS.find(function (p) { return p.id === id; }) || PLANS[1]; }
  function niceDate(d) {
    if (!d) return '';
    var t = new Date(d + 'T12:00:00Z');
    return t.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function show(id, step) {
    ['step-plan', 'step-company', 'step-pay', 'step-find', 'step-done'].forEach(function (s) { $('#' + s).classList.toggle('hidden', s !== id); });
    var bars = document.querySelectorAll('#progress span');
    bars.forEach(function (b, i) { b.classList.toggle('on', i < step); });
    $('#progress').classList.toggle('hidden', !step);
    window.scrollTo(0, 0);
  }
  function err(el, msg) { el.textContent = msg || ''; el.classList.toggle('hidden', !msg); }
  function busy(btn, on, text) {
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.textContent = text || 'One moment…'; }
    else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
  }
  function api(path, body) {
    return fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || 'Something went wrong. Please try again.'); e.code = d.code; e.status = r.status; throw e; }
        return d;
      });
    }, function () { throw new Error('No connection. Check your signal and try again.'); });
  }
  function setLogin(url) {
    if (!url) return;
    document.querySelectorAll('[data-app-login]').forEach(function (a) { a.href = url + '/?login=1'; });
  }

  // ---- Step 1: plan ----
  function renderPlans() {
    $('#plan-pick').innerHTML = PLANS.map(function (p) {
      return '<label><input type="radio" name="plan" value="' + p.id + '"' + (p.id === state.plan ? ' checked' : '') + '>' +
        '<span class="pn"><b>' + p.name + '</b><span>' + p.trucks + '. Unlimited drivers and tows.</span></span>' +
        '<span class="pp">' + money(p.price_cents) + '<small>/mo</small></span></label>';
    }).join('');
  }
  $('#plan-form').onsubmit = function (e) {
    e.preventDefault();
    var c = document.querySelector('input[name=plan]:checked');
    if (c) state.plan = c.value;
    toCompany();
  };
  function toCompany() {
    var p = planOf(state.plan);
    $('#plan-line').textContent = p.name + ' plan, ' + money(p.price_cents) + ' a month after 14 days free.';
    show('step-company', 2);
    setTimeout(function () { $('#f-company').focus(); }, 50);
  }
  $('#change-plan').onclick = function () { renderPlans(); show('step-plan', 1); };

  // ---- Step 2: company ----
  $('#pw-toggle').onclick = function () {
    var i = $('#f-pw');
    i.type = i.type === 'password' ? 'text' : 'password';
    this.textContent = i.type === 'password' ? 'Show' : 'Hide';
  };
  function loadCountries() {
    if (PREVIEW) return;
    api('/api/countries').then(function (d) {
      var list = (d && d.countries) || [];
      if (!list.length) return;
      var sel = $('#f-country');
      var keep = sel.value || 'US';
      sel.innerHTML = list.map(function (c) {
        var code = c.code || c[0];
        var name = c.name || c[1];
        return '<option value="' + esc(code) + '">' + esc(name) + '</option>';
      }).join('');
      sel.value = keep;
      if (!sel.value) sel.value = d.default || 'US';
    }).catch(function () {});
  }
  $('#company-form').onsubmit = function (e) {
    e.preventDefault();
    var data = {
      plan: state.plan,
      company_name: $('#f-company').value.trim(), name: $('#f-name').value.trim(), email: $('#f-email').value.trim(),
      phone: $('#f-phone').value.trim(), country: $('#f-country').value, password: $('#f-pw').value,
    };
    var box = $('#company-err');
    if (!data.company_name) return err(box, 'Enter your company name.');
    if (!data.name) return err(box, 'Enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email)) return err(box, 'Enter a real email address.');
    if (data.password.length < 8) return err(box, 'Your password needs at least 8 characters.');
    err(box, '');
    var btn = $('#company-btn');
    busy(btn, true, 'Making your account…');
    var done = PREVIEW
      ? Promise.resolve({ signup_id: 'preview', trial_ends: previewTrialEnd(), paypal: true })
      : api('/api/signup', data);
    done.then(function (r) {
      busy(btn, false);
      $('#f-pw').value = '';
      state.signup = { id: r.signup_id, plan: state.plan, trial_ends: r.trial_ends, email: data.email, sub_status: 'none' };
      state.paypal = r.paypal;
      try { sessionStorage.setItem('mt_signup', JSON.stringify(state.signup)); } catch (x) {}
      toPay();
    }).catch(function (x) {
      busy(btn, false);
      if (x.code === 'email_taken') {
        box.innerHTML = esc(x.message) + ' <a data-app-login href="' + esc((state.appUrl || 'https://marlon-tow.marlon615.workers.dev') + '/?login=1') + '">Log in</a>';
        box.classList.remove('hidden');
      } else err(box, x.message);
    });
  };
  function previewTrialEnd() {
    var d = new Date(Date.now() + 14 * 86400000);
    return d.toISOString().slice(0, 10);
  }

  // ---- Step 3: PayPal ----
  function toPay(note) {
    var s = state.signup;
    var p = planOf(s.plan);
    $('#pay-summary').innerHTML =
      '<div><span>Plan</span><b>' + esc(p.name) + ' (' + esc(p.trucks.toLowerCase()) + ')</b></div>' +
      '<div><span>Today</span><b>$0.00</b></div>' +
      '<div><span>Free trial ends</span><b>' + esc(niceDate(s.trial_ends)) + '</b></div>' +
      '<div><span>Then every month</span><b>' + money(p.price_cents) + ' USD</b></div>';
    var noteEl = $('#pay-note');
    if (!state.paypal) {
      noteEl.textContent = 'Online payment is being switched on. Your free trial has started, and we will send you a payment link before it ends.';
      noteEl.classList.remove('hidden');
      $('#paypal-btn').classList.add('hidden');
      var go = document.createElement('a');
      go.className = 'btn btn-primary btn-lg btn-block mt12';
      go.href = (state.appUrl || 'https://marlon-tow.marlon615.workers.dev') + '/?login=1';
      go.textContent = 'Open Marlon Tow and log in';
      noteEl.after(go);
    } else if (note) {
      noteEl.textContent = note;
      noteEl.classList.remove('hidden');
    } else noteEl.classList.add('hidden');
    show('step-pay', 3);
  }
  $('#paypal-btn').onclick = function () {
    var btn = this;
    err($('#pay-err'), '');
    if (PREVIEW) return toDone();
    busy(btn, true, 'Opening PayPal…');
    api('/api/pay/start', { signup_id: state.signup.id }).then(function (r) {
      if (r.already) { busy(btn, false); return toDone(); }
      location.href = r.approve_url;
    }).catch(function (x) {
      busy(btn, false);
      if (x.code === 'paypal_off') { state.paypal = false; return toPay(); }
      err($('#pay-err'), x.message);
    });
  };

  // ---- Done ----
  function toDone() {
    var s = state.signup;
    var p = planOf(s.plan);
    $('#done-line').textContent = 'Your free trial has started and your monthly payment is set up.';
    $('#done-summary').innerHTML =
      '<div><span>Your login</span><b>' + esc(s.email) + '</b></div>' +
      '<div><span>Plan</span><b>' + esc(p.name) + ', ' + money(p.price_cents) + '/mo</b></div>' +
      '<div><span>First payment</span><b>' + esc(niceDate(s.trial_ends)) + '</b></div>';
    try { sessionStorage.removeItem('mt_signup'); } catch (x) {}
    show('step-done', 0);
  }

  // ---- Pay later: find by email ----
  $('#find-form').onsubmit = function (e) {
    e.preventDefault();
    var email = $('#f-find').value.trim();
    var box = $('#find-err');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return err(box, 'Enter a real email address.');
    err(box, '');
    if (PREVIEW) { state.signup = { id: 'preview', plan: 'fleet', trial_ends: previewTrialEnd(), email: email }; return toPay(); }
    api('/api/pay/find', { email: email }).then(function (r) {
      state.signup = r.signup;
      state.paypal = r.paypal;
      if (r.signup.sub_status === 'active') return toDone();
      toPay();
    }).catch(function (x) { err(box, x.message); });
  };

  // ---- Start ----
  if (params.get('plan') && PLANS.some(function (p) { return p.id === params.get('plan'); })) state.plan = params.get('plan');
  renderPlans();
  if (!PREVIEW) {
    api('/api/config').then(function (c) {
      state.config = c;
      state.appUrl = c.app_url || '';
      setLogin(state.appUrl);
      if (c.plans && c.plans.length) PLANS = c.plans;
      state.paypal = !!c.paypal;
      if (!$('#step-plan').classList.contains('hidden')) renderPlans();
    }).catch(function () {});
  }
  loadCountries();

  var back = params.get('paypal');
  var sid = params.get('s');
  if (sid && back) {
    // Back from PayPal.
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem('mt_signup') || 'null'); } catch (x) {}
    show('step-pay', 3);
    $('#pay-summary').innerHTML = '<div><span>Checking with PayPal…</span><b></b></div>';
    if (back === 'done') {
      api('/api/pay/confirm', { signup_id: sid, subscription_id: params.get('subscription_id') || '' }).then(function (r) {
        state.signup = r.signup;
        history.replaceState(null, '', location.pathname);
        if (r.active) toDone();
        else toPay('PayPal has not finished setting up the payment yet. Try again in a moment.');
      }).catch(function (x) {
        state.signup = saved || { id: sid, plan: state.plan, email: '', trial_ends: '' };
        toPay();
        err($('#pay-err'), x.message);
      });
    } else {
      api('/api/pay/status', { signup_id: sid }).then(function (r) {
        state.signup = r.signup;
        toPay('The PayPal payment was not set up. Your free trial is still on. Tap the button to try again.');
      }).catch(function (x) {
        show('step-find', 0);
        err($('#find-err'), x.message);
      });
    }
  } else if (document.body.dataset.mode === 'pay') {
    show('step-find', 0);
  } else if (params.get('plan')) {
    toCompany();
  } else {
    show('step-plan', 1);
  }
})();
