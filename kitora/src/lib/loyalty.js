// Free-treat codes, the one 7-day extension, bring-a-friend rewards and birthday texts.
// Texts are written to the "texts" table and HELD: nothing is sent until a texting provider is switched on
// (US marketing texts need the diner's consent, which the sign-up form collects, and 10DLC registration).
import { DAY, randomCode, nowMs, localDate, daysToBirthday, fmtDate, prettyCode } from './util.js';

export async function issueCode(env, r, diner, { kind, reward, days = r.offer_days, forFriend = null }) {
  const now = nowMs(env);
  for (let i = 0; i < 6; i++) {
    const code = randomCode().replace('-', '');
    try {
      return await env.DB.prepare('INSERT INTO codes (restaurant_id, diner_id, code, kind, reward, created_at, expires_at, for_friend_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
        .bind(r.id, diner.id, code, kind, reward, now, now + days * DAY, forFriend).first();
    } catch (e) { if (!/UNIQUE/i.test(String(e.message))) throw e; }
  }
  throw new Error('Could not make a unique code');
}

export function codeView(c, tz) {
  return { id: c.id, code: prettyCode(c.code), kind: c.kind, reward: c.reward, expires_at: c.expires_at, expires_on: fmtDate(c.expires_at - 1, tz), used_at: c.used_at, extended: !!c.extended };
}

export async function queueText(env, r, diner, kind, body, dedupe) {
  if (!diner.text_consent) return null; // no consent, no texts, ever
  const res = await env.DB.prepare('INSERT OR IGNORE INTO texts (restaurant_id, diner_id, kind, body, dedupe, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(r.id, diner.id, kind, body + ' Reply STOP to opt out.', dedupe, nowMs(env)).run();
  return res.meta.changes ? true : null;
}

const first = (name) => String(name || '').split(' ')[0];

/** Runs every hour: extensions two days before expiry, birthday texts a week before and a few days before. */
export async function dailyJobs(env) {
  const now = nowMs(env);
  const rs = (await env.DB.prepare("SELECT * FROM restaurants WHERE status = 'active'").all()).results;
  let extended = 0, birthday = 0;
  for (const r of rs) {
    // One 7-day extension, about 2 days before an unused welcome or friend code runs out.
    const due = (await env.DB.prepare(`SELECT c.*, d.name, d.text_consent, d.id AS did FROM codes c JOIN diners d ON d.id = c.diner_id
      WHERE c.restaurant_id = ? AND c.used_at IS NULL AND c.extended = 0 AND c.kind IN ('welcome', 'friend') AND c.expires_at > ? AND c.expires_at <= ?`)
      .bind(r.id, now, now + 2 * DAY).all()).results;
    for (const c of due) {
      const until = c.expires_at + r.extension_days * DAY;
      await env.DB.prepare('UPDATE codes SET extended = 1, expires_at = ? WHERE id = ? AND extended = 0').bind(until, c.id).run();
      await queueText(env, r, { id: c.did, text_consent: c.text_consent }, 'extension',
        `Hi ${first(c.name)}, good news from ${r.name}: we've held your ${c.reward.toLowerCase()} for another ${r.extension_days} days. Show code ${prettyCode(c.code)} by ${fmtDate(until - 1, r.timezone)}.`, `ext:${c.id}`);
      extended++;
    }
    // Birthdays: a text a week before, a follow-up 3 days before if they haven't come in since.
    const today = localDate(now, r.timezone);
    const diners = (await env.DB.prepare('SELECT * FROM diners WHERE restaurant_id = ? AND text_consent = 1 AND bday_month IS NOT NULL').bind(r.id).all()).results;
    for (const d of diners) {
      const n = daysToBirthday(today.iso, d.bday_month, d.bday_day);
      const bdayYear = today.m > d.bday_month || (today.m === d.bday_month && today.d > d.bday_day) ? today.y + 1 : today.y;
      if (n === 7) {
        const sent = await queueText(env, r, d, 'birthday_week', `Hi ${first(d.name)}, next week is your birthday! Stop by ${r.name}, we have something special for you: ${r.birthday_gift.charAt(0).toLowerCase() + r.birthday_gift.slice(1)}.`, `bday1:${d.id}:${bdayYear}`);
        if (sent) {
          const exists = await env.DB.prepare("SELECT id FROM codes WHERE diner_id = ? AND kind = 'birthday' AND created_at > ?").bind(d.id, now - 30 * DAY).first();
          if (!exists) await issueCode(env, r, d, { kind: 'birthday', reward: r.birthday_gift, days: 14 });
          birthday++;
        }
      } else if (n === 3) {
        const firstText = await env.DB.prepare('SELECT created_at FROM texts WHERE restaurant_id = ? AND dedupe = ?').bind(r.id, `bday1:${d.id}:${bdayYear}`).first();
        const cameIn = firstText && d.last_visit_day && d.last_visit_day > localDate(firstText.created_at, r.timezone).iso;
        if (firstText && !cameIn && await queueText(env, r, d, 'birthday_followup', `Hey ${first(d.name)}, we still have that birthday treat waiting for you at ${r.name}. Hope to see you soon!`, `bday2:${d.id}:${bdayYear}`)) birthday++;
      }
    }
  }
  return { extended, birthday };
}
