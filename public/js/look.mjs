// A poll's suggested start times (or days only) and its results colour: the same controls
// when creating a poll and in "Manage this poll".
import { h, fill } from "./dom.mjs";

export const MAX_TIMES = 8;
export const DEFAULT_TIMES = ["19:00", "20:00"];
// 00:00, 00:30, … 23:30: suggested times are on the hour or half hour, 24-hour.
export const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
export const COLORS = [
  ["red", "Red"], ["orange", "Orange"], ["yellow", "Yellow"], ["green", "Green"],
  ["teal", "Teal"], ["blue", "Blue"], ["purple", "Purple"], ["pink", "Pink"],
];

// state: { allDay, times } is changed in place; onChange runs after each change.
export function timesEditor(state, { onChange = () => {} } = {}) {
  const box = h("div", { class: "times-editor field" });
  const changed = () => { draw(); onChange(); };
  function draw() {
    const modeButton = (allDay, label) => h("button", {
      type: "button", role: "radio", "aria-checked": String(state.allDay === allDay),
      onclick: () => {
        if (state.allDay === allDay) return;
        state.allDay = allDay;
        if (!allDay && !state.times.length) state.times = [...DEFAULT_TIMES];
        changed();
      },
    }, label);
    const free = HALF_HOURS.filter((t) => !state.times.includes(t));
    const adder = h("select", { "aria-label": "Start time to add" },
      ...free.map((t) => h("option", { value: t, selected: t === (free.find((x) => x >= "18:00") || free[0]) }, t)));
    const full = state.times.length >= MAX_TIMES;
    fill(box,
      h("span", {}, "Time slots"),
      h("div", { class: "tabs slot-mode", role: "radiogroup", "aria-label": "Time slots" },
        modeButton(false, "Suggested start times"), modeButton(true, "All day")),
      state.allDay
        ? h("p", { class: "hint" }, "People pick whole days only, with no start times.")
        : h("div", { class: "times" },
            h("ul", { class: "time-tags", "aria-label": "Suggested start times" }, ...state.times.map((t) => h("li", {},
              t,
              h("button", {
                type: "button", class: "remove", "aria-label": `Remove ${t}`,
                disabled: state.times.length <= 1, // at least one, next to "Other time"
                onclick: () => { state.times = state.times.filter((x) => x !== t); changed(); },
              }, "×")))),
            h("div", { class: "inline" }, adder, h("button", {
              type: "button", class: "btn small", disabled: full,
              onclick: () => { state.times = [...state.times, adder.value].sort(); changed(); },
            }, "Add time")),
            h("p", { class: "hint" }, `Up to ${MAX_TIMES}, on the hour or half hour. “Other time” stays available next to them.${full ? " That is the most." : ""}`)));
  }
  draw();
  return box;
}

// state: { color } is changed in place.
export function colorPicker(state, { onChange = () => {} } = {}) {
  const box = h("div", { class: "field" });
  function draw() {
    fill(box,
      h("span", {}, "Results colour"),
      h("div", { class: "swatches", role: "radiogroup", "aria-label": "Results colour" }, ...COLORS.map(([value, label]) => h("button", {
        type: "button", role: "radio", class: "swatch", "aria-checked": String(state.color === value), "data-color": value,
        onclick: () => { state.color = value; draw(); onChange(); },
      }, h("span", { class: "dot", "data-accent": value, "aria-hidden": "true" }), label))),
      h("p", { class: "hint" }, "The colour of the leading result."));
  }
  draw();
  return box;
}

// A hand-picked set of emoji for the tab icon; any other emoji can be pasted too.
export const EMOJI = [
  ["🎲", "Die"], ["♟️", "Chess pawn"], ["🃏", "Joker"], ["🧩", "Puzzle piece"], ["🎮", "Game controller"], ["🎯", "Bullseye"],
  ["🎙️", "Microphone"], ["🎧", "Headphones"], ["🎬", "Clapper board"], ["🍿", "Popcorn"], ["🎵", "Music note"], ["🎸", "Guitar"],
  ["🎤", "Karaoke microphone"], ["📚", "Books"], ["🍕", "Pizza"], ["🍔", "Burger"], ["🌮", "Taco"], ["🍣", "Sushi"],
  ["🍳", "Cooking"], ["🥘", "Shallow pan of food"], ["🍰", "Cake"], ["☕", "Coffee"], ["🍷", "Wine"], ["🍻", "Beers"],
  ["🎉", "Party popper"], ["🎂", "Birthday cake"], ["⚽", "Football"], ["🏀", "Basketball"], ["🎾", "Tennis"], ["🏓", "Table tennis"],
  ["🚴", "Cycling"], ["🏃", "Running"], ["🧘", "Yoga"], ["🏊", "Swimming"], ["⛺", "Tent"], ["🏔️", "Mountain"],
  ["🏖️", "Beach"], ["🐔", "Chicken"], ["🐱", "Cat"], ["🐶", "Dog"], ["🔥", "Fire"], ["🌟", "Star"],
  ["❤️", "Heart"], ["💬", "Speech bubble"], ["📅", "Calendar"], ["✅", "Check mark"],
];

// state: { icon } (one emoji, or null for the site's own icon) is changed in place.
export function iconPicker(state, { onChange = () => {} } = {}) {
  const box = h("div", { class: "field icon-picker" });
  const own = h("input", { type: "text", id: "iconOwn", maxlength: 16, autocomplete: "off",
    "aria-label": "Or paste any emoji", value: state.icon && !EMOJI.some(([e]) => e === state.icon) ? state.icon : "" });
  own.addEventListener("input", () => {
    const v = own.value.trim();
    if (!v) return;
    state.icon = v;
    draw(false);
    onChange();
  });
  function draw(clearOwn = true) {
    if (clearOwn && EMOJI.some(([e]) => e === state.icon)) own.value = "";
    const choose = (icon) => () => { state.icon = icon; draw(); onChange(); };
    fill(box,
      h("span", {}, "Tab icon"),
      h("div", { class: "emoji-grid", role: "radiogroup", "aria-label": "Tab icon" },
        h("button", { type: "button", role: "radio", class: "emoji none", "aria-checked": String(!state.icon), "aria-label": "The site's own icon", onclick: choose(null) }, "●"),
        ...EMOJI.map(([e, name]) => h("button", {
          type: "button", role: "radio", class: "emoji", "aria-checked": String(state.icon === e), "aria-label": name, title: name, onclick: choose(e),
        }, e))),
      h("label", { class: "inline own-emoji" }, h("span", {}, "Or paste any emoji:"), own),
      h("p", { class: "hint" }, "Shown in the browser tab for this poll and its today page."));
  }
  draw();
  return box;
}
