// The parts around every screen: who is signed in, the way back to the list, and where the
// human check sits.
import { $, h, fill } from "./dom.mjs";
import { send } from "./api.mjs";

export function showAccount(me, { back = false } = {}) {
  $("account").hidden = false;
  fill($("accountName"), h("b", {}, me.name), me.admin ? h("small", {}, " (admin)") : null);
  $("adminLink").hidden = !me.admin || location.pathname === "/admin";
  $("back").hidden = !back;
}

$("signout").addEventListener("click", async () => {
  try {
    await send({ action: "signout" });
  } catch {}
  try {
    window.google && window.google.accounts.id.disableAutoSelect();
  } catch {}
  location.href = "/";
});

// Puts the human check right after an element of the screen (before it is first drawn).
export function placeHuman(after) {
  after.after($("humanBox"));
  $("humanBox").hidden = false;
}
export const hideHuman = () => { $("humanBox").hidden = true; };

export function problem(title, message, link = { href: "/", text: "Go to your polls" }) {
  hideHuman();
  document.title = title;
  fill($("screen"), h("section", { class: "screen-msg" },
    h("h1", {}, title), h("p", {}, message),
    link ? h("a", { class: "btn primary", href: link.href }, link.text) : null));
}
