// Browser walkthrough: the whole page on a phone, a tablet and a desktop, against the
// local dev server. Needs Playwright and a Chromium:
//   npm install --no-save playwright@1.63.0 && npx playwright install chromium
//   npm run test:browser
// CHROME_PATH=/path/to/chrome uses an installed Chrome instead of Playwright's Chromium.
//
// Signing in with Google: real Google cannot be driven by a test, so Google's button script
// is swapped for a stand-in that hands the page an ID token signed with a key made here,
// and the server checks it against that key (GOOGLE_JWKS_URL). Everything after the token
// (signature, issuer, audience, expiry, the session cookie) is the real code.
//
// The human check uses Cloudflare Turnstile's public test keys, which always pass (or,
// for one check, always fail). Where Cloudflare cannot be reached, TURNSTILE_STUB=1 swaps
// in a stand-in for Cloudflare's widget script and its siteverify endpoint.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { accountKey } from "../src/session.mjs";

// Made-up settings; the real ones live only in Netlify.
const PW = "browser-test-password";
const SECRET = "browser-test-session-secret";
const CLIENT_ID = "browser-test.apps.googleusercontent.com";
const OWNER_ID = "owner-google-id";
const NOW = "2026-11-11T10:00:00Z"; // a Wednesday: Mon 9 and Tue 10 Nov have passed
const VERSION = readFileSync("VERSION", "utf8").trim();
const scratch = mkdtempSync(join(tmpdir(), "poll-browser-"));
// Cloudflare's documented dummy keys (public, not secrets): "1x…" always passes, "2x…" always fails.
const TEST_SITE_KEY = "1x00000000000000000000AA";
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const FAIL_SECRET = "2x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const STUB = process.env.TURNSTILE_STUB === "1";
let n = 0;
const ok = (name) => console.log("ok", ++n, name);

// ---------- a stand-in for Google ----------
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
// An ID token like Google's, for a made-up account.
function googleToken(sub, name) {
  const t = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const body = b64({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub, name, email: `${sub}@example.com`, iat: t, exp: t + 3600 });
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url")}`;
}
// Google's button script, replaced: a button that signs in as window.__googleAccount.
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
const useFakeGoogle = (context) => context.route("https://accounts.google.com/gsi/client", (route) =>
  route.fulfill({ contentType: "text/javascript", body: fakeGoogle }));

// ---------- a stand-in for Cloudflare, and Google's public keys ----------
// A siteverify that behaves like the test keys, and a widget script that hands out the
// dummy token. The walkthrough uses it only with TURNSTILE_STUB=1; the human-check journeys
// always use it, because only a stand-in can be told to show its box or to fail on cue.
let verifyUrl = "";
let jwksUrl = "";
{
  const stub = http.createServer(async (req, res) => {
    if (req.url === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ keys: [jwk] }));
    }
    let raw = "";
    for await (const c of req) raw += c;
    const form = new URLSearchParams(raw);
    const success = form.get("secret") === PASS_SECRET && form.get("response") === DUMMY_TOKEN;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(success ? { success } : { success, "error-codes": ["invalid-input-response"] }));
  });
  await new Promise((r) => stub.listen(0, r));
  stub.unref();
  verifyUrl = `http://localhost:${stub.address().port}/siteverify`;
  jwksUrl = `http://localhost:${stub.address().port}/jwks`;
}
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


// Starts the dev server with its own empty data file; resolves with its address.
function startServer(port, label, secret = PASS_SECRET, stub = STUB) {
  const child = spawn(process.execPath, ["dev-server.mjs"], {
    env: { ...process.env, PORT: String(port), POLL_PASSWORD: PW, FAKE_NOW: NOW,
      POLL_TZ: "Europe/Budapest", DATA_FILE: join(scratch, label, "polls.json"),
      SESSION_SECRET: SECRET, GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_JWKS_URL: jwksUrl,
      POLL_OWNER_KEYS: accountKey(OWNER_ID, SECRET),
      TURNSTILE_SITE_KEY: TEST_SITE_KEY, TURNSTILE_SECRET_KEY: secret,
      ...(stub ? { TURNSTILE_VERIFY_URL: verifyUrl } : {}) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("http://") && resolve({ child, url: `http://localhost:${port}` }));
    child.on("exit", (code) => reject(new Error(`dev server exited with ${code}`)));
  });
}

async function newContext(options = {}, { stubWidget = STUB } = {}) {
  const context = await browser.newContext(options);
  await useFakeGoogle(context);
  if (stubWidget) await useFakeWidget(context);
  return context;
}
// Clicks Google's (stand-in) button as the given account.
async function google(page, sub, name) {
  await page.evaluate((t) => { window.__googleToken = t; }, googleToken(sub, name));
  await page.locator("#gsi .fake-google").click();
}
// The happy sign-in: Google, then the password, then "Open the poll".
async function signIn(page, url, sub, name) {
  await page.goto(url);
  await page.locator("#gsi .fake-google").waitFor();
  await page.locator("#password").fill(PW);
  await google(page, sub, name); // with the password already in, this goes straight on
  await page.locator("#accountName").getByText(name).waitFor();
}
const api = (page) => page.evaluate(() => fetch("/api/poll").then(async (r) => ({ status: r.status, json: await r.json() })));

const sizes = [
  { label: "phone", width: 375, height: 812, scheme: "dark", columns: 1, touch: true },
  { label: "tablet", width: 768, height: 1024, scheme: "light", columns: 2, touch: true },
  { label: "desktop", width: 1280, height: 900, scheme: "dark", columns: 8, touch: false },
];

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
let port = 8890;
try {
  for (const size of sizes) {
    const { child, url } = await startServer(port++, size.label);
    const view = { viewport: { width: size.width, height: size.height }, colorScheme: size.scheme, hasTouch: size.touch };
    const context = await newContext(view);
    const page = await context.newPage();
    page.on("dialog", (d) => d.accept()); // "Remove …'s answer?"
    const note = () => page.locator("#barNote").innerText();
    const answers = () => page.locator(".people > ul > li").count();
    const tag = `[${size.label} ${size.width}px ${size.scheme}]`;
    const extra = [];
    try {
      // ---- the sign-in screen: nothing about the poll without Google AND the password
      await page.goto(url);
      await page.getByRole("heading", { name: "Sign in to see the poll" }).waitFor();
      assert.equal(await page.locator("footer > span").innerText(), `Version ${VERSION}`);
      assert.ok(await page.locator("#answer").isHidden());
      assert.equal(await page.locator("#verdict").innerText(), "");
      let res = await api(page);
      assert.equal(res.status, 401);
      assert.equal(res.json.polls, undefined, "the server sends no poll data");
      assert.equal(await page.locator("#password").getAttribute("type"), "password");
      await page.getByRole("button", { name: "Show password" }).click();
      assert.equal(await page.locator("#password").getAttribute("type"), "text");
      await page.getByRole("button", { name: "Hide password" }).click();
      assert.equal(await page.locator("#password").getAttribute("type"), "password");
      await page.locator("#password").fill(PW);
      await page.getByRole("button", { name: "Open the poll" }).click();
      await page.locator("#gateNote").getByText("First sign in with Google, with the button above.").waitFor();
      await page.locator("#password").fill("");
      await google(page, "ana-id", "Ana");
      await page.getByText("Signed in with Google as Ana.").waitFor();
      await page.getByRole("button", { name: "Open the poll" }).click();
      await page.locator("#gateNote").getByText("Enter the poll's password.").waitFor();
      assert.equal((await api(page)).status, 401, "Google alone shows nothing");
      await page.locator("#password").fill("not-it");
      await page.getByRole("button", { name: "Open the poll" }).click();
      await page.locator("#gateNote").getByText("Wrong password. 2 tries left before a 15-minute wait.").waitFor();
      assert.equal((await api(page)).status, 401, "a wrong password shows nothing");
      ok(`${tag} sign-in screen: masked password with Show/Hide; Google alone, the password alone or a wrong one shows nothing`);

      await page.locator("#password").fill(PW);
      await page.getByRole("button", { name: "Open the poll" }).click();
      await page.locator("#accountName").getByText("Ana").waitFor();
      await page.getByRole("heading", { name: "No poll for this week yet" }).waitFor();
      assert.ok(await page.locator("#gate").isHidden());
      assert.doesNotMatch(await page.locator("main").innerText(), /\b(null|undefined)\b/, "no stray null under Create poll");
      const cookies = await context.cookies();
      const session = cookies.find((c) => c.name === "recnight_session");
      assert.ok(session && session.httpOnly && session.secure && session.sameSite === "Strict" && session.expires === -1,
        "an HttpOnly, Secure, SameSite=Strict browser-session cookie");
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), "{}", "nothing kept in the browser's storage");
      ok(`${tag} Google plus the right password opens the poll, with a session cookie only`);

      // ---- the poll
      await page.getByRole("button", { name: /Create poll for 9–15 Nov/ }).click();
      await page.locator(".day").nth(6).waitFor();
      assert.equal(await page.locator(".day:not(.away-card)").count(), 7);
      const cards = await page.locator(".day").evaluateAll((els) => els.map((e) => e.innerText.split("\n")[0]));
      assert.equal(cards[6], "Sun");
      assert.equal(cards[7], "Whole week", "“Can't make this week” comes right after Sunday");
      assert.match(await page.locator("#answeringAs").innerText(), /^Answering as Ana$/);
      ok(`${tag} creates this week's poll: seven days, then “Can't make this week”; answering as Ana`);

      const xs = await page.locator(".day").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
      assert.equal(new Set(xs).size, size.columns, `day columns: ${xs}`);
      assert.ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), "no sideways scrolling");
      ok(`${tag} ${size.columns} column(s), nothing wider than the screen`);

      const day = (i) => page.locator(".day").nth(i);
      for (const i of [0, 1]) {
        assert.match(await day(i).innerText(), /Passed/);
        assert.ok(await day(i).getByRole("button", { name: "19:00" }).isDisabled());
      }
      assert.match(await day(2).innerText(), /Today/);
      assert.ok(await day(2).getByRole("button", { name: "19:00" }).isEnabled());
      ok(`${tag} past days are shown but cannot be picked; today is marked`);

      // Wednesday 19:00, Thursday at a free-choice 21:30
      await page.locator("#submit").click();
      assert.match(await note(), /Pick at least one evening/);
      await day(2).getByRole("button", { name: "19:00" }).click();
      await day(3).getByRole("button", { name: "Other time" }).click();
      await day(3).getByLabel("Hour").selectOption("21");
      await day(3).getByLabel("Minutes").selectOption("30");
      if (size.scheme === "dark") {
        const rgb = await day(3).getByLabel("Hour").evaluate((el) => getComputedStyle(el).color.match(/\d+/g).map(Number));
        assert.ok(rgb.every((c) => c > 200), `time list text is near-white in dark mode: ${rgb}`);
      }
      await page.locator("#submit").click();
      await page.getByText("Submitted as Ana. Your answer is saved.").waitFor();
      assert.equal(await answers(), 1);
      assert.deepEqual(await page.locator(".people .what li").allInnerTexts(), ["Wed 11 Nov, 19:00", "Thu 12 Nov, 21:30"]);
      assert.match(await page.locator(".people .who").innerText(), /Ana \(you\)/);
      assert.match(await page.locator("#results").innerText(), /Results so far/);
      assert.match(await page.locator("#verdict h1").innerText(), /Wednesday 19:00 or Thursday 21:30/);
      assert.deepEqual(await page.locator("#verdict mark.custom-time").allInnerTexts(), ["21:30"], "headline highlights 21:30 only");
      assert.deepEqual(await page.locator("#results mark.custom-time").allInnerTexts(), ["21:30"], "results highlight 21:30 only");
      assert.deepEqual(await page.locator(".people mark.custom-time").allInnerTexts(), ["21:30"], "answers highlight 21:30 only");
      const formBottom = (await page.locator("#answer").boundingBox()).y;
      assert.ok((await page.locator("#results").boundingBox()).y > formBottom, "results come after the form");
      assert.doesNotMatch(await page.locator("main").innerText(), /\b(null|undefined)\b/, "no stray null or undefined on the page");
      ok(`${tag} happy path: evenings, submit; results and the answer (one option per line) appear; 21:30 is highlighted`);

      await page.getByRole("button", { name: "Clear my answers for this week" }).click();
      await page.getByRole("heading", { name: "No evening picked yet" }).waitFor();
      assert.equal(await answers(), 0);
      assert.ok(await page.getByRole("button", { name: "Clear my answers for this week" }).isHidden());
      ok(`${tag} “Clear my answers for this week” removes your answer`);

      if (size.label === "desktop") {
        // ---- whose answer is whose: Ana, Ben and the owner
        await day(4).getByRole("button", { name: "20:00" }).click();
        await page.locator("#submit").click();
        await page.getByText("Submitted as Ana. Your answer is saved.").waitFor();

        const benCtx = await newContext(view);
        extra.push(benCtx);
        const ben = await benCtx.newPage();
        ben.on("dialog", (d) => d.accept());
        await signIn(ben, url, "ben-id", "Ben");
        await ben.locator(".people").getByText("Ana").waitFor();
        assert.equal(await ben.getByRole("button", { name: "Edit Ana's answer" }).count(), 0, "no Edit on others' answers");
        assert.equal(await ben.getByRole("button", { name: "Remove Ana's answer" }).count(), 0, "no Remove on others' answers");
        await ben.locator(".day").nth(5).getByRole("button", { name: "19:00" }).click();
        await ben.locator("#submit").click();
        await ben.getByText("Submitted as Ben. Your answer is saved.").waitFor();
        assert.equal(await ben.getByRole("button", { name: "Edit Ben's answer" }).count(), 1);
        ok(`${tag} others see your answer but get no Edit or Remove for it`);

        const ownerCtx = await newContext(view);
        extra.push(ownerCtx);
        const owner = await ownerCtx.newPage();
        owner.on("dialog", (d) => d.accept());
        await signIn(owner, url, OWNER_ID, "Edem");
        assert.match(await owner.locator("#accountName").innerText(), /Edem \(owner\)/);
        await owner.getByRole("button", { name: "Edit Ana's answer" }).click();
        assert.match(await owner.locator("#answeringAs").innerText(), /Changing Ana's answer/);
        await owner.getByRole("button", { name: "Can't make this week" }).click();
        await owner.locator("#submit").click();
        await owner.getByText("Saved Ana's answer.").waitFor();
        const anas = owner.locator(".people > ul > li").filter({ has: owner.locator(".who", { hasText: "Ana" }) });
        assert.deepEqual(await anas.locator(".what li").allInnerTexts(), ["Can't make this week"]);
        await owner.getByRole("button", { name: "Remove Ben's answer" }).click();
        await owner.locator(".people").getByText("Ben").waitFor({ state: "detached" });
        assert.equal(await owner.getByRole("button", { name: "Clear my answers for this week" }).isHidden(), true, "the owner has no answer of their own yet");
        ok(`${tag} the owner can change and remove anyone's answer`);

        // ---- signing out
        await page.reload();
        await page.locator("#accountName").getByText("Ana").waitFor();
        assert.match(await page.locator(".people").innerText(), /Can't make this week/, "Ana sees the owner's change");
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.getByRole("heading", { name: "Sign in to see the poll" }).waitFor();
        assert.equal((await api(page)).status, 401);
        ok(`${tag} signing out goes back to the sign-in screen and shows nothing`);

        // ---- three wrong passwords time the connection out
        const guessCtx = await newContext(view);
        extra.push(guessCtx);
        const guess = await guessCtx.newPage();
        await guess.goto(url);
        await guess.locator("#gsi .fake-google").waitFor();
        await google(guess, "guess-id", "Guesser");
        for (const [i, text] of [[1, "2 tries left before a 15-minute wait"], [2, "1 try left before a 15-minute wait"], [3, "Wrong password, 3 times in a row. Try again in 15 minutes."]]) {
          await guess.locator("#password").fill(`guess-${i}`);
          await guess.getByRole("button", { name: "Open the poll" }).click();
          await guess.locator("#gateNote").getByText(text).waitFor();
        }
        await guess.locator("#password").fill(PW);
        await guess.getByRole("button", { name: "Open the poll" }).click();
        await guess.locator("#gateNote").getByText("Too many wrong passwords. Try again in 15 minutes.").waitFor();
        assert.equal((await api(guess)).status, 401);
        ok(`${tag} three wrong passwords time the visitor out, even for the right one`);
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

  // A human check that fails at sign-in: nothing opens, and the page says why.
  {
    const { child, url } = await startServer(port++, "not-human", FAIL_SECRET);
    const context = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto(url);
      await page.locator("#gsi .fake-google").waitFor();
      await page.locator("#password").fill(PW);
      await google(page, "robot-id", "Robot");
      await page.locator("#gateNote").getByText("Could not confirm you are human.").waitFor();
      assert.equal((await api(page)).status, 401);
      assert.ok(await page.locator("#gate").isVisible());
      ok("[desktop] a failed human check at sign-in opens nothing and says why");
    } finally {
      await context.close();
      child.kill();
    }
  }

  // ---------- human-check journeys (always with the stand-in, so the box shows on cue) ----------
  // The happy path is: sign in with Google and the password, pick evenings, submit.
  {
    const { child, url } = await startServer(port++, "journeys", PASS_SECRET, true);
    let account = 0;
    // A signed-in page whose human checks follow the plan (pass, interactive or fail).
    const open = async (plan = [], viewport = { width: 375, height: 812 }, { block = false, wait = 0 } = {}) => {
      const context = await newContext({ viewport, hasTouch: viewport.width < 768 }, { stubWidget: true });
      const first = await context.newPage();
      await signIn(first, url, `journey-${++account}`, `Person ${account}`);
      await first.close();
      if (block) await context.route("https://challenges.cloudflare.com/**", (route) => route.abort());
      const page = await context.newPage();
      await page.addInitScript(([p, w]) => { window.__humanPlan = p; if (w) window.__humanWaitMs = w; }, [plan, wait]);
      page.on("dialog", (d) => d.accept());
      await page.goto(url);
      await page.locator("#verdict h1").waitFor();
      return { context, page, name: `Person ${account}` };
    };
    const humanNote = (page) => page.locator("#humanNote").innerText();
    const box = (page) => page.locator("#human .fake-turnstile");
    const pick = (page) => page.locator(".day").nth(4).getByRole("button", { name: "20:00" }).click();
    const saved = (page) => page.evaluate(() => fetch("/api/poll").then((r) => r.json()).then((j) => Object.values(j.polls["2026-11-09"]?.responses || {})));
    let ctx;
    try {
      // 1. Happy path on a phone: the check passes unseen; nothing pops up afterwards.
      ctx = await open();
      let { page } = ctx;
      await page.getByRole("button", { name: /Create poll for 9–15 Nov/ }).click();
      await page.locator(".day").nth(4).waitFor();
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

      // 2. Cloudflare asks for a click after clicking (here: clearing): the request waits, then goes through by itself.
      await page.evaluate(() => { window.__humanPlan = ["interactive"]; });
      await page.getByRole("button", { name: "Clear my answers for this week" }).click();
      await box(page).waitFor();
      assert.match(await humanNote(page), /Tick the box below to confirm you are human\. Your request goes through straight after/);
      assert.ok(await page.getByRole("button", { name: "Clear my answers for this week" }).isDisabled(), "the page waits while the box is up");
      assert.equal((await saved(page)).length, 1, "nothing sent yet");
      await box(page).locator("input").click();
      await page.getByRole("heading", { name: "No evening picked yet" }).waitFor();
      assert.equal((await saved(page)).length, 0, "cleared after ticking, without a second click");
      assert.equal(await humanNote(page), "");
      ok("[journey] a box after clicking: the request waits for the tick, then goes through by itself");
      await ctx.context.close();

      // 3. Cloudflare asks for a click while picking: Submit is off until it is ticked.
      ctx = await open(["interactive"]);
      page = ctx.page;
      await box(page).waitFor();
      await pick(page);
      assert.ok(await page.locator("#submit").isDisabled(), "cannot submit while the box is up");
      assert.match(await humanNote(page), /Tick the box below to confirm you are human, then submit/);
      await box(page).locator("input").click();
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      assert.equal(await humanNote(page), "");
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      ok("[journey] a box while picking: Submit stays off until it is ticked, then submitting works");
      await ctx.context.close();

      // 4. A failed check asks again; the evenings picked so far are kept.
      ctx = await open(["fail", "interactive"]);
      page = ctx.page;
      await pick(page);
      await page.getByText("The human check did not pass. It will ask again below.").waitFor();
      assert.ok(await page.locator("#submit").isDisabled());
      await box(page).waitFor();
      assert.equal(await page.locator(".day").nth(4).getByRole("button", { name: "20:00" }).getAttribute("aria-pressed"), "true", "nothing picked is lost");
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

      // 6. The widget never loads (blocked): submitting explains why instead of hanging, and keeps the answer.
      ctx = await open([], undefined, { block: true, wait: 1500 });
      page = ctx.page;
      await pick(page);
      await page.locator("#submit").click();
      await page.getByText("The human check did not load.").waitFor();
      assert.ok(await page.locator("#submit").isEnabled(), "Submit works again");
      assert.equal(await page.locator(".day").nth(4).getByRole("button", { name: "20:00" }).getAttribute("aria-pressed"), "true");
      assert.ok(!(await saved(page)).some((r) => r.name === ctx.name));
      ok("[journey] a blocked check: submitting says why after a short wait and keeps the answer");
      await ctx.context.close();

      // 7. "Can't make this week", on a desktop.
      ctx = await open([], { width: 1280, height: 900 });
      page = ctx.page;
      await page.locator(".day").nth(4).getByRole("button", { name: "19:00" }).click();
      const awayChip = page.getByRole("button", { name: "Can't make this week" });
      await awayChip.click();
      assert.equal(await awayChip.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".day").nth(4).getByRole("button", { name: "19:00" }).getAttribute("aria-pressed"), "false", "ticking it clears the evenings");
      const sun = await page.locator(".day").nth(6).boundingBox();
      const card = await page.locator(".away-card").boundingBox();
      assert.ok(card.x > sun.x && Math.abs(card.y - sun.y) < 4, "the card sits next to Sunday");
      await page.locator("#submit").click();
      await page.getByText(`Submitted as ${ctx.name}. Your answer is saved.`).waitFor();
      const own = page.locator(".people > ul > li").filter({ has: page.locator(".who", { hasText: `${ctx.name} (you)` }) });
      assert.deepEqual(await own.locator(".what li").allInnerTexts(), ["Can't make this week"]);
      assert.match(await page.locator("#results .away-list").innerText(), new RegExp(`Can't make this week: .*${ctx.name}`));
      assert.equal((await saved(page)).find((r) => r.name === ctx.name).away, true);
      await page.locator("#submit").click(); // Change my answer
      await page.locator(".day").nth(5).getByRole("button", { name: "20:00" }).click();
      assert.equal(await awayChip.getAttribute("aria-pressed"), "false", "picking an evening undoes it");
      ok("[journey] “Can't make this week”: next to Sunday, clears and is cleared by evenings, shown in results and answers");
      await ctx.context.close();
    } finally {
      await ctx?.context.close().catch(() => {});
      child.kill();
    }
  }
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.log("\nall", n, "browser checks passed");
