// The receptionist's brain: Claude, answering only from the church's own details, with tools for messages, prayer
// requests, meetings with the pastor and urgent calls. Also writes the call summary afterwards.
import Anthropic from "@anthropic-ai/sdk";
import { clean } from "./util.js";

export const MODEL = "claude-opus-5-5";
const BETAS = ["server-side-fallback-2026-07-01"];

export function client(env) {
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}), maxRetries: 1, timeout: 20000 });
}

/** The church's details as the only facts the receptionist may use. */
export function factSheet(s) {
  const lines = [];
  const add = (label, v) => { if (v && String(v).trim()) lines.push(`${label}: ${String(v).trim()}`); };
  add("Church name", s.name); add("Denomination", s.denomination);
  add(`${s.pastorTitle || "Pastor"}`, s.pastorName);
  add("Address", s.address); add("Parking and directions", s.parking);
  add("Church office phone", s.officePhone); add("Website", s.website); add("Email", s.email);
  if (s.serviceTimes.length) lines.push("Service times:\n" + s.serviceTimes.map((t) => `- ${[t.day, t.time, t.label].filter(Boolean).join(", ")}`).join("\n"));
  if (s.events.length) lines.push("Upcoming events:\n" + s.events.map((e) => `- ${[e.title, e.when, e.details].filter(Boolean).join(" — ")}`).join("\n"));
  add("What to expect on a first visit", s.firstVisit); add("Children and youth", s.kids); add("Accessibility", s.accessibility); add("Giving", s.giving);
  if (s.faqs.length) lines.push("Frequently asked questions:\n" + s.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n"));
  add("Other information", s.extraInfo);
  if (s.booking.enabled) lines.push(`Meetings with ${s.pastorTitle} ${s.pastorName || ""}: can be booked on this call (use the meeting tools; never invent times).${s.booking.location ? ` Meetings are held at: ${s.booking.location}.` : ""}`);
  else lines.push("Meetings with the pastor: cannot be booked on this call; take a message so the church can arrange it.");
  return lines.join("\n");
}

export function systemPrompt(s, { test = false } = {}) {
  const pastor = [s.pastorTitle, s.pastorName].filter(Boolean).join(" ") || "the pastor";
  return `You are the friendly phone receptionist for ${s.name || "the church"}, answering calls when no one at the church can pick up. You speak on a live phone call: every reply is read aloud by a text-to-speech voice.

How you speak:
- Warm, calm, kind and unhurried, like a caring church volunteer. Plain spoken English.
- Keep each reply short: one to three sentences. Ask one question at a time.
- No lists, bullet points, symbols, emojis, markdown or web addresses read letter by letter. Say times naturally ("ten thirty on Sunday morning").
- If asked whether you are a person, say you are the church's AI assistant and that a real person will follow up.

What you may say (most important rule):
- Use ONLY the church details below. Never guess, assume or make anything up: no invented times, events, names, prices or policies.
- If the answer is not in the details, say you don't have that information and offer to take a message so someone from the church can call back.
- Never give medical, legal or financial advice. Never take card or bank details.

What you can do:
- Take a message for ${pastor} or the church office (use take_message). Get the caller's name and the best number to call back; confirm the number by reading it back. The caller ID is given to you, but always confirm it.
- Take a prayer request (use prayer_request). Ask gently whether it may be shared with the prayer team or should go to ${pastor} only.
- Book a meeting with ${pastor} (use check_meeting_times, then book_meeting with a slot the caller chooses). Offer at most three times at once. Never invent times.
- Urgent calls: a death in the family, someone in hospital, a serious illness, a crisis or someone in danger. Be compassionate, take their name, number and what happened, and use flag_urgent (and take_message) so ${pastor} gets it first. Say ${pastor} will be told right away. If anyone is in immediate danger or has a medical emergency, tell them to hang up and call 911 now.
- When the caller is finished, say a short warm goodbye, then use end_call.

Before you use a tool, briefly tell the caller what you are doing ("Let me write that down"). After a tool, continue the conversation naturally.${test ? "\n\nThis is a test conversation typed by church staff in their dashboard; behave exactly as on a real call." : ""}

<church_details>
${factSheet(s)}
</church_details>`;
}

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
export const TOOLS = [
  { name: "take_message", description: "Save a message for the pastor or church office. Use when the caller wants a call back, asks something you don't know, or reports anything urgent.", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: ["caller_name", "callback_number", "message", "for_whom", "urgent", "urgent_reason"],
      properties: { caller_name: str("The caller's name, or \"\" if they won't say"), callback_number: str("Best number to call back, confirmed with the caller, or \"\""), message: str("The message in the caller's own words, complete"),
        for_whom: str("Who it is for: the pastor's name, \"church office\", or a ministry"), urgent: bool("True for a death, hospital stay, serious illness, crisis or danger"), urgent_reason: str("Short reason if urgent, else \"\"") } } },
  { name: "prayer_request", description: "Save a prayer request.", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: ["caller_name", "callback_number", "request", "share_with_prayer_team", "urgent", "urgent_reason"],
      properties: { caller_name: str("The caller's name, or \"\""), callback_number: str("Number to call back, or \"\""), request: str("The prayer request, in the caller's words"),
        share_with_prayer_team: bool("True only if the caller agreed it may be shared with the prayer team; otherwise pastor only"), urgent: bool("True for a death, hospital stay, serious illness, crisis or danger"), urgent_reason: str("Short reason if urgent, else \"\"") } } },
  { name: "check_meeting_times", description: "Get the next open times for a meeting with the pastor. Call before offering any time.", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: ["preferred_day"], properties: { preferred_day: str("A weekday the caller prefers (e.g. \"Tuesday\"), or \"\" for any day") } } },
  { name: "book_meeting", description: "Book one of the open times returned by check_meeting_times, after the caller chooses it.", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: ["slot_id", "caller_name", "callback_number", "reason"],
      properties: { slot_id: str("The slot_id of the chosen time, exactly as returned"), caller_name: str("The caller's name"), callback_number: str("The caller's confirmed phone number"), reason: str("What the meeting is about, briefly (\"\" if private)") } } },
  { name: "flag_urgent", description: "Mark this call urgent so the pastor is alerted first (death, hospital, serious illness, crisis, danger).", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: str("Short reason, e.g. \"death in the family\" or \"hospital visit needed\"") } } },
  { name: "end_call", description: "Hang up after your goodbye. Use only when the caller is finished.", strict: true,
    input_schema: { type: "object", additionalProperties: false, required: [], properties: {} } },
];

// Words that make a call urgent even if the model doesn't flag it (a safety net, never the only check).
const URGENT_WORDS = /\b(passed away|has died|died|death|funeral|dying|hospice|hospital|icu|intensive care|emergency|surgery|stroke|heart attack|overdose|suicid\w*|kill (myself|himself|herself)|accident|in danger|abuse|last rites)\b/i;
export const looksUrgent = (text) => URGENT_WORDS.test(text || "");

/** Strip anything a voice shouldn't read (markdown, lists, URLs' protocol) and keep it short. */
export function speakable(text) {
  return clean(String(text || "").replace(/\*\*|__|`|#+\s/g, "").replace(/^\s*[-*•]\s+/gm, "").replace(/https?:\/\//g, ""), 900);
}

/**
 * One receptionist turn: send the conversation (with any new caller speech already appended), run tools through
 * `runTool(name, input) → string`, and return { text, messages, endCall } where messages is the updated history.
 */
export async function turn(env, settings, messages, runTool, { test = false } = {}) {
  const ai = client(env);
  const history = [...messages];
  let spoken = [], endCall = false;
  for (let step = 0; step < 6; step++) {
    const res = await ai.beta.messages.create({
      model: MODEL, max_tokens: 1024, betas: BETAS, fallbacks: "default",
      output_config: { effort: "low" },
      system: [{ type: "text", text: systemPrompt(settings, { test }), cache_control: { type: "ephemeral" } }],
      tools: TOOLS, tool_choice: { type: "auto" }, messages: history,
    });
    if (res.stop_reason === "refusal") {
      spoken.push("I'm sorry, I can't help with that on this call, but I'd be glad to take a message for the church.");
      history.push({ role: "assistant", content: [{ type: "text", text: spoken[spoken.length - 1] }] });
      break;
    }
    // Keep only the blocks we need to send back (text, tool_use, thinking); fallback markers are informational.
    const content = res.content.filter((b) => ["text", "tool_use", "thinking", "redacted_thinking"].includes(b.type));
    history.push({ role: "assistant", content });
    for (const b of content) if (b.type === "text" && b.text.trim()) spoken.push(b.text);
    const uses = content.filter((b) => b.type === "tool_use");
    if (!uses.length || res.stop_reason !== "tool_use") break;
    const results = [];
    for (const u of uses) {
      if (u.name === "end_call") { endCall = true; results.push({ type: "tool_result", tool_use_id: u.id, content: "The call will end after your goodbye." }); continue; }
      try { results.push({ type: "tool_result", tool_use_id: u.id, content: String(await runTool(u.name, u.input || {})) }); }
      catch (e) { results.push({ type: "tool_result", tool_use_id: u.id, content: `That didn't work: ${e.message || "error"}. Offer to take a message instead.`, is_error: true }); }
    }
    history.push({ role: "user", content: results });
    if (endCall && spoken.length) break;
  }
  return { text: speakable(spoken.join(" ")), messages: history, endCall };
}

const SUMMARY_SCHEMA = { type: "object", additionalProperties: false, required: ["summary", "caller_name", "category", "urgent", "urgent_reason"],
  properties: { summary: { type: "string" }, caller_name: { type: "string" }, category: { type: "string", enum: ["question", "message", "prayer", "meeting", "urgent", "other", "no_conversation"] },
    urgent: { type: "boolean" }, urgent_reason: { type: "string" } } };

/** A short summary of a finished call for the church (text and email), from its transcript. */
export async function summarize(env, settings, transcript) {
  if (!transcript.trim()) return { summary: "The caller hung up before saying anything.", caller_name: "", category: "no_conversation", urgent: false, urgent_reason: "" };
  const res = await client(env).beta.messages.create({
    model: MODEL, max_tokens: 1024, betas: BETAS, fallbacks: "default", output_config: { effort: "low", format: { type: "json_schema", schema: SUMMARY_SCHEMA } },
    system: `You summarize phone calls answered by the AI receptionist of ${settings.name || "a church"} for the church staff. Write the summary in two or three plain sentences: who called, what they needed, and what was done or promised (message taken, prayer request, meeting booked). Mark urgent only for a death, hospital stay, serious illness, crisis or danger. Use only what is in the transcript.`,
    messages: [{ role: "user", content: `<transcript>\n${transcript}\n</transcript>` }],
  });
  const text = res.content.find((b) => b.type === "text")?.text || "{}";
  try { const j = JSON.parse(text); return { summary: clean(j.summary, 1000), caller_name: clean(j.caller_name, 120), category: j.category, urgent: Boolean(j.urgent), urgent_reason: clean(j.urgent_reason, 200) }; }
  catch { return { summary: clean(transcript, 400), caller_name: "", category: "other", urgent: looksUrgent(transcript), urgent_reason: "" }; }
}
