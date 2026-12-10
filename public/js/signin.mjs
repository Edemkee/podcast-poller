// Signing in, with Google's own button and the human check. With an invite link
// (/invite/<token>) the same screen accepts the invite.
import { $, h, fill, note } from "./dom.mjs";
import { view, send } from "./api.mjs";
import { placeHuman, problem } from "./chrome.mjs";
import { createHuman } from "./human.mjs";

const time = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export async function signInScreen({ signin, invite }) {
  document.title = "Sign in";
  let info = signin || null;
  let inv = null;
  let inviteProblem = "";
  if (invite) {
    try {
      const r = await view({ invite });
      inv = r.invite;
      info = r.signin;
    } catch (err) {
      inviteProblem = err.message;
      info = (err.json && err.json.signin) || null;
    }
  }
  if (!info || !info.clientId) {
    return problem("Sign-in is not ready", "The site's sign-in has not been set up yet.", null);
  }
  const usable = inv && inv.status === "valid";
  let credential = null;
  let busy = false;
  let msg = { text: "", bad: false };

  const lede = inviteProblem ? inviteProblem
    : !inv ? "Sign in with Google to see your polls."
    : inv.status === "valid" ? `${inv.by} invited you. Sign in with the Google account for ${inv.email}. This link works once, until ${time(inv.expiresAt)}.`
    : inv.status === "used" ? `This invite has already been used. Ask ${inv.by} for a new one, or sign in if you are already in the poll.`
    : `This invite has expired. Ask ${inv.by} for a new one, or sign in if you are already in the poll.`;

  const gsi = h("div", { class: "gsi", id: "gsi" });
  const status = h("div", { id: "gateStatus" });
  const section = h("section", { class: "gate", id: "gate" },
    h("h1", {}, inv ? `You're invited to “${inv.poll}”` : "Sign in"),
    h("p", { class: "lede" + (inviteProblem || (inv && !usable) ? " bad" : "") }, lede),
    gsi,
    status,
    h("p", { class: "privacy" },
      "Only your Google name and email address are used: the name is shown with your answers; the email decides which polls you can open, and is used for reminders. Nothing else from your Google account is read. You stay signed in on this browser until you sign out, as long as you visit at least once every 90 days."));
  fill($("screen"), section);
  placeHuman(section);

  const human = createHuman({ siteKey: info.siteKey, verb: () => "sign in", onChange: () => draw() });

  function draw() {
    fill(status,
      busy ? h("p", { class: "note" }, human.waiting ? "" : "Signing in…") : null,
      note(msg.text, msg.bad));
  }

  async function go() {
    if (busy || !credential) return;
    busy = true;
    msg = { text: "", bad: false };
    draw();
    try {
      const r = await human.run((token) => send({ action: "signin", credential, human: token, ...(usable ? { invite } : {}) }));
      location.href = r.goto || (invite ? "/" : location.pathname + location.search);
    } catch (err) {
      busy = false;
      credential = null; // sign in with Google again
      msg = { text: err.message, bad: true };
      draw();
    }
  }

  (function google() {
    const g = window.google && window.google.accounts && window.google.accounts.id;
    if (!g) return setTimeout(google, 200); // Google's script is still loading
    g.initialize({
      client_id: info.clientId,
      callback: (res) => {
        credential = res && res.credential ? res.credential : null;
        go();
      },
      auto_select: false,
      cancel_on_tap_outside: true,
      context: "signin",
      ux_mode: "popup",
    });
    g.renderButton(gsi, {
      type: "standard", size: "large", text: "signin_with", shape: "pill",
      theme: matchMedia("(prefers-color-scheme: dark)").matches ? "filled_black" : "outline",
    });
  })();
  draw();
}
