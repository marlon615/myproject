// Which optional parts of FullChair are switched on in this deployment.

/** AI booking replies work only once both the AI key and a messaging app (WhatsApp or Instagram) are set up. */
export function aiReady(env) {
  const messaging = !!(env.META_APP_ID && env.META_APP_SECRET && env.META_CONFIG_ID) || !!(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET);
  return !!env.ANTHROPIC_API_KEY && messaging;
}

/** Accounts made without an email get this placeholder, because the email column must be unique. Never shown. */
export const PLACEHOLDER_EMAIL_DOMAIN = 'users.fullchair.invalid';
export function isPlaceholderEmail(email) {
  return !email || String(email).endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}
