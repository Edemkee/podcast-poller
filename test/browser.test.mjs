// Browser walkthrough: the whole site on a phone, a tablet and a desktop, against the local
// dev server. Needs Playwright and a Chromium:
//   npm install --no-save playwright@1.63.0 && npx playwright install chromium
//   npm run test:browser
// CHROME_PATH=/path/to/chrome uses an installed Chrome instead of Playwright's Chromium.
//
// Stand-ins, because real services cannot be driven by a test:
//   Google:     Google's button script is swapped for one that hands the page an ID token
//               signed with a key made here; the server checks it against that key
//               (GOOGLE_JWKS_URL). Everything after the token is the real code.
//   Mailgun:    a local server keeps every message (MAILGUN_API_BASE), so the test can open
//               the invite link from the email.
//   Cloudflare: the walkthrough uses Turnstile's public test keys (TURNSTILE_STUB=1 swaps in a
//               stand-in where Cloudflare cannot be reached); the human-check journeys always
//               use the stand-in, which can show its box or fail on cue.
//   The 15-minute email job runs on demand (DEV_TICK=1, POST /__tick).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { accountKey } from "../src/session.mjs";

// Made-up settings; the real ones live only in Netlify.
const SECRET = "browser-test-session-secret";
const CLIENT_ID = "browser-test.apps.googleusercontent.com";
const ADMIN_ID = "admin-google-id";
const NOW = "2026-11-11T10:00:00Z"; // a Wednesday: Mon 9 and Tue 10 Nov have passed
const VERSION = readFileSync("VERSION", "utf8").trim();
const scratch = mkdtempSync(join(tmpdir(), "poll-browser-"));
const TEST_SITE_KEY = "1x00000000000000000000AA"; // Cloudflare's documented dummy keys (public)
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const FAIL_SECRET = "2x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const STUB = process.env.TURNSTILE_STUB === "1";
let n = 0;
const ok = (name) => console.log("ok", ++n, name);

// The data as v0.7 left it: one weekly poll, with Ana's answer. It is migrated on first use.
const legacy = { polls: { "2026-11-09": { weekStart: "2026-11-09", createdAt: "2026-11-09T08:00:00Z", responses: {
  a1: { id: "a1", name: "Ana", owner: accountKey("ana-id", SECRET), slots: { "2026-11-12": ["20:00"] }, updatedAt: "2026-11-10T08:00:00Z" } } } } };

// ---------- a stand-in for Google ----------
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function googleToken(sub, name, email = `${sub}@example.com`) {
  const t = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const body = b64({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub, name, email, email_verified: true, iat: t, exp: t + 3600 });
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url")}`;
}
const fakeGoogle = `(() => {
  let cfg = null;
  window.google = { accounts: { id: {
    initialize(c) { cfg = c; },
    renderButton(el) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "fake-google"; b.textContent = "Sign in with Google";
      b.onclick = () => cfg.callback({ credential: window.__googleToken });
      el.replaceChildren(b);
    },
    disableAutoSelect() {},
  } } };
})();`;

// ---------- stand-ins for Cloudflare's check, Google's keys and Mailgun ----------
let verifyUrl = "";
let jwksUrl = "";
let mailUrl = "";
const mails = [];
{
  const stub = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/jwks") return res.end(JSON.stringify({ keys: [jwk] }));
    if (req.url.startsWith("/v3/")) {
      mails.push(Object.fromEntries(new URLSearchParams(raw)));
      return res.end(JSON.stringify({ id: "<test>", message: "Queued. Thank you." }));
    }
    const form = new URLSearchParams(raw);
    const success = form.get("secret") === PASS_SECRET && form.get("response") === DUMMY_TOKEN;
    res.end(JSON.stringify(success ? { success } : { success, "error-codes": ["invalid-input-response"] }));
  });
  await new Promise((r) => stub.listen(0, r));
  stub.unref();
  const base = `http://localhost:${stub.address().port}`;
  verifyUrl = `${base}/siteverify`;
  jwksUrl = `${base}/jwks`;
  mailUrl = base;
}
// SHOTS=<folder> saves screenshots of each screen there (off by default).
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true }) : null;
const mailsTo = (to) => mails.filter((m) => m.to === to);

const fakeWidget = `(() => {
  const widgets = {}; let n = 0;
  window.__humanChecks = 0;
  const next = () => (window.__humanPlan && window.__humanPlan.length ? window.__humanPlan.shift() : "pass");
  const run = (id) => {
    const w = widgets[id];
    w.el.replaceChildren();
    window.__humanChecks++;
    const outcome = next();
    setTimeout(() => {
      const cb = (name, ...a) => w.opts[name] && w.opts[name](...a);
      if (outcome === "fail") return cb("error-callback", "600010");
      if (outcome === "interactive") {
        cb("before-interactive-callback");
        const box = document.createElement("label");
        box.className = "fake-turnstile";
        const tick = document.createElement("input");
        tick.type = "checkbox";
        tick.onchange = () => { w.el.replaceChildren(); cb("after-interactive-callback"); setTimeout(() => cb("callback", "${DUMMY_TOKEN}"), 30); };
        box.append(tick, " Verify you are human");
        w.el.append(box);
        return;
      }
      cb("callback", "${DUMMY_TOKEN}");
    }, 60);
  };
  window.turnstile = {
    render(el, opts) { const id = String(++n); widgets[id] = { el: typeof el === "string" ? document.querySelector(el) : el, opts }; run(id); return id; },
    reset(id) { run(id); },
  };
  window.onTurnstileLoad && window.onTurnstileLoad();
})();`;
const useFakeWidget = (context) => context.route("https://challenges.cloudflare.com/turnstile/**", (route) =>
  route.fulfill({ contentType: "text/javascript", body: fakeWidget }));


// Starts the dev server with its own data file (optionally the v0.7 data); resolves with its address.
function startServer(port, label, { secret = PASS_SECRET, stub = STUB, seed = null } = {}) {
  const file = join(scratch, label, "polls.json");
  if (seed) {
    mkdirSync(join(scratch, label), { recursive: true });
    writeFileSync(file, JSON.stringify(seed));
  }
  const child = spawn(process.execPath, ["dev-server.mjs"], {
    env: { ...process.env, PORT: String(port), FAKE_NOW: NOW, POLL_TZ: "Europe/Budapest", DATA_FILE: file,
      SESSION_SECRET: SECRET, GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_JWKS_URL: jwksUrl,
      ADMIN_KEYS: accountKey(ADMIN_ID, SECRET), TURNSTILE_SITE_KEY: TEST_SITE_KEY, TURNSTILE_SECRET_KEY: secret,
      MAILGUN_API_KEY: "test-key", MAILGUN_DOMAIN: "sandbox.test", MAILGUN_API_BASE: mailUrl, DEV_TICK: "1",
      ...(stub ? { TURNSTILE_VERIFY_URL: verifyUrl } : {}) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("http://") && resolve({ child, url: `http://localhost:${port}` }));
    child.on("exit", (code) => reject(new Error(`dev server exited with ${code}`)));
  });
}

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
async function newContext(options = {}, { stubWidget = STUB } = {}) {
  const context = await browser.newContext(options);
  await context.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({ contentType: "text/javascript", body: fakeGoogle }));
  if (stubWidget) await useFakeWidget(context);
  return context;
}
// Clicks Google's (stand-in) button as the given account.
async function google(page, sub, name, email) {
  await page.locator("#gsi .fake-google").waitFor();
  await page.evaluate((t) => { window.__googleToken = t; }, googleToken(sub, name, email));
  await page.locator("#gsi .fake-google").click();
}
async function signIn(page, address, sub, name, email) {
  await page.goto(address);
  await google(page, sub, name, email);
  await page.locator("#accountName").getByText(name).waitFor();
}
const api = (page, query = "") => page.evaluate((q) => fetch("/api/poll" + q).then(async (r) => ({ status: r.status, json: await r.json() })), query);
const post = (page, body) => page.evaluate((b) => fetch("/api/poll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })
  .then(async (r) => ({ status: r.status, json: await r.json() })), body);
const tick = (url, iso) => fetch(`${url}/__tick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now: iso }) }).then((r) => r.json());

const sizes = [
  { label: "phone", width: 375, height: 812, scheme: "dark", columns: 1, touch: true },
  { label: "tablet", width: 768, height: 1024, scheme: "light", columns: 2, touch: true },
  { label: "desktop", width: 1280, height: 900, scheme: "dark", columns: 8, touch: false },
];

let port = 8890;
try {
  for (const size of sizes) {
    const { child, url } = await startServer(port++, size.label, { seed: legacy });
    const view = { viewport: { width: size.width, height: size.height }, colorScheme: size.scheme, hasTouch: size.touch };
    const context = await newContext(view);
    const page = await context.newPage();
    page.on("dialog", (d) => d.accept());
    const note = () => page.locator("#barNote").innerText();
    const answers = () => page.locator(".people > ul > li").count();
    const tag = `[${size.label} ${size.width}px ${size.scheme}]`;
    const extra = [];
    try {
      // ---- signing in: nothing without it
      await page.goto(url);
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      assert.equal(await page.locator("footer > span").innerText(), `Version ${VERSION}`);
      assert.equal(await page.title(), "Sign in");
      assert.equal(await page.locator("#inApp").count(), 0, "an ordinary browser: no in-app notice");
      assert.match(await page.locator(".privacy").innerText(), /Only your Google name and email address are used/);
      let res = await api(page);
      assert.equal(res.status, 401);
      assert.equal(res.json.polls, undefined, "the server sends nothing");
      assert.equal(await page.locator("#password").count(), 0, "no password any more");
      await shot(page, `${size.label}-1-signin`);
      ok(`${tag} signed out: only the sign-in screen, the API answers 401, no password box`);

      await google(page, ADMIN_ID, "Edem");
      await page.locator("#accountName").getByText("Edem").waitFor();
      assert.match(await page.locator("#accountName").innerText(), /\(admin\)/);
      const cookie = (await context.cookies()).find((c) => c.name === "recnight_session");
      assert.ok(cookie && cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict");
      const days = (cookie.expires * 1000 - Date.now()) / 864e5;
      assert.ok(days > 89.9 && days <= 90, `kept for 90 days (${days.toFixed(2)})`);
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), "{}");
      await page.getByRole("heading", { name: "Your polls" }).waitFor();
      assert.equal(await page.title(), "Your polls");
      assert.equal(await page.locator("a.brand").innerText(), "Home", "the home link says Home");
      const card = page.locator(".poll-card", { hasText: "Recording night" });
      assert.match(await card.innerText(), /\/p\/recording-night-\w+/, "the migrated poll's address: its name and id");
      assert.match(await card.innerText(), /Every week · Owner/);
      ok(`${tag} the admin signs in with Google alone and finds the old poll, carried over as their weekly poll`);

      await shot(page, `${size.label}-2-list`);
      // ---- the poll page
      await card.click();
      await page.locator("#answer").waitFor();
      assert.match(page.url(), /\/p\/recording-night-\w+$/);
      assert.equal(await page.title(), "Recording night", "the tab shows the poll's name only");
      assert.ok(await page.locator("#back").isVisible(), "a way back to the list");
      assert.equal(await page.locator(".day:not(.away-card)").count(), 7);
      const cards = await page.locator(".day").evaluateAll((els) => els.map((e) => e.innerText.split("\n")[0]));
      assert.equal(cards[7], "Whole week", "“Can't make this week” right after Sunday");
      const xs = await page.locator(".day").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
      assert.equal(new Set(xs).size, size.columns, `columns: ${xs}`);
      assert.ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), "no sideways scrolling");
      const day = (i) => page.locator(".day").nth(i);
      for (const i of [0, 1]) {
        assert.match(await day(i).innerText(), /Passed/);
        assert.ok(await day(i).getByRole("button", { name: "19:00" }).isDisabled());
      }
      assert.match(await day(2).innerText(), /Today/);
      const heights = await page.locator(".day").evaluateAll((els) => els.slice(0, 7).map((e) => e.getBoundingClientRect().height));
      assert.ok(heights[2] <= Math.max(heights[1], heights[3]) + 2, `today's card is as tall as the others: ${heights.map(Math.round)}`);
      assert.match(await page.locator(".people").innerText(), /Ana/, "Ana's old answer is still there");
      assert.match(await page.locator(".members").innerText(), /Ana answered before v0\.8\.0, not signed in since/, "Ana is a member, named from her answer");
      assert.match(await page.locator("#manage").innerText(), /Email is off for this site/);
      assert.equal(await page.getByRole("button", { name: "Send invite" }).count(), 0, "no invites while email is off");
      assert.equal(await page.getByRole("heading", { name: "Email everyone in this poll" }).count(), 0);
      assert.deepEqual(await page.getByRole("tab").allInnerTexts().then((t) => t.map((x) => x.split("\n")[0])), ["This week", "Next week"]);
      ok(`${tag} the poll: its own address, back link, 7 days + “Can't make this week”, ${size.columns} column(s), past days locked, old answers kept`);

      // ---- the happy path: pick evenings, submit
      await page.locator("#submit").click();
      assert.match(await note(), /Pick at least one evening/);
      await day(2).getByRole("button", { name: "19:00" }).click();
      await day(3).getByRole("button", { name: "Other time" }).click();
      await day(3).getByLabel("Hour").selectOption("21");
      await day(3).getByLabel("Minutes").selectOption("30");
      if (size.scheme === "dark") {
        const rgb = await day(3).getByLabel("Hour").evaluate((el) => getComputedStyle(el).color.match(/\d+/g).map(Number));
        assert.ok(rgb.every((c) => c > 200), `time lists near-white in dark mode: ${rgb}`);
      }
      await page.locator("#submit").click();
      await page.getByText("Submitted as Edem. Your answer is saved.").waitFor();
      assert.equal(await answers(), 2);
      const mineLi = page.locator(".people > ul > li").filter({ has: page.locator(".who", { hasText: "Edem (you)" }) });
      assert.deepEqual(await mineLi.locator(".what li").allInnerTexts(), ["Wed 11 Nov, 19:00", "Thu 12 Nov, 21:30"]);
      assert.deepEqual(await page.locator("#results mark.custom-time").allInnerTexts(), ["21:30"]);
      assert.doesNotMatch(await page.locator("main").innerText(), /\b(null|undefined)\b/);
      await shot(page, `${size.label}-3-poll`);
      ok(`${tag} happy path: evenings, submit; results, one option per line, 21:30 highlighted`);

      await page.getByRole("button", { name: "Clear my answers for this week" }).click();
      await page.locator(".people > ul > li").nth(1).waitFor({ state: "detached" });
      assert.equal(await answers(), 1);
      ok(`${tag} “Clear my answers for this week” removes yours`);

      if (size.label === "desktop") {
        // ---- creating a poll
        await page.locator("#back").click();
        await page.getByRole("link", { name: "Create a poll" }).click();
        await page.getByRole("heading", { name: "New poll" }).waitFor();
        await page.locator("#pollNameInput").fill("Board games");
        await page.locator("#cadence").selectOption("0");
        const pick = (d) => page.locator(`.cal-day[data-date="${d}"]`).click();
        assert.equal(await page.locator('.cal-day[data-date="2026-11-10"]').count(), 0, "yesterday cannot be picked");
        assert.equal(await page.locator('.cal-day[data-date="2027-02-09"]').count(), 1, "90 days ahead can");
        assert.equal(await page.locator('.cal-day[data-date="2027-02-10"]').count(), 0, "91 cannot");
        await pick("2026-11-13"); await pick("2026-11-20");
        await page.locator("#newFinOn").check();
        await shot(page, `${size.label}-4-create`);
        await page.getByRole("button", { name: "Create poll" }).click();
        await page.waitForURL(/\/p\/board-games-\w+$/);
        await page.locator("#answer").waitFor();
        const boardUrl = page.url();
        assert.equal(await page.locator(".day:not(.away-card)").count(), 2);
        assert.match(await page.locator(".verdict .auto").innerText(), /decided automatically on Thu 12 Nov at 18:00/);
        ok(`${tag} creating a one-time poll: name, days from a 90-day picker, automatic decision; lands on its address`);

        // weekly poll days must fit one week
        await page.goto(url + "/new");
        await page.locator("#pollNameInput").fill("Weekly thing");
        await page.locator('.cal-day[data-date="2026-11-13"]').click();
        await page.locator('.cal-day[data-date="2026-11-17"]').click();
        assert.match(await page.locator("#daysHint").innerText(), /pick days between 9 Nov and 15 Nov/);
        ok(`${tag} a weekly poll's days must fit in one week, and the form says so`);

        // ---- the poll's list of addresses (email is off)
        await page.goto(boardUrl);
        await page.getByRole("heading", { name: "Manage this poll" }).waitFor();
        await page.getByLabel("Email addresses to add").fill("Bea@Example.com,\nnope");
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.getByText("“nope” does not look like an email address.").waitFor();
        await page.getByLabel("Email addresses to add").fill("Bea@Example.com,\ndora@example.com");
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.getByText("2 addresses added. They can sign in now.").waitFor();
        assert.match(await page.locator(".members").innerText(), /bea@example\.com not signed in yet/);
        assert.equal(mails.length, 0, "nothing was emailed");

        const beaCtx = await newContext(view);
        extra.push(beaCtx);
        const bea = await beaCtx.newPage();
        bea.on("dialog", (d) => d.accept());
        await bea.goto(url);
        await google(bea, "carl-id", "Carl", "carl@example.com");
        await bea.getByText("carl@example.com is not on the list for any poll.").waitFor();
        assert.equal((await api(bea)).status, 401, "not signed in");
        await google(bea, "bea-id", "Bea", "bea@example.com");
        await bea.waitForURL(boardUrl);
        await bea.locator("#answer").waitFor();
        assert.equal(await bea.locator("#back").isVisible(), false, "one poll: no list to go back to");
        assert.equal(await bea.locator("#manage").innerText(), "", "no owner tools for members");
        await bea.locator(".day").nth(0).getByRole("button", { name: "20:00" }).click();
        await bea.locator("#submit").click();
        await bea.getByText("Submitted as Bea. Your answer is saved.").waitFor();
        await shot(page, `${size.label}-5-manage`);
        ok(`${tag} access list: the owner adds addresses (no email needed); a Google account not on a list is refused, a listed one lands in the poll`);

        // the owner makes the leading slot final
        await page.reload();
        await page.locator(".people").getByText("Bea").waitFor();
        assert.match(await page.locator(".members").innerText(), /Bea bea@example\.com/);
        await page.getByRole("button", { name: /Make Friday 20:00 final/ }).click();
        await page.locator("#verdict").getByText("Decided:").waitFor();
        await bea.reload();
        assert.match(await bea.locator("#verdict h1").innerText(), /Decided: Friday 20:00/);
        assert.equal(await bea.getByRole("button", { name: /Edit Edem/ }).count(), 0);
        assert.equal(mails.length, 0, "email is off: no “Decided” email");
        ok(`${tag} the owner makes the leading slot final`);

        // ---- the admin switches email on
        await page.getByRole("link", { name: "Admin" }).click();
        await page.getByRole("heading", { name: "Admin" }).waitFor();
        await page.getByLabel("Email template").selectOption("soon");
        await page.getByRole("button", { name: "Send me a test" }).click();
        await page.getByText("Test email sent to admin-google-id@example.com.").waitFor();
        assert.match(mails.at(-1).subject, /^\[Test\] Starting soon/, "tests work while email is off");
        assert.equal(await page.locator("#emailSwitch").isChecked(), false);
        await page.locator("#emailSwitch").check();
        await page.getByText("Email is on.").waitFor();
        ok(`${tag} admin: a test email while email is off, then the switch on`);

        // invites, now that email is on
        await page.goto(boardUrl);
        await page.getByLabel("Email address to invite").fill("eve@example.com");
        await page.getByRole("button", { name: "Send invite" }).click();
        await page.getByText("Invite sent to eve@example.com").waitFor();
        const invite = mailsTo("eve@example.com").at(-1);
        assert.match(invite.subject, /invited to “Board games”/);
        const link = /(http:\/\/localhost:\d+\/invite\/[\w-]+)/.exec(invite.text)[1];
        const eveCtx = await newContext(view);
        extra.push(eveCtx);
        const eve = await eveCtx.newPage();
        await eve.goto(link);
        await eve.getByRole("heading", { name: "You're invited to “Board games”" }).waitFor();
        assert.match(await eve.locator(".lede").innerText(), /Edem invited you\. Sign in with the Google account for e•••@example\.com/);
        await google(eve, "carl-id", "Carl", "carl@example.com");
        await eve.getByText("This invite was sent to e•••@example.com").waitFor();
        await google(eve, "eve-id", "Eve", "eve@example.com");
        await eve.waitForURL(boardUrl);
        await eve.locator("#answer").waitFor();
        await page.reload();
        assert.match(await page.locator(".members").innerText(), /Eve eve@example\.com/, "an accepted invite puts the address on the list");
        ok(`${tag} with email on, invites: emailed link, wrong Google account refused, the right one joins the list`);

        // emails everyone, and the 15-minute job reminds everyone 30 minutes before Friday 20:00
        await page.getByLabel("Subject").fill("Snacks");
        await page.getByLabel("Message").fill("Bring snacks!");
        await page.getByRole("button", { name: "Send email" }).click();
        await page.getByText("Sent to 3 people.").waitFor();
        assert.equal(mailsTo("bea@example.com").at(-1).subject, "Snacks");
        await page.locator("#notify").check();
        await page.getByRole("button", { name: "Save settings" }).click();
        await page.getByText("Saved.", { exact: true }).waitFor();
        const before = mails.length;
        await tick(url, "2026-11-13T18:35:00Z"); // 19:35 in Budapest, 25 minutes before
        const soon = mails.slice(before).filter((m) => /Starting soon, at 20:00/.test(m.subject));
        assert.deepEqual(soon.map((m) => m.to).sort(), ["admin-google-id@example.com", "bea@example.com", "eve@example.com"],
          "everyone who has signed in (Dora has not)");
        ok(`${tag} the owner emails everyone; with the poll's emails on, the job sends the 30-minute reminder`);

        // the list: two polls, filters
        await page.goto(url);
        await page.locator(".poll-card").nth(1).waitFor();
        await page.getByLabel("Filter polls by name or address").fill("board-ga");
        assert.deepEqual(await page.locator(".poll-name").allInnerTexts(), ["Board games"]);
        await page.getByLabel("Filter polls by name or address").fill("");
        await page.getByRole("tab", { name: /Past/ }).click();
        await page.getByText("No past polls.").waitFor();
        ok(`${tag} the poll list: filter by part of the name or address; active and past tabs`);

        // removing Bea: off the list, signed out, cannot sign back in
        await page.goto(boardUrl);
        await page.getByRole("button", { name: "Remove Bea from the poll" }).click();
        await page.getByText("Bea was removed.").waitFor();
        await bea.reload();
        await bea.getByRole("heading", { name: "Sign in" }).waitFor();
        await google(bea, "bea-id", "Bea", "bea@example.com");
        await bea.getByText("bea@example.com is not on the list for any poll.").waitFor();
        ok(`${tag} removing someone takes their address off the list: signed out, and cannot sign back in`);

        // ---- the admin puts Bea back, then deletes her
        await page.getByRole("link", { name: "Admin" }).click();
        await page.getByRole("heading", { name: "Admin" }).waitFor();
        const beaRow = page.locator(".users > li", { hasText: "bea@example.com" });
        await beaRow.getByLabel("Poll to add Bea to").selectOption({ label: "Board games" });
        await beaRow.getByRole("button", { name: "Add to poll" }).click();
        await page.getByText("Bea was added.").waitFor();
        await google(bea, "bea-id", "Bea", "bea@example.com");
        await bea.waitForURL(boardUrl);
        await shot(page, `${size.label}-6-admin`);
        await page.locator(".users > li", { hasText: "bea@example.com" }).getByRole("button", { name: "Delete Bea" }).click();
        await page.getByText("Bea was deleted.").waitFor();
        await bea.reload();
        await bea.getByRole("heading", { name: "Sign in" }).waitFor();
        ok(`${tag} admin: adds a user back to a poll (and its list), deletes a user (who is signed out)`);

        // a stranger cannot even sign in
        const strangerCtx = await newContext(view);
        extra.push(strangerCtx);
        const stranger = await strangerCtx.newPage();
        await stranger.goto(boardUrl);
        await google(stranger, "stranger-id", "Stranger");
        await stranger.getByText("stranger-id@example.com is not on the list for any poll.").waitFor();
        assert.equal((await api(stranger)).status, 401);
        ok(`${tag} a stranger with a Google account cannot sign in, even with a poll's address`);

        await page.getByRole("button", { name: "Sign out" }).click();
        await page.getByRole("heading", { name: "Sign in" }).waitFor();
        assert.equal((await api(page)).status, 401);
        ok(`${tag} signing out`);
      }
    } catch (err) {
      const shot = join(tmpdir(), `poll-browser-${size.label}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
      console.error(`${tag} failed; screenshot: ${shot}`);
      throw err;
    } finally {
      for (const c of extra) await c.close().catch(() => {});
      await context.close();
      child.kill();
    }
  }

  // Inside Messenger's built-in browser Google refuses to sign in, so the page sends people to
  // their own browser instead of showing Google's button.
  {
    const { child, url } = await startServer(port++, "in-app");
    const agents = {
      android: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/480.0.0.0;]",
      iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/480.0;FBBV/1]",
    };
    try {
      for (const [kind, userAgent] of Object.entries(agents)) {
        const context = await newContext({ viewport: { width: 375, height: 812 }, userAgent, hasTouch: true });
        const page = await context.newPage();
        await page.goto(url + "/p/board-games-abc123");
        await page.locator("#inApp").waitFor();
        assert.match(await page.locator("#inApp").innerText(), /Google doesn't allow signing in inside Messenger or Facebook's built-in browser/);
        assert.equal(await page.locator("#gsi").isVisible(), false, "no Google button that would fail");
        if (kind === "android") {
          const href = await page.locator("#openChrome").getAttribute("href");
          assert.equal(href.startsWith(`intent://${new URL(url).host}/p/board-games-abc123#Intent;scheme=https;package=com.android.chrome;`), true, href);
        } else {
          assert.equal(await page.locator("#openChrome").count(), 0, "iPhone: no Chrome button, the menu instead");
          assert.match(await page.locator("#inApp").innerText(), /Open in Safari/);
        }
        await shot(page, `inapp-${kind}`);
        await page.getByRole("button", { name: "Try signing in here anyway" }).click();
        await page.locator("#gsi .fake-google").waitFor();
        await context.close();
      }
      ok("[phone] inside Messenger's browser: a notice to open the page in the phone's browser (Chrome button on Android), Google's button only on request");
    } finally {
      child.kill();
    }
  }

  // A human check that fails at sign-in: nothing opens, and the page says why.
  {
    const { child, url } = await startServer(port++, "not-human", { secret: FAIL_SECRET });
    const context = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto(url);
      await google(page, "robot-id", "Robot");
      await page.getByText("Could not confirm you are human.").waitFor();
      assert.equal((await api(page)).status, 401);
      ok("[desktop] a failed human check at sign-in opens nothing and says why");
    } finally {
      await context.close();
      child.kill();
    }
  }

  // ---------- start times, all-day polls, the results colour, viewing as a member ----------
  {
    const { child, url } = await startServer(port++, "look");
    const context = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("dialog", (d) => d.accept());
    try {
      await signIn(page, url, ADMIN_ID, "Edem");
      // Two polls to copy people from.
      const crew = await post(page, { action: "createPoll", name: "Crew", cadence: 1, dates: ["2026-11-12"] });
      await post(page, { action: "allow", pollId: crew.json.pollId, emails: "amy@example.com ben@example.com" });
      const crew2 = await post(page, { action: "createPoll", name: "Crew two", cadence: 1, dates: ["2026-11-12"] });
      await post(page, { action: "allow", pollId: crew2.json.pollId, emails: "cal@example.com dee@example.com" });
      await page.goto(url + "/new");
      await page.locator("#pollNameInput").fill("Picnic");
      await page.locator('.cal-day[data-date="2026-11-13"]').click();
      await page.locator('.cal-day[data-date="2026-11-14"]').click();
      const tags = () => page.locator(".time-tags li").evaluateAll((els) => els.map((e) => e.firstChild.textContent));
      assert.deepEqual(await tags(), ["19:00", "20:00"], "19:00 and 20:00 unless changed");
      const halfHours = await page.getByLabel("Start time to add").locator("option").allInnerTexts();
      assert.ok(halfHours.every((t) => /^([01]\d|2[0-3]):(00|30)$/.test(t)) && halfHours.length === 46, "24-hour, on the hour or half hour");
      await page.getByLabel("Start time to add").selectOption("10:30");
      await page.getByRole("button", { name: "Add time" }).click();
      await page.getByRole("button", { name: "Remove 19:00" }).click();
      assert.deepEqual(await tags(), ["10:30", "20:00"]);
      for (const t of ["11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]) {
        await page.getByLabel("Start time to add").selectOption(t);
        await page.getByRole("button", { name: "Add time" }).click();
      }
      assert.equal((await tags()).length, 8);
      assert.ok(await page.getByRole("button", { name: "Add time" }).isDisabled(), "8 at most");
      for (const t of ["11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]) await page.getByRole("button", { name: `Remove ${t}` }).click();
      await page.getByRole("button", { name: "Remove 10:30" }).click();
      assert.ok(await page.getByRole("button", { name: "Remove 20:00" }).isDisabled(), "at least one stays");
      await page.getByLabel("Start time to add").selectOption("10:30");
      await page.getByRole("button", { name: "Add time" }).click();
      await page.getByRole("radio", { name: "Green" }).click();
      // The tab icon (under the colour) and people copied from Crew, all at once.
      await page.getByRole("radio", { name: "Die" }).click();
      assert.equal(await page.getByRole("radio", { name: "Die" }).getAttribute("aria-checked"), "true");
      await page.locator("#copyFrom").selectOption({ label: "Crew" });
      await page.locator("#copyAll").check();
      assert.equal(await page.locator(".copy-list input:checked").count(), 2);
      await shot(page, "look-1-create");
      await page.getByRole("button", { name: "Create poll" }).click();
      await page.waitForURL(/\/p\/picnic-\w+$/);
      // A link in the older form (with the creator's name) still opens it, then shows the new address.
      const picnicUrl = page.url();
      await page.goto(picnicUrl.replace("/p/", "/p/edem/") + "?as=member");
      await page.waitForURL(picnicUrl + "?as=member");
      await page.locator("#answer").waitFor();
      await page.goto(picnicUrl);
      await page.locator("#answer").waitFor();
      assert.equal(await page.title(), "Picnic");
      const chips = await page.locator(".day").nth(0).locator(".chip").allInnerTexts();
      assert.deepEqual(chips, ["10:30", "20:00", "Other time"], "the poll's own times, then “Other time”");
      const iconHref = () => page.locator('link[rel="icon"]').getAttribute("href");
      assert.match(await iconHref(), /^data:image\/png/, "the tab shows the poll's emoji");
      assert.match(await page.locator(".members").innerText(), /amy@example\.com[\s\S]*ben@example\.com/, "Crew's people were copied");
      // One by one, from Crew two.
      await page.locator("#copyFrom").selectOption({ label: "Crew two" });
      await page.getByRole("checkbox", { name: "Copy cal@example.com" }).check();
      await page.getByRole("button", { name: "Add 1 selected" }).click();
      await page.getByText("1 address copied. They can open this poll now, without signing in again.").waitFor();
      assert.match(await page.locator(".members").innerText(), /cal@example\.com/);
      assert.doesNotMatch(await page.locator(".members").innerText(), /dee@example\.com/);
      ok("[desktop] creating a poll with its own start times (24-hour, half hours, 1–8), a colour, an emoji tab icon and people copied from another poll; more copied one by one later");

      // An answer at one of its times and one at another time: only the other one is highlighted.
      await page.locator(".day").nth(0).getByRole("button", { name: "10:30" }).click();
      await page.locator(".day").nth(1).getByRole("button", { name: "Other time" }).click();
      await page.locator(".day").nth(1).getByLabel("Hour").selectOption("19");
      await page.locator("#submit").click();
      await page.getByText("Submitted as Edem. Your answer is saved.").waitFor();
      assert.deepEqual(await page.locator("#results mark.custom-time").allInnerTexts(), ["19:00"], "19:00 is not one of this poll's times");
      // Waits for the leading result's outline to have this colour.
      const leadColor = (rgb) => page.waitForFunction((want) => {
        const el = document.querySelector("#results li.lead");
        return el && getComputedStyle(el).boxShadow.includes(want);
      }, rgb, { timeout: 5000 });
      await leadColor("rgb(31, 138, 76)"); // green
      await page.getByRole("radio", { name: "Purple" }).click();
      await page.getByRole("button", { name: "Save settings" }).click();
      await page.getByText("Saved.", { exact: true }).waitFor();
      assert.equal(await page.locator("#manage > .note[role=status]").innerText(), "Saved.");
      await leadColor("rgb(124, 58, 237)"); // purple, after the owner changes it
      assert.equal(await page.locator("#screen").getAttribute("data-accent"), "purple");
      await shot(page, "look-2-poll");
      ok("[desktop] only times outside the poll's suggestions are highlighted; the owner switches the results colour");

      // View as a member, then as the owner, then back.
      assert.deepEqual(await page.locator("#viewAsSelect option").allInnerTexts(), ["Admin", "Owner", "Member"]);
      await page.locator("#viewAsSelect").selectOption("member");
      await page.getByText("You are seeing this poll as a member sees it. Your role has not changed.").waitFor();
      assert.equal(await page.locator("#manage").innerText(), "", "no owner tools");
      assert.equal(await page.getByRole("button", { name: /final$/ }).count(), 0, "no “Make final”");
      assert.equal(await page.locator("#adminLink").isVisible(), false, "no Admin link");
      assert.match(page.url(), /\?as=member$/);
      await shot(page, "look-3-member");
      await page.reload();
      await page.getByText("You are seeing this poll as a member sees it.").waitFor();
      await page.locator("#viewAsSelect").selectOption("owner");
      await page.getByRole("heading", { name: "Manage this poll" }).waitFor();
      assert.equal(await page.locator("#adminLink").isVisible(), false);
      await page.locator("#viewAsSelect").selectOption("admin");
      await page.locator("#adminLink").waitFor();
      assert.doesNotMatch(page.url(), /as=/);
      ok("[desktop] “View as”: Admin, Owner or Member changes only what is shown, and survives a reload");

      // Days only.
      await page.getByRole("radio", { name: "All day" }).click();
      assert.equal(await page.locator(".time-tags").count(), 0);
      await page.getByRole("button", { name: "Save settings" }).click();
      await page.getByText("Saved.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "I can make Friday" }).waitFor();
      assert.deepEqual(await page.locator(".day").nth(0).locator(".chip").allInnerTexts(), ["I can make it"], "days only: no times, no “Other time”");
      assert.equal(await page.locator(".day").nth(0).getByRole("button", { name: "I can make Friday" }).getAttribute("aria-pressed"), "true", "the earlier answer counts as the day");
      await page.locator("#submit").click(); // Change my answer
      await page.locator(".day").nth(0).getByRole("button", { name: "I can make Friday" }).click();
      await page.locator("#submit").click();
      await page.getByText("Submitted as Edem. Your answer is saved.").waitFor();
      assert.match(await page.locator("#verdict h1").innerText(), /^Saturday$/);
      assert.deepEqual(await page.locator(".people .what li").allInnerTexts(), ["Sat 14 Nov"]);
      await page.getByRole("button", { name: "Make Saturday final" }).click();
      await page.locator("#verdict").getByText("Decided:").waitFor();
      assert.match(await page.locator("#verdict h1").innerText(), /Decided: Saturday$/);
      await shot(page, "look-4-allday");
      await page.getByRole("radio", { name: "Suggested start times" }).click();
      const tagsNow = await page.locator(".time-tags li").evaluateAll((els) => els.map((e) => e.firstChild.textContent));
      assert.deepEqual(tagsNow, ["10:30", "20:00"], "switching back offers the same times");
      ok("[desktop] “All day”: days only, earlier answers count as the day, a whole day can be made final");

      // The today page: Picnic is decided for Saturday, and today is Wednesday: “NEM”, in red.
      await page.locator("#todayOn").check();
      await page.locator("#todayText").fill("Lesz-e ma társas?");
      await page.locator("#todayLang").selectOption("hu");
      await page.locator("#shareTitle").fill("Csirke, itt az idő!");
      await page.getByRole("button", { name: "Save settings" }).click();
      await page.getByText("Saved.", { exact: true }).waitFor();
      const todayUrl = await page.locator("#todayLink").getAttribute("href");
      // What Messenger and the like read: the page's HTML, before any script runs, signed out.
      const raw = (path) => fetch(url + path).then((r) => r.text());
      const pollHtml = await raw(todayUrl.replace(/\/today$/, ""));
      assert.match(pollHtml, /<title>Csirke, itt az idő!<\/title>/);
      assert.match(pollHtml, /<meta property="og:title" content="Csirke, itt az idő!">/);
      assert.match(pollHtml, /<link rel="icon" href="data:image\/svg\+xml,[^"]*%F0%9F%8E%B2/, "the die, before any script runs");
      assert.doesNotMatch(pollHtml, /amy@example|Edem/, "nothing else about the poll");
      assert.match(await raw(todayUrl), /<meta property="og:title" content="Lesz-e ma társas\?">/, "the today page: the question by default");
      assert.match(await raw("/p/nothing-zzzzzz"), /<title>Polls<\/title>/, "unknown poll: the general title");
      assert.match(todayUrl, /^\/p\/picnic-\w+\/today$/);
      await page.goto(url + todayUrl);
      await page.locator("#todayAnswer").waitFor();
      assert.equal(await page.title(), "Lesz-e ma társas?");
      assert.equal(await page.locator(".today-view h1").innerText(), "LESZ-E MA TÁRSAS?");
      assert.equal(await page.locator(".today-date").innerText(), "2026. november 11.", "no: no time");
      assert.equal(await page.locator("#todayAnswer").innerText(), "NEM");
      assert.equal(await page.locator("#todayAnswer").evaluate((el) => getComputedStyle(el).color), "rgb(215, 25, 32)", "red");
      assert.equal(await page.locator(".top").isVisible(), false, "nothing but the question, the date and the answer");
      await shot(page, "today-no");
      await page.locator(".today-view h1 a").click();
      await page.waitForURL(/\/p\/picnic-\w+$/);
      // …and back again from the poll, also as a member sees it.
      await page.locator("#viewAsSelect").selectOption("member");
      await page.getByText("You are seeing this poll as a member sees it.").waitFor();
      assert.equal(await page.locator("#todayPageLink").innerText(), "Lesz-e ma társas? →");
      await page.locator("#todayPageLink").click();
      await page.locator("#todayAnswer").waitFor();
      await page.goBack();
      await page.locator("#viewAsSelect").selectOption("admin");
      await page.locator("#adminLink").waitFor();

      // A poll decided for today, in English: “YES”, in green.
      const made = await post(page, { action: "createPoll", name: "Tonight", cadence: 0, dates: ["2026-11-11"] });
      await post(page, { action: "finalize", pollId: made.json.pollId, round: 0, date: "2026-11-11", time: "20:00" });
      await post(page, { action: "updatePoll", pollId: made.json.pollId, todayPage: { enabled: true, text: "Is it on tonight?", lang: "en" } });
      await page.goto(`${url}${made.json.url}/today`);
      await page.locator("#todayAnswer").waitFor();
      assert.equal(await page.locator(".today-date").innerText(), "11 November 2026, 20:00", "the start time next to the date");
      assert.equal(await page.locator("#todayAnswer").innerText(), "YES");
      assert.equal(await page.locator("#todayAnswer").evaluate((el) => getComputedStyle(el).color), "rgb(31, 157, 85)", "green");
      assert.equal(await page.locator("#todayNote").count(), 0, "decided: the time is set, no note");
      await shot(page, "today-yes");

      // Undecided, but both leading times are today: “YES*”, and a note to check the poll.
      const maybe = await post(page, { action: "createPoll", name: "Maybe", cadence: 0, dates: ["2026-11-11"] });
      await post(page, { action: "updatePoll", pollId: maybe.json.pollId, todayPage: { enabled: true, text: "Is it on tonight?", lang: "en" } });
      await page.goto(url + maybe.json.url);
      await page.locator(".day").nth(0).getByRole("button", { name: "19:00" }).click();
      await page.locator(".day").nth(0).getByRole("button", { name: "20:00" }).click();
      await page.locator("#submit").click();
      await page.getByText("Submitted as Edem. Your answer is saved.").waitFor();
      await page.goto(`${url}${maybe.json.url}/today`);
      await page.locator("#todayAnswer").waitFor();
      assert.equal(await page.locator("#todayAnswer").innerText(), "YES*");
      assert.equal(await page.locator("#todayAnswer").evaluate((el) => getComputedStyle(el).color), "rgb(217, 164, 0)", "yellow: the time is open");
      assert.equal(await page.locator(".today-date").innerText(), "11 November 2026, 19:00 or 20:00", "the times still tied");
      assert.equal(await page.locator("#todayNote").innerText(), "* The time isn't settled yet. Check the poll for details.");
      assert.equal(await page.locator("#todayNote a").getAttribute("href"), maybe.json.url);
      await shot(page, "today-maybe");

      // Signed out: the sign-in screen first, then back to the today page.
      const fresh = await newContext({ viewport: { width: 1280, height: 900 } });
      const other = await fresh.newPage();
      await other.goto(`${url}${made.json.url}/today`);
      await google(other, ADMIN_ID, "Edem");
      await other.locator("#todayAnswer").waitFor();
      assert.match(other.url(), /\/today$/);
      await fresh.close();
      ok("[desktop] the today page: the question (a link to the poll), the date in its language, a red NEM, a green YES, or YES* with a note when the leading day's time is open; sign-in first when signed out");
    } catch (err) {
      await page.screenshot({ path: join(tmpdir(), "poll-browser-look.png"), fullPage: true }).catch(() => {});
      console.error("[look] failed; screenshot:", join(tmpdir(), "poll-browser-look.png"));
      throw err;
    } finally {
      await context.close();
      child.kill();
    }
  }

  // ---------- human-check journeys (always with the stand-in, so the box shows on cue) ----------
  // The happy path is: sign in with Google, pick evenings, submit.
  {
    const { child, url } = await startServer(port++, "journeys", { stub: true });
    const adminCtx = await newContext({}, { stubWidget: true });
    const adminPage = await adminCtx.newPage();
    await signIn(adminPage, url, ADMIN_ID, "Edem");
    const created = await post(adminPage, { action: "createPoll", name: "Journeys", cadence: 1,
      dates: ["2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"] });
    const pollUrl = url + created.json.url;
    let account = 0;
    // A member's page whose human checks follow the plan (pass, interactive or fail).
    const open = async (plan = [], viewport = { width: 375, height: 812 }, { block = false, wait = 0 } = {}) => {
      const context = await newContext({ viewport, hasTouch: viewport.width < 768 }, { stubWidget: true });
      const first = await context.newPage();
      const name = `Person ${++account}`;
      await post(adminPage, { action: "allow", pollId: created.json.pollId, emails: `journey-${account}@example.com` });
      await signIn(first, url, `journey-${account}`, name);
      await first.close();
      if (block) await context.route("https://challenges.cloudflare.com/**", (route) => route.abort());
      const page = await context.newPage();
      await page.addInitScript(([p, w]) => { window.__humanPlan = p; if (w) window.__humanWaitMs = w; }, [plan, wait]);
      page.on("dialog", (d) => d.accept());
      await page.goto(pollUrl);
      await page.locator("#verdict h1").waitFor();
      return { context, page, name };
    };
    const humanNote = (page) => page.locator("#humanNote").innerText();
    const box = (page) => page.locator("#human .fake-turnstile");
    const pick = (page) => page.locator(".day").nth(2).getByRole("button", { name: "20:00" }).click();
    const saved = (page) => page.evaluate((id) => fetch(`/api/poll?view=poll&id=${id}`).then((r) => r.json()).then((j) => Object.values(j.poll.rounds[0].responses)), created.json.pollId);
    let ctx;
    try {
      // 1. Happy path on a phone: the check passes unseen; nothing pops up afterwards.
      ctx = await open();
      let { page } = ctx;
      await pick(page);
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      const checks = await page.evaluate(() => window.__humanChecks);
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => window.__humanChecks), checks, "no new check starts after a successful submit");
      assert.equal(await box(page).count(), 0);
      assert.equal(await humanNote(page), "");
      ok("[journey] happy path: signed in, pick an evening, submit; the check stays out of sight, and nothing pops up after submitting");

      // 2. A box after clicking (here: clearing): the request waits, then goes through by itself.
      await page.evaluate(() => { window.__humanPlan = ["interactive"]; });
      await page.getByRole("button", { name: "Clear my answers for this week" }).click();
      await box(page).waitFor();
      assert.match(await humanNote(page), /Tick the box below to confirm you are human\. Your request goes through straight after/);
      assert.ok(await page.getByRole("button", { name: "Clear my answers for this week" }).isDisabled());
      assert.equal((await saved(page)).filter((r) => r.mine).length, 1, "nothing sent yet");
      await box(page).locator("input").click();
      await page.getByRole("heading", { name: "No evening picked yet" }).waitFor();
      assert.equal((await saved(page)).filter((r) => r.mine).length, 0, "cleared after ticking, without a second click");
      ok("[journey] a box after clicking: the request waits for the tick, then goes through by itself");
      await ctx.context.close();

      // 3. A box while picking: Submit is off until it is ticked.
      ctx = await open(["interactive"]);
      page = ctx.page;
      await box(page).waitFor();
      await pick(page);
      assert.ok(await page.locator("#submit").isDisabled());
      assert.match(await humanNote(page), /Tick the box below to confirm you are human, then submit/);
      await box(page).locator("input").click();
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      ok("[journey] a box while picking: Submit stays off until it is ticked, then submitting works");
      await ctx.context.close();

      // 4. A failed check asks again; what was picked is kept.
      ctx = await open(["fail", "interactive"]);
      page = ctx.page;
      await pick(page);
      await page.getByText("The human check did not pass. It will ask again below.").waitFor();
      assert.ok(await page.locator("#submit").isDisabled());
      await box(page).waitFor();
      assert.equal(await page.locator(".day").nth(2).getByRole("button", { name: "20:00" }).getAttribute("aria-pressed"), "true");
      await box(page).locator("input").click();
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      ok("[journey] a failed check shows the box again; after ticking it, the same answer submits");
      await ctx.context.close();

      // 5. A check that keeps failing says to reload, and Submit stays off.
      ctx = await open(["fail", "fail", "fail", "fail"]);
      page = ctx.page;
      await page.getByText("The human check keeps failing. Reload the page and try again.").waitFor({ timeout: 15000 });
      await pick(page);
      assert.ok(await page.locator("#submit").isDisabled());
      ok("[journey] a check that keeps failing says to reload; Submit stays off");
      await ctx.context.close();

      // 6. The widget never loads (blocked): submitting explains why, and keeps the answer.
      ctx = await open([], undefined, { block: true, wait: 1500 });
      page = ctx.page;
      await pick(page);
      await page.locator("#submit").click();
      await page.getByText("The human check did not load.").waitFor();
      assert.ok(await page.locator("#submit").isEnabled());
      assert.equal(await page.locator(".day").nth(2).getByRole("button", { name: "20:00" }).getAttribute("aria-pressed"), "true");
      ok("[journey] a blocked check: submitting says why after a short wait and keeps the answer");
      await ctx.context.close();

      // 7. "Can't make this week", on a desktop.
      ctx = await open([], { width: 1280, height: 900 });
      page = ctx.page;
      await page.locator(".day").nth(2).getByRole("button", { name: "19:00" }).click();
      const awayChip = page.getByRole("button", { name: "Can't make this week" });
      await awayChip.click();
      assert.equal(await page.locator(".day").nth(2).getByRole("button", { name: "19:00" }).getAttribute("aria-pressed"), "false");
      const last = await page.locator(".day:not(.away-card)").last().boundingBox();
      const card = await page.locator(".away-card").boundingBox();
      assert.ok(card.x > last.x && Math.abs(card.y - last.y) < 4, "the card sits next to the last day");
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      assert.match(await page.locator("#results .away-list").innerText(), new RegExp(`Can't make this week: .*${ctx.name}`));
      ok("[journey] “Can't make this week”: next to the last day, clears evenings, shown in results");
      await ctx.context.close();
    } finally {
      await ctx?.context.close().catch(() => {});
      await adminCtx.close();
      child.kill();
    }
  }
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.log("\nall", n, "browser checks passed");
