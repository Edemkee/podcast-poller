import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { handle, mondayOf, addDays, todayIn, MAX_TRIES, LOCK_MINUTES } from "../src/poll-core.mjs";
import { turnstileVerifier } from "../src/turnstile.mjs";
import { googleVerifier } from "../src/google.mjs";
import { accountKey, readSession, sessionCookie, COOKIE, SESSION_HOURS } from "../src/session.mjs";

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
const PW = "test-only-password";
const SECRET = "session-secret-for-tests";
const CLIENT = "client-id-for-tests.apps.googleusercontent.com";
// A stand-in for Cloudflare Turnstile: only this token counts as human.
const HUMAN = "token-from-a-human";
const fakeHuman = async (token) => (token === HUMAN ? { ok: true } : { ok: false, reason: token ? "invalid-input-response" : "missing" });
// A stand-in for Google: the credential "google:<account id>:<name>" signs in that account.
const fakeGoogle = async (cred) => {
  const m = /^google:([^:]+):(.+)$/.exec(typeof cred === "string" ? cred : "");
  if (m) return { ok: true, sub: m[1], name: m[2] };
  return { ok: false, reason: cred === "expired" ? "expired" : cred ? "bad-signature" : "missing" };
};
const OWNER = "owner-account-id";
const at = (iso) => ({
  now: new Date(iso), tz: "Europe/Budapest", password: PW, sessionSecret: SECRET, googleClientId: CLIENT,
  owners: [accountKey(OWNER, SECRET)], verifyHuman: fakeHuman, verifyGoogle: fakeGoogle,
  attempts: memoryStore(), client: "203.0.113.7", siteKey: "site-key-for-tests", contentType: "application/json",
});
const cookieOf = (setCookie) => setCookie.split(";")[0];
const signin = (sub, name, extra = {}) => ({ action: "signin", credential: `google:${sub}:${name}`, password: PW, human: HUMAN, ...extra });
// Signs an account in and returns the request options carrying its session cookie.
async function as(store, opts, sub, name) {
  const r = await handle(store, "POST", signin(sub, name), opts);
  assert.equal(r.status, 200, r.json.error);
  return { ...opts, cookie: cookieOf(r.setCookie) };
}
const vote = (extra) => ({ action: "vote", human: HUMAN, weekStart: "2026-11-09", ...extra });
const answers = (r, week = "2026-11-09") => Object.values(r.json.polls[week].responses);
let n = 0;
const ok = (name) => console.log("ok", ++n, name);

// dates
assert.equal(mondayOf("2026-11-10"), "2026-11-09");
assert.equal(mondayOf("2026-11-15"), "2026-11-09"); // Sunday belongs to the week before it ends
assert.equal(mondayOf("2026-11-16"), "2026-11-16");
assert.equal(addDays("2026-11-30", 6), "2026-12-06");
assert.equal(addDays("2026-12-28", 7), "2027-01-04");
assert.equal(todayIn("Europe/Budapest", new Date("2026-11-15T23:30:00Z")), "2026-11-16"); // past midnight locally
assert.equal(mondayOf("2026-03-29"), "2026-03-23"); // DST change day
ok("week maths, month/year rollover, timezone");

const tue = at("2026-11-10T12:00:00Z");
const s = memoryStore();
let r;

// ---------- nothing without signing in ----------
r = await handle(s, "GET", null, tue);
assert.equal(r.status, 401);
assert.deepEqual(r.json.signin, { clientId: CLIENT, siteKey: "site-key-for-tests" });
assert.equal(r.json.polls, undefined, "no poll data without a session");
for (const body of [{ action: "create", week: "this", human: HUMAN }, vote({ away: true, slots: {} }), { action: "remove", human: HUMAN, weekStart: "2026-11-09", id: "x" }]) {
  r = await handle(s, "POST", body, tue);
  assert.equal(r.status, 401, body.action);
}
assert.equal(s.peek(), null);
for (const missing of ["password", "sessionSecret", "googleClientId"]) {
  r = await handle(s, "GET", null, { ...tue, [missing]: undefined });
  assert.equal(r.status, 403); assert.match(r.json.error, /not been set up/);
}
r = await handle(s, "POST", signin("ana", "Ana"), { ...tue, contentType: "text/plain" });
assert.equal(r.status, 415, "only JSON, which other sites cannot send unasked");
r = await handle(s, "POST", { action: "signout" }, tue);
assert.match(r.setCookie, new RegExp(`^${COOKIE}=;.*Max-Age=0`));
ok("without a session nothing is shown or changed; not set up refuses; only JSON; signing out clears the cookie");

// ---------- signing in: human check, Google, password ----------
{
  const opts = { ...tue, attempts: memoryStore() };
  r = await handle(s, "POST", signin("ana", "Ana", { password: undefined }), opts);
  assert.equal(r.status, 403); assert.match(r.json.error, /password/);
  assert.equal(r.setCookie, undefined, "Google alone is not enough");
  assert.equal(opts.attempts.peek().clients[Object.keys(opts.attempts.peek().clients)[0]].fails, 1, "a missing password counts as a wrong one");
  opts.attempts = memoryStore();
  r = await handle(s, "POST", signin("ana", "Ana", { credential: undefined }), opts);
  assert.equal(r.status, 401); assert.match(r.json.error, /Sign in with Google first/);
  assert.equal(r.setCookie, undefined, "the password alone is not enough");
  r = await handle(s, "POST", signin("ana", "Ana", { credential: "forged" }), opts);
  assert.equal(r.status, 401); assert.match(r.json.error, /Google did not confirm/);
  r = await handle(s, "POST", signin("ana", "Ana", { credential: "expired" }), opts);
  assert.match(r.json.error, /expired/);
  assert.equal(opts.attempts.peek(), null, "Google failures do not count as wrong passwords");
  r = await handle(s, "POST", signin("ana", "Ana", { human: "made-up", password: "guess" }), opts);
  assert.equal(r.status, 403); assert.match(r.json.error, /human/);
  assert.equal(opts.attempts.peek(), null, "a bot never gets to try a password");
  r = await handle(s, "POST", signin("ana", "Ana", { password: "guess" }), opts);
  assert.equal(r.status, 403); assert.match(r.json.error, /Wrong password\. 2 tries left/);
  r = await handle(s, "POST", signin("ana", "Ana"), opts);
  assert.equal(r.status, 200);
  assert.match(r.setCookie, /HttpOnly/); assert.match(r.setCookie, /SameSite=Strict/); assert.match(r.setCookie, /Secure/);
  assert.doesNotMatch(r.setCookie, /Max-Age|Expires/, "a browser-session cookie");
  const value = Buffer.from(cookieOf(r.setCookie).split("=")[1].split(".")[0], "base64url").toString();
  assert.ok(!value.includes("ana\""), "the Google account id is not in the cookie, only its hash");
  ok("signing in needs the human check, a Google sign-in and the password; each alone gets nothing");
}

// ---------- the session ----------
const ana = await as(s, tue, "ana-id", "Ana");
r = await handle(s, "GET", null, ana);
assert.equal(r.status, 200);
assert.deepEqual(r.json.weeks, { this: "2026-11-09", next: "2026-11-16" });
assert.deepEqual(r.json.polls, {});
assert.deepEqual(r.json.me, { name: "Ana", owner: false, key: accountKey("ana-id", SECRET) });
assert.equal(s.peek(), null, "nothing written on a plain read");
const tampered = ana.cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
assert.equal((await handle(s, "GET", null, { ...ana, cookie: tampered })).status, 401, "tampered cookie");
assert.equal((await handle(s, "GET", null, { ...ana, now: new Date(Date.parse("2026-11-10T12:00:00Z") + SESSION_HOURS * 3600e3 + 1000) })).status, 401, "expired session");
assert.equal((await handle(s, "GET", null, { ...ana, password: "new-password" })).status, 401, "a new password signs everyone out");
assert.equal((await handle(s, "GET", null, { ...ana, sessionSecret: "other" })).status, 401, "a new secret signs everyone out");
ok(`a session shows the poll; tampered, ${SESSION_HOURS}-hour-old or pre-password-change cookies do not`);

// ---------- creating polls ----------
for (const token of [undefined, "", "made-up-token"]) {
  r = await handle(s, "POST", { action: "create", week: "this", human: token }, ana);
  assert.equal(r.status, 403);
  assert.match(r.json.error, /human/);
}
r = await handle(s, "POST", { action: "create", week: "this", human: HUMAN }, { ...ana, verifyHuman: undefined });
assert.match(r.json.error, /switched off/);
assert.equal(s.peek(), null, "no poll created without the human check");
r = await handle(s, "POST", { action: "create", week: "this", human: HUMAN }, ana);
r = await handle(s, "POST", { action: "create", week: "next", human: HUMAN }, ana);
assert.deepEqual(Object.keys(r.json.polls).sort(), ["2026-11-09", "2026-11-16"]);
ok("creating a poll needs a session and the human check; then this week and next week");

// ---------- answers belong to accounts ----------
r = await handle(s, "POST", vote({ name: "Somebody Else",
  slots: { "2026-11-12": ["20:00", "19:00", "20:00"], "2026-11-13": ["21:30"], "2026-11-14": [] } }), ana);
const anaId = r.json.id;
let mine = r.json.polls["2026-11-09"].responses[anaId];
assert.deepEqual(mine.slots, { "2026-11-12": ["19:00", "20:00"], "2026-11-13": ["21:30"] });
assert.equal(mine.name, "Ana", "the name comes from Google, not from the request");
assert.equal(mine.mine, true); assert.equal(mine.editable, true);
assert.equal(mine.owner, undefined, "account keys are never sent to the page");
const stored = s.peek().polls["2026-11-09"].responses[anaId];
assert.deepEqual(Object.keys(stored).sort(), ["id", "name", "owner", "slots", "updatedAt"]);
assert.equal(stored.owner, accountKey("ana-id", SECRET));
assert.ok(!JSON.stringify(s.peek()).includes("ana-id"), "the Google account id is never stored");
ok("an answer stores only the name, a hashed account key and the evenings; times trimmed, de-duplicated, custom kept");

r = await handle(s, "POST", vote({ slots: { "2026-11-11": ["19:00"] } }), ana);
assert.equal(r.json.id, anaId);
assert.equal(answers(r).length, 1);
assert.deepEqual(r.json.polls["2026-11-09"].responses[anaId].slots, { "2026-11-11": ["19:00"] });
ok("one answer per account per week: answering again changes it");

const ben = await as(s, tue, "ben-id", "Ana"); // same display name, different account
r = await handle(s, "POST", vote({ slots: { "2026-11-12": ["20:00"] } }), ben);
const benId = r.json.id;
assert.notEqual(benId, anaId, "a second account with the same name gets its own answer");
const seenByBen = r.json.polls["2026-11-09"].responses;
assert.equal(seenByBen[anaId].mine, false); assert.equal(seenByBen[anaId].editable, false);
assert.equal(seenByBen[benId].editable, true);
r = await handle(s, "POST", vote({ id: anaId, slots: { "2026-11-15": ["20:00"] } }), ben);
assert.equal(r.status, 403); assert.match(r.json.error, /only change your own/);
r = await handle(s, "POST", { action: "remove", human: HUMAN, weekStart: "2026-11-09", id: anaId }, ben);
assert.equal(r.status, 403); assert.match(r.json.error, /only remove your own/);
assert.deepEqual(s.peek().polls["2026-11-09"].responses[anaId].slots, { "2026-11-11": ["19:00"] }, "Ana's answer untouched");
ok("others can see but not change or remove your answer");

const owner = await as(s, tue, OWNER, "Edem");
r = await handle(s, "GET", null, owner);
assert.equal(r.json.me.owner, true);
assert.ok(answers(r).every((a) => a.editable), "the owner may change every answer");
r = await handle(s, "POST", vote({ id: anaId, away: true, slots: {} }), owner);
assert.equal(r.status, 200);
const changed = s.peek().polls["2026-11-09"].responses[anaId];
assert.equal(changed.away, true); assert.equal(changed.name, "Ana");
assert.equal(changed.owner, accountKey("ana-id", SECRET), "the answer still belongs to Ana");
r = await handle(s, "POST", { action: "remove", human: HUMAN, weekStart: "2026-11-09", id: benId }, owner);
assert.equal(r.status, 200);
assert.equal(r.json.polls["2026-11-09"].responses[benId], undefined);
ok("the owner can change or remove anyone's answer, which stays theirs");

r = await handle(s, "POST", { action: "remove", human: HUMAN, weekStart: "2026-11-09", id: anaId }, ana);
assert.equal(r.status, 200);
assert.equal(answers(r).length, 0);
r = await handle(s, "POST", { action: "remove", human: HUMAN, weekStart: "2026-11-09", id: anaId }, ana);
assert.equal(r.status, 200, "clearing twice is fine");
ok("you can clear your own answer for the week");

for (const [bad, why] of [
  [vote({ slots: { "2026-11-16": ["19:00"] } }), "day outside week"],
  [vote({ slots: { "2026-11-12": ["25:00"] } }), "bad time"],
  [vote({ slots: { "2026-11-12": "19:00" } }), "times not a list"],
  [{ action: "create", human: HUMAN, week: "2027" }, "bad week"],
  [{ action: "nope", weekStart: "2026-11-09" }, "unknown action"],
  [null, "no body"],
]) {
  r = await handle(s, "POST", bad, ana);
  assert.equal(r.status, 400, why);
}
r = await handle(s, "POST", vote({ weekStart: "2026-11-02", away: true, slots: {} }), ana);
assert.equal(r.status, 404);
assert.equal((await handle(s, "DELETE", null, ana)).status, 405);
ok("bad input refused with clear statuses");

// "can't make this week": an answer with no evenings, said out loud
{
  r = await handle(s, "POST", vote({ away: true, slots: {} }), ana);
  assert.equal(r.status, 200);
  const away = r.json.polls["2026-11-09"].responses[r.json.id];
  assert.equal(away.away, true);
  assert.deepEqual(away.slots, {});
  r = await handle(s, "POST", vote({ slots: { "2026-11-12": ["19:00"] } }), ana);
  assert.equal(r.status, 200);
  assert.equal(r.json.polls["2026-11-09"].responses[r.json.id].away, undefined, "picking an evening drops away");
  r = await handle(s, "POST", vote({ away: true, slots: { "2026-11-12": ["19:00"] } }), ana);
  assert.equal(r.status, 400); assert.match(r.json.error, /not both/);
  r = await handle(s, "POST", vote({ slots: {} }), ana);
  assert.equal(r.status, 400); assert.match(r.json.error, /at least one evening/);
  r = await handle(s, "POST", vote({ away: "yes", slots: {} }), ana);
  assert.equal(r.status, 400, "away must be exactly true");
  ok("“can't make this week” is its own answer; evenings and away never mix, and an empty answer is refused");
}

// the human check (Cloudflare Turnstile) on votes and removals
{
  const before = structuredClone(s.peek());
  for (const token of [undefined, "", "made-up-token"]) {
    r = await handle(s, "POST", vote({ human: token, away: true, slots: {} }), ana);
    assert.equal(r.status, 403);
    assert.match(r.json.error, /human/);
  }
  r = await handle(s, "POST", { action: "remove", weekStart: "2026-11-09", id: Object.keys(s.peek().polls["2026-11-09"].responses)[0] }, ana);
  assert.equal(r.status, 403, "removing needs the human check too");
  r = await handle(s, "POST", vote({ away: true, slots: {} }), { ...ana, verifyHuman: undefined });
  assert.match(r.json.error, /not been set up/);
  r = await handle(s, "POST", vote({ away: true, slots: {} }), { ...ana, verifyHuman: async () => ({ ok: false, reason: "unreachable" }) });
  assert.equal(r.status, 503);
  assert.deepEqual(s.peek(), before, "nothing was saved");
  r = await handle(s, "GET", null, ana);
  assert.equal(r.json.siteKey, "site-key-for-tests", "the page gets the public site key");
  assert.ok(!JSON.stringify(r.json).includes(PW), "the password is never sent back");
  ok("votes and removals need the human check; without it nothing is saved");
}

// three wrong passwords in a row time the connection out
{
  const attempts = memoryStore();
  const when = (iso, client = "198.51.100.1") => ({ ...at(iso), attempts, client });
  const tryPw = (password) => signin("lock-id", "Lock", { password });
  assert.equal(MAX_TRIES, 3);
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T12:00:00Z"));
  assert.equal(r.status, 403); assert.match(r.json.error, /2 tries left/);
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T12:01:00Z"));
  assert.equal(r.status, 403); assert.match(r.json.error, /1 try left/);
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T12:02:00Z"));
  assert.equal(r.status, 429); assert.match(r.json.error, new RegExp(`${LOCK_MINUTES} minutes`));
  r = await handle(s, "POST", tryPw(PW), when("2026-11-10T12:10:00Z"));
  assert.equal(r.status, 429, "even the right password waits"); assert.match(r.json.error, /Try again in 7 minutes/);
  assert.equal(r.setCookie, undefined);
  r = await handle(s, "POST", tryPw(PW), when("2026-11-10T12:10:00Z", "198.51.100.2"));
  assert.equal(r.status, 200, "another connection is not affected");
  const kept = JSON.stringify(attempts.peek());
  assert.ok(!kept.includes("198.51.100"), "IP addresses are stored only as a hash");
  r = await handle(s, "POST", tryPw(PW), when("2026-11-10T12:17:01Z"));
  assert.equal(r.status, 200, "the timeout ends");
  assert.deepEqual(attempts.peek().clients, {}, "a right password clears the count");
  ok(`${MAX_TRIES} wrong passwords in a row: ${LOCK_MINUTES} minutes' wait, per connection, even for the right one`);

  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T13:00:00Z"));
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T13:01:00Z"));
  r = await handle(s, "POST", tryPw(PW), when("2026-11-10T13:02:00Z"));
  assert.equal(r.status, 200);
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T13:03:00Z"));
  assert.match(r.json.error, /2 tries left/, "a right password started the count again");
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T13:04:00Z"));
  r = await handle(s, "POST", tryPw("nope"), when("2026-11-10T14:30:00Z"));
  assert.equal(r.status, 403, "wrong passwords more than an hour apart do not add up");
  assert.match(r.json.error, /2 tries left/);
  ok("a right password or an hour's quiet starts the count again");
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
      email: "ana@example.com", picture: "https://example.com/a.png", iat: NOW - 10, exp: NOW + 3600, ...claims });
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
    return `${head}.${body}.${sig}`;
  };
  let fetches = 0;
  const google = (keys = [jwk]) => async () => { fetches++; return { json: async () => ({ keys }) }; };
  const v = googleVerifier({ clientId: CLIENT, fetchImpl: google(), now: () => NOW * 1000 });
  assert.deepEqual(await v(token()), { ok: true, sub: "1234567890", name: "Ana Kovács" }, "only the id and the name come out; the email is dropped");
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
  ok("the Google verifier checks signature, issuer, audience and expiry, and keeps only the id and the name");
}

// the session cookie itself
{
  const ctx = { secret: SECRET, password: PW, nowMs: 1_000_000 };
  const cookie = cookieOf(sessionCookie({ key: "k", name: "Ana" }, ctx));
  assert.deepEqual(readSession(cookie, ctx), { key: "k", name: "Ana" });
  assert.deepEqual(readSession(`other=1; ${cookie}; x=y`, ctx), { key: "k", name: "Ana" }, "found among other cookies");
  assert.equal(readSession(cookie + ".x", ctx), null);
  assert.equal(readSession("", ctx), null);
  assert.equal(readSession(cookie, { ...ctx, nowMs: ctx.nowMs + SESSION_HOURS * 3600e3 }), null);
  assert.notEqual(accountKey("same", "secret-a"), accountKey("same", "secret-b"), "keys mean nothing without the secret");
  assert.equal(accountKey("same", SECRET), accountKey("same", SECRET));
  ok("session cookies: signed, expiring, found among other cookies; account keys depend on the secret");
}

// concurrent save: first two writes lose the race, third wins
s.failTimes(2);
const bea = await as(s, tue, "bea-id", "Bea");
r = await handle(s, "POST", vote({ weekStart: "2026-11-16", slots: { "2026-11-18": ["20:00"] } }), bea);
assert.equal(r.status, 200);
s.failTimes(99);
r = await handle(s, "POST", vote({ weekStart: "2026-11-16", away: true, slots: {} }), ana);
assert.equal(r.status, 409);
s.failTimes(0);
ok("retries on a clashing save, gives up cleanly");

// rolling purge
const late = (iso) => as(s, at(iso), "ana-id", "Ana"); // signed in at that moment
r = await handle(s, "GET", null, await late("2026-11-15T22:30:00Z")); // Sunday 23:30 in Budapest
assert.ok(r.json.polls["2026-11-09"], "still there on Sunday night");
r = await handle(s, "GET", null, await late("2026-11-15T23:30:00Z")); // Monday 00:30 in Budapest
assert.deepEqual(Object.keys(r.json.polls), ["2026-11-16"]);
assert.deepEqual(r.json.weeks, { this: "2026-11-16", next: "2026-11-23" });
assert.deepEqual(Object.keys(s.peek().polls), ["2026-11-16"]);
assert.equal(Object.values(r.json.polls["2026-11-16"].responses)[0].name, "Bea");
ok("past week purged from the file on Monday; next week's poll becomes this week's with its answers");

r = await handle(s, "GET", null, await late("2026-12-01T12:00:00Z"));
assert.deepEqual(r.json.polls, {});
ok("everything old is gone later");

console.log("\nall", n, "checks passed");
