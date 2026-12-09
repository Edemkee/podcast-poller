// The list of polls a person is in (all polls for an admin), with filters.
import { $, h, fill, fmt, cadenceLabel } from "./dom.mjs";
import { showAccount, hideHuman } from "./chrome.mjs";

const roleLabel = { owner: "Owner", member: "Member", admin: "Admin" };

export function homeScreen(data) {
  document.title = "Your polls";
  const { me, polls } = data;
  showAccount(me);
  hideHuman();
  // Someone in exactly one poll goes straight to it.
  if (polls.length === 1 && !me.canCreate && !me.admin) return location.replace(polls[0].url);

  let tab = polls.some((p) => !p.past) || !polls.some((p) => p.past) ? "active" : "past";
  let q = "";
  const list = h("div", { id: "pollList" });
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Which polls" });
  const search = h("input", { type: "search", id: "pollFilter", placeholder: "Filter by name or address", "aria-label": "Filter polls by name or address",
    oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } });

  function draw() {
    const counts = { active: polls.filter((p) => !p.past).length, past: polls.filter((p) => p.past).length };
    fill(tabs, ...["active", "past"].map((t) => h("button", {
      type: "button", role: "tab", "aria-selected": String(tab === t),
      onclick: () => { tab = t; draw(); },
    }, t === "active" ? "Active" : "Past", h("small", {}, ` ${counts[t]}`))));
    const shown = polls.filter((p) => (tab === "past") === p.past)
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.url.toLowerCase().includes(q));
    fill(list, shown.length
      ? h("ul", { class: "poll-list" }, ...shown.map((p) => h("li", {},
          h("a", { class: "poll-card", href: p.url },
            h("b", { class: "poll-name" }, p.name),
            h("span", { class: "poll-url" }, p.url),
            h("span", { class: "poll-meta" },
              [cadenceLabel(p.cadence), roleLabel[p.role] || "",
                p.past ? `Ended · deleted on ${fmt(p.expiresOn, { day: "numeric", month: "short" })}`
                  : p.next ? `Next: ${fmt(p.next, { weekday: "short", day: "numeric", month: "short" })}` : ""]
                .filter(Boolean).join(" · "))))))
      : h("p", { class: "empty" }, !polls.length
          ? "You are not in any poll yet. Ask a poll's owner to invite you."
          : q ? "No poll matches that." : tab === "past" ? "No past polls." : "No active polls."));
  }

  fill($("screen"), h("section", { class: "home" },
    h("div", { class: "home-head" },
      h("h1", {}, "Your polls"),
      me.canCreate ? h("a", { class: "btn primary", href: "/new" }, "Create a poll") : null),
    polls.length ? h("div", { class: "filters" }, tabs, search) : null,
    list));
  draw();
}
