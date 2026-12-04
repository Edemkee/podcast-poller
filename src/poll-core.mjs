// All poll rules live here so the same code runs on Netlify and in the local dev server.
// The whole dataset is ONE JSON document: { polls: { "<monday ISO date>": poll } }.
// Polls for weeks that have ended are dropped every time the file is read.
// Nothing is shown or changed without a session: signing in with Google AND the poll's
// password (see src/session.mjs and src/google.mjs).
import { createHash, timingSafeEqual } from "node:crypto";
import { accountKey, clearedCookie, readSession, sessionCookie } from "./session.mjs";

export const DEFAULT_TZ = "Europe/Budapest";
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function todayIn(tz = DEFAULT_TZ, now = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
}

export function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function mondayOf(iso) {
  const dow = new Date(iso + "T00:00:00Z").getUTCDay(); // 0 = Sunday
  return addDays(iso, -((dow + 6) % 7));
}

class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Signing in needs the shared password. The password itself is never in the repository:
// the server reads it from the POLL_PASSWORD environment variable.
function checkPassword(given, expected) {
  if (typeof given !== "string" || !given) throw new Refusal(403, "Enter the poll's password first.");
  // Compare fixed-length digests so the check takes the same time whatever was typed.
  const digest = (s) => createHash("sha256").update(s, "utf8").digest();
  if (!timingSafeEqual(digest(given), digest(expected))) {
    throw new Refusal(403, "Wrong password.");
  }
}

// ---------- the gates ----------
// Signing in passes four checks, in this order, before a session cookie is handed out:
//   1. the visitor is not timed out (MAX_TRIES wrong passwords in a row lock them out
//      for LOCK_MINUTES; the count is kept per connection, under a hash of its IP address),
//   2. Cloudflare Turnstile confirms a human (opts.verifyHuman, see src/turnstile.mjs),
//   3. Google confirms the sign-in (opts.verifyGoogle, see src/google.mjs),
//   4. the password is right.
// Only a wrong password counts towards the timeout. A right one clears the count.
// With a session, creating a poll and saving or removing an answer need the human check too.
export const MAX_TRIES = 3;
export const LOCK_MINUTES = 15;
const FORGET_MINUTES = 60; // wrong passwords further apart than this do not add up

const PROTECTED = new Set(["create", "vote", "remove"]);
const clientKey = (ip) => createHash("sha256").update("podcast-poll:" + (ip || "unknown")).digest("hex").slice(0, 24);
const ms = (iso) => (iso ? Date.parse(iso) || 0 : 0);
const minutes = (n) => `${n} ${n === 1 ? "minute" : "minutes"}`;
const tries = (n) => `${n} ${n === 1 ? "try" : "tries"}`;

// Read-change-save on the attempts document, retried if someone saved in between.
async function updateAttempts(store, nowMs, change) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data, etag } = await store.read();
    const doc = data && typeof data === "object" && data.clients && typeof data.clients === "object" ? data : { clients: {} };
    change(doc.clients);
    for (const [key, rec] of Object.entries(doc.clients)) {
      // Tidy up: forget entries whose count has lapsed and whose timeout is over.
      if (Math.max(ms(rec.last) + FORGET_MINUTES * 60000, ms(rec.until)) < nowMs) delete doc.clients[key];
    }
    if (await store.write(doc, etag)) return;
  }
}

// The human check alone (creating a poll), or with the timeout and password (answers).
async function checkHuman(body, opts) {
  const human = opts.verifyHuman ? await opts.verifyHuman(body.human, opts.client) : { ok: false, reason: "not-configured" };
  if (!human.ok) {
    if (human.reason === "not-configured") throw new Refusal(403, "The poll is switched off: the human check has not been set up yet.");
    if (human.reason === "unreachable") throw new Refusal(503, "Could not reach the human check. Try again in a moment.");
    throw new Refusal(403, "Could not confirm you are human. Wait for the human check under the button to finish, then try again.");
  }
}

async function signIn(body, opts, nowMs) {
  const attempts = opts.attempts;
  if (!attempts) throw new Error("poll-core: opts.attempts store is required for signing in");
  const key = clientKey(opts.client);

  // 1. Timed out?
  const { data } = await attempts.read();
  const rec = data && data.clients && data.clients[key];
  if (rec && ms(rec.until) > nowMs) {
    const left = Math.max(1, Math.ceil((ms(rec.until) - nowMs) / 60000));
    throw new Refusal(429, `Too many wrong passwords. Try again in ${minutes(left)}.`);
  }

  // 2. Human?
  await checkHuman(body, opts);

  // 3. Google?
  const google = opts.verifyGoogle ? await opts.verifyGoogle(body.credential) : { ok: false, reason: "not-configured" };
  if (!google.ok) {
    if (google.reason === "unreachable") throw new Refusal(503, "Could not reach Google to check the sign-in. Try again in a moment.");
    if (google.reason === "expired") throw new Refusal(401, "The Google sign-in has expired. Sign in with Google again.");
    if (google.reason === "missing") throw new Refusal(401, "Sign in with Google first.");
    throw new Refusal(401, "Google did not confirm the sign-in. Sign in with Google again.");
  }

  // 4. Password?
  try {
    checkPassword(body.password, opts.password);
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    let fails = 0;
    await updateAttempts(attempts, nowMs, (clients) => {
      const prev = clients[key];
      // Start counting again after a finished timeout or a long quiet spell.
      const lapsed = !prev || ms(prev.until) || ms(prev.last) + FORGET_MINUTES * 60000 < nowMs;
      fails = (lapsed ? 0 : prev.fails || 0) + 1;
      clients[key] = { fails, last: new Date(nowMs).toISOString() };
      if (fails >= MAX_TRIES) clients[key].until = new Date(nowMs + LOCK_MINUTES * 60000).toISOString();
    });
    if (fails >= MAX_TRIES) {
      throw new Refusal(429, `Wrong password, ${MAX_TRIES} times in a row. Try again in ${minutes(LOCK_MINUTES)}.`);
    }
    throw new Refusal(403, `${err.message} ${tries(MAX_TRIES - fails)} left before a ${LOCK_MINUTES}-minute wait.`);
  }
  if (rec && rec.fails) await updateAttempts(attempts, nowMs, (clients) => delete clients[key]);

  const me = { key: accountKey(google.sub, opts.sessionSecret), name: google.name };
  return sessionCookie(me, { secret: opts.sessionSecret, password: opts.password, nowMs });
}

function normalise(raw) {
  return raw && typeof raw === "object" && raw.polls && typeof raw.polls === "object"
    ? raw
    : { polls: {} };
}

// Remove every poll whose Sunday is already behind us. Returns true if anything went.
export function purge(data, today) {
  let changed = false;
  for (const weekStart of Object.keys(data.polls)) {
    if (!DATE.test(weekStart) || addDays(weekStart, 6) < today) {
      delete data.polls[weekStart];
      changed = true;
    }
  }
  return changed;
}

function cleanSlots(slots, weekStart) {
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) {
    throw new Refusal(400, "The answer is missing its day choices.");
  }
  const weekEnd = addDays(weekStart, 6);
  const out = {};
  for (const [day, times] of Object.entries(slots)) {
    if (!DATE.test(day) || day < weekStart || day > weekEnd) {
      throw new Refusal(400, "One of the days is not in this poll's week.");
    }
    if (!Array.isArray(times) || times.some((t) => typeof t !== "string" || !TIME.test(t))) {
      throw new Refusal(400, "Start times must look like 19:00.");
    }
    const unique = [...new Set(times)].sort();
    if (unique.length > 6) throw new Refusal(400, "Too many start times for one day.");
    if (unique.length) out[day] = unique;
  }
  return out;
}

function apply(data, body, today, newId, me, isOwner) {
  if (!body || typeof body !== "object") throw new Refusal(400, "Nothing was sent.");
  const thisWeek = mondayOf(today);

  if (body.action === "create") {
    const weekStart =
      body.week === "this" ? thisWeek : body.week === "next" ? addDays(thisWeek, 7) : null;
    if (!weekStart) throw new Refusal(400, "Choose this week or next week.");
    if (!data.polls[weekStart]) {
      data.polls[weekStart] = { weekStart, createdAt: new Date().toISOString(), responses: {} };
    }
    return {};
  }

  const poll = data.polls[body.weekStart];
  if (!poll) throw new Refusal(404, "That poll no longer exists. Reload the page.");

  if (body.action === "vote") {
    // Either some evenings, or "can't make this week" (away), never both and never neither.
    const away = body.away === true;
    const slots = cleanSlots(body.slots, poll.weekStart);
    if (away && Object.keys(slots).length) {
      throw new Refusal(400, "Choose evenings or “Can't make this week”, not both.");
    }
    if (!away && !Object.keys(slots).length) {
      throw new Refusal(400, "Pick at least one evening, or choose “Can't make this week”.");
    }

    // Change the answer named by id (your own, or anyone's for the owner), else your own
    // answer for this week, else start a new one. One answer per account per week.
    let target = typeof body.id === "string" ? poll.responses[body.id] || null : null;
    if (target && target.owner !== me.key && !isOwner) {
      throw new Refusal(403, "You can only change your own answer.");
    }
    if (!target) target = Object.values(poll.responses).find((r) => r.owner === me.key) || null;
    if (!target) {
      if (Object.keys(poll.responses).length >= 50) throw new Refusal(400, "This poll already has 50 answers.");
      const id = newId();
      target = poll.responses[id] = { id, name: me.name, owner: me.key };
    }
    if (target.owner === me.key) target.name = me.name; // your current Google name
    target.slots = slots;
    if (away) target.away = true;
    else delete target.away;
    target.updatedAt = new Date().toISOString();
    return { id: target.id };
  }

  if (body.action === "remove") {
    const target = typeof body.id === "string" ? poll.responses[body.id] : null;
    if (!target) return {}; // already gone
    if (target.owner !== me.key && !isOwner) throw new Refusal(403, "You can only remove your own answer.");
    delete poll.responses[body.id];
    return {};
  }

  throw new Refusal(400, "Unknown action.");
}

/**
 * store: { read(): Promise<{data, etag}>, write(data, etag): Promise<boolean> }
 * write must return false when the file changed since read (so we retry on the fresh copy).
 */
// What a signed-in visitor gets back: the polls without the account keys, with each answer
// marked as theirs or not and whether they may change it.
function view(data, me, isOwner) {
  const polls = {};
  for (const [week, p] of Object.entries(data.polls)) {
    const responses = {};
    for (const r of Object.values(p.responses || {})) {
      const mine = !!r.owner && r.owner === me.key;
      responses[r.id] = {
        id: r.id, name: r.name, slots: r.slots || {}, ...(r.away ? { away: true } : {}),
        updatedAt: r.updatedAt, mine, editable: mine || isOwner,
      };
    }
    polls[week] = { weekStart: p.weekStart, createdAt: p.createdAt, responses };
  }
  return polls;
}

const refused = (err) => {
  if (err instanceof Refusal) return { status: err.status, json: { error: err.message } };
  throw err;
};

// opts: tz, now, newId, password, sessionSecret, googleClientId, siteKey, owners (account
// keys), cookie (the request's Cookie header), client (IP), contentType, verifyHuman,
// verifyGoogle, attempts (store). Returns { status, json, setCookie? }.
export async function handle(store, method, body, opts = {}) {
  if (method !== "GET" && method !== "POST") {
    return { status: 405, json: { error: "Use GET or POST." } };
  }
  // Only JSON is accepted, which other websites cannot send without the browser asking first.
  if (method === "POST" && !/^application\/json\b/i.test(opts.contentType || "")) {
    return { status: 415, json: { error: "Send JSON." } };
  }
  const nowMs = (opts.now || new Date()).getTime();
  const today = todayIn(opts.tz || DEFAULT_TZ, opts.now);
  const newId = opts.newId || (() => crypto.randomUUID());
  const action = method === "POST" && body && typeof body === "object" ? body.action : null;
  const signin = { clientId: opts.googleClientId || null, siteKey: opts.siteKey || null };

  if (action === "signout") return { status: 200, json: { ok: true }, setCookie: clearedCookie() };
  if (!opts.password || !opts.sessionSecret || !opts.googleClientId) {
    return { status: 403, json: { error: "The poll is switched off: its sign-in has not been set up yet.", signin } };
  }
  if (action === "signin") {
    try {
      return { status: 200, json: { ok: true }, setCookie: await signIn(body, opts, nowMs) };
    } catch (err) {
      return refused(err);
    }
  }

  const me = readSession(opts.cookie, { secret: opts.sessionSecret, password: opts.password, nowMs });
  if (!me) {
    return { status: 401, json: { error: "Sign in with Google and enter the poll's password to see the poll.", signin } };
  }
  const isOwner = Array.isArray(opts.owners) && opts.owners.includes(me.key);

  if (action && PROTECTED.has(action)) {
    try {
      await checkHuman(body, opts);
    } catch (err) {
      return refused(err);
    }
  }

  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: raw, etag } = await store.read();
    const data = normalise(raw);
    let changed = purge(data, today);
    let extra = {};

    if (method === "POST") {
      try {
        extra = apply(data, body, today, newId, me, isOwner);
        changed = true;
      } catch (err) {
        return refused(err);
      }
    }

    if (!changed || (await store.write(data, etag))) {
      const thisWeek = mondayOf(today);
      return {
        status: 200,
        json: {
          today,
          weeks: { this: thisWeek, next: addDays(thisWeek, 7) },
          polls: view(data, me, isOwner),
          me: { name: me.name, owner: isOwner, key: me.key },
          siteKey: opts.siteKey || null, // Cloudflare Turnstile's public site key for the page
          ...extra,
        },
      };
    }
  }
  return { status: 409, json: { error: "Someone else saved at the same moment. Try again." } };
}
