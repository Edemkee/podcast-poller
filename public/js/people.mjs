// "Copy from another poll": pick one of your polls (admins: any poll), then tick addresses on
// its list, one by one or all at once. Used when creating a poll and under "People".
import { h, fill } from "./dom.mjs";
import { view } from "./api.mjs";

// polls: [{ id, name }] the person manages (not the current one). state.copy = { pollId, emails }
// is kept up to date. With onCopy, an "Add selected" button calls onCopy(pollId, emails, role).
export function peopleCopier(polls, state, { onCopy = null, exclude = [] } = {}) {
  const box = h("div", { class: "copier" });
  const pick = h("select", { id: "copyFrom", "aria-label": "Poll to copy people from" },
    h("option", { value: "" }, "Choose a poll…"), ...polls.map((p) => h("option", { value: p.id }, p.name)));
  const roleSel = h("select", { "aria-label": "Role for the copied addresses" },
    h("option", { value: "member" }, "Member"), h("option", { value: "owner" }, "Owner"));
  let people = [];
  let chosen = new Set();
  let note = "";
  const sync = () => { state.copy = pick.value && chosen.size ? { pollId: pick.value, emails: [...chosen] } : null; };

  pick.addEventListener("change", async () => {
    people = [];
    chosen = new Set();
    note = "";
    sync();
    if (pick.value) {
      note = "Loading…";
      draw();
      try {
        const v = await view({ view: "poll", id: pick.value });
        people = (v.poll.people || []).filter((m) => m.email && !exclude.includes(m.email));
        note = people.length ? "" : "Nobody on that poll's list to copy.";
      } catch {
        note = "That poll's list could not be loaded.";
      }
    }
    draw();
  });

  function draw() {
    const all = people.length > 0 && people.every((m) => chosen.has(m.email));
    fill(box,
      h("label", { class: "inline" }, h("span", {}, "Copy people from"), pick),
      note ? h("p", { class: "hint" }, note) : null,
      people.length ? h("label", { class: "check select-all" },
        h("input", { type: "checkbox", id: "copyAll", checked: all, onchange: (e) => {
          chosen = e.target.checked ? new Set(people.map((m) => m.email)) : new Set();
          sync();
          draw();
        } }), ` All ${people.length}`) : null,
      people.length ? h("ul", { class: "copy-list" }, ...people.map((m) => h("li", {},
        h("label", { class: "check" },
          h("input", { type: "checkbox", checked: chosen.has(m.email), "aria-label": `Copy ${m.name || m.email}`, onchange: (e) => {
            if (e.target.checked) chosen.add(m.email);
            else chosen.delete(m.email);
            sync();
            draw();
          } }),
          " ", h("b", {}, m.name || m.email), m.name ? h("small", {}, ` ${m.email}`) : null)))) : null,
      onCopy && people.length ? h("div", { class: "inline" }, roleSel,
        h("button", { type: "button", class: "btn", disabled: !chosen.size, onclick: () => onCopy(pick.value, [...chosen], roleSel.value) },
          `Add ${chosen.size || ""} selected`.replace("  ", " "))) : null);
  }
  draw();
  return box;
}

// The polls someone may copy from (theirs as owner, or every poll for an admin), and their own
// address, which is never offered: they are on every poll they create or manage anyway.
export async function copySources(excludeId) {
  const home = await view({});
  const sources = home.polls.filter((p) => p.id !== excludeId && (home.me.admin || p.role === "owner")).map((p) => ({ id: p.id, name: p.name }));
  return { sources, myEmail: home.me.email };
}
