// Creating a poll (owners and admins): name, how often, which days (today to 90 days
// ahead), an optional automatic decision, and emails on or off.
import { $, h, fill, fmt, addDays, mondayOf, weekdayOf, clock, note, WEEKDAYS } from "./dom.mjs";
import { send } from "./api.mjs";
import { timesEditor, colorPicker, iconPicker, DEFAULT_TIMES } from "./look.mjs";
import { peopleCopier, copySources } from "./people.mjs";
import { showAccount, hideHuman, problem } from "./chrome.mjs";

const AHEAD = 90;

export function createScreen(data) {
  const { me, today, emailReady } = data;
  showAccount(me, { back: true });
  hideHuman();
  if (!me.canCreate) {
    return problem("Only poll owners can create polls", "Ask the site's admin to make you the owner of a poll first.");
  }
  document.title = "New poll";
  const last = addDays(today, AHEAD);
  let cadence = 1;
  const picked = new Set();
  let fin = null;
  const look = { allDay: false, times: [...DEFAULT_TIMES], color: "red", icon: null, copy: null };
  const copyBox = h("div", { class: "field copy-people" });
  copySources(null).then(({ sources, myEmail }) => {
    if (sources.length) fill(copyBox, h("span", {}, "People"), peopleCopier(sources, look, { exclude: [myEmail] }),
      h("p", { class: "hint" }, "Optional. You can also add addresses on the poll's page afterwards."));
  }).catch(() => {});
  let busy = false;
  let msg = { text: "", bad: false };

  const nameInput = h("input", { type: "text", id: "pollNameInput", maxLength: 60, required: true, autocomplete: "off" });
  const cadenceSelect = h("select", { id: "cadence", onchange: (e) => { cadence = Number(e.target.value); fin = null; draw(); } },
    ...[[0, "One time"], [1, "Every week"], [2, "Every 2 weeks"], [3, "Every 3 weeks"], [4, "Every 4 weeks"]]
      .map(([val, label]) => h("option", { value: String(val), selected: val === cadence }, label)));
  const notifyBox = h("input", { type: "checkbox", id: "newNotify", checked: emailReady, disabled: !emailReady });
  const cal = h("div", { class: "calendar", role: "group", "aria-label": "Days of the poll" });
  const hint = h("p", { class: "hint", id: "daysHint" });
  const finBox = h("div", { class: "finalize" });
  const status = h("div");
  const submit = h("button", { type: "submit", class: "btn primary" }, "Create poll");

  // A recurring poll's days must fit in its first stretch (from the Monday of its first day).
  function spanProblem() {
    if (!cadence || !picked.size) return "";
    const days = [...picked].sort();
    const end = addDays(mondayOf(days[0]), 7 * cadence - 1);
    return days[days.length - 1] > end
      ? `For ${cadence === 1 ? "a weekly poll" : `a poll every ${cadence} weeks`}, pick days between ${fmt(mondayOf(days[0]), { day: "numeric", month: "short" })} and ${fmt(end, { day: "numeric", month: "short" })}.`
      : "";
  }

  function drawCalendar() {
    const cells = [];
    for (const w of WEEKDAYS) cells.push(h("span", { class: "wd", "aria-hidden": "true" }, w.slice(0, 2)));
    for (let d = mondayOf(today); d <= last || weekdayOf(d) !== 0; d = addDays(d, 1)) {
      const inRange = d >= today && d <= last;
      const firstShown = d === today || d.endsWith("-01");
      cells.push(inRange
        ? h("button", {
            type: "button", class: "cal-day", "aria-pressed": String(picked.has(d)),
            "aria-label": fmt(d, { weekday: "long", day: "numeric", month: "long" }), "data-date": d,
            onclick: () => { picked.has(d) ? picked.delete(d) : picked.add(d); draw(); },
          }, firstShown ? h("small", {}, fmt(d, { month: "short" })) : null, fmt(d, { day: "numeric" }))
        : h("span", { class: "cal-day off", "aria-hidden": "true" }, fmt(d, { day: "numeric" })));
    }
    fill(cal, ...cells);
  }

  function drawFin() {
    const days = [...picked].sort();
    const on = h("input", { type: "checkbox", id: "newFinOn", checked: !!fin, onchange: (e) => {
      // One-time default: 18:00 the day before the first evening (today if that has passed).
      const eve = days.length ? addDays(days[0], -1) : today;
      fin = e.target.checked ? (cadence ? { weekday: 2, time: "18:00" } : { date: eve < today ? today : eve, time: "18:00" }) : null;
      draw();
    } });
    let when = null;
    if (fin) {
      const dates = [];
      for (let d = today; d <= (days[days.length - 1] || today); d = addDays(d, 1)) dates.push(d);
      if (!cadence && !dates.includes(fin.date)) fin.date = dates[dates.length - 1];
      when = h("div", { class: "fin-when" },
        cadence
          ? h("select", { "aria-label": "Weekday", onchange: (e) => { fin.weekday = Number(e.target.value); } },
              ...WEEKDAYS.map((w, i) => h("option", { value: String(i), selected: fin.weekday === i }, w)))
          : h("select", { "aria-label": "Date", onchange: (e) => { fin.date = e.target.value; } },
              ...dates.map((d) => h("option", { value: d, selected: fin.date === d }, fmt(d, { weekday: "short", day: "numeric", month: "short" })))),
        " at ", clock(fin.time, (t) => { fin.time = t; }, { label: "Decide at " }),
        cadence ? h("small", {}, " each round, in the round's first week") : null);
    }
    fill(finBox, h("label", { class: "check" }, on, " Decide automatically: the leading slot becomes final"), when);
  }

  function draw() {
    drawCalendar();
    const problemText = spanProblem();
    hint.textContent = problemText || (cadence
      ? `Pick the days of the first round. They repeat every ${cadence === 1 ? "week" : `${cadence} weeks`}.`
      : "Pick the days people can choose from.");
    hint.classList.toggle("bad", !!problemText);
    drawFin();
    fill(status, note(msg.text, msg.bad));
    submit.disabled = busy;
    submit.textContent = busy ? "Creating…" : "Create poll";
  }

  const formEl = h("form", { class: "create", id: "createForm", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    const name = nameInput.value.trim();
    msg = !name ? { text: "Give the poll a name.", bad: true }
      : !picked.size ? { text: "Pick at least one day.", bad: true }
      : spanProblem() ? { text: spanProblem(), bad: true } : { text: "", bad: false };
    if (msg.text) return draw();
    busy = true;
    draw();
    try {
      const r = await send({ action: "createPoll", name, cadence, dates: [...picked].sort(), notify: notifyBox.checked,
        allDay: look.allDay, times: look.times, color: look.color, icon: look.icon,
        ...(look.copy ? { copyFrom: look.copy } : {}),
        ...(cadence ? { finalizeWeekly: fin } : { finalizeAt: fin }) });
      location.href = r.url;
    } catch (err) {
      busy = false;
      msg = { text: err.message, bad: true };
      draw();
    }
  } },
    h("h1", {}, "New poll"),
    h("label", { class: "field" }, h("span", {}, "Name"), nameInput),
    h("label", { class: "field" }, h("span", {}, "How often"), cadenceSelect),
    h("div", { class: "field" }, h("span", {}, "Days"), hint, cal),
    timesEditor(look),
    colorPicker(look),
    iconPicker(look),
    copyBox,
    finBox,
    h("label", { class: "check" }, notifyBox, " Email reminders and updates to everyone in the poll"),
    emailReady ? null : h("p", { class: "hint" }, "Email is off for this site at the moment."),
    h("p", { class: "hint" }, "After creating it, add people's email addresses on the poll's page."),
    h("div", { class: "send" }, submit),
    status);
  fill($("screen"), formEl);
  draw();
}
