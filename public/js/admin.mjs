// The admin dashboard: everyone who has signed in, their polls and roles, deleting a user
// (for GDPR requests), and test emails.
import { $, h, fill, fmt, note } from "./dom.mjs";
import { view, send, signedOut } from "./api.mjs";
import { showAccount, hideHuman } from "./chrome.mjs";

const TEMPLATE_LABELS = {
  invite: "Invite", manual: "Message from an owner", stale: "Nudge after 3 days without answers",
  finalized: "Decided", dayBefore: "Reminder a day before", soon: "Reminder 30 minutes before",
};
const day = (iso) => (iso ? fmt(iso.slice(0, 10), { day: "numeric", month: "short", year: "numeric" }) : "–");

export function adminScreen(data) {
  let v = data;
  showAccount(v.me, { back: true });
  hideHuman();
  document.title = "Admin · Recording night";
  let busy = false;
  let msg = { text: "", bad: false };
  let template = "invite";

  async function act(body, done) {
    if (busy) return;
    busy = true;
    msg = { text: "", bad: false };
    draw();
    try {
      const r = await send(body);
      v = await view({ view: "admin" });
      msg = { text: typeof done === "function" ? done(r) : done, bad: false };
      if (r.emailFailed) msg = { text: `The email could not be sent: ${r.emailError}`, bad: true };
    } catch (err) {
      if (signedOut(err)) return location.reload();
      msg = { text: err.message, bad: true };
    }
    busy = false;
    draw();
  }

  function userCard(u) {
    const inPolls = new Set(u.polls.map((p) => p.id));
    const free = v.polls.filter((p) => !inPolls.has(p.id));
    const pollSel = h("select", { "aria-label": `Poll to add ${u.name} to` }, ...free.map((p) => h("option", { value: p.id }, p.name)));
    const roleSel = h("select", { "aria-label": "Role" }, h("option", { value: "member" }, "Member"), h("option", { value: "owner" }, "Owner"));
    return h("li", { class: "user" },
      h("div", { class: "user-head" },
        h("span", {}, h("b", {}, u.name), u.admin ? h("em", {}, "admin") : null, h("br"), h("small", {}, u.email || "–")),
        u.id === v.me.key ? null : h("button", { type: "button", class: "btn quiet small", disabled: busy, "aria-label": `Delete ${u.name}`,
          onclick: () => confirm(`Delete ${u.name} (${u.email}) from the site? Their record, their places in polls, their answers and invites to their address are removed. Polls they alone own pass to you.`)
            && act({ action: "deleteUser", userId: u.id }, `${u.name} was deleted.`) }, "Delete user")),
      h("p", { class: "hint" }, `Signed up ${day(u.createdAt)} · last seen ${day(u.lastSeen)}`),
      u.polls.length ? h("ul", { class: "roles" }, ...u.polls.map((p) => h("li", {},
        h("span", {}, p.name),
        h("select", { "aria-label": `${u.name}'s role in ${p.name}`, disabled: busy,
          onchange: (e) => act({ action: "setRole", pollId: p.id, userId: u.id, role: e.target.value }, `${u.name} is now ${e.target.value === "owner" ? "an owner" : "a member"} of ${p.name}.`) },
          h("option", { value: "member", selected: p.role === "member" }, "Member"),
          h("option", { value: "owner", selected: p.role === "owner" }, "Owner")),
        h("button", { type: "button", class: "btn quiet small", disabled: busy, "aria-label": `Remove ${u.name} from ${p.name}`,
          onclick: () => confirm(`Remove ${u.name} from ${p.name}? Their answers there go too, and they need a new invite to come back.`)
            && act({ action: "removeMember", pollId: p.id, userId: u.id }, `${u.name} was removed from ${p.name}.`) }, "Remove"))))
        : h("p", { class: "hint" }, "In no poll."),
      free.length ? h("form", { class: "inline", onsubmit: (e) => {
        e.preventDefault();
        act({ action: "setRole", pollId: pollSel.value, userId: u.id, role: roleSel.value }, `${u.name} was added.`);
      } }, pollSel, roleSel, h("button", { type: "submit", class: "btn small", disabled: busy }, "Add to poll")) : null);
  }

  function draw() {
    const tpl = h("select", { "aria-label": "Email template", onchange: (e) => { template = e.target.value; } },
      ...v.templates.map((t) => h("option", { value: t, selected: t === template }, TEMPLATE_LABELS[t] || t)));
    fill($("screen"), h("section", { class: "admin" },
      h("h1", {}, "Admin"),
      note(msg.text, msg.bad),
      h("div", { class: "panel" },
        h("h3", {}, "Email"),
        v.emailConfigured
          ? h("label", { class: "check" },
              h("input", { type: "checkbox", id: "emailSwitch", checked: v.emailSwitch, disabled: busy,
                onchange: (e) => act({ action: "setEmail", on: e.target.checked }, (r) => (r.email ? "Email is on." : "Email is off.")) }),
              " Send emails from this site")
          : h("p", { class: "hint" }, "Mailgun has not been set up for this site (MAILGUN_API_KEY and MAILGUN_DOMAIN)."),
        h("p", { class: "hint" }, "While it is off, no invites, reminders, nudges or messages go out, and reminders that fall due meanwhile are not sent later. Polls still decide automatically. Each poll's owner can also turn its emails off."),
        v.emailConfigured
          ? h("form", { class: "inline", onsubmit: (e) => {
              e.preventDefault();
              act({ action: "testEmail", template }, (r) => `Test email sent to ${r.to}.`);
            } }, tpl, h("button", { type: "submit", class: "btn", disabled: busy }, "Send me a test"))
          : null,
        v.emailConfigured ? h("p", { class: "hint" }, "A test goes only to you, even while email is off.") : null),
      h("div", { class: "panel" },
        h("h3", {}, `Users (${v.users.length})`),
        h("p", { class: "hint" }, "Everyone who has signed in. Adding someone to a poll here also puts their address on its list. People in no poll are forgotten 30 days after their last visit."),
        h("ul", { class: "users" }, ...v.users.map(userCard))),
      h("div", { class: "panel" },
        h("h3", {}, `Polls (${v.polls.length})`),
        h("ul", { class: "admin-polls" }, ...v.polls.map((p) => h("li", {},
          h("a", { href: p.url }, p.name), h("small", {}, ` ${p.url} · ${p.members} ${p.members === 1 ? "person" : "people"}${p.past ? " · ended" : ""}`)))))));
  }
  draw();
}
