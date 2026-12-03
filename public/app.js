(() => {
  "use strict";
  const API = "/api/poll";
  const PRESETS = ["19:00", "20:00"];
  const $ = (id) => document.getElementById(id);

  // ---------- browser cache (name + which answer is yours) ----------
  const cache = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem("recnight." + key);
        return v === null ? fallback : JSON.parse(v);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem("recnight." + key, JSON.stringify(value));
      } catch {}
    },
  };

  // ---------- state ----------
  let server = null;                 // { today, weeks: {this, next}, polls }
  let which = "this";                // which week is on screen
  let draft = {};                    // { "2026-11-12": { "19:00": true, "20:00": false, other: false, otherTime: "21:00" } }
  let editingId = null;              // id of the answer in the form (null = a new one)
  let mode = "edit";                 // "edit" = choosing, "done" = submitted and locked
  let editingOther = false;          // true while changing someone else's answer
  let away = false;                  // "Can't make this week" ticked in the form
  let busy = false;
  let note = { text: "", bad: false };

  // ---------- dates ----------
  const asDate = (iso) => new Date(iso + "T00:00:00Z");
  const addDays = (iso, n) => {
    const d = asDate(iso);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const fmt = (iso, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(asDate(iso));
  const rangeLabel = (start) => {
    const end = addDays(start, 6);
    const sameMonth = start.slice(0, 7) === end.slice(0, 7);
    return sameMonth
      ? `${fmt(start, { day: "numeric" })}–${fmt(end, { day: "numeric", month: "short" })}`
      : `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(end, { day: "numeric", month: "short" })}`;
  };

  const weekStart = () => server.weeks[which];
  const poll = () => server.polls[weekStart()] || null;
  const days = () => Array.from({ length: 7 }, (_, i) => addDays(weekStart(), i));
  const mineId = () => cache.get("mine", {})[weekStart()] || null;

  // ---------- tiny DOM helper (text is always set as text, never as HTML) ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k in el && k !== "list") el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  // A start time, highlighted when it is not one of the usual ones (19:00, 20:00).
  const timeNode = (t) => PRESETS.includes(t)
    ? t
    : h("mark", { class: "custom-time", title: "Not one of the usual start times" }, t);
  const awayOf = (r) => !!r.away || !Object.keys(r.slots || {}).length;

  // ---------- draft <-> saved answer ----------
  function emptyDraft() {
    away = false;
    const d = {};
    for (const day of days()) d[day] = { "19:00": false, "20:00": false, other: false, otherTime: "21:00" };
    return d;
  }
  function draftFrom(response) {
    const d = emptyDraft();
    // Older answers with no evenings meant the same as "Can't make this week".
    away = !!response.away || !Object.keys(response.slots || {}).length;
    for (const [day, times] of Object.entries(response.slots || {})) {
      if (!d[day]) continue;
      for (const t of times) {
        if (PRESETS.includes(t)) d[day][t] = true;
        else {
          d[day].other = true;
          d[day].otherTime = t;
        }
      }
    }
    return d;
  }
  function slotsFromDraft() {
    const slots = {};
    for (const [day, pick] of Object.entries(draft)) {
      const times = PRESETS.filter((t) => pick[t]);
      if (pick.other && pick.otherTime) times.push(pick.otherTime);
      if (times.length) slots[day] = [...new Set(times)];
    }
    return slots;
  }

  // Put the right thing in the form for the week on screen.
  function loadForm() {
    editingOther = false;
    const p = poll();
    const mine = p && mineId() && p.responses[mineId()];
    if (mine) {
      editingId = mine.id;
      draft = draftFrom(mine);
      mode = "done";
    } else {
      editingId = null;
      draft = emptyDraft();
      mode = "edit";
    }
  }

  // ---------- the human check (Cloudflare Turnstile) ----------
  // Creating a poll, and every vote or removal, carries a token from Cloudflare's widget;
  // the server confirms it with Cloudflare. The widget sits under the form (or under
  // "Create poll") and is invisible unless Cloudflare wants a click. Its states:
  //   off          no site key: the server will say the check is not set up
  //   loading      the check is running (or the script is still loading)
  //   ready        a token is waiting to be sent
  //   interactive  Cloudflare shows a box: Submit waits until it is ticked
  //   failed       the check failed: the box is shown again
  //   used         the token went with a request. A new one is fetched only when the next
  //                action needs it, so no box pops up after a successful submit.
  const human = { id: null, token: "", state: "loading", waiters: [], failures: 0, waiting: false };
  const HUMAN_WAIT_MS = Number(window.__humanWaitMs) || 20000; // give up if the check has not even started (tests shorten it)
  const MAX_FAILURES = 3;

  function setupHuman() {
    if (!server) return;
    if (!server.siteKey) {
      human.state = "off";
      return;
    }
    if (human.id !== null || !window.turnstile) return;
    human.id = window.turnstile.render("#human", {
      sitekey: server.siteKey,
      appearance: "interaction-only", // shows a box only if Cloudflare wants a click
      theme: "auto",
      retry: "never",                // failures are handled below, so the box comes back predictably
      callback: (token) => {
        human.token = token;
        human.failures = 0;
        setHuman("ready");
        human.waiters.splice(0).forEach((w) => w.done(token));
      },
      "before-interactive-callback": () => {
        setHuman("interactive");
        if (human.waiting) $("human").scrollIntoView({ block: "center", behavior: "smooth" });
      },
      "after-interactive-callback": () => setHuman("loading"),
      "expired-callback": () => { human.token = ""; setHuman("loading"); }, // refreshes by itself
      "timeout-callback": () => humanFailed(),
      "error-callback": () => { humanFailed(); return true; },
    });
  }
  window.onTurnstileLoad = () => { setupHuman(); render(); };

  function setHuman(state) {
    human.state = state;
    showHuman();
  }

  // A failed or timed-out check: say so and show the box again (a few times, then give up).
  function humanFailed() {
    human.token = "";
    human.failures++;
    setHuman("failed");
    if (human.failures > MAX_FAILURES) {
      human.waiters.splice(0).forEach((w) => w.fail(new Error("The human check keeps failing. Reload the page and try again.")));
      return;
    }
    setTimeout(() => {
      if (human.state !== "failed" || !window.turnstile) return;
      setHuman("loading");
      window.turnstile.reset(human.id);
    }, 1200);
  }

  // Start a new check after a used token, but only when the screen needs one: an open
  // answer form or a "Create poll" button. A finished answer leaves the widget alone.
  function freshenHuman(force) {
    if (human.state !== "used" || human.id === null || !window.turnstile) return;
    if (!force && poll() && mode === "done") return;
    human.state = "loading";
    window.turnstile.reset(human.id);
  }

  // The line next to the widget, and the buttons that must wait for it.
  function showHuman() {
    const creating = server && !poll();
    const after = creating ? "create the poll" : "submit";
    const texts = {
      interactive: human.waiting
        ? "Tick the box below to confirm you are human. Your request goes through straight after."
        : `Tick the box below to confirm you are human, then ${after}.`,
      failed: human.failures > MAX_FAILURES
        ? "The human check keeps failing. Reload the page and try again."
        : "The human check did not pass. It will ask again below.",
      loading: human.waiting ? "Confirming you are human…" : "",
    };
    const text = texts[human.state] || "";
    $("humanNote").textContent = text;
    $("humanNote").classList.toggle("bad", human.state === "failed");
    if (server) {
      renderBar();
      if (creating) renderVerdict(tally());
    }
  }
  // While Cloudflare shows its box (or just failed), the form cannot be submitted.
  const humanBlocks = () => human.state === "interactive" || human.state === "failed";

  // Resolves with a token, waiting for the check (and the visitor's tick) if needed.
  function humanToken() {
    if (human.state === "off") return Promise.resolve(""); // not set up: the server says so
    if (human.state === "ready" && human.token) return Promise.resolve(human.token);
    freshenHuman(true);
    return new Promise((resolve, reject) => {
      let timer;
      const w = {
        done: (token) => { clearTimeout(timer); resolve(token); },
        fail: (err) => { clearTimeout(timer); human.waiters = human.waiters.filter((x) => x !== w); reject(err); },
      };
      // Only give up if nothing is happening; never while the visitor is dealing with the box.
      const arm = () => {
        timer = setTimeout(() => {
          if (humanBlocks()) return arm();
          w.fail(new Error(window.turnstile
            ? "The human check did not finish. Try again in a moment."
            : "The human check did not load. Check your connection or turn off content blockers for this page, then try again."));
        }, HUMAN_WAIT_MS);
      };
      arm();
      human.waiters.push(w);
    });
  }

  // Creating, voting and removing: wait for the human check, send, and mark the token used.
  async function protectedAct(body, after) {
    if (busy) return;
    busy = true;
    human.waiting = true;
    note = { text: "", bad: false };
    render();
    showHuman();
    let token;
    try {
      token = await humanToken();
    } catch (err) {
      busy = false;
      human.waiting = false;
      note = { text: err.message, bad: true };
      render();
      showHuman();
      return;
    }
    human.waiting = false;
    busy = false;
    if (token) {
      human.token = "";
      human.state = "used";
    }
    await act({ ...body, human: token }, after);
    freshenHuman(false);
    showHuman();
  }

  // ---------- talking to the server ----------
  async function call(body) {
    const unreachable = "Could not reach the poll. Check your connection and try again.";
    let failure = unreachable;
    // A server hiccup (5xx) or dropped connection is retried quietly; every action is safe to
    // repeat. Not one that carries a human-check token, though: a token works only once.
    const tries = body && body.human !== undefined ? 1 : 3;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 700 * attempt));
      let res, json = null;
      try {
        res = await fetch(API, body
          ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : { cache: "no-store" });
        json = await res.json();
      } catch {}
      if (res && res.ok && json) return json;
      failure = (json && json.error) || unreachable;
      if (res && res.status < 500) break;
    }
    throw new Error(failure);
  }
  async function act(body, after) {
    if (busy) return;
    busy = true;
    note = { text: "", bad: false };
    renderBar();
    try {
      const json = await call(body);
      server = json;
      if (after) after(json);
    } catch (err) {
      note = { text: err.message, bad: true };
    }
    busy = false;
    render();
  }

  // ---------- counting ----------
  function tally() {
    const p = poll();
    const byDay = {};
    let top = 0;
    const responses = p ? Object.values(p.responses) : [];
    for (const r of responses) {
      for (const [day, times] of Object.entries(r.slots)) {
        for (const t of times) {
          const list = ((byDay[day] ||= {})[t] ||= []);
          list.push(r.name);
          top = Math.max(top, list.length);
        }
      }
    }
    const leaders = [];
    for (const day of Object.keys(byDay).sort()) {
      for (const t of Object.keys(byDay[day]).sort()) {
        if (byDay[day][t].length === top) leaders.push({ day, t });
      }
    }
    const ranked = [];
    for (const day of Object.keys(byDay)) {
      for (const t of Object.keys(byDay[day])) ranked.push({ day, t, who: byDay[day][t] });
    }
    ranked.sort((a, b) => b.who.length - a.who.length || a.day.localeCompare(b.day) || a.t.localeCompare(b.t));
    return { byDay, top, leaders, ranked, total: responses.length };
  }

  // ---------- rendering ----------
  function renderWeeks() {
    $("weeks").replaceChildren(
      ...["this", "next"].map((w) =>
        h("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(which === w),
          onclick: () => {
            if (which === w) return;
            which = w;
            note = { text: "", bad: false };
            loadForm();
            render();
          },
        }, w === "this" ? "This week" : "Next week", h("small", {}, rangeLabel(server.weeks[w])))
      )
    );
  }

  function renderVerdict(t) {
    const box = $("verdict");
    const range = rangeLabel(weekStart());
    if (!poll()) {
      box.replaceChildren(
        h("h1", {}, `No poll for ${which === "this" ? "this" : "next"} week yet`),
        h("p", {}, `Create one and everyone with this link can mark the evenings they can record, Monday to Sunday, ${range}.`),
        h("button", { type: "button", class: "btn primary", disabled: busy || humanBlocks(), onclick: () => protectedAct({ action: "create", week: which }, loadForm) },
          busy ? (human.waiting ? "Checking…" : "Creating…") : `Create poll for ${range}`),
        // The answer form (and its message line) is hidden until a poll exists, so say it here.
        note.text ? h("p", { class: "note" + (note.bad ? " bad" : ""), role: "status" }, note.text) : null
      );
      return;
    }
    if (!t.top) {
      box.replaceChildren(
        h("h1", {}, "No evening picked yet"),
        h("p", {}, t.total
          ? `${t.total} ${t.total === 1 ? "person has" : "people have"} answered, and none of the days work so far.`
          : "Mark every evening you can record, then submit your answer.")
      );
      return;
    }
    const names = t.leaders.slice(0, 3).map(({ day, t: time }) => [`${fmt(day, { weekday: "long" })} `, timeNode(time)]);
    const more = t.leaders.length - names.length;
    const headline = names.flatMap((n, i) => (i ? [" or ", ...n] : n)).concat(more > 0 ? [` or ${more} more`] : []);
    const count = `${t.top} of ${t.total} ${t.total === 1 ? "person" : "people"}`;
    box.replaceChildren(
      h("h1", {}, h("span", { class: "lamp", "aria-hidden": "true" }), ...headline),
      h("p", {}, t.leaders.length > 1 ? `Tied, with ${count} free for each.` : `${count} can make it.`)
    );
  }

  function renderWeek(t) {
    const box = $("week");
    if (!poll()) {
      box.replaceChildren();
      return;
    }
    const locked = mode === "done" || busy;
    box.replaceChildren(
      ...days().map((day) => {
        const past = day < server.today;
        const pick = draft[day];
        const off = locked || past;
        const toggle = (key) => () => {
          pick[key] = !pick[key];
          if (pick[key]) away = false; // picking an evening undoes "Can't make this week"
          renderWeek(tally());
        };
        return h("article", { class: "day" + (past ? " past" : "") + (day === server.today ? " today" : "") },
          h("p", { class: "date" },
            h("b", {}, fmt(day, { weekday: "short" })),
            h("span", {}, fmt(day, { day: "numeric", month: "short" })),
            day === server.today ? h("em", {}, "Today") : past ? h("em", {}, "Passed") : null),
          h("div", { class: "picks", role: "group", "aria-label": `Start times on ${fmt(day, { weekday: "long", day: "numeric", month: "long" })}` },
            ...PRESETS.map((time) => h("button", { type: "button", class: "chip", "aria-pressed": String(pick[time]), disabled: off, onclick: toggle(time) }, time)),
            h("div", { class: "other" },
              h("button", { type: "button", class: "chip", "aria-pressed": String(pick.other), disabled: off, onclick: toggle("other") }, pick.other ? "Other, at" : "Other time"),
              pick.other && clock(pick, off))));
      }),
      // After Sunday: the whole week is off. Ticking it clears the evenings picked above.
      h("article", { class: "day away-card" + (away ? " on" : "") },
        h("p", { class: "date" }, h("b", {}, "Whole week"), h("span", {}, rangeLabel(weekStart()))),
        h("div", { class: "picks" },
          h("button", {
            type: "button", class: "chip away", "aria-pressed": String(away), disabled: locked,
            onclick: () => {
              away = !away;
              if (away) draft = Object.fromEntries(Object.entries(draft).map(([d, p]) => [d, { ...p, "19:00": false, "20:00": false, other: false }]));
              renderWeek(tally());
            },
          }, "Can't make this week")))
    );
  }

  // Hour and minute lists instead of the browser's own time field, which shows
  // AM/PM on some devices. This one is 24-hour everywhere.
  function clock(pick, off) {
    const [hh, mm] = pick.otherTime.split(":");
    const two = (n) => String(n).padStart(2, "0");
    const minutes = [...new Set(["00", "15", "30", "45", mm])].sort();
    const set = (part) => (e) => {
      const now = pick.otherTime.split(":");
      now[part] = e.target.value;
      pick.otherTime = now.join(":");
    };
    const list = (label, values, current, part) =>
      h("select", { "aria-label": label, disabled: off, onchange: set(part) },
        ...values.map((v) => h("option", { value: v, selected: v === current }, v)));
    return h("span", { class: "clock" },
      list("Hour", Array.from({ length: 24 }, (_, i) => two(i)), hh, 0),
      h("span", { "aria-hidden": "true" }, ":"),
      list("Minutes", minutes, mm, 1));
  }

  // Everyone sees this as soon as one answer is in. Most votes first.
  function renderResults(t) {
    const box = $("results");
    if (!poll() || !t.total) {
      box.replaceChildren();
      return;
    }
    const people = (n) => `${n} ${n === 1 ? "person" : "people"}`;
    const awayNames = Object.values(poll().responses).filter(awayOf).map((r) => r.name).sort((a, b) => a.localeCompare(b));
    box.replaceChildren(
      h("h2", {}, "Results so far"),
      t.ranked.length
        ? h("ol", {}, ...t.ranked.map((row) => {
            const lead = row.who.length === t.top;
            return h("li", { class: lead ? "lead" : "" },
              h("span", { class: "n", "aria-label": people(row.who.length) }, String(row.who.length)),
              h("span", { class: "slot" },
                `${fmt(row.day, { weekday: "long", day: "numeric", month: "short" })}, `, timeNode(row.t),
                lead ? h("em", {}, t.leaders.length > 1 ? "Tied for the lead" : "Leading") : null),
              h("span", { class: "who" }, row.who.join(", ")));
          }))
        : h("p", {}, "Nobody has picked an evening yet."),
      awayNames.length ? h("p", { class: "away-list" }, h("b", {}, "Can't make this week: "), awayNames.join(", ")) : null
    );
  }

  // One line per option, so an answer reads top to bottom.
  function options(r) {
    if (awayOf(r)) return [["Can't make this week"]];
    const lines = [];
    for (const day of Object.keys(r.slots).sort()) {
      for (const time of r.slots[day]) lines.push([`${fmt(day, { weekday: "short", day: "numeric", month: "short" })}, `, timeNode(time)]);
    }
    return lines;
  }

  function renderPeople() {
    const box = $("people");
    const p = poll();
    const list = p ? Object.values(p.responses).sort((a, b) => a.name.localeCompare(b.name)) : [];
    if (!list.length) {
      box.replaceChildren();
      return;
    }
    box.replaceChildren(
      h("h2", {}, `${list.length} ${list.length === 1 ? "answer" : "answers"}`),
      h("ul", {}, ...list.map((r) =>
        h("li", { class: mode === "edit" && editingId === r.id ? "editing" : "" },
          h("span", { class: "who" }, r.name, r.id === mineId() ? h("small", {}, " (you)") : null),
          h("ul", { class: "what" + (awayOf(r) ? " away" : "") }, ...options(r).map((line) => h("li", {}, ...line))),
          h("span", { class: "acts" },
            h("button", { type: "button", disabled: busy, "aria-label": `Edit ${r.name}'s answer`, onclick: () => startEdit(r) }, "Edit"),
            h("button", { type: "button", disabled: busy, "aria-label": `Remove ${r.name}'s answer`, onclick: () => removeAnswer(r) }, "Remove")))))
    );
  }

  function renderBar() {
    const bar = $("answer");
    bar.hidden = !poll();
    if (bar.hidden) return;
    const done = mode === "done";
    bar.classList.toggle("done", done);
    const p = poll();
    const current = editingId && p.responses[editingId];
    let text = note.text;
    if (!text) {
      if (done && current) text = `Submitted as ${current.name}. Your answer is saved.`;
      else if (editingOther && current) text = `Changing ${current.name}'s answer.`;
    }
    $("barNote").textContent = text;
    $("barNote").classList.toggle("bad", note.bad);
    if (done && current) $("name").value = current.name;
    $("name").disabled = busy || done;
    // The password stays usable after submitting: removing an answer needs it too.
    $("password").disabled = busy;
    $("reveal").disabled = busy;
    // While Cloudflare's box is up (or just failed), Submit waits for it. "Change my answer"
    // needs no check, so it never waits.
    $("submit").disabled = busy || (!done && humanBlocks());
    $("submit").textContent = busy
      ? (human.waiting ? "Checking…" : "Saving…")
      : done ? "Change my answer" : current ? "Save changes" : "Submit my answer";
    $("cancel").hidden = done || !current;
  }

  function render() {
    setupHuman();
    freshenHuman(false);
    const t = tally();
    renderWeeks();
    renderVerdict(t);
    renderWeek(t);
    renderResults(t);
    renderPeople();
    renderBar();
  }

  // ---------- actions ----------
  function startEdit(r) {
    editingId = r.id;
    editingOther = r.id !== mineId();
    draft = draftFrom(r);
    mode = "edit";
    note = { text: "", bad: false };
    $("name").value = r.name;
    render();
    $("answer").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  // Puts the cursor in the password box with a message, when the password is missing or refused.
  function askForPassword(text) {
    note = { text, bad: true };
    renderBar();
    $("password").focus({ preventScroll: true });
    $("password").select();
    $("password").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  }
  const refusedPassword = () => note.bad && /password/i.test(note.text);

  function removeAnswer(r) {
    const password = $("password").value;
    if (!password) return askForPassword(`Enter the password to remove ${r.name}'s answer.`);
    if (!confirm(`Remove ${r.name}'s answer?`)) return;
    const wasMine = r.id === mineId();
    protectedAct({ action: "remove", weekStart: weekStart(), id: r.id, password }, () => {
      if (wasMine) {
        const mine = cache.get("mine", {});
        delete mine[weekStart()];
        cache.set("mine", mine);
      }
      $("name").value = cache.get("name", "");
      loadForm();
    }).then(() => {
      if (refusedPassword()) askForPassword(note.text);
    });
  }

  $("cancel").addEventListener("click", () => {
    note = { text: "", bad: false };
    $("name").value = cache.get("name", "");
    loadForm();
    render();
  });

  // The password is masked until "Show" is pressed. It is never stored in the browser.
  $("reveal").addEventListener("click", () => {
    const show = $("password").type === "password";
    $("password").type = show ? "text" : "password";
    $("reveal").textContent = show ? "Hide" : "Show";
    $("reveal").setAttribute("aria-pressed", String(show));
    $("reveal").setAttribute("aria-label", show ? "Hide password" : "Show password");
  });

  $("name").addEventListener("input", (e) => {
    if (!editingOther) cache.set("name", e.target.value.trim());
  });

  $("answer").addEventListener("submit", (e) => {
    e.preventDefault();
    if (mode === "done") {
      mode = "edit";
      note = { text: "", bad: false };
      render();
      return;
    }
    const name = $("name").value.trim();
    if (!name) {
      note = { text: "Add your name so the others know whose answer this is.", bad: true };
      renderBar();
      $("name").focus();
      return;
    }
    const slots = slotsFromDraft();
    if (!away && !Object.keys(slots).length) {
      note = { text: "Pick at least one evening, or choose “Can't make this week”.", bad: true };
      renderBar();
      return;
    }
    const password = $("password").value;
    if (!password) return askForPassword("Enter the password to submit your answer.");
    const forOther = editingOther;
    const week = weekStart();
    protectedAct({ action: "vote", weekStart: week, id: editingId, name, password, slots, ...(away ? { away: true } : {}) }, (json) => {
      if (!forOther) {
        cache.set("name", name);
        cache.set("mine", { ...cache.get("mine", {}), [week]: json.id });
      }
      $("name").value = cache.get("name", "");
      loadForm();
      if (forOther) note = { text: `Saved ${name}'s answer.`, bad: false };
    }).then(() => {
      // A refused password leaves the answer open; put the cursor back in the password box.
      if (refusedPassword()) askForPassword(note.text);
    });
  });

  // ---------- keep everyone's screen fresh ----------
  async function refresh() {
    if (busy || document.hidden) return;
    try {
      const json = await call();
      if (busy) return;
      const weekChanged = server.weeks.this !== json.weeks.this;
      server = json;
      // Leave a half-finished answer alone; only refresh the counts around it.
      if (weekChanged || mode === "done" || (editingId && !poll()?.responses[editingId])) loadForm();
      if (document.activeElement && document.activeElement.tagName === "SELECT") {
        const t = tally();
        renderVerdict(t);
        renderResults(t);
        renderPeople();
      } else render();
    } catch {}
  }

  (async function start() {
    $("name").value = cache.get("name", "");
    try {
      server = await call();
      // Open on next week's poll if that is the only one that exists.
      if (!server.polls[server.weeks.this] && server.polls[server.weeks.next]) which = "next";
      loadForm();
      render();
      setInterval(refresh, 30000);
      document.addEventListener("visibilitychange", refresh);
    } catch (err) {
      $("verdict").replaceChildren(
        h("h1", {}, "The poll did not load"),
        h("p", {}, err.message),
        h("button", { type: "button", class: "btn primary", onclick: () => location.reload() }, "Reload the page"));
    }
  })();
})();
