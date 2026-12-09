// The data: one JSON document (Netlify Blobs key "polls.json"), version 2.
//
// {
//   version: 2,
//   users:   { "<account key>": { id, email, name, createdAt, lastSeen } },
//   polls:   { "<poll id>": Poll },
//   invites: { "<sha256 of the token>": { pollId, email, by, createdAt, expiresAt, usedAt? } }
// }
//
// Poll: { id, slug, name, createdBy, createdAt,
//         cadence: 0 (one time) | 1..4 (every N weeks),
//         dates: ["YYYY-MM-DD", …]   the days of the first round,
//         anchor: "YYYY-MM-DD"       the Monday of the first round's first week,
//         members: { "<account key>": "owner" | "member" },
//         notify: boolean,           emails on or off for this poll,
//         finalizeAt: { date, time } | null           (one-time polls),
//         finalizeWeekly: { weekday: 0-6, time } | null (recurring polls; 0 = Monday),
//         rounds: { "<k>": Round } }
// Round k of a recurring poll is the first round moved k × cadence weeks later.
// Round: { openedAt, lastAnswerAt, responses: { "<id>": Answer }, final: { date, time, by, at } | null,
//          sent: { stale?, finalized?, dayBefore?, soon? } }
// Answer: { id, name, owner (account key), slots: { day: [times] }, away?, updatedAt }
import { randomBytes } from "node:crypto";
import { DATE, addDays, daysBetween, isDate, mondayOf, weekdayOf, zonedToUtc } from "./time.mjs";

export const MAX_DAYS_AHEAD = 90;   // the date picker reaches 90 days past today
export const KEEP_PAST_DAYS = 7;    // a finished one-time poll is deleted a week after its last day
export const INVITE_MINUTES = 15;
export const FORGET_USERS_DAYS = 30; // users in no poll are forgotten after 30 days away
export const MAX_USERS = 200;        // a cap, so strangers signing in cannot fill the store

export class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const slugify = (s) =>
  String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "poll";

export const newPollId = () => {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  return [...randomBytes(6)].map((b) => abc[b % abc.length]).join("");
};

// The poll's address: who made it, what it is called, and its id (which is what counts).
// /p/<name>-<id>: only the id is looked up, so a renamed poll's old links keep working, and
// so do the /p/<creator>/<name>-<id> links of v0.8.0 to v0.10.0 (the page swaps them for this one).
export const pollUrl = (p) => `/p/${p.slug}-${p.id}`;

// settings.email: the site-wide email switch (admins), off until switched on.
export const emptyData = () => ({ version: 2, settings: { email: false }, users: {}, polls: {}, invites: {} });

// ---------- rounds ----------
const span = (p) => 7 * (p.cadence || 0);
export const roundStart = (p, k) => (p.cadence ? addDays(p.anchor, span(p) * k) : p.dates[0]);
export const roundEnd = (p, k) => (p.cadence ? addDays(p.anchor, span(p) * (k + 1) - 1) : p.dates[p.dates.length - 1]);
export const roundDates = (p, k) => (p.cadence ? p.dates.map((d) => addDays(d, span(p) * k)) : p.dates.slice());

// The round running today (or the first one, before the poll starts).
export function currentRound(p, today) {
  if (!p.cadence) return 0;
  return Math.max(0, Math.floor(daysBetween(p.anchor, today) / span(p)));
}

// The rounds a visitor sees: the current one, and the next one for recurring polls.
export const visibleRounds = (p, today) => {
  const k = currentRound(p, today);
  return p.cadence ? [k, k + 1] : [0];
};

export function ensureRound(p, k, nowIso) {
  const key = String(k);
  if (!p.rounds[key]) p.rounds[key] = { openedAt: nowIso, lastAnswerAt: null, responses: {}, final: null, sent: {} };
  return p.rounds[key];
}

// A one-time poll is "past" once its last day is over, and is deleted a week later.
export const isPast = (p, today) => !p.cadence && p.dates[p.dates.length - 1] < today;
export const expiresOn = (p) => (p.cadence ? null : addDays(p.dates[p.dates.length - 1], KEEP_PAST_DAYS));

// When a round is decided automatically, if a finalization time is set.
export function finalizeTime(p, k, tz) {
  if (!p.cadence) return p.finalizeAt ? zonedToUtc(p.finalizeAt.date, p.finalizeAt.time, tz) : null;
  if (!p.finalizeWeekly) return null;
  const date = addDays(mondayOf(roundStart(p, k)), p.finalizeWeekly.weekday);
  return zonedToUtc(date, p.finalizeWeekly.time, tz);
}
export function finalizeDate(p, k) {
  if (!p.cadence) return p.finalizeAt || null;
  if (!p.finalizeWeekly) return null;
  return { date: addDays(mondayOf(roundStart(p, k)), p.finalizeWeekly.weekday), time: p.finalizeWeekly.time };
}

// Counts per day and time; the leaders are the most-voted slots, earliest first.
// ---------- start times and look ----------
// A poll offers suggested start times (1 to 8, on the hour or half hour; people can also give
// another time), or, with allDay, days only: then an answer is { "<date>": ["day"] }.
export const ALL_DAY = "day";
export const DEFAULT_TIMES = ["19:00", "20:00"];
export const MAX_TIMES = 8;
export const isHalfHour = (t) => typeof t === "string" && /^([01]\d|2[0-3]):(00|30)$/.test(t);
export const pollTimes = (p) => (Array.isArray(p.times) && p.times.length ? p.times : DEFAULT_TIMES);
export const isAllDay = (p) => p.allDay === true;
// The colour of the leading result, chosen by the owner.
export const COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
export const pollColor = (p) => (COLORS.includes(p.color) ? p.color : "red");

// Counts answers per day and start time. In an all-day poll an answer counts once per day
// (times given before the poll became all-day count as that day); otherwise "day" is ignored.
export function tally(round, dates, allDay = false) {
  const inRound = new Set(dates);
  const counts = new Map();
  for (const r of Object.values(round.responses || {})) {
    for (const [day, times] of Object.entries(r.slots || {})) {
      if (!inRound.has(day)) continue;
      const counted = allDay ? (times.length ? [ALL_DAY] : []) : times.filter((t) => t !== ALL_DAY);
      for (const t of counted) counts.set(`${day} ${t}`, (counts.get(`${day} ${t}`) || 0) + 1);
    }
  }
  const rows = [...counts].map(([k, n]) => ({ date: k.slice(0, 10), time: k.slice(11), count: n }))
    .sort((a, b) => b.count - a.count || a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const top = rows.length ? rows[0].count : 0;
  const leaders = rows.filter((r) => r.count === top && top > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  return { rows, top, leaders };
}

// What emails and reminders talk about: the final choice, else the leading day with its
// leading start times (the earliest leading day when several days tie).
export function leadingDay(round, dates, allDay = false) {
  if (round.final) return { date: round.final.date, times: [round.final.time], final: true };
  const { leaders } = tally(round, dates, allDay);
  if (!leaders.length) return null;
  const date = leaders[0].date;
  return { date, times: leaders.filter((l) => l.date === date).map((l) => l.time), final: false };
}

// The one slot reminders are for: the final choice, else the earliest leading slot.
export function targetSlot(round, dates, allDay = false) {
  const lead = leadingDay(round, dates, allDay);
  return lead ? { date: lead.date, time: lead.times[0] } : null;
}

// ---------- access ----------
export const roleIn = (p, uid) => (p && p.members ? p.members[uid] || null : null);
export const canSee = (p, uid, admin) => admin || !!roleIn(p, uid);
export const canManage = (p, uid, admin) => admin || roleIn(p, uid) === "owner";
export const ownsAny = (data, uid) => Object.values(data.polls).some((p) => roleIn(p, uid) === "owner");

// ---------- loading and tidying ----------
function migrateV1(raw, { today, admins, nowIso }) {
  // v0.7 and earlier: { polls: { "<monday>": { weekStart, createdAt, responses } } } for one weekly poll.
  const data = emptyData();
  const weeks = Object.keys(raw.polls || {}).filter((w) => DATE.test(w)).sort();
  const anchor = weeks[0] || mondayOf(today);
  const admin = admins[0] || null;
  const p = {
    id: newPollId(), slug: "recording-night", name: "Recording night",
    createdBy: admin, createdAt: nowIso, cadence: 1,
    dates: Array.from({ length: 7 }, (_, i) => addDays(anchor, i)), anchor,
    members: admin ? { [admin]: "owner" } : {}, access: {}, notify: false, finalizeAt: null, finalizeWeekly: null, rounds: {},
  };
  for (const w of weeks) {
    const k = Math.round(daysBetween(anchor, w) / 7);
    const old = raw.polls[w] || {};
    const round = ensureRound(p, k, old.createdAt || nowIso);
    for (const r of Object.values(old.responses || {})) {
      if (!r || !r.id) continue;
      round.responses[r.id] = { id: r.id, name: r.name, owner: r.owner || null, slots: r.slots || {},
        ...(r.away || !Object.keys(r.slots || {}).length ? { away: true } : {}), updatedAt: r.updatedAt || nowIso };
      if (r.owner && !p.members[r.owner]) p.members[r.owner] = "member";
      if (!round.lastAnswerAt || (r.updatedAt && r.updatedAt > round.lastAnswerAt)) round.lastAnswerAt = r.updatedAt || null;
    }
  }
  data.polls[p.id] = p;
  return data;
}

export function load(raw, ctx) {
  if (!raw || typeof raw !== "object") return emptyData();
  const data = raw.version !== 2 ? migrateV1(raw, ctx) : { ...emptyData(), ...raw };
  for (const key of ["users", "polls", "invites"]) {
    if (!data[key] || typeof data[key] !== "object" || Array.isArray(data[key])) data[key] = {};
  }
  if (!data.settings || typeof data.settings !== "object") data.settings = { email: false };
  // The creator's name left poll addresses in v0.10.1.
  for (const p of Object.values(data.polls)) delete p.ownerSlug;
  // Access lists arrived in v0.9.0: a poll without one gets its members' known addresses.
  for (const p of Object.values(data.polls)) {
    if (p.access && typeof p.access === "object" && !Array.isArray(p.access)) continue;
    p.access = {};
    for (const [uid, role] of Object.entries(p.members)) {
      const u = data.users[uid];
      if (u && u.email) p.access[u.email] = role;
    }
  }
  return data;
}

// ---------- access lists ----------
// Each poll has access: { "<email>": "owner" | "member" }, the addresses allowed into it.
// Signing in needs an address on some poll's list (admins excepted), and a signed-in
// person's memberships follow the lists (syncAccess).
export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const MAX_ACCESS = 100; // addresses per poll
export const normEmail = (e) => (typeof e === "string" ? e.trim().toLowerCase() : "");

export function allowedAnywhere(data, email) {
  return !!email && Object.values(data.polls).some((p) => p.access && p.access[email]);
}

export function userByEmail(data, email) {
  return Object.values(data.users).find((u) => u.email === email) || null;
}

// Takes someone out of a poll, with their answers.
export function dropMember(p, uid) {
  delete p.members[uid];
  for (const round of Object.values(p.rounds)) {
    for (const [id, r] of Object.entries(round.responses)) if (r.owner === uid) delete round.responses[id];
  }
}

// Makes a user's memberships match the access lists. An admin keeps memberships that have no
// entry yet (their address is added); anyone else loses them. Returns true if anything changed.
export function syncAccess(data, user, admin) {
  let changed = false;
  for (const p of Object.values(data.polls)) {
    const want = user.email ? p.access[user.email] : undefined;
    const have = p.members[user.id];
    if (want) {
      if (have !== want) { p.members[user.id] = want; changed = true; }
    } else if (have) {
      if (admin && user.email) p.access[user.email] = have;
      else dropMember(p, user.id);
      changed = true;
    }
  }
  return changed;
}

// Deletes what has run its course. Returns true if anything changed.
export function purge(data, { today, nowMs, admins }) {
  let changed = false;
  for (const p of Object.values(data.polls)) {
    if (!p.cadence && expiresOn(p) < today) {
      delete data.polls[p.id];
      changed = true;
      continue;
    }
    if (p.cadence) {
      const k = currentRound(p, today);
      for (const key of Object.keys(p.rounds)) {
        if (Number(key) < k) {
          delete p.rounds[key];
          changed = true;
        }
      }
    }
  }
  for (const [hash, inv] of Object.entries(data.invites)) {
    // kept a day past expiry, so an old link can still say "this invite has expired"
    if (Date.parse(inv.expiresAt) + 24 * 3600 * 1000 < nowMs || !data.polls[inv.pollId]) {
      delete data.invites[hash];
      changed = true;
    }
  }
  for (const u of Object.values(data.users)) {
    const inAPoll = Object.values(data.polls).some((p) => roleIn(p, u.id));
    if (!inAPoll && !admins.includes(u.id) && Date.parse(u.lastSeen) + FORGET_USERS_DAYS * 24 * 3600 * 1000 < nowMs) {
      delete data.users[u.id];
      changed = true;
    }
  }
  return changed;
}

// Checks the days of a new poll: today to 90 days ahead, and for a recurring poll all within
// the first N-week stretch (starting on the Monday of the first day).
export function checkDates(dates, cadence, today) {
  if (!Array.isArray(dates) || !dates.length) throw new Refusal(400, "Pick at least one day.");
  const days = [...new Set(dates)].sort();
  if (days.some((d) => !isDate(d))) throw new Refusal(400, "One of the days is not a date.");
  if (days.length > 60) throw new Refusal(400, "Pick at most 60 days.");
  if (days[0] < today || days[days.length - 1] > addDays(today, MAX_DAYS_AHEAD)) {
    throw new Refusal(400, `Days must be between today and ${MAX_DAYS_AHEAD} days from now.`);
  }
  if (cadence && daysBetween(mondayOf(days[0]), days[days.length - 1]) >= 7 * cadence) {
    throw new Refusal(400, cadence === 1
      ? "For a weekly poll, pick days within one week (Monday to Sunday)."
      : `For a poll every ${cadence} weeks, pick days within ${cadence} weeks, starting on the Monday of the first day.`);
  }
  return days;
}

export { weekdayOf };
