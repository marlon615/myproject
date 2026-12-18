// Optional: when ANTHROPIC_API_KEY is set, Claude words the friendlier answers for open questions.
// It is NEVER used for allergy or ingredient questions (those come from the owner's ingredients only),
// it can only point to dishes that are on this menu, and if it is slow or fails, the built-in assistant answers.
import { answer } from '../../public/shared/menu-ai.js';

const SAFE_INTENTS = new Set(['recommend', 'search', 'unknown', 'dish', 'greet']);

export async function smartAnswer(env, message, menu, ctx) {
  const base = answer(message, menu, ctx);
  if (!env.ANTHROPIC_API_KEY || !SAFE_INTENTS.has(base.intent) || base.safety) return base;
  const ids = new Set(menu.dishes.map((d) => d.id));
  const sec = new Map(menu.sections.map((s) => [s.id, s.name]));
  const list = menu.dishes.map((d) => `#${d.id} ${d.name} (${sec.get(d.section_id) || ''}, $${(d.price_cents / 100).toFixed(2)}${d.tags ? ', ' + d.tags : ''}): ${d.description}`).join('\n');
  const system = `You are the friendly menu assistant at ${menu.restaurant.name}, chatting with a diner at their table on their phone. Keep replies to 1-3 short, warm sentences. Only suggest dishes from the menu below, by their #id. Never answer allergy, ingredient, diet or health questions and never guess what is in a dish: if asked, say the menu assistant can check the ingredients the kitchen listed, if they ask "does X have nuts" for example. Never promise prices or offers that are not shown.${ctx.name ? ` The diner's name is ${ctx.name}.` : ''}
Reply ONLY with JSON: {"reply": "...", "dish_ids": [numbers]}

MENU:
${list}`;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env.AI_MODEL || 'claude-haiku-5-5', max_tokens: 400, system, messages: [{ role: 'user', content: String(message).slice(0, 500) }] }),
    });
    clearTimeout(t);
    if (!res.ok) return base;
    const data = await res.json();
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const dishIds = (j.dish_ids || []).map(Number).filter((id) => ids.has(id)).slice(0, 8);
    if (typeof j.reply !== 'string' || !j.reply.trim()) return base;
    return { ...base, text: j.reply.trim().slice(0, 800), dishes: dishIds.length ? dishIds : base.dishes, by: 'claude' };
  } catch {
    return base;
  }
}
