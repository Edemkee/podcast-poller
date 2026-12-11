// One poll: its rounds (this week and next for a weekly poll), the answer form, results,
// answers, and for its owners the tools to decide, invite, remove, email and change it.
import { $, h, fill, fmt, addDays, rangeLabel, cadenceLabel, timeNode, clock, note, smooth, setTabIcon, WEEKDAYS } from "./dom.mjs";
import { timesEditor, colorPicker, iconPicker } from "./look.mjs";
import { peopleCopier, copySources } from "./people.mjs";
import { view, send, signedOut } from "./api.mjs";
import { showAccount, placeHuman, problem } from "./chrome.mjs";
import { createHuman } from "./human.mjs";

const ROLE_LABELS = { admin: "Admin", owner: "Owner", member: "Member" };

export function pollScreen(data) {
  let v = data; // { today, me, poll, siteKey, emailReady, pollCount }
  const pollId = v.poll.id;
  // "View as" (admins and owners): which role's view is on screen. It is kept in the address
  // (?as=member) so a reload keeps it; the role itself never changes.
  let viewAs = new URLSearchParams(location.search).get("as") || null;
  const account = () => showAccount(v.me, { back: v.pollCount > 1 || v.me.canCreate || v.me.admin });
  account();
  // An older or renamed address shows the poll's current one, keeping "?as=".
  if (location.pathname !== v.poll.url) history.replaceState(null, "", v.poll.url + location.search);

  // ---------- state ----------
  let which = 0;            // which round is on screen (0 = the one running now)
  let draft = {};           // { "2026-12-10": { "19:00": true, "20:00": false, other: false, otherTime: "21:00" } }
  let away = false;         // "Can't make it" ticked
  let editingId = null;     // the answer in the form (null = a new one)
  let editingOther = false; // an owner changing someone else's answer
  let mode = "edit";        // "edit" = choosing, "done" = submitted and locked
  let busy = false;
  let msg = { text: "", bad: false };
  let manageMsg = { text: "", bad: false };

  const P = () => v.poll;
  const ALL = "day"; // an all-day poll's only "time"
  const slotKeys = () => (P().allDay ? [ALL] : P().times);
  const round = () => P().rounds[which] || P().rounds[0];
  const weekly = () => P().cadence === 1;
  const mine = () => Object.values(round().responses).find((r) => r.mine) || null;
  // Start on next week's round when everything this week is over.
  if (P().rounds.length > 1 && round().dates.every((d) => d < v.today)) which = 1;

  // ---------- draft <-> answer ----------
  function emptyDraft() {
    away = false;
    return Object.fromEntries(round().dates.map((d) => [d, { ...Object.fromEntries(slotKeys().map((t) => [t, false])), other: false, otherTime: "21:00" }]));
  }
  function draftFrom(r) {
    const d = emptyDraft();
    away = !!r.away || !Object.keys(r.slots || {}).length;
    for (const [day, times] of Object.entries(r.slots || {})) {
      if (!d[day]) continue;
      if (P().allDay) {
        if (times.length) d[day][ALL] = true; // times given before it became all-day count as the day
        continue;
      }
      for (const t of times) {
        if (t === ALL) continue;
        if (P().times.includes(t)) d[day][t] = true;
        else Object.assign(d[day], { other: true, otherTime: t });
      }
    }
    return d;
  }
  function slotsFromDraft() {
    const slots = {};
    for (const [day, pick] of Object.entries(draft)) {
      const times = slotKeys().filter((t) => pick[t]);
      if (!P().allDay && pick.other && pick.otherTime) times.push(pick.otherTime);
      if (times.length) slots[day] = [...new Set(times)];
    }
    return slots;
  }
  function loadForm() {
    editingOther = false;
    const own = mine();
    editingId = own ? own.id : null;
    draft = own ? draftFrom(own) : emptyDraft();
    mode = own ? "done" : "edit";
  }

  // ---------- counting ----------
  function tally() {
    const byDay = {};
    let top = 0;
    const responses = Object.values(round().responses);
    for (const r of responses) {
      for (const [day, times] of Object.entries(r.slots || {})) {
        // As on the server: an all-day poll counts an answer once per day.
        const counted = P().allDay ? (times.length ? [ALL] : []) : times.filter((t) => t !== ALL);
        for (const t of counted) {
          const list = ((byDay[day] ||= {})[t] ||= []);
          list.push(r.name);
          top = Math.max(top, list.length);
        }
      }
    }
    const ranked = [];
    for (const day of Object.keys(byDay)) for (const t of Object.keys(byDay[day])) ranked.push({ day, t, who: byDay[day][t] });
    ranked.sort((a, b) => b.who.length - a.who.length || a.day.localeCompare(b.day) || a.t.localeCompare(b.t));
    const leaders = ranked.filter((r) => r.who.length === top).sort((a, b) => a.day.localeCompare(b.day) || a.t.localeCompare(b.t));
    return { top, leaders, ranked, total: responses.length };
  }
  const awayOf = (r) => !!r.away || !Object.keys(r.slots || {}).length;
  // A start time, highlighted when it is not one of the poll's suggested times; nothing for a whole day.
  const at = (t) => (t === ALL ? null : timeNode(t, P().times));
  const evening = () => (P().allDay ? "day" : "evening");

  // ---------- the screen, built once ----------
  const els = {
    title: h("div", { class: "poll-title" }),
    viewing: h("div", { class: "view-as", id: "viewAs" }),
    rounds: h("div", { class: "tabs rounds", role: "tablist", "aria-label": "Round" }),
    verdict: h("section", { class: "verdict", id: "verdict", "aria-live": "polite" }),
    as: h("p", { class: "as", id: "answeringAs" }),
    week: h("section", { class: "week", id: "week", "aria-label": "Days" }),
    submit: h("button", { type: "submit", class: "btn primary", id: "submit" }, "Submit my answer"),
    cancel: h("button", { type: "button", class: "btn quiet", id: "cancel", hidden: true }, "Cancel"),
    clear: h("button", { type: "button", class: "btn quiet", id: "clear", hidden: true }, "Clear my answers"),
    barNote: h("p", { class: "note", id: "barNote", role: "status" }),
    results: h("section", { class: "results", id: "results", "aria-live": "polite" }),
    people: h("section", { class: "people", id: "people" }),
    manage: h("section", { class: "manage", id: "manage" }),
  };
  const form = h("form", { class: "answer", id: "answer", novalidate: true },
    els.as, els.week, h("div", { class: "send" }, els.submit, els.cancel, els.clear, els.barNote));
  fill($("screen"), els.title, els.viewing, els.rounds, els.verdict, form, h("div", { class: "outcome" }, els.results, els.people), els.manage);
  placeHuman(form);

  const human = createHuman({
    siteKey: v.siteKey,
    needsCheck: () => mode === "edit",
    onChange: () => renderBar(),
    verb: () => "submit",
  });

  // ---------- drawing ----------
  function renderTitle() {
    document.title = P().name;
    $("screen").dataset.accent = P().color;
    setTabIcon(P().icon);
    fill(els.title, h("p", { class: "kicker" }, [cadenceLabel(P().cadence), P().role === "owner" ? "You own this poll" : P().role === "admin" ? "Admin" : null].filter(Boolean).join(" · ")),
      h("h2", { class: "poll-name" }, P().name),
      P().today ? h("p", { class: "today-link" }, h("a", { href: P().today.url, id: "todayPageLink" }, `${P().today.text} →`)) : null);
  }

  function renderViewAs() {
    const options = P().viewOptions || [];
    if (options.length < 2) return fill(els.viewing);
    const real = options[0];
    fill(els.viewing,
      h("label", { class: "inline" }, h("span", {}, "View as"),
        h("select", { id: "viewAsSelect", disabled: busy, onchange: (e) => switchView(e.target.value) },
          ...options.map((o) => h("option", { value: o, selected: P().viewAs === o }, ROLE_LABELS[o])))),
      P().viewAs !== real ? h("p", { class: "note" },
        `You are seeing this poll as ${P().viewAs === "member" ? "a member" : "an owner"} sees it. Your role has not changed.`) : null);
  }

  async function switchView(as) {
    if (busy) return;
    viewAs = as === (P().viewOptions || [])[0] ? null : as;
    const url = new URL(location.href);
    if (viewAs) url.searchParams.set("as", viewAs);
    else url.searchParams.delete("as");
    history.replaceState(null, "", url);
    try {
      await reload();
    } catch {
      return;
    }
    account();
    loadForm();
    render();
    renderManage();
  }

  function renderRounds() {
    els.rounds.hidden = P().rounds.length < 2;
    if (els.rounds.hidden) return;
    const label = (i) => (weekly() ? (i ? "Next week" : "This week") : i ? "Next round" : "This round");
    fill(els.rounds, ...P().rounds.map((r, i) => h("button", {
      type: "button", role: "tab", "aria-selected": String(which === i),
      onclick: () => {
        if (which === i || busy) return;
        which = i;
        msg = { text: "", bad: false };
        loadForm();
        render();
      },
    }, label(i), h("small", {}, rangeLabel(r.dates[0], r.dates[r.dates.length - 1])))));
  }

  const dayName = (d) => fmt(d, { weekday: "long" });
  function renderVerdict(t) {
    const r = round();
    const finalOn = r.finalizeOn ? `${fmt(r.finalizeOn.date, { weekday: "short", day: "numeric", month: "short" })} at ${r.finalizeOn.time}` : null;
    if (r.final) {
      fill(els.verdict,
        h("h1", {}, h("span", { class: "lamp final", "aria-hidden": "true" }), "Decided: ", dayName(r.final.date), r.final.time === ALL ? null : " ", at(r.final.time)),
        h("p", {}, `${fmt(r.final.date, { day: "numeric", month: "long" })}. ${r.final.by === "auto" ? "Decided automatically, as the leading slot." : "Decided by the poll's owner."}`),
        P().manage ? h("button", { type: "button", class: "btn quiet small", disabled: busy, onclick: () => manageAct({ action: "unfinalize", pollId, round: r.k }) }, "Undo the decision") : null);
      return;
    }
    const auto = finalOn ? h("p", { class: "auto" }, `The leading slot is decided automatically on ${finalOn}.`) : null;
    if (!t.top) {
      fill(els.verdict, h("h1", {}, `No ${evening()} picked yet`),
        h("p", {}, t.total ? `${t.total} ${t.total === 1 ? "person has" : "people have"} answered, and none of the days work so far.` : `Mark every ${evening()} you can make, then submit your answer.`),
        auto);
      return;
    }
    const names = t.leaders.slice(0, 3).map(({ day, t: time }) => (time === ALL ? [dayName(day)] : [`${dayName(day)} `, at(time)]));
    const more = t.leaders.length - names.length;
    const headline = names.flatMap((n, i) => (i ? [" or ", ...n] : n)).concat(more > 0 ? [` or ${more} more`] : []);
    const count = `${t.top} of ${t.total} ${t.total === 1 ? "person" : "people"}`;
    fill(els.verdict,
      h("h1", {}, h("span", { class: "lamp", "aria-hidden": "true" }), ...headline),
      h("p", {}, t.leaders.length > 1 ? `Tied, with ${count} free for each.` : `${count} can make it.`),
      auto);
  }

  function renderWeek() {
    const locked = mode === "done" || busy;
    const today = v.today;
    fill(els.week,
      ...round().dates.map((day) => {
        const past = day < today;
        const pick = draft[day];
        const off = locked || past;
        const toggle = (key) => () => {
          pick[key] = !pick[key];
          if (pick[key]) away = false; // picking an evening undoes "Can't make it"
          renderWeek();
        };
        return h("article", { class: "day" + (past ? " past" : "") + (day === today ? " today" : "") },
          h("p", { class: "date" },
            h("b", {}, fmt(day, { weekday: "short" })),
            h("span", {}, fmt(day, { day: "numeric", month: "short" })),
            day === today ? h("em", {}, "Today") : past ? h("em", {}, "Passed") : null),
          P().allDay
            ? h("div", { class: "picks", role: "group", "aria-label": fmt(day, { weekday: "long", day: "numeric", month: "long" }) },
                h("button", { type: "button", class: "chip", "aria-pressed": String(pick[ALL]), disabled: off, onclick: toggle(ALL),
                  "aria-label": `I can make ${fmt(day, { weekday: "long" })}` }, "I can make it"))
            : h("div", { class: "picks", role: "group", "aria-label": `Start times on ${fmt(day, { weekday: "long", day: "numeric", month: "long" })}` },
                ...P().times.map((time) => h("button", { type: "button", class: "chip", "aria-pressed": String(pick[time]), disabled: off, onclick: toggle(time) }, time)),
                h("div", { class: "other" },
                  h("button", { type: "button", class: "chip", "aria-pressed": String(pick.other), disabled: off, onclick: toggle("other") }, pick.other ? "Other, at" : "Other time"),
                  pick.other && clock(pick.otherTime, (t) => { pick.otherTime = t; }, { disabled: off }))));
      }),
      // After the last day: none of the days work. Ticking it clears the evenings picked.
      h("article", { class: "day away-card" + (away ? " on" : "") },
        h("p", { class: "date" }, h("b", {}, weekly() ? "Whole week" : "All days"),
          h("span", {}, rangeLabel(round().dates[0], round().dates[round().dates.length - 1]))),
        h("div", { class: "picks" },
          h("button", {
            type: "button", class: "chip away", "aria-pressed": String(away), disabled: locked,
            onclick: () => {
              away = !away;
              if (away) for (const p of Object.values(draft)) for (const k of [...slotKeys(), "other"]) p[k] = false;
              renderWeek();
            },
          }, weekly() ? "Can't make this week" : "Can't make any of these"))));
  }

  function renderResults(t) {
    if (!t.total) return fill(els.results);
    const people = (n) => `${n} ${n === 1 ? "person" : "people"}`;
    const awayNames = Object.values(round().responses).filter(awayOf).map((r) => r.name).sort((a, b) => a.localeCompare(b));
    const fin = round().final;
    fill(els.results,
      h("h2", {}, "Results so far"),
      t.ranked.length
        ? h("ol", {}, ...t.ranked.map((row) => {
            const lead = row.who.length === t.top;
            const isFinal = fin && fin.date === row.day && fin.time === row.t;
            return h("li", { class: (lead ? "lead" : "") + (isFinal ? " final" : "") },
              h("span", { class: "n", "aria-label": people(row.who.length) }, String(row.who.length)),
              h("span", { class: "slot" },
                fmt(row.day, { weekday: "long", day: "numeric", month: "short" }), row.t === ALL ? null : ", ", at(row.t),
                isFinal ? h("em", { class: "final-tag" }, "Final")
                  : lead ? h("em", {}, t.leaders.length > 1 ? "Tied for the lead" : "Leading") : null),
              h("span", { class: "who" }, row.who.join(", ")),
              // Owners can make a leading slot the final one.
              P().manage && lead && !fin ? h("button", {
                type: "button", class: "btn small make-final", disabled: busy,
                "aria-label": `Make ${fmt(row.day, { weekday: "long" })}${row.t === ALL ? "" : ` ${row.t}`} final`,
                onclick: () => manageAct({ action: "finalize", pollId, round: round().k, date: row.day, time: row.t }),
              }, "Make final") : null);
          }))
        : h("p", {}, `Nobody has picked ${P().allDay ? "a day" : "an evening"} yet.`),
      awayNames.length ? h("p", { class: "away-list" }, h("b", {}, weekly() ? "Can't make this week: " : "Can't make it: "), awayNames.join(", ")) : null);
  }

  function options(r) {
    if (awayOf(r)) return [[weekly() ? "Can't make this week" : "Can't make it"]];
    const lines = [];
    for (const day of Object.keys(r.slots).sort()) {
      const label = fmt(day, { weekday: "short", day: "numeric", month: "short" });
      if (P().allDay) {
        if (r.slots[day].length) lines.push([label]);
        continue;
      }
      for (const time of r.slots[day]) if (time !== ALL) lines.push([`${label}, `, at(time)]);
    }
    return lines;
  }

  function renderPeople() {
    const list = Object.values(round().responses).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) return fill(els.people);
    fill(els.people,
      h("h2", {}, `${list.length} ${list.length === 1 ? "answer" : "answers"}`),
      h("ul", {}, ...list.map((r) =>
        h("li", { class: mode === "edit" && editingId === r.id ? "editing" : "" },
          h("span", { class: "who" }, r.name, r.mine ? h("small", {}, " (you)") : null),
          h("ul", { class: "what" + (awayOf(r) ? " away" : "") }, ...options(r).map((line) => h("li", {}, ...line))),
          // Your own answer, or anyone's for an owner. The server enforces the same rule.
          r.editable ? h("span", { class: "acts" },
            h("button", { type: "button", disabled: busy, "aria-label": `Edit ${r.name}'s answer`, onclick: () => startEdit(r) }, "Edit"),
            h("button", { type: "button", disabled: busy, "aria-label": `Remove ${r.name}'s answer`, onclick: () => removeAnswer(r) }, "Remove")) : null))));
  }

  function renderBar() {
    const done = mode === "done";
    form.classList.toggle("done", done);
    const current = editingId && round().responses[editingId];
    let text = msg.text;
    if (!text) {
      if (done && current) text = `Submitted as ${current.name}. Your answer is saved.`;
      else if (editingOther && current) text = `Changing ${current.name}'s answer.`;
    }
    els.barNote.textContent = text;
    els.barNote.classList.toggle("bad", msg.bad);
    fill(els.as, ...(editingOther && current ? ["Changing ", h("b", {}, current.name), "'s answer"] : ["Answering as ", h("b", {}, v.me.name)]));
    const own = mine();
    els.clear.hidden = !own || editingOther;
    els.clear.disabled = busy || human.blocks();
    els.clear.textContent = weekly() ? "Clear my answers for this week" : "Clear my answers";
    // While Cloudflare's box is up (or just failed), Submit waits for it. "Change my answer"
    // needs no check, so it never waits.
    els.submit.disabled = busy || (!done && human.blocks());
    els.submit.textContent = busy ? (human.waiting ? "Checking…" : "Saving…") : done ? "Change my answer" : current ? "Save changes" : "Submit my answer";
    els.cancel.hidden = done || !current;
  }

  function render() {
    const t = tally();
    renderTitle();
    renderViewAs();
    renderRounds();
    renderVerdict(t);
    renderWeek();
    renderResults(t);
    renderPeople();
    renderBar();
    human.freshen(false);
  }

  // ---------- the owner's tools (drawn on load and after their own changes only, so a
  // periodic refresh never wipes what is being typed) ----------
  function renderManage() {
    if (!P().manage) return fill(els.manage);
    const p = P();
    const emailOff = v.emailReady ? null : h("p", { class: "note" }, "Email is off for this site, so no invites, reminders or messages are sent.");

    // Settings: name, emails, automatic decision.
    const nameInput = h("input", { type: "text", value: p.name, maxLength: 60, "aria-label": "Poll name" });
    const notifyBox = h("input", { type: "checkbox", checked: p.notify, id: "notify" });
    let fin = p.cadence
      ? (p.finalizeWeekly ? { ...p.finalizeWeekly } : null)
      : (p.finalizeAt ? { ...p.finalizeAt } : null);
    const look = { allDay: p.allDay, times: [...p.times], color: p.color, icon: p.icon };
    const timesBox = timesEditor(look);
    const colorBox = colorPicker(look, { onChange: () => { $("screen").dataset.accent = look.color; } });
    // The today page.
    const iconBox = iconPicker(look, { onChange: () => setTabIcon(look.icon) });
    const shareInput = h("input", { type: "text", id: "shareTitle", maxlength: 80, value: p.shareTitle || "", placeholder: p.name, "aria-label": "Link preview title" });
    const tp = p.todayPage || { enabled: false, text: "", lang: "hu" };
    const tpShare = h("input", { type: "text", id: "todayShareTitle", maxlength: 80, value: tp.shareTitle || "", placeholder: tp.text || "The question", "aria-label": "Link preview title of the today page" });
    const tpOn = h("input", { type: "checkbox", id: "todayOn", checked: tp.enabled });
    const tpText = h("input", { type: "text", id: "todayText", maxlength: 80, value: tp.text, placeholder: "Lesz-e ma társas?", "aria-label": "Question on the today page" });
    const tpLang = h("select", { id: "todayLang", "aria-label": "Language of the answer" },
      h("option", { value: "hu", selected: tp.lang === "hu" }, "Hungarian (igen / nem)"),
      h("option", { value: "en", selected: tp.lang === "en" }, "English (yes / no)"));
    const todayHref = `${p.url}/today`;
    const finBox = h("div", { class: "finalize" });
    const lastDay = round().dates[round().dates.length - 1];
    function drawFin() {
      const on = h("input", { type: "checkbox", checked: !!fin, id: "finOn", onchange: (e) => {
        fin = e.target.checked ? (p.cadence ? { weekday: 2, time: "18:00" } : { date: v.today <= lastDay ? v.today : lastDay, time: "18:00" }) : null;
        drawFin();
      } });
      const dates = [];
      for (let d = v.today; d <= (p.cadence ? v.today : lastDay); d = addDays(d, 1)) dates.push(d);
      fill(finBox,
        h("label", { class: "check" }, on, " Decide automatically"),
        fin ? h("div", { class: "fin-when" },
          p.cadence
            ? h("select", { "aria-label": "Weekday", onchange: (e) => { fin.weekday = Number(e.target.value); } },
                ...WEEKDAYS.map((w, i) => h("option", { value: String(i), selected: fin.weekday === i }, w)))
            : h("select", { "aria-label": "Date", onchange: (e) => { fin.date = e.target.value; } },
                ...[...new Set([...dates, fin.date])].sort().map((d) => h("option", { value: d, selected: fin.date === d }, fmt(d, { weekday: "short", day: "numeric", month: "short" })))),
          " at ", clock(fin.time, (t) => { fin.time = t; }, { label: "Decide at " }),
          p.cadence ? h("small", {}, " each round, in the round's first week") : null) : null);
    }
    drawFin();

    const settings = h("form", { class: "panel", onsubmit: (e) => {
      e.preventDefault();
      manageAct({ action: "updatePoll", pollId, name: nameInput.value, notify: notifyBox.checked,
        allDay: look.allDay, times: look.times, color: look.color, icon: look.icon, shareTitle: shareInput.value,
        todayPage: { enabled: tpOn.checked, text: tpText.value, lang: tpLang.value, shareTitle: tpShare.value },
        ...(p.cadence ? { finalizeWeekly: fin } : { finalizeAt: fin }) }, "Saved.");
    } },
      h("h3", {}, "Settings"),
      h("label", { class: "field" }, h("span", {}, "Name"), nameInput),
      timesBox,
      colorBox,
      iconBox,
      h("label", { class: "field" }, h("span", {}, "Link preview title"), shareInput,
        h("small", { class: "hint" }, "Shown when the poll's link is pasted into Messenger and the like. Empty: the poll's name. Anyone who has the link can see it.")),
      h("div", { class: "field today-settings" },
        h("span", {}, "Today page"),
        h("label", { class: "check" }, tpOn, " Show a page that answers whether the event is today"),
        h("label", { class: "field" }, h("span", {}, "Question"), tpText),
        h("label", { class: "field" }, h("span", {}, "Answer in"), tpLang),
        h("label", { class: "field" }, h("span", {}, "Link preview title"), tpShare,
          h("small", { class: "hint" }, "For the today page's link. Empty: the question.")),
        h("p", { class: "hint" }, "It says yes (green) on the day the poll has decided, otherwise no (red). Only people on this poll's list can open it: ",
          tp.enabled ? h("a", { href: todayHref, id: "todayLink" }, location.origin + todayHref) : `${location.origin + todayHref} (after saving).`)),
      h("label", { class: "check" }, notifyBox, " Email reminders and updates to everyone in this poll"),
      h("p", { class: "hint" }, "A nudge after 3 days without answers, the decision, and reminders a day and 30 minutes before.",
        v.emailReady ? "" : " Email is off for the whole site at the moment, so nothing goes out yet."),
      finBox,
      h("button", { type: "submit", class: "btn primary", disabled: busy }, "Save settings"));

    // Who may come in: the poll's list of addresses, and invites while email is on.
    const label = (m) => m.name || m.email;
    const allowInput = h("textarea", { id: "allowEmails", rows: 2, placeholder: "name@example.com, other@example.com",
      "aria-label": "Email addresses to add", autocomplete: "off" });
    const roleSel = h("select", { "aria-label": "Role for the new addresses" },
      h("option", { value: "member" }, "Member"), h("option", { value: "owner" }, "Owner"));
    const emailInput = h("input", { type: "email", placeholder: "name@example.com", "aria-label": "Email address to invite", autocomplete: "off" });
    // Copy addresses from another poll you manage (admins: any poll).
    const copyBox = h("div", { class: "copy-people" });
    copySources(pollId).then(({ sources, myEmail }) => {
      if (!sources.length) return;
      fill(copyBox, peopleCopier(sources, {}, {
        exclude: [myEmail, ...(p.people || []).map((m) => m.email).filter(Boolean)],
        onCopy: (fromPollId, emails, role) => manageAct({ action: "copyPeople", pollId, fromPollId, emails, role },
          (r) => `${r.added} ${r.added === 1 ? "address" : "addresses"} copied. They can open this poll now, without signing in again.`),
      }));
    }).catch(() => {});
    const members = h("div", { class: "panel" },
      h("h3", {}, "People"),
      h("p", { class: "hint" }, "Only these addresses can sign in to this poll, with the Google account for that address."),
      h("ul", { class: "members" }, ...(p.people || []).map((m) => h("li", {},
        h("span", {},
          h("b", {}, label(m)),
          m.name && m.email ? h("small", {}, ` ${m.email}`) : null,
          m.role === "owner" ? h("em", {}, "owner") : null,
          m.legacy ? h("small", { class: "status" }, " answered before v0.8.0, not signed in since")
            : !m.signedIn ? h("small", { class: "status" }, " not signed in yet") : null),
        (m.email && m.email === v.me.email) || m.userId === v.me.key ? null
          : h("button", { type: "button", class: "btn quiet small", disabled: busy, "aria-label": `Remove ${label(m)} from the poll`,
            onclick: () => confirm(`Remove ${label(m)} from “${p.name}”? Their answers go too, and they cannot sign in to this poll until added again.`)
              && manageAct(m.email ? { action: "disallow", pollId, email: m.email } : { action: "removeMember", pollId, userId: m.userId },
                `${label(m)} was removed.`) }, "Remove")))),
      copyBox,
      h("form", { class: "allow", onsubmit: (e) => {
        e.preventDefault();
        manageAct({ action: "allow", pollId, emails: allowInput.value, role: roleSel.value },
          (r) => `${r.added} ${r.added === 1 ? "address" : "addresses"} added${r.updated ? `, ${r.updated} updated` : ""}. They can sign in now.`);
      } },
        h("label", { class: "field" }, h("span", {}, "Add email addresses"), allowInput),
        h("div", { class: "inline" }, roleSel, h("button", { type: "submit", class: "btn primary", disabled: busy }, "Add"))),
      h("p", { class: "hint" }, "Separate several addresses with commas, spaces or new lines."),
      v.emailReady && (p.invites || []).length ? h("p", { class: "hint" }, "Invited, not yet accepted: ",
        p.invites.map((i) => `${i.email} (until ${new Date(i.expiresAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })})`).join(", ")) : null,
      v.emailReady ? h("form", { class: "inline", onsubmit: (e) => {
        e.preventDefault();
        manageAct({ action: "invite", pollId, email: emailInput.value }, (r) => `Invite sent to ${r.invited}. The link works once, for 15 minutes.`);
      } }, emailInput, h("button", { type: "submit", class: "btn", disabled: busy }, "Send invite")) : null,
      v.emailReady ? h("p", { class: "hint" }, "Or email someone an invite: they must open the link within 15 minutes and sign in with the Google account for that address.") : null);

    // Email everyone.
    const subject = h("input", { type: "text", maxLength: 150, placeholder: `A message about “${p.name}”`, "aria-label": "Subject" });
    const message = h("textarea", { rows: 4, maxLength: 5000, "aria-label": "Message" });
    const mail = h("form", { class: "panel", onsubmit: (e) => {
      e.preventDefault();
      manageAct({ action: "sendEmail", pollId, subject: subject.value, message: message.value },
        (r) => `Sent to ${r.emailed} ${r.emailed === 1 ? "person" : "people"}.`);
    } },
      h("h3", {}, "Email everyone in this poll"),
      h("label", { class: "field" }, h("span", {}, "Subject"), subject),
      h("label", { class: "field" }, h("span", {}, "Message"), message),
      h("button", { type: "submit", class: "btn primary", disabled: busy || !v.emailReady }, "Send email"));

    const danger = h("div", { class: "panel danger" },
      h("h3", {}, "Delete this poll"),
      h("p", { class: "hint" }, "Deletes the poll, every answer and pending invites."),
      h("button", { type: "button", class: "btn quiet", disabled: busy, onclick: async () => {
        if (!confirm(`Delete “${p.name}” and every answer in it? This cannot be undone.`)) return;
        try {
          await send({ action: "deletePoll", pollId });
          location.href = "/";
        } catch (err) {
          manageMsg = { text: err.message, bad: true };
          renderManage();
        }
      } }, "Delete poll"));

    fill(els.manage, h("h2", {}, "Manage this poll"), note(manageMsg.text, manageMsg.bad), emailOff, settings, members, v.emailReady ? mail : null, danger);
  }

  // ---------- talking to the server ----------
  async function reload() {
    try {
      v = await view({ view: "poll", id: pollId, ...(viewAs ? { as: viewAs } : {}) });
    } catch (err) {
      if (signedOut(err)) location.reload();
      else if (err.status === 404) problem("Poll not found", "This poll no longer exists, or you are no longer in it.");
      throw err;
    }
    if (which >= P().rounds.length) which = 0;
  }

  // Answers and removals: through the human check.
  async function answerAct(body, after) {
    if (busy) return;
    busy = true;
    msg = { text: "", bad: false };
    render();
    try {
      const r = await human.run((token) => send({ ...body, human: token }));
      await reload();
      loadForm();
      if (after) after(r);
    } catch (err) {
      if (signedOut(err)) return location.reload();
      msg = { text: err.message, bad: true };
    }
    busy = false;
    render();
  }

  // The owner's changes: no human check (owners are signed in and trusted).
  async function manageAct(body, done) {
    if (busy) return;
    busy = true;
    manageMsg = { text: "", bad: false };
    // The last action's message goes now, so it is not mistaken for this one's.
    els.manage.querySelector(":scope > .note[role=status]")?.remove();
    render();
    try {
      const r = await send(body);
      await reload();
      if (mode === "done" || !editingId) loadForm();
      manageMsg = { text: typeof done === "function" ? done(r) : done || "", bad: false };
      if (r.emailFailed) manageMsg = { text: `Could not send ${r.emailFailed} email(s): ${r.emailError}`, bad: true };
    } catch (err) {
      if (signedOut(err)) return location.reload();
      manageMsg = { text: err.message, bad: true };
    }
    busy = false;
    render();
    renderManage();
    if (manageMsg.text && body.action !== "finalize" && body.action !== "unfinalize") els.manage.scrollIntoView({ behavior: smooth(), block: "start" });
  }

  function startEdit(r) {
    if (!r.editable) return;
    editingId = r.id;
    editingOther = !r.mine;
    draft = draftFrom(r);
    mode = "edit";
    msg = { text: "", bad: false };
    render();
    form.scrollIntoView({ behavior: smooth(), block: "start" });
  }

  function removeAnswer(r, question = `Remove ${r.name}'s answer?`) {
    if (!r || !r.editable || busy) return;
    if (!confirm(question)) return;
    answerAct({ action: "removeAnswer", pollId, round: round().k, id: r.id });
  }

  els.clear.addEventListener("click", () => removeAnswer(mine(), weekly() ? "Clear your answers for this week?" : "Clear your answers?"));
  els.cancel.addEventListener("click", () => {
    msg = { text: "", bad: false };
    loadForm();
    render();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (mode === "done") {
      mode = "edit";
      msg = { text: "", bad: false };
      render();
      return;
    }
    const slots = slotsFromDraft();
    if (!away && !Object.keys(slots).length) {
      msg = { text: `Pick at least one ${evening()}, or choose ${weekly() ? "“Can't make this week”" : "“Can't make any of these”"}.`, bad: true };
      return renderBar();
    }
    const whose = editingOther && editingId && round().responses[editingId] ? round().responses[editingId].name : "";
    answerAct({ action: "vote", pollId, round: round().k, id: editingId, slots, ...(away ? { away: true } : {}) }, () => {
      if (whose) msg = { text: `Saved ${whose}'s answer.`, bad: false };
    });
  });

  // Keep everyone's screen fresh; leave a half-finished answer alone.
  async function refresh() {
    if (busy || document.hidden) return;
    try {
      const before = editingId;
      await reload();
      if (busy) return;
      if (mode === "done" || (!before && !mine())) loadForm();
      render();
    } catch {}
  }
  setInterval(refresh, 30000);
  document.addEventListener("visibilitychange", refresh);

  loadForm();
  render();
  renderManage();
}
