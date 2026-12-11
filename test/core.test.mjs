import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { handle, mondayOf, addDays, todayIn } from "../src/poll-core.mjs";
import { runNotifications, STALE_DAYS } from "../src/notify.mjs";
import { turnstileVerifier } from "../src/turnstile.mjs";
import { googleVerifier } from "../src/google.mjs";
import { mailgunMailer, sendEach } from "../src/mailer.mjs";
import { accountKey, readSession, sessionCookie, shouldRenew, COOKIE, SESSION_DAYS } from "../src/session.mjs";
import { zonedToUtc, daysBetween, isDate, weekdayOf } from "../src/time.mjs";
import { currentRound, roundDates, slugify } from "../src/model.mjs";
import { TEMPLATE_NAMES, templates } from "../src/emails.mjs";
import { cleanIcon, pageMeta, renderPage } from "../src/share.mjs";

function memoryStore(initial = null) {
  let data = initial, version = 0, failNext = 0;
  return {
    failTimes(n) { failNext = n; },
    peek: () => data,
    async read() { return { data: data && structuredClone(data), etag: data ? String(version) : null }; },
    async write(next, etag) {
      if (failNext > 0) { failNext--; version++; return false; }
      if ((etag ?? null) !== (data ? String(version) : null)) return false;
      data = structuredClone(next); version++; return true;
    },
  };
}
// Made-up settings for the tests; the real ones live only in Netlify's settings.
const SECRET = "session-secret-for-tests";
const CLIENT = "client-id-for-tests.apps.googleusercontent.com";
// A stand-in for Cloudflare Turnstile: only this token counts as human.
const HUMAN = "token-from-a-human";
const fakeHuman = async (token) => (token === HUMAN ? { ok: true } : { ok: false, reason: token ? "invalid-input-response" : "missing" });
// A stand-in for Google: "google:<account id>:<name>:<email>" signs in that account.
const fakeGoogle = async (cred) => {
  const m = /^google:([^:]+):([^:]+):?(.*)$/.exec(typeof cred === "string" ? cred : "");
  if (m) return { ok: true, sub: m[1], name: m[2], email: m[3] === "unverified" ? null : (m[3] || `${m[1]}@example.com`).toLowerCase() };
  return { ok: false, reason: cred === "expired" ? "expired" : cred ? "bad-signature" : "missing" };
};
// A stand-in for Mailgun that keeps what it was given.
function fakeMailer() {
  const sent = [];
  return { sent, async send(m) { if (m.to.startsWith("bounce")) throw new Error("Mailgun answered 400"); sent.push(m); } };
}
const ADMIN = "admin-google-id";
const ADMIN_KEY = accountKey(ADMIN, SECRET);
const key = (sub) => accountKey(sub, SECRET);
const mail = fakeMailer();
const at = (iso, extra = {}) => ({
  now: new Date(iso), tz: "Europe/Budapest", sessionSecret: SECRET, googleClientId: CLIENT, admins: [ADMIN_KEY],
  verifyHuman: fakeHuman, verifyGoogle: fakeGoogle, mailer: mail, baseUrl: "https://poll.example",
  client: "203.0.113.7", siteKey: "site-key-for-tests", contentType: "application/json", ...extra,
});
const cookieOf = (setCookie) => setCookie.split(";")[0];
const signinBody = (sub, name, extra = {}) => ({ action: "signin", credential: `google:${sub}:${name}`, human: HUMAN, ...extra });
async function as(store, opts, sub, name, extra) {
  const r = await handle(store, "POST", signinBody(sub, name, extra), opts);
  assert.equal(r.status, 200, r.json.error);
  return { ...opts, cookie: cookieOf(r.setCookie), goto: r.json.goto };
}
// The admin puts addresses on a poll's access list.
const allow = (store, opts, pollId, emails, role) => handle(store, "POST", { action: "allow", pollId, emails, ...(role ? { role } : {}) }, opts);
const get = (store, opts, query = {}) => handle(store, "GET", null, { ...opts, query });
const post = (store, opts, body) => handle(store, "POST", body, opts);
let n = 0;
const ok = (name) => console.log("ok", ++n, name);

// ---------- dates and times ----------
assert.equal(mondayOf("2026-12-10"), "2026-12-07");
assert.equal(mondayOf("2026-12-13"), "2026-12-07");
assert.equal(addDays("2026-12-28", 7), "2027-01-04");
assert.equal(todayIn("Europe/Budapest", new Date("2026-12-06T23:30:00Z")), "2026-12-07");
assert.equal(weekdayOf("2026-12-13"), 6);
assert.equal(daysBetween("2026-12-07", "2027-01-04"), 28);
assert.ok(isDate("2026-02-28") && !isDate("2026-02-30") && !isDate("2026-2-3"));
assert.equal(new Date(zonedToUtc("2026-12-10", "20:00", "Europe/Budapest")).toISOString(), "2026-12-10T19:00:00.000Z", "winter: UTC+1");
assert.equal(new Date(zonedToUtc("2026-07-10", "20:00", "Europe/Budapest")).toISOString(), "2026-07-10T18:00:00.000Z", "summer: UTC+2");
assert.equal(new Date(zonedToUtc("2026-03-29", "20:00", "Europe/Budapest")).toISOString(), "2026-03-29T18:00:00.000Z", "the day clocks change");
assert.equal(slugify("Recording Night: Ősz!"), "recording-night-osz");
ok("dates, weekdays, time zones (winter, summer, the change), slugs");

const T0 = "2026-12-08T12:00:00Z"; // Tuesday, 13:00 in Budapest
const t0 = at(T0);
let r;

// ---------- before signing in ----------
{
  const s = memoryStore();
  r = await get(s, t0);
  assert.equal(r.status, 401);
  assert.deepEqual(r.json.signin, { clientId: CLIENT, siteKey: "site-key-for-tests" });
  assert.equal(r.json.polls, undefined);
  r = await post(s, t0, { action: "createPoll", name: "x", cadence: 0, dates: ["2026-12-09"] });
  assert.equal(r.status, 401);
  for (const missing of ["sessionSecret", "googleClientId"]) {
    r = await get(s, { ...t0, [missing]: undefined });
    assert.equal(r.status, 403); assert.match(r.json.error, /not been set up/);
  }
  r = await post(s, { ...t0, contentType: "text/plain" }, signinBody("x", "X"));
  assert.equal(r.status, 415);
  r = await post(s, t0, { action: "signout" });
  assert.match(r.setCookie, new RegExp(`^${COOKIE}=;.*Max-Age=0`));
  assert.equal(s.peek(), null, "nothing stored");
  ok("without a session nothing is shown or changed; not set up refuses; only JSON; signing out clears the cookie");
}

// ---------- signing in ----------
{
  const s = memoryStore();
  r = await post(s, t0, signinBody("ana", "Ana", { human: "made-up" }));
  assert.equal(r.status, 403); assert.match(r.json.error, /human/);
  r = await post(s, t0, signinBody("ana", "Ana", { credential: "forged" }));
  assert.equal(r.status, 401); assert.match(r.json.error, /Google did not confirm/);
  r = await post(s, t0, signinBody("ana", "Ana", { credential: "expired" }));
  assert.match(r.json.error, /expired/);
  r = await post(s, t0, signinBody("ana", "Ana", { credential: "google:ana:Ana:unverified" }));
  assert.equal(r.status, 401); assert.match(r.json.error, /no verified email/);
  assert.equal(s.peek(), null, "failed sign-ins store nothing");
  r = await post(s, t0, { action: "signin", credential: "google:ana:Ana:Ana@Example.COM", human: HUMAN });
  assert.equal(r.status, 403, "not on any poll's list");
  assert.match(r.json.error, /ana@example\.com is not on the list for any poll/);
  assert.equal(r.setCookie, undefined);
  assert.equal(s.peek(), null, "nothing is stored about someone not on a list");
  r = await post(s, { ...t0, admins: [] }, { action: "signin", credential: "google:ana:Ana", human: HUMAN });
  assert.equal(r.status, 403);
  assert.ok(r.json.error.includes(`account key ${key("ana")} into ADMIN_KEYS`), "a new site tells its first visitor their key");
  r = await post(s, t0, { action: "signin", credential: `google:${ADMIN}:Edem:Edem@Example.COM`, human: HUMAN });
  assert.equal(r.status, 200, "admins always may");
  assert.match(r.setCookie, /HttpOnly/); assert.match(r.setCookie, /SameSite=Strict/); assert.match(r.setCookie, /Secure/);
  assert.match(r.setCookie, new RegExp(`Max-Age=${90 * 86400}(;|$)`), "kept by the browser for 90 days");
  const u = s.peek().users[ADMIN_KEY];
  assert.deepEqual(Object.keys(u).sort(), ["createdAt", "email", "id", "lastSeen", "name"]);
  assert.equal(u.email, "edem@example.com");
  assert.ok(!JSON.stringify(s.peek()).includes(`"${ADMIN}"`), "the Google account id is stored only as a hash");
  const boss = { ...t0, cookie: cookieOf(r.setCookie) };
  r = await get(s, boss);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.polls, []);
  assert.equal(r.json.me.canCreate, true);
  r = await post(s, boss, { action: "createPoll", name: "Club", cadence: 1, dates: ["2026-12-09"] }); // weekly, so it outlives the 90-day sessions
  const club = r.json.pollId;
  assert.deepEqual(s.peek().polls[club].access, { "edem@example.com": "owner" }, "the creator's address is on the list");
  r = await allow(s, boss, club, "Ana@Example.com, ben@example.com\nnot an email");
  assert.equal(r.status, 400); assert.match(r.json.error, /“not” does not look like an email address/);
  r = await allow(s, boss, club, "Ana@Example.com, ben@example.com;\n ana@example.com ");
  assert.equal(r.status, 200, r.json.error);
  assert.equal(r.json.added, 2, "several at once, duplicates once");
  r = await post(s, t0, { action: "signin", credential: "google:ana:Ana:Ana@Example.COM", human: HUMAN });
  assert.equal(r.status, 200, "on a list now");
  const ana = { ...t0, cookie: cookieOf(r.setCookie) };
  r = await get(s, ana);
  assert.deepEqual(r.json.polls.map((x) => [x.name, x.role]), [["Club", "member"]]);
  assert.equal(r.json.me.canCreate, false);
  // A rolling 90-day session: a visit more than a day after the cookie was issued gets a fresh
  // one, so someone who comes back at least every 90 days stays signed in.
  const day = (n) => new Date(Date.parse(T0) + n * 864e5);
  r = await get(s, { ...ana, now: day(0.5) });
  assert.equal(r.setCookie, undefined, "not renewed within a day");
  r = await get(s, { ...ana, now: day(89) });
  assert.equal(r.status, 200, "still signed in on day 89");
  assert.match(r.setCookie, new RegExp(`Max-Age=${90 * 86400}(;|$)`), "renewed for another 90 days");
  const renewed = { ...ana, cookie: cookieOf(r.setCookie) };
  r = await get(s, { ...ana, now: day(90) });
  assert.equal(r.status, 401, "the old cookie ends after 90 days");
  r = await get(s, { ...renewed, now: day(178) });
  assert.equal(r.status, 200, "the renewed one lasts 90 days from the visit");
  r = await get(s, { ...renewed, now: day(179) });
  assert.equal(r.status, 401, "90 days without a visit: sign in with Google again");
  // Taken off the list: out of the poll at once, and signed out at the next request.
  r = await post(s, ana, { action: "vote", pollId: club, round: 0, human: HUMAN, slots: { "2026-12-09": ["20:00"] } });
  assert.equal(r.status, 200);
  r = await post(s, ana, { action: "disallow", pollId: club, email: "ben@example.com" });
  assert.equal(r.status, 403, "members cannot change the list");
  r = await post(s, ana, { action: "allow", pollId: club, emails: "x@example.com" });
  assert.equal(r.status, 403);
  r = await post(s, boss, { action: "disallow", pollId: club, email: "edem@example.com" });
  assert.equal(r.status, 400, "the last owner stays"); assert.match(r.json.error, /needs an owner/);
  r = await post(s, boss, { action: "disallow", pollId: club, email: "ANA@example.com" });
  assert.equal(r.status, 200);
  assert.deepEqual(s.peek().polls[club].rounds["0"].responses, {}, "their answers go too");
  r = await get(s, ana);
  assert.equal(r.status, 401); assert.match(r.json.error, /no longer on the list/);
  assert.match(r.setCookie, /Max-Age=0/);
  r = await post(s, t0, { action: "signin", credential: "google:ana:Ana:Ana@Example.COM", human: HUMAN });
  assert.equal(r.status, 403, "and cannot sign in again");
  ok("signing in needs the human check, Google with a verified email, and the address on a poll's list (admins excepted); 10-day cookie; owners add several addresses at once and take them off, which signs that person out");
}

// ---------- the poll from before: carried over ----------
const legacy = { polls: {
  "2026-12-07": { weekStart: "2026-12-07", createdAt: "2026-12-07T08:00:00Z", responses: {
    a1: { id: "a1", name: "Ana", owner: key("ana-id"), slots: { "2026-12-10": ["20:00"] }, updatedAt: "2026-12-07T09:00:00Z" },
    b1: { id: "b1", name: "Ben", owner: key("ben-id"), slots: {}, away: true, updatedAt: "2026-12-07T10:00:00Z" },
    old: { id: "old", name: "Old", slots: { "2026-12-11": ["19:00"] }, updatedAt: "2026-12-07T10:00:00Z" } } },
} };
const s = memoryStore(structuredClone(legacy));
r = await post(s, t0, signinBody("ana-id", "Ana"));
assert.equal(r.status, 403, "answering before is not enough: the address must be on the list");
const admin = await as(s, t0, ADMIN, "Edem Kee");
r = await get(s, admin);
assert.equal(s.peek().version, 2, "migrated on first use");
assert.equal(r.json.polls.length, 1);
const legacyPoll = r.json.polls[0];
assert.equal(legacyPoll.name, "Recording night");
assert.equal(legacyPoll.cadence, 1);
assert.deepEqual(s.peek().polls[legacyPoll.id].access, { "admin-google-id@example.com": "owner" }, "the admin's address joins the list");
assert.equal(s.peek().settings.email, false, "email starts switched off");
r = await allow(s, admin, legacyPoll.id, ["ana-id@example.com", "ben-id@example.com"]);
assert.equal(r.status, 200);
const ana = await as(s, t0, "ana-id", "Ana");
r = await get(s, ana);
assert.equal(r.json.polls[0].role, "member", "listed, and their old answers are theirs");
r = await get(s, admin, { view: "poll", id: legacyPoll.id });
assert.equal(r.json.poll.url, `/p/recording-night-${legacyPoll.id}`, "the name and id only, no creator");
assert.equal(r.json.poll.role, "owner");
const thisRound = r.json.poll.rounds[0];
assert.deepEqual(thisRound.dates, ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
assert.equal(Object.keys(thisRound.responses).length, 3, "answers kept");
assert.equal(r.json.poll.rounds[1].start, "2026-12-14", "and next week's round");
assert.deepEqual(r.json.poll.people.map((m) => [m.email, m.role, m.signedIn]), [
  ["admin-google-id@example.com", "owner", true], ["ana-id@example.com", "member", true], [null, "member", false], ["ben-id@example.com", "member", false]]);
assert.deepEqual(r.json.poll.people[2], { email: null, role: "member", name: "Ben", userId: key("ben-id"), signedIn: false, legacy: true },
  "Ben answered before v0.8 and has not signed in since: shown by the name on his answer until he does");
assert.equal(r.json.poll.people.find((m) => m.email === "ana-id@example.com").name, "Ana");
ok("the old weekly poll becomes the admin's weekly “Recording night”, with its answers and its people");

const pid = legacyPoll.id;

// ---------- who sees what ----------
// A stranger: on another poll's list, not this one's.
r = await post(s, admin, { action: "createPoll", name: "Elsewhere", cadence: 0, dates: ["2026-12-09"] });
await allow(s, admin, r.json.pollId, "stranger@example.com");
const stranger = await as(s, t0, "stranger", "Stranger");
r = await get(s, stranger, { view: "poll", id: pid });
assert.equal(r.status, 404, "not a member: the poll does not exist for them");
r = await get(s, stranger, { view: "admin" });
assert.equal(r.status, 403);
r = await get(s, ana, { view: "poll", id: pid });
assert.equal(r.status, 200);
assert.equal(r.json.poll.manage, false);
assert.equal(r.json.poll.people, undefined, "the list of addresses only for owners");
const mineA = r.json.poll.rounds[0].responses.a1;
assert.deepEqual([mineA.mine, mineA.editable], [true, true]);
assert.deepEqual([r.json.poll.rounds[0].responses.b1.mine, r.json.poll.rounds[0].responses.b1.editable], [false, false]);
assert.ok(!JSON.stringify(r.json).includes(key("ben-id")), "no one else's account key is sent");
ok("members see the poll, strangers get 404; owners alone see members; answers marked mine/editable");

// ---------- answering ----------
r = await post(s, ana, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, slots: { "2026-12-10": ["21:30", "20:00", "20:00"] } });
assert.equal(r.status, 200);
assert.equal(r.json.id, "a1", "one answer per account per round");
r = await post(s, ana, { action: "vote", pollId: pid, round: thisRound.k, human: "nope", slots: { "2026-12-10": ["20:00"] } });
assert.equal(r.status, 403, "answers need the human check");
for (const [body, why] of [
  [{ slots: { "2026-12-14": ["19:00"] } }, "day not in this round"],
  [{ slots: { "2026-12-10": ["25:00"] } }, "bad time"],
  [{ slots: {} }, "empty"],
  [{ away: true, slots: { "2026-12-10": ["19:00"] } }, "both"],
]) {
  r = await post(s, ana, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, ...body });
  assert.equal(r.status, 400, why);
}
r = await post(s, ana, { action: "vote", pollId: pid, round: thisRound.k + 5, human: HUMAN, slots: { "2026-12-10": ["19:00"] } });
assert.equal(r.status, 404, "a round that is not open");
const ben = await as(s, t0, "ben-id", "Ben");
r = await post(s, ben, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, id: "a1", slots: { "2026-12-12": ["19:00"] } });
assert.equal(r.status, 403, "not someone else's answer");
r = await post(s, ben, { action: "removeAnswer", pollId: pid, round: thisRound.k, human: HUMAN, id: "a1" });
assert.equal(r.status, 403);
r = await post(s, ben, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, slots: { "2026-12-10": ["21:30"] } });
assert.equal(r.json.id, "b1");
r = await post(s, admin, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, id: "b1", slots: { "2026-12-10": ["20:00"] } });
assert.equal(r.status, 200, "the owner may change anyone's answer");
assert.equal(s.peek().polls[pid].rounds[String(thisRound.k)].responses.b1.owner, key("ben-id"), "which stays theirs");
r = await post(s, stranger, { action: "vote", pollId: pid, round: thisRound.k, human: HUMAN, slots: { "2026-12-10": ["20:00"] } });
assert.equal(r.status, 404, "strangers cannot answer");
ok("answers: one per person per round, only days of the round, own answer only (owner: any), human check, strangers refused");

// ---------- creating polls ----------
r = await post(s, ana, { action: "createPoll", name: "Ana's", cadence: 0, dates: ["2026-12-09"] });
assert.equal(r.status, 403, "members cannot create polls");
const mk = (body) => post(s, admin, { action: "createPoll", name: "Board games", cadence: 0, dates: ["2026-12-09", "2026-12-20"], ...body });
for (const [body, why] of [
  [{ name: " " }, "no name"],
  [{ cadence: 5 }, "bad cadence"],
  [{ dates: [] }, "no days"],
  [{ dates: ["2026-12-07"] }, "yesterday"],
  [{ dates: ["2027-03-09"] }, "more than 90 days ahead"],
  [{ cadence: 1, dates: ["2026-12-09", "2026-12-15"] }, "weekly but across two weeks"],
  [{ cadence: 0, finalizeAt: { date: "2026-12-21", time: "18:00" } }, "finalization after the last day"],
  [{ cadence: 1, dates: ["2026-12-10"], finalizeWeekly: { weekday: 7, time: "18:00" } }, "bad weekday"],
]) {
  r = await mk(body);
  assert.equal(r.status, 400, why);
}
r = await mk({ dates: ["2026-12-20", "2026-12-09", "2026-12-09"], finalizeAt: { date: "2026-12-18", time: "18:00" }, notify: true });
assert.equal(r.status, 200, r.json.error);
const once = r.json;
assert.match(once.url, new RegExp(`^/p/board-games-${once.pollId}$`));
r = await mk({ name: "Fortnightly", cadence: 2, dates: ["2026-12-10", "2026-12-17"], finalizeWeekly: { weekday: 2, time: "12:00" } });
assert.equal(r.status, 200, r.json.error);
const biweekly = r.json.pollId;
r = await get(s, admin, { view: "poll", id: biweekly });
assert.deepEqual(r.json.poll.rounds.map((x) => x.dates), [["2026-12-10", "2026-12-17"], ["2026-12-24", "2026-12-31"]]);
assert.deepEqual(r.json.poll.rounds.map((x) => x.finalizeOn), [{ date: "2026-12-09", time: "12:00" }, { date: "2026-12-23", time: "12:00" }]);
const fortnight = s.peek().polls[biweekly];
assert.equal(currentRound(fortnight, "2026-12-21"), 1);
assert.deepEqual(roundDates(fortnight, 3), ["2027-01-21", "2027-01-28"]);
ok("creating polls: owners and admins only; name, cadence (one time, 1–4 weeks), days within 90 days and one stretch, finalization; address /p/<name>-<id>");

r = await get(s, admin);
assert.deepEqual(r.json.polls.map((p) => p.name).sort(), ["Board games", "Elsewhere", "Fortnightly", "Recording night"]);
assert.equal(r.json.me.canCreate, true);
r = await get(s, ana);
assert.deepEqual(r.json.polls.map((p) => p.name), ["Recording night"], "only their polls");
ok("each person's list holds only their polls; the admin's holds all");

// ---------- the email switch ----------
r = await post(s, admin, { action: "invite", pollId: once.pollId, email: "cili@example.com" });
assert.equal(r.status, 403, "email is off"); assert.match(r.json.error, /switched off/);
r = await post(s, admin, { action: "sendEmail", pollId: pid, message: "hi" });
assert.equal(r.status, 403);
r = await get(s, admin);
assert.equal(r.json.emailReady, false);
r = await post(s, ana, { action: "setEmail", on: true });
assert.equal(r.status, 403, "only admins switch email on");
r = await post(s, admin, { action: "setEmail", on: true });
assert.equal(r.status, 200);
r = await get(s, admin, { view: "admin" });
assert.deepEqual([r.json.emailSwitch, r.json.emailConfigured, r.json.emailReady], [true, true, true]);
ok("email is off until an admin switches it on: no invites, no messages");

// ---------- invites ----------
mail.sent.length = 0;
r = await post(s, ben, { action: "invite", pollId: once.pollId, email: "cili@example.com" });
assert.equal(r.status, 404, "not in that poll");
r = await post(s, ana, { action: "invite", pollId: pid, email: "cili@example.com" });
assert.equal(r.status, 403, "members cannot invite");
r = await post(s, admin, { action: "invite", pollId: once.pollId, email: "not-an-email" });
assert.equal(r.status, 400);
r = await post(s, { ...admin, mailer: null }, { action: "invite", pollId: once.pollId, email: "cili@example.com" });
assert.equal(r.status, 503, "no email set up");
r = await post(s, admin, { action: "invite", pollId: once.pollId, email: " Cili@Example.com " });
assert.equal(r.status, 200);
assert.equal(r.json.emailed, 1);
assert.equal(mail.sent.length, 1);
assert.equal(mail.sent[0].to, "cili@example.com");
assert.match(mail.sent[0].subject, /invited to “Board games”/);
const token = /\/invite\/([\w-]+)/.exec(mail.sent[0].text)[1];
assert.ok(token.length >= 30, "a long random token");
assert.ok(!JSON.stringify(s.peek()).includes(token), "only a hash of the token is stored");
r = await get(s, t0, { invite: token });
assert.deepEqual(r.json.invite.status, "valid");
assert.equal(r.json.invite.poll, "Board games");
assert.equal(r.json.invite.email, "c•••@example.com");
r = await post(s, t0, signinBody("dani", "Dani", { credential: "google:dani:Dani:dani@example.com", invite: token }));
assert.equal(r.status, 403); assert.match(r.json.error, /sent to c•••@example\.com/);
assert.equal(r.setCookie, undefined);
r = await post(s, at("2026-12-08T12:16:00Z"), signinBody("cili", "Cili", { credential: "google:cili:Cili:cili@example.com", invite: token }));
assert.equal(r.status, 410, "15 minutes later"); assert.match(r.json.error, /expired/);
const cili = await as(s, at("2026-12-08T12:10:00Z"), "cili", "Cili", { credential: "google:cili:Cili:cili@example.com", invite: token });
assert.equal(cili.goto, once.url);
assert.equal(s.peek().polls[once.pollId].access["cili@example.com"], "member", "the invited address joins the list");
r = await post(s, at("2026-12-08T12:11:00Z"), signinBody("cili", "Cili", { credential: "google:cili:Cili:cili@example.com", invite: token }));
assert.equal(r.status, 410); assert.match(r.json.error, /already been used/);
r = await get(s, cili);
assert.deepEqual(r.json.polls.map((p) => p.name), ["Board games"]);
r = await post(s, admin, { action: "invite", pollId: once.pollId, email: "cili@example.com" });
assert.equal(r.status, 400, "already in"); assert.match(r.json.error, /already in this poll/);
ok("invites: owners only, by email, one use, 15 minutes, only for the Google account with that email; only a hash stored");

// ---------- members and the owner's tools ----------
r = await get(s, admin, { view: "poll", id: once.pollId });
assert.deepEqual(r.json.poll.people.map((m) => [m.name, m.email, m.role]), [["Edem Kee", "admin-google-id@example.com", "owner"], ["Cili", "cili@example.com", "member"]]);
r = await post(s, cili, { action: "vote", pollId: once.pollId, round: 0, human: HUMAN, slots: { "2026-12-09": ["20:00"] } });
assert.equal(r.status, 200);
r = await post(s, admin, { action: "removeMember", pollId: once.pollId, userId: ADMIN_KEY });
assert.equal(r.status, 400, "a poll keeps an owner");
r = await post(s, admin, { action: "removeMember", pollId: once.pollId, userId: key("cili") });
assert.equal(r.status, 200);
assert.equal(Object.keys(s.peek().polls[once.pollId].rounds["0"].responses).length, 0, "their answers go too");
r = await get(s, cili, { view: "poll", id: once.pollId });
assert.equal(r.status, 401, "off every list: signed out");
assert.equal(s.peek().polls[once.pollId].access["cili@example.com"], undefined, "removing someone takes their address off the list");

mail.sent.length = 0;
r = await post(s, ana, { action: "sendEmail", pollId: pid, message: "hi" });
assert.equal(r.status, 403, "members cannot email everyone");
r = await post(s, admin, { action: "sendEmail", pollId: pid, subject: "Tonight", message: "Bring the mic.\nSee you!" });
assert.equal(r.status, 200);
assert.deepEqual(mail.sent.map((m) => m.to).sort(), ["admin-google-id@example.com", "ana-id@example.com", "ben-id@example.com"]);
assert.equal(mail.sent[0].subject, "Tonight");
assert.match(mail.sent[0].text, /Bring the mic\.\nSee you!/);
assert.match(mail.sent[0].text, new RegExp(`https://poll\\.example/p/recording-night-${pid}`));
assert.match(mail.sent[0].html, /<p[^>]*>Bring the mic\.<\/p>/);
ok("owners see members with emails, remove members (answers too, never the last owner), and email everyone in the poll");

mail.sent.length = 0;
r = await post(s, ana, { action: "finalize", pollId: pid, round: thisRound.k, date: "2026-12-10", time: "20:00" });
assert.equal(r.status, 403);
r = await post(s, admin, { action: "updatePoll", pollId: pid, notify: true });
r = await post(s, admin, { action: "finalize", pollId: pid, round: thisRound.k, date: "2026-12-10", time: "20:00" });
assert.equal(r.status, 200);
r = await get(s, ana, { view: "poll", id: pid });
assert.deepEqual([r.json.poll.rounds[0].final.date, r.json.poll.rounds[0].final.time], ["2026-12-10", "20:00"]);
assert.equal(mail.sent.length, 3, "everyone hears it is decided (emails on)");
assert.match(mail.sent[0].subject, /Decided: Thursday 10 December, 20:00/);
r = await post(s, admin, { action: "unfinalize", pollId: pid, round: thisRound.k });
r = await get(s, ana, { view: "poll", id: pid });
assert.equal(r.json.poll.rounds[0].final, null);
r = await post(s, admin, { action: "updatePoll", pollId: pid, name: "Recording night ★", notify: false });
r = await get(s, ana, { view: "poll", id: pid });
assert.equal(r.json.poll.name, "Recording night ★");
assert.equal(r.json.poll.notify, false);
ok("the owner can make the leading slot final (email to all when on), undo it, rename, and switch emails on or off");

// ---------- admin ----------
r = await get(s, admin, { view: "admin" });
assert.equal(r.status, 200);
assert.deepEqual(r.json.templates, TEMPLATE_NAMES);
const names = r.json.users.map((u) => u.name);
assert.ok(["Ana", "Ben", "Cili", "Edem Kee", "Stranger"].every((x) => names.includes(x)));
assert.equal(r.json.users.find((u) => u.name === "Edem Kee").admin, true);
r = await post(s, ana, { action: "setRole", pollId: biweekly, userId: key("ana-id"), role: "owner" });
assert.equal(r.status, 403, "only admins");
r = await post(s, admin, { action: "setRole", pollId: biweekly, userId: key("ana-id"), role: "owner" });
assert.equal(r.status, 200);
assert.equal(s.peek().polls[biweekly].access["ana-id@example.com"], "owner", "roles go onto the list too");
r = await get(s, ana);
assert.equal(r.json.me.canCreate, true, "owning a poll lets you create polls");
r = await post(s, admin, { action: "setRole", pollId: biweekly, userId: "no-such-user", role: "member" });
assert.equal(r.status, 404);
r = await post(s, admin, { action: "removeMember", pollId: biweekly, userId: key("ana-id") });
assert.equal(r.status, 200);
r = await get(s, ana, { view: "poll", id: biweekly });
assert.equal(r.status, 404);
mail.sent.length = 0;
await post(s, admin, { action: "setEmail", on: false });
for (const template of TEMPLATE_NAMES) {
  r = await post(s, admin, { action: "testEmail", template }); // works with the switch off
  assert.equal(r.status, 200, template);
}
assert.equal(mail.sent.length, TEMPLATE_NAMES.length);
assert.ok(mail.sent.every((m) => m.to === "admin-google-id@example.com" && m.subject.startsWith("[Test]")));
r = await post(s, admin, { action: "deleteUser", userId: ADMIN_KEY });
assert.equal(r.status, 400, "not yourself");
r = await post(s, admin, { action: "deleteUser", userId: key("ben-id") });
assert.equal(r.status, 200);
assert.ok(!JSON.stringify(s.peek()).includes("ben-id@example.com"), "their email is gone");
assert.ok(!JSON.stringify(s.peek()).includes(key("ben-id")), "and every trace of their key: answers, memberships");
assert.ok(!Object.values(s.peek().polls).some((x) => x.access["ben-id@example.com"]), "and their address is off every list");
r = await get(s, ben);
assert.equal(r.status, 401, "their session ends");
ok("admin: sees all users, assigns and removes roles, sends every template as a test to themselves, deletes a user completely");

// ---------- start times, all-day polls, colours, viewing as another role ----------
{
  const store = memoryStore();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  const mk = (body) => post(store, boss, { action: "createPoll", name: "Slots", cadence: 1, dates: ["2026-12-10", "2026-12-11"], ...body });
  for (const [body, why] of [
    [{ times: ["19:15"] }, "not on the hour or half hour"],
    [{ times: ["7:00"] }, "not 24-hour HH:MM"],
    [{ times: ["24:00"] }, "no such hour"],
    [{ times: [] }, "none, and not all day"],
    [{ times: ["10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00"] }, "more than 8"],
    [{ color: "beige" }, "not one of the colours"],
  ]) {
    r = await mk(body);
    assert.equal(r.status, 400, why);
  }
  r = await mk({});
  const plain = store.peek().polls[r.json.pollId];
  assert.deepEqual([plain.times, plain.allDay, plain.color], [["19:00", "20:00"], false, "red"], "defaults: 19:00 and 20:00, red");
  r = await mk({ times: ["21:30", "10:00", "21:30"], color: "green" });
  const id = r.json.pollId;
  assert.deepEqual(store.peek().polls[id].times, ["10:00", "21:30"], "sorted, once each");
  await allow(store, boss, id, "mia@example.com");
  const mia = await as(store, at(T0), "mia", "Mia");
  r = await post(store, mia, { action: "vote", pollId: id, round: 0, human: HUMAN, slots: { "2026-12-10": ["10:00", "18:45"] } });
  assert.equal(r.status, 200, "suggested times and another time");
  r = await post(store, mia, { action: "updatePoll", pollId: id, color: "blue" });
  assert.equal(r.status, 403, "members cannot change the look");

  // Days only.
  r = await post(store, boss, { action: "updatePoll", pollId: id, allDay: true, color: "purple" });
  assert.equal(r.status, 200, r.json.error);
  r = await get(store, mia, { view: "poll", id });
  assert.deepEqual([r.json.poll.allDay, r.json.poll.times, r.json.poll.color], [true, ["10:00", "21:30"], "purple"], "the times are kept for later");
  assert.deepEqual(r.json.poll.rounds[0].leaders.map((l) => [l.date, l.time]), [["2026-12-10", "day"]], "an earlier answer with times counts as that day");
  r = await post(store, mia, { action: "vote", pollId: id, round: 0, human: HUMAN, slots: { "2026-12-11": ["20:00"] } });
  assert.equal(r.status, 400, "days only: no start times"); assert.match(r.json.error, /days only/);
  r = await post(store, mia, { action: "vote", pollId: id, round: 0, human: HUMAN, slots: { "2026-12-11": ["day"], "2026-12-10": ["day"] } });
  assert.equal(r.status, 200);
  r = await post(store, boss, { action: "finalize", pollId: id, round: 0, date: "2026-12-11", time: "20:00" });
  assert.equal(r.status, 400, "a whole day, not a time");
  r = await post(store, boss, { action: "finalize", pollId: id, round: 0, date: "2026-12-11", time: "day" });
  assert.equal(r.status, 200);
  assert.equal(templates.finalized({ pollName: "P", lead: { date: "2026-12-11", times: ["day"] }, link: "x" }).subject, "Decided: Friday 11 December (“P”)");
  assert.equal(templates.dayBefore({ pollName: "P", slot: { date: "2026-12-11", time: "day" }, link: "x" }).subject, "Coming up: Friday 11 December (“P”)");
  r = await post(store, boss, { action: "updatePoll", pollId: id, allDay: false });
  r = await get(store, mia, { view: "poll", id });
  assert.deepEqual([r.json.poll.allDay, r.json.poll.times], [false, ["10:00", "21:30"]], "back to start times: the same ones");
  r = await post(store, boss, { action: "updatePoll", pollId: id, allDay: false, times: [] });
  assert.equal(r.status, 400, "start times need at least one");

  // Viewing as another role: only the view changes.
  r = await get(store, boss, { view: "poll", id });
  assert.deepEqual([r.json.poll.viewAs, r.json.poll.viewOptions, r.json.me.admin, r.json.poll.manage], ["admin", ["admin", "owner", "member"], true, true]);
  r = await get(store, boss, { view: "poll", id, as: "member" });
  assert.deepEqual([r.json.poll.viewAs, r.json.poll.role, r.json.me.admin, r.json.me.canCreate, r.json.poll.manage], ["member", "member", false, false, false]);
  assert.equal(r.json.poll.people, undefined, "no list of addresses, as for a member");
  assert.ok(Object.values(r.json.poll.rounds[0].responses).every((x) => !x.editable), "only your own answers are editable");
  r = await get(store, boss, { view: "poll", id, as: "owner" });
  assert.deepEqual([r.json.poll.viewAs, r.json.poll.role, r.json.me.admin, r.json.poll.manage], ["owner", "owner", false, true]);
  assert.ok(r.json.poll.people, "owners see the list");
  r = await get(store, mia, { view: "poll", id, as: "admin" });
  assert.deepEqual([r.json.poll.viewAs, r.json.poll.viewOptions, r.json.me.admin, r.json.poll.manage], [null, [], false, false], "members cannot view as anyone else");
  await post(store, boss, { action: "setRole", pollId: id, userId: key("mia"), role: "owner" });
  r = await get(store, mia, { view: "poll", id, as: "admin" });
  assert.deepEqual([r.json.poll.viewAs, r.json.poll.viewOptions, r.json.me.admin], ["owner", ["owner", "member"], false], "an owner cannot view as admin");
  r = await post(store, boss, { action: "updatePoll", pollId: id, name: "Still allowed", as: "member" });
  assert.equal(r.status, 200, "the role is unchanged while viewing as a member");
  // An all-day poll's reminders: at 09:00 the day before, and no "starting soon".
  const m = fakeMailer();
  await post(store, boss, { action: "updatePoll", pollId: id, allDay: true, notify: true });
  await post(store, boss, { action: "setEmail", on: true });
  const tick = (iso) => runNotifications(store, { now: new Date(iso), tz: "Europe/Budapest", admins: [ADMIN_KEY], mailer: m, baseUrl: "" });
  await tick("2026-12-10T07:45:00Z"); // 08:45 Budapest, the day before Friday 11
  assert.equal(m.sent.filter((x) => /Coming up/.test(x.subject)).length, 0);
  await tick("2026-12-10T08:00:00Z");
  assert.deepEqual(m.sent.filter((x) => /Coming up/.test(x.subject)).map((x) => x.subject), ["Coming up: Friday 11 December (“Still allowed”)", "Coming up: Friday 11 December (“Still allowed”)"]);
  for (const t of ["2026-12-10T22:30:00Z", "2026-12-10T22:45:00Z", "2026-12-11T07:45:00Z"]) await tick(t);
  assert.equal(m.sent.filter((x) => /Starting soon/.test(x.subject)).length, 0, "no “starting soon” for a whole day");
  // The today page: off until set up; yes only when today is the decided day.
  r = await get(store, mia, { view: "today", id });
  assert.equal(r.status, 404, "off by default");
  for (const bad of [{ enabled: true, text: " ", lang: "hu" }, { enabled: true, text: "x", lang: "de" }, { enabled: true, text: "x".repeat(81), lang: "en" }]) {
    r = await post(store, boss, { action: "updatePoll", pollId: id, todayPage: bad });
    assert.equal(r.status, 400);
  }
  r = await post(store, boss, { action: "updatePoll", pollId: id, todayPage: { enabled: true, text: "  Lesz-e   ma társas? ", lang: "hu" } });
  assert.equal(r.status, 200, r.json.error);
  const on = (iso) => get(store, { ...mia, now: new Date(iso) }, { view: "today", id });
  r = await on("2026-12-11T10:00:00Z"); // the decided day, Friday 11
  assert.deepEqual([r.json.text, r.json.lang, r.json.today, r.json.answer, r.json.pollUrl], ["Lesz-e ma társas?", "hu", "2026-12-11", true, `/p/slots-${id}`]);
  assert.deepEqual(r.json.times, [], "a whole day has no start time");
  r = await on("2026-12-10T10:00:00Z");
  assert.equal(r.json.answer, false, "another day: no");
  r = await get(store, mia, { view: "poll", id });
  assert.equal(r.json.poll.todayPage.text, "Lesz-e ma társas?", "owners see the setting");
  assert.deepEqual(r.json.poll.today, { url: `/p/slots-${id}/today`, text: "Lesz-e ma társas?" }, "and the link");
  r = await get(store, boss, { view: "poll", id, as: "member" });
  assert.equal(r.json.poll.todayPage, undefined, "members do not see the setting");
  assert.deepEqual(r.json.poll.today, { url: `/p/slots-${id}/today`, text: "Lesz-e ma társas?" }, "but they get the link");
  const outsider = await (async () => { await allow(store, boss, (await post(store, boss, { action: "createPoll", name: "Other", cadence: 1, dates: ["2026-12-10"] })).json.pollId, "zed@example.com"); return as(store, at(T0), "zed", "Zed"); })();
  r = await get(store, outsider, { view: "today", id });
  assert.equal(r.status, 404, "not on this poll's list: nothing");
  // Undecided: yes when every leading slot is today (a clear leading day), with timeOpen when
  // those are several times; no when the lead is shared with another day.
  r = await post(store, boss, { action: "createPoll", name: "Lead", cadence: 1, dates: ["2026-12-10", "2026-12-11"],
    todayPage: { enabled: true, text: "Is it today?", lang: "en" } });
  const lead = r.json.pollId;
  await post(store, boss, { action: "updatePoll", pollId: lead, todayPage: { enabled: true, text: "Is it today?", lang: "en" } });
  await allow(store, boss, lead, "mia@example.com zed@example.com");
  const onLead = (who, iso) => get(store, { ...who, now: new Date(iso) }, { view: "today", id: lead });
  const vote = (who, slots) => post(store, who, { action: "vote", pollId: lead, round: 0, human: HUMAN, slots });
  const wed = "2026-12-10T10:00:00Z";
  r = await onLead(mia, wed);
  assert.deepEqual([r.json.answer, r.json.timeOpen], [false, false], "no answers: no");
  await vote(boss, { "2026-12-10": ["19:00"] });
  r = await onLead(mia, wed);
  assert.deepEqual([r.json.answer, r.json.timeOpen, r.json.times], [true, false, ["19:00"]], "one leading slot, today: yes, at 19:00");
  r = await onLead(mia, "2026-12-11T10:00:00Z");
  assert.equal(r.json.answer, false, "the leading day is another day: no");
  await vote(mia, { "2026-12-10": ["20:00"] });
  r = await onLead(mia, wed);
  assert.deepEqual([r.json.answer, r.json.timeOpen, r.json.times], [true, true, ["19:00", "20:00"]], "two leading times, both today: yes, time open");
  await vote(outsider, { "2026-12-11": ["19:00"] });
  r = await onLead(mia, wed);
  assert.deepEqual([r.json.answer, r.json.timeOpen, r.json.times], [false, false, []], "the lead is shared with another day: no, no time");
  await post(store, boss, { action: "finalize", pollId: lead, round: 0, date: "2026-12-10", time: "20:00" });
  r = await onLead(mia, wed);
  assert.deepEqual([r.json.answer, r.json.timeOpen, r.json.times], [true, false, ["20:00"]], "decided for today: yes, at 20:00");
  ok("the today page: set by the owner (question, Hungarian or English); yes on the decided day or a clear leading day (time open if several leading times), for the poll's people only");
  ok("start times: 1–8 on the hour or half hour (default 19:00 and 20:00) or days only, kept when switching; results colour; admins and owners view as a lower role without losing it");
}

// ---------- tab icon, link previews, copying people between polls ----------
{
  for (const ok_ of ["🎲", "♟️", "👍🏽", "🇭🇺", "👨‍👩‍👧", " 🍕 "]) assert.equal(cleanIcon(ok_), ok_.trim(), ok_);
  for (const bad of ["a", "ab", "🎲🎲", "1", "🎲x", 5]) assert.throws(() => cleanIcon(bad), /one emoji/, String(bad));
  assert.equal(cleanIcon(null), null);

  const store = memoryStore();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  r = await post(store, boss, { action: "createPoll", name: "Board <games>", cadence: 1, dates: ["2026-12-10"], icon: "🎲" });
  const games = r.json.pollId;
  r = await post(store, boss, { action: "createPoll", name: "Other", cadence: 1, dates: ["2026-12-10"], icon: "🎲🎲" });
  assert.equal(r.status, 400, "one emoji only");
  await allow(store, boss, games, "ann@example.com bob@example.com cid@example.com");
  await as(store, at(T0), "ann", "Ann");
  await post(store, boss, { action: "setRole", pollId: games, userId: key("ann"), role: "owner" });
  const ann = await as(store, at(T0), "ann", "Ann");
  const bob = await as(store, at(T0), "bob", "Bob");

  // Link previews: the poll's name by default, else its own title; the today page's question
  // by default, else its own title; escaped; nothing for unknown polls or a switched-off page.
  const data = () => store.peek();
  const url = `/p/board-games-${games}`;
  assert.deepEqual(pageMeta(data(), url), { title: "Board <games>", icon: "🎲" });
  assert.deepEqual(pageMeta(data(), `/p/edem/board-games-${games}`), { title: "Board <games>", icon: "🎲" }, "older addresses too");
  assert.equal(pageMeta(data(), `${url}/today`), null, "today page off");
  assert.equal(pageMeta(data(), "/p/nothing-zzzzzz"), null);
  assert.equal(pageMeta(data(), "/admin"), null);
  r = await post(store, ann, { action: "updatePoll", pollId: games, shareTitle: "  Csirke, itt az idő! ", icon: "🐔",
    todayPage: { enabled: true, text: "Lesz-e ma társas?", lang: "hu" } });
  assert.equal(r.status, 200, r.json.error);
  assert.deepEqual(pageMeta(data(), url), { title: "Csirke, itt az idő!", icon: "🐔" });
  assert.deepEqual(pageMeta(data(), `${url}/today`), { title: "Lesz-e ma társas?", icon: "🐔" }, "the question by default");
  await post(store, ann, { action: "updatePoll", pollId: games, todayPage: { enabled: true, text: "Lesz-e ma társas?", lang: "hu", shareTitle: "Ma?" } });
  assert.deepEqual(pageMeta(data(), `${url}/today`), { title: "Ma?", icon: "🐔" });
  r = await post(store, bob, { action: "updatePoll", pollId: games, shareTitle: "x" });
  assert.equal(r.status, 403, "members cannot change it");
  r = await post(store, ann, { action: "updatePoll", pollId: games, shareTitle: "x".repeat(81) });
  assert.equal(r.status, 400);
  const html = renderPage('<head><title>Polls</title>\n<link rel="icon" href="data:x"></head>', { title: 'A "b" <c> & d', icon: "🐔" });
  assert.match(html, /<title>A &quot;b&quot; &lt;c&gt; &amp; d<\/title>/);
  assert.match(html, /<meta property="og:title" content="A &quot;b&quot; &lt;c&gt; &amp; d">/);
  assert.match(html, /<link rel="icon" href="data:image\/svg\+xml,[^"]*%F0%9F%90%94/);
  assert.equal(renderPage("<title>Polls</title>", null), "<title>Polls</title>");
  r = await get(store, bob, { view: "poll", id: games });
  assert.deepEqual([r.json.poll.icon, r.json.poll.shareTitle], ["🐔", undefined], "members get the icon, not the settings");
  r = await get(store, bob, { view: "today", id: games });
  assert.equal(r.json.icon, "🐔");

  // Copying people: owners only from polls they own, admins from any; Bob, already signed in,
  // sees the new poll at once with the same session.
  r = await post(store, boss, { action: "createPoll", name: "Admin's own", cadence: 1, dates: ["2026-12-10"] });
  const adminsOwn = r.json.pollId;
  await allow(store, boss, adminsOwn, "dan@example.com");
  r = await post(store, ann, { action: "createPoll", name: "Ann's", cadence: 1, dates: ["2026-12-11"],
    copyFrom: { pollId: games, emails: ["bob@example.com", "CID@example.com"] } });
  assert.equal(r.status, 200, r.json.error);
  const anns = r.json.pollId;
  assert.equal(r.json.copied, 2);
  assert.deepEqual(store.peek().polls[anns].access, { "ann@example.com": "owner", "bob@example.com": "member", "cid@example.com": "member" });
  r = await get(store, bob);
  assert.deepEqual(r.json.polls.map((x) => x.name).sort(), ["Ann's", "Board <games>"], "no new sign-in needed");
  r = await post(store, ann, { action: "copyPeople", pollId: anns, fromPollId: adminsOwn, emails: "all" });
  assert.equal(r.status, 404, "an owner cannot copy from a poll they do not own");
  r = await post(store, ann, { action: "copyPeople", pollId: anns, fromPollId: games, emails: ["zed@example.com"] });
  assert.equal(r.status, 400, "only addresses on that poll's list"); assert.match(r.json.error, /zed@example\.com is not on/);
  r = await post(store, bob, { action: "copyPeople", pollId: anns, fromPollId: games, emails: "all" });
  assert.equal(r.status, 403, "members cannot copy");
  r = await post(store, boss, { action: "copyPeople", pollId: anns, fromPollId: adminsOwn, emails: "all", role: "owner" });
  assert.deepEqual([r.status, r.json.added], [200, 2], "admins copy from any poll, all at once (Dan, and Edem)");
  assert.equal(store.peek().polls[anns].access["dan@example.com"], "owner");
  r = await post(store, boss, { action: "copyPeople", pollId: anns, fromPollId: games, emails: "all" });
  assert.deepEqual([r.json.added, store.peek().polls[anns].access["ann@example.com"]], [0, "owner"], "already there: kept as they were");
  ok("tab icon (one emoji); link-preview titles for the poll and its today page (defaults, escaped, nothing private); copying people from your own polls (admins: any), one by one or all, and they get in without signing in again");
}

// ---------- emails on their own ----------
{
  const store = memoryStore();
  const m = fakeMailer();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  r = await post(store, boss, { action: "createPoll", name: "Pod", cadence: 0, dates: ["2026-12-10", "2026-12-11"], notify: true,
    finalizeAt: { date: "2026-12-09", time: "18:00" } });
  const pod = r.json.pollId;
  await allow(store, boss, pod, "p1@example.com p2@example.com p3@example.com");
  const people = [];
  for (const who of ["p1", "p2", "p3"]) people.push(await as(store, at(T0), who, who.toUpperCase()));
  await post(store, boss, { action: "setEmail", on: true });
  const tick = (iso) => runNotifications(store, { now: new Date(iso), tz: "Europe/Budapest", admins: [ADMIN_KEY], mailer: m, baseUrl: "https://poll.example" });
  const sentTo = () => m.sent.map((x) => x.to.slice(0, 2)).sort();

  await tick("2026-12-08T13:00:00Z");
  assert.equal(m.sent.length, 0, "nothing due yet");
  await post(store, people[0], { action: "vote", pollId: pod, round: 0, human: HUMAN, slots: { "2026-12-10": ["20:00", "21:30"] } });
  await post(store, people[1], { action: "vote", pollId: pod, round: 0, human: HUMAN, slots: { "2026-12-10": ["21:30", "20:00"] } });

  // Finalization at Wednesday 18:00 Budapest (17:00 UTC).
  await tick("2026-12-09T16:50:00Z");
  assert.equal(m.sent.length, 0);
  await tick("2026-12-09T17:00:00Z");
  assert.deepEqual(sentTo(), ["ad", "p1", "p2", "p3"], "everyone hears the decision");
  assert.match(m.sent[0].subject, /Decided: Thursday 10 December, 20:00/);
  assert.match(m.sent[0].text, /20:00 or 21:30/, "with the leading start times of that day");
  assert.deepEqual(store.peek().polls[pod].rounds["0"].final, { date: "2026-12-10", time: "20:00", by: "auto", at: "2026-12-09T17:00:00.000Z" });
  m.sent.length = 0;
  await tick("2026-12-09T17:15:00Z");
  assert.equal(m.sent.length, 0, "once only");

  // A day before 20:00 Thursday (19:00 UTC): from Wednesday 19:00 UTC.
  await tick("2026-12-09T18:45:00Z");
  assert.equal(m.sent.length, 0);
  await tick("2026-12-09T19:00:00Z");
  assert.deepEqual(sentTo(), ["ad", "p1", "p2", "p3"]);
  assert.match(m.sent[0].subject, /Coming up: Thursday 10 December at 20:00/);
  m.sent.length = 0;
  await tick("2026-12-09T19:15:00Z");
  assert.equal(m.sent.length, 0, "once");
  // 30 minutes before: 18:30 UTC Thursday; the 15-minute job catches it at 18:30 or 18:45.
  await tick("2026-12-10T18:15:00Z");
  assert.equal(m.sent.length, 0);
  await tick("2026-12-10T18:30:00Z");
  assert.deepEqual(sentTo(), ["ad", "p1", "p2", "p3"]);
  assert.match(m.sent[0].subject, /Starting soon, at 20:00/);
  m.sent.length = 0;
  await tick("2026-12-10T18:45:00Z");
  await tick("2026-12-10T19:00:00Z");
  assert.equal(m.sent.length, 0, "once, and nothing after it starts");
  ok("finalization at its time (email with the leading day's times), a reminder a day before and 30 minutes before, each once");
}

{
  const store = memoryStore();
  const m = fakeMailer();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  r = await post(store, boss, { action: "createPoll", name: "Weekly", cadence: 1, dates: ["2026-12-12", "2026-12-13"], notify: true });
  const wk = r.json.pollId;
  await allow(store, boss, wk, ["qa@example.com", "qb@example.com"]);
  const a = await as(store, at(T0), "qa", "QA");
  await as(store, at(T0), "qb", "QB");
  await post(store, boss, { action: "setEmail", on: true });
  const tick = (iso, extra = {}) => runNotifications(store, { now: new Date(iso), tz: "Europe/Budapest", admins: [ADMIN_KEY], mailer: m, baseUrl: "", ...extra });
  await tick(T0); // opens the rounds
  await post(store, a, { action: "vote", pollId: wk, round: 0, human: HUMAN, slots: { "2026-12-13": ["19:00"] } });
  const answeredAt = Date.parse(store.peek().polls[wk].rounds["0"].lastAnswerAt);
  await tick(new Date(answeredAt + STALE_DAYS * 864e5 - 60e3).toISOString());
  assert.equal(m.sent.filter((x) => /Still waiting/.test(x.subject)).length, 0, "not before 3 days without answers");
  await tick(new Date(answeredAt + STALE_DAYS * 864e5).toISOString());
  const nudges = m.sent.filter((x) => /Still waiting/.test(x.subject));
  assert.deepEqual(nudges.map((x) => x.to).sort(), ["admin-google-id@example.com", "qb@example.com"], "only those without an answer");
  assert.match(nudges[0].text, /Sunday 13 December, at 19:00/);
  const before = m.sent.length;
  await tick(new Date(answeredAt + (STALE_DAYS + 1) * 864e5).toISOString());
  assert.equal(m.sent.filter((x) => /Still waiting/.test(x.subject)).length, nudges.length, "once per round");
  assert.ok(m.sent.length >= before);

  // Emails off: finalization still happens, nothing is sent.
  m.sent.length = 0;
  await post(store, boss, { action: "updatePoll", pollId: wk, notify: false, finalizeWeekly: { weekday: 5, time: "10:00" } });
  await tick("2026-12-12T09:00:00Z");
  assert.equal(m.sent.length, 0);
  assert.deepEqual([store.peek().polls[wk].rounds["0"].final.date, store.peek().polls[wk].rounds["0"].final.time], ["2026-12-13", "19:00"]);
  // The next week's round has its own finalization, a week later.
  r = await get(store, a, { view: "poll", id: wk });
  assert.deepEqual(r.json.poll.rounds[1].finalizeOn, { date: "2026-12-19", time: "10:00" });
  // The site-wide switch off: nothing is sent, and what was due is not sent later either.
  await post(store, boss, { action: "updatePoll", pollId: wk, notify: true });
  await post(store, boss, { action: "setEmail", on: false });
  m.sent.length = 0;
  await tick("2026-12-13T17:30:00Z"); // 30 minutes before Sunday 19:00
  assert.equal(m.sent.length, 0, "switched off");
  await post(store, boss, { action: "setEmail", on: true });
  await tick("2026-12-13T17:45:00Z");
  assert.equal(m.sent.length, 0, "no backlog after switching on");
  ok(`a nudge after ${STALE_DAYS} days without answers to those who have not answered, once; with emails off (per poll or for the site), finalization still happens and nothing is sent, then or later`);
}

{
  // A one-time poll is "past" after its last day and deleted a week later; people in no poll are forgotten after 30 days.
  const store = memoryStore();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  r = await post(store, boss, { action: "createPoll", name: "Once", cadence: 0, dates: ["2026-12-09"] });
  const onceId = r.json.pollId;
  await allow(store, boss, onceId, "drifter@example.com");
  await as(store, at(T0), "drifter", "Drifter");
  await post(store, boss, { action: "disallow", pollId: onceId, email: "drifter@example.com" });
  const later = async (iso) => get(store, await as(store, at(iso), ADMIN, "Edem"));
  r = await later("2026-12-10T12:00:00Z");
  assert.equal(r.json.polls.find((p) => p.id === onceId).past, true);
  assert.equal(r.json.polls.find((p) => p.id === onceId).expiresOn, "2026-12-16");
  r = await later("2026-12-16T12:00:00Z");
  assert.ok(r.json.polls.some((p) => p.id === onceId), "kept for 7 days");
  r = await later("2026-12-17T12:00:00Z");
  assert.ok(!r.json.polls.some((p) => p.id === onceId), "then deleted");
  assert.ok(store.peek().users[key("drifter")], "not yet forgotten");
  await later("2027-01-09T12:00:00Z");
  assert.equal(store.peek().users[key("drifter")], undefined, "forgotten after 30 days in no poll");
  assert.ok(store.peek().users[ADMIN_KEY], "admins stay");
  ok("one-time polls: past after the last day, deleted 7 days later; users in no poll forgotten after 30 days");
}

// ---------- session cookies, Mailgun ----------
{
  const ctx = { secret: SECRET, nowMs: 1_000_000 };
  const cookie = cookieOf(sessionCookie({ key: "k", name: "Ana" }, ctx));
  const fresh = { key: "k", name: "Ana", expires: ctx.nowMs + SESSION_DAYS * 864e5 };
  assert.deepEqual(readSession(cookie, ctx), fresh);
  assert.deepEqual(readSession(`other=1; ${cookie}; x=y`, ctx), fresh);
  assert.equal(shouldRenew(fresh, ctx.nowMs + 0.9 * 864e5), false, "not within a day");
  assert.equal(shouldRenew(fresh, ctx.nowMs + 1.1 * 864e5), true, "after a day");
  // (Not the last character: in base64 it can hold only padding bits.)
  const flip = (str, i) => str.slice(0, i) + (str[i] === "A" ? "B" : "A") + str.slice(i + 1);
  assert.equal(readSession(flip(cookie, cookie.length - 5), ctx), null, "tampered signature");
  assert.equal(readSession(flip(cookie, cookie.indexOf("=") + 3), ctx), null, "tampered payload");
  assert.equal(readSession(cookie, { ...ctx, nowMs: ctx.nowMs + SESSION_DAYS * 864e5 }), null, "expired");
  assert.equal(readSession(cookie, { ...ctx, secret: "other" }), null, "another secret");
  assert.notEqual(accountKey("same", "secret-a"), accountKey("same", "secret-b"));
  ok("session cookies: signed, expiring, renewed after a day, found among other cookies; account keys depend on the secret");
}
{
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init, form: Object.fromEntries(init.body) }); return { ok: true }; };
  const mg = mailgunMailer({ apiKey: "key-123", domain: "sandbox1.mailgun.org", region: "eu", fetchImpl });
  await mg.send({ to: "a@example.com", subject: "S", text: "T", html: "<p>T</p>" });
  assert.equal(calls[0].url, "https://api.eu.mailgun.net/v3/sandbox1.mailgun.org/messages");
  assert.equal(calls[0].init.headers.authorization, "Basic " + Buffer.from("api:key-123").toString("base64"));
  assert.deepEqual(calls[0].form, { from: "Recording night <postmaster@sandbox1.mailgun.org>", to: "a@example.com", subject: "S", text: "T", html: "<p>T</p>" });
  assert.equal(mailgunMailer({ apiKey: "k" }), null, "no domain: email off");
  const us = mailgunMailer({ apiKey: "k", domain: "d", fetchImpl });
  await us.send({ to: "b@example.com", subject: "S", text: "T" });
  assert.match(calls[1].url, /^https:\/\/api\.mailgun\.net\//);
  const failing = mailgunMailer({ apiKey: "k", domain: "d", fetchImpl: async () => ({ ok: false, status: 401, text: async () => "Forbidden" }) });
  const res = await sendEach(failing, ["x@example.com", "x@example.com", ""], () => ({ subject: "S", text: "T" }));
  assert.equal(res.failed.length, 1, "one try per distinct address");
  assert.match(res.failed[0].error, /401/);
  ok("Mailgun: the right region, auth and fields; one message per address; failures reported, never thrown");
}

// the Turnstile verifier itself, with a pretend Cloudflare
{
  const calls = [];
  const cloudflare = (answer) => async (url, init) => {
    calls.push({ url, form: Object.fromEntries(init.body) });
    if (answer instanceof Error) throw answer;
    return { json: async () => answer };
  };
  let v = turnstileVerifier({ secret: "sec", fetchImpl: cloudflare({ success: true }) });
  assert.deepEqual(await v("tok", "203.0.113.9"), { ok: true, reason: "" });
  assert.equal(calls[0].url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.deepEqual(calls[0].form, { secret: "sec", response: "tok", remoteip: "203.0.113.9" });
  v = turnstileVerifier({ secret: "sec", fetchImpl: cloudflare({ success: false, "error-codes": ["timeout-or-duplicate"] }) });
  assert.deepEqual(await v("tok"), { ok: false, reason: "timeout-or-duplicate" });
  v = turnstileVerifier({ secret: "sec", fetchImpl: cloudflare(new Error("offline")) });
  assert.equal((await v("tok")).reason, "unreachable");
  assert.equal((await turnstileVerifier({ fetchImpl: cloudflare({ success: true }) })("tok")).reason, "not-configured");
  const n = calls.length;
  assert.equal((await turnstileVerifier({ secret: "sec", fetchImpl: cloudflare({ success: true }) })("x".repeat(2049))).reason, "missing");
  assert.equal((await turnstileVerifier({ secret: "sec", fetchImpl: cloudflare({ success: true }) })(undefined)).reason, "missing");
  assert.equal(calls.length, n, "no call to Cloudflare without a usable token");
  ok("the Turnstile verifier asks Cloudflare correctly and fails closed");
}

// the Google verifier, with real signing keys made here and a pretend Google
{
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const NOW = 1_800_000_000;
  const token = (claims = {}, { key = privateKey, kid = "k1", alg = "RS256" } = {}) => {
    const head = b64({ alg, kid, typ: "JWT" });
    const body = b64({ iss: "https://accounts.google.com", aud: CLIENT, sub: "1234567890", name: "  Ana   Kovács ",
      email: "Ana@Example.com", email_verified: true, picture: "https://example.com/a.png", iat: NOW - 10, exp: NOW + 3600, ...claims });
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
    return `${head}.${body}.${sig}`;
  };
  let fetches = 0;
  const google = (keys = [jwk]) => async () => { fetches++; return { json: async () => ({ keys }) }; };
  const v = googleVerifier({ clientId: CLIENT, fetchImpl: google(), now: () => NOW * 1000 });
  assert.deepEqual(await v(token()), { ok: true, sub: "1234567890", name: "Ana Kovács", email: "ana@example.com" }, "the id, the name and the verified email; nothing else");
  assert.equal((await v(token({ email_verified: false }))).email, null, "an unverified email is not used");
  assert.equal((await v(token({ aud: "someone-elses-app" }))).reason, "wrong-audience");
  assert.equal((await v(token({ iss: "https://evil.example" }))).reason, "wrong-issuer");
  assert.equal((await v(token({ exp: NOW - 120 }))).reason, "expired");
  assert.equal((await v(token({}, { key: other }))).reason, "bad-signature");
  assert.equal((await v(token({}, { alg: "none" }))).reason, "malformed");
  assert.equal((await v(token({ sub: "" }))).reason, "malformed");
  assert.equal((await v("not.a.jwt")).reason, "malformed");
  assert.equal((await v(undefined)).reason, "missing");
  assert.equal((await v(token({ name: undefined }))).name, "Someone");
  const before = fetches;
  assert.equal((await v(token({}, { kid: "rotated" }))).reason, "unknown-key");
  assert.equal(fetches, before + 1, "an unknown key id fetches Google's keys again once");
  assert.equal((await googleVerifier({ fetchImpl: google(), now: () => NOW * 1000 })(token())).reason, "not-configured");
  const down = googleVerifier({ clientId: CLIENT, fetchImpl: async () => { throw new Error("offline"); }, now: () => NOW * 1000 });
  assert.equal((await down(token())).reason, "unreachable");
  ok("the Google verifier checks signature, issuer, audience and expiry, and keeps only the id, the name and a verified email");
}


// concurrent save: the first two writes lose the race, the third wins
{
  const store = memoryStore();
  const boss = await as(store, at(T0), ADMIN, "Edem");
  store.failTimes(2);
  r = await post(store, boss, { action: "createPoll", name: "Race", cadence: 0, dates: ["2026-12-09"] });
  assert.equal(r.status, 200);
  store.failTimes(99);
  r = await post(store, boss, { action: "createPoll", name: "Race 2", cadence: 0, dates: ["2026-12-09"] });
  assert.equal(r.status, 409);
  ok("clashing saves are retried, then given up with 409");
}

console.log("\nall", n, "checks passed");
