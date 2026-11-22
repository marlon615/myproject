// Sign up, sign in, password reset and team invitations.
import { $, api, form, toast } from "./common.js";

const plan = new URLSearchParams(location.search).get("plan");
const go = (churchId) => location.replace(`/app${plan ? `?plan=${encodeURIComponent(plan)}` : ""}${churchId ? `#/` : ""}`);

if ($("#signup")) form($("#signup"), async (d) => {
  if (!$("#agree").checked) throw new Error("Please read and tick “I agree” to continue.");
  const r = await api("/api/signup", { method: "POST", body: { churchName: d.churchName, name: d.name, email: d.email, password: d.password, agree: true } });
  go(r.churchId);
});

if ($("#login")) {
  form($("#login"), async (d) => { await api("/api/login", { method: "POST", body: { email: d.email, password: d.password } }); location.replace("/app"); });
  $("#forgotBtn").addEventListener("click", () => { $("#forgot").hidden = false; $("#femail").value = $("#email").value; $("#femail").focus(); });
  form($("#forgot"), async (d) => {
    await api("/api/forgot", { method: "POST", body: { email: d.email } });
    $("#forgot").innerHTML = `<div class="okbox" style="margin:0">If that email has a Greetwell Desk account, a reset link is on its way. Check your inbox.</div>`;
  });
}

const token = new URLSearchParams(location.hash.slice(1)).get("t");

if ($("#reset")) form($("#reset"), async (d) => {
  if (!token) throw new Error("This reset link is incomplete. Open the link from your email again.");
  await api("/api/reset", { method: "POST", body: { token, password: d.password } });
  toast("Password saved"); location.replace("/app");
});

if ($("#invite")) (async () => {
  const f = $("#invite");
  try {
    const info = await api(`/api/invite/${encodeURIComponent(token || "-")}`);
    $("#inviteTitle").textContent = `Join ${info.church} on Greetwell Desk`;
    $("#inviteFor").textContent = `This invitation is for ${info.email}.`;
    if (info.hasAccount) { $("#nameField").hidden = true; $("#pwLabel").textContent = "Your Greetwell Desk password"; $("#pwHint").textContent = "You already have a Greetwell Desk account with this email."; }
  } catch (e) { f.innerHTML = `<div class="error" style="margin:0">${e.message}</div>`; return; }
  form(f, async (d) => {
    if (!$("#agree").checked) throw new Error("Please read and tick “I agree” to continue.");
    await api(`/api/invite/${encodeURIComponent(token)}`, { method: "POST", body: { name: d.name, password: d.password, agree: true } });
    location.replace("/app");
  });
})();
