// Dates and times. Days are ISO dates ("2026-12-07"); times are 24-hour "HH:MM".
// Wall-clock times belong to the poll time zone (POLL_TZ, Europe/Budapest by default).
export const DEFAULT_TZ = "Europe/Budapest";
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function todayIn(tz = DEFAULT_TZ, now = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
}

export function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);

// 0 = Monday … 6 = Sunday
export const weekdayOf = (iso) => (new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7;

export const mondayOf = (iso) => addDays(iso, -weekdayOf(iso));

export const isDate = (s) => typeof s === "string" && DATE.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && addDays(s, 0) === s;
export const isTime = (s) => typeof s === "string" && TIME.test(s);

// How far the zone's clock is ahead of UTC at a given instant, in milliseconds.
function offsetAt(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

// The instant (ms since 1970) of a wall-clock date and time in the zone.
export function zonedToUtc(date, time, tz = DEFAULT_TZ) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall;
  for (let i = 0; i < 3; i++) guess = wall - offsetAt(guess, tz);
  return guess;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const weekdayName = (i) => WEEKDAYS[i];

// "Thursday 10 December" for emails.
export function longDate(iso) {
  const d = new Date(iso + "T12:00:00Z");
  const month = d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
  return `${WEEKDAYS[weekdayOf(iso)]} ${d.getUTCDate()} ${month}`;
}
