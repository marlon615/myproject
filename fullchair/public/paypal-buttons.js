// PayPal's own Smart Buttons for the monthly plan: a PayPal button and a "Debit or Credit Card" button.
// PayPal decides which buttons it offers (by the owner's PayPal account, the buyer's country and its own checks),
// so each button is shown only when PayPal says it is available.

const SDK_HOST = 'https://www.paypal.com/sdk/js';
let loading = null;
let loadedUrl = '';

export function cspNonce() {
  return document.querySelector('meta[name="csp-nonce"]')?.content || '';
}

export function sdkUrl(clientId, currency = 'USD') {
  const q = new URLSearchParams({
    'client-id': clientId,
    vault: 'true',
    intent: 'subscription',
    currency,
    components: 'buttons',
    'enable-funding': 'card',
  });
  return `${SDK_HOST}?${q}`;
}

/** Load PayPal's script once. Resolves with window.paypal, or rejects if it cannot load (offline, blocked). */
export function loadPaypal(clientId, currency = 'USD', { timeoutMs = 20000 } = {}) {
  const url = sdkUrl(clientId, currency);
  if (window.paypal && loadedUrl === url) return Promise.resolve(window.paypal);
  if (loading && loadedUrl === url) return loading;
  loadedUrl = url;
  loading = new Promise((resolve, reject) => {
    document.querySelectorAll('script[data-fc-paypal]').forEach((s) => s.remove());
    if (window.paypal) try { delete window.paypal; } catch { window.paypal = undefined; }
    const s = document.createElement('script');
    const nonce = cspNonce();
    s.src = url;
    s.async = true;
    s.dataset.fcPaypal = '1';
    if (nonce) { s.nonce = nonce; s.setAttribute('data-csp-nonce', nonce); }
    s.setAttribute('data-page-type', 'checkout');
    const timer = setTimeout(() => { loading = null; reject(new Error('PayPal took too long to load.')); }, timeoutMs);
    s.onload = () => {
      clearTimeout(timer);
      if (window.paypal && typeof window.paypal.Buttons === 'function') resolve(window.paypal);
      else { loading = null; reject(new Error('PayPal did not load.')); }
    };
    s.onerror = () => { clearTimeout(timer); loading = null; reject(new Error('PayPal could not be reached.')); };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * Put PayPal's subscription buttons into `paypalBox` and `cardBox`.
 * setup: { client_id, plan_id, custom_id, currency }
 * Returns { paypal: bool, card: bool }: which buttons PayPal offered.
 */
export async function renderSubscriptionButtons(setup, { paypalBox, cardBox, onApproved, onError, onCancel }) {
  const paypal = await loadPaypal(setup.client_id, setup.currency || 'USD');
  const common = {
    createSubscription: (data, actions) => actions.subscription.create({
      plan_id: setup.plan_id,
      custom_id: setup.custom_id,
      application_context: { brand_name: 'FullChair', shipping_preference: 'NO_SHIPPING', user_action: 'SUBSCRIBE_NOW' },
    }),
    onApprove: (data) => onApproved(data.subscriptionID),
    onCancel: () => onCancel && onCancel(),
    onError: (err) => onError && onError(err),
  };
  const shown = { paypal: false, card: false };
  const paypalBtn = paypal.Buttons({ ...common, fundingSource: paypal.FUNDING.PAYPAL, style: { layout: 'vertical', color: 'gold', shape: 'rect', label: 'subscribe', height: 48 } });
  if (paypalBtn.isEligible()) { await paypalBtn.render(paypalBox); shown.paypal = true; }
  const cardBtn = paypal.Buttons({ ...common, fundingSource: paypal.FUNDING.CARD, style: { layout: 'vertical', color: 'black', shape: 'rect', height: 48 } });
  if (cardBtn.isEligible()) { await cardBtn.render(cardBox); shown.card = true; }
  return shown;
}

/** For the owner: does PayPal offer the "Debit or Credit Card" button for subscriptions on this account, from here? */
export async function cardEligible(clientId, currency = 'USD') {
  const paypal = await loadPaypal(clientId, currency);
  const btn = paypal.Buttons({ fundingSource: paypal.FUNDING.CARD, createSubscription: () => '' });
  const pp = paypal.Buttons({ fundingSource: paypal.FUNDING.PAYPAL, createSubscription: () => '' });
  return { card: !!btn.isEligible(), paypal: !!pp.isEligible() };
}
