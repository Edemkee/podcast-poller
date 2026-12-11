// Small helpers shared by every screen. Text is always set as text, never as HTML.
export const PRESETS = ["19:00", "20:00"];
export const $ = (id) => document.getElementById(id);

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list" && k !== "form") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

// Replace an element's contents, skipping empty slots (null, false) instead of printing them.
export const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));

// ---------- dates ----------
const asDate = (iso) => new Date(iso + "T00:00:00Z");
export const addDays = (iso, n) => {
  const d = asDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const weekdayOf = (iso) => (asDate(iso).getUTCDay() + 6) % 7; // 0 = Monday
export const mondayOf = (iso) => addDays(iso, -weekdayOf(iso));
export const fmt = (iso, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(asDate(iso));
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const rangeLabel = (start, end) => {
  if (start === end) return fmt(start, { day: "numeric", month: "short" });
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${fmt(start, { day: "numeric" })}–${fmt(end, { day: "numeric", month: "short" })}`
    : `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(end, { day: "numeric", month: "short" })}`;
};
export const cadenceLabel = (c) => (!c ? "One time" : c === 1 ? "Every week" : `Every ${c} weeks`);

// A start time, highlighted when it is not one of the poll's suggested ones.
export const timeNode = (t, usual = PRESETS) => (usual.includes(t)
  ? t
  : h("mark", { class: "custom-time", title: "Not one of the suggested start times" }, t));

// Hour and minute lists instead of the browser's own time field, which shows AM/PM on some
// devices. This one is 24-hour everywhere.
export function clock(value, onchange, { disabled = false, label = "" } = {}) {
  const [hh, mm] = value.split(":");
  const two = (n) => String(n).padStart(2, "0");
  const minutes = [...new Set(["00", "15", "30", "45", mm])].sort();
  let now = [hh, mm];
  const list = (name, values, current, part) =>
    h("select", { "aria-label": `${label}${name}`, disabled, onchange: (e) => { now[part] = e.target.value; onchange(now.join(":")); } },
      ...values.map((v) => h("option", { value: v, selected: v === current }, v)));
  return h("span", { class: "clock" },
    list("Hour", Array.from({ length: 24 }, (_, i) => two(i)), hh, 0),
    h("span", { "aria-hidden": "true" }, ":"),
    list("Minutes", minutes, mm, 1));
}

export const note = (text, bad = false) => (text ? h("p", { class: "note" + (bad ? " bad" : ""), role: "status" }, text) : null);
export const smooth = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

// The browser tab's icon: the poll's emoji, or the site's own icon (null). Drawn into a PNG,
// which every browser shows; an SVG with the emoji as text is the fallback.
const SITE_ICON = document.querySelector('link[rel="icon"]')?.getAttribute("href");
export function setTabIcon(emoji) {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;
  if (!emoji) return link.setAttribute("href", SITE_ICON || "");
  let href = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${emoji}</text></svg>`);
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.font = "54px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(emoji, 32, 36);
    href = c.toDataURL("image/png");
  } catch {}
  link.setAttribute("href", href);
}
