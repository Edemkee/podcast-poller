// Browser walkthrough: the whole page on a phone, a tablet and a desktop, against the
// local dev server. Needs Playwright and a Chromium:
//   npm install --no-save playwright@1.63.0 && npx playwright install chromium
//   npm run test:browser
// CHROME_PATH=/path/to/chrome uses an installed Chrome instead of Playwright's Chromium.
// The human check uses Cloudflare Turnstile's public test keys, which always pass (or,
// for one check, always fail). Where Cloudflare cannot be reached, TURNSTILE_STUB=1 swaps
// in a stand-in for Cloudflare's widget script and its siteverify endpoint.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const PW = "browser-test-password"; // made up; the real one lives only in Netlify
const NOW = "2026-11-11T10:00:00Z"; // a Wednesday: Mon 9 and Tue 10 Nov have passed
const VERSION = readFileSync("VERSION", "utf8").trim();
const scratch = mkdtempSync(join(tmpdir(), "poll-browser-"));
// Cloudflare's documented dummy keys (public, not secrets): "1x…" always passes, "2x…" always fails.
const TEST_SITE_KEY = "1x00000000000000000000AA";
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const FAIL_SECRET = "2x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const STUB = process.env.TURNSTILE_STUB === "1";

// The stand-in for Cloudflare: a siteverify that behaves like the test keys, and a widget
// script that hands out the dummy token. The walkthrough uses it only with TURNSTILE_STUB=1;
// the human-check journeys below always use it, because only a stand-in can be told to
// show its box or to fail on cue.
let verifyUrl = "";
{
  const stub = http.createServer(async (req, res) => {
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
}
// Each check takes the next outcome from window.__humanPlan ("pass" when it is empty):
// "pass", "interactive" (shows a "Verify you are human" box to tick) or "fail".
// window.__humanChecks counts the checks started.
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
let n = 0;
const ok = (name) => console.log("ok", ++n, name);

// Starts the dev server with its own empty data file; resolves with its address.
function startServer(port, label, secret = PASS_SECRET, stub = STUB) {
  const child = spawn(process.execPath, ["dev-server.mjs"], {
    env: { ...process.env, PORT: String(port), POLL_PASSWORD: PW, FAKE_NOW: NOW,
      POLL_TZ: "Europe/Budapest", DATA_FILE: join(scratch, label, "polls.json"),
      TURNSTILE_SITE_KEY: TEST_SITE_KEY, TURNSTILE_SECRET_KEY: secret,
      ...(stub ? { TURNSTILE_VERIFY_URL: verifyUrl } : {}) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("http://") && resolve({ child, url: `http://localhost:${port}` }));
    child.on("exit", (code) => reject(new Error(`dev server exited with ${code}`)));
  });
}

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
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height }, colorScheme: size.scheme, hasTouch: size.touch,
    });
    if (STUB) await useFakeWidget(context);
    const page = await context.newPage();
    page.on("dialog", (d) => d.accept()); // "Remove …'s answer?"
    const note = () => page.locator("#barNote").innerText();
    const answers = () => page.locator(".people > ul > li").count();
    const tag = `[${size.label} ${size.width}px ${size.scheme}]`;
    try {
      await page.goto(url);
      await page.getByRole("heading", { name: "No poll for this week yet" }).waitFor();
      assert.equal(await page.locator("footer").innerText(), `Version ${VERSION}`);
      await page.getByRole("button", { name: /Create poll for 9–15 Nov/ }).click();
      await page.locator(".day").nth(6).waitFor();
      assert.equal(await page.locator(".day:not(.away-card)").count(), 7);
      const cards = await page.locator(".day").evaluateAll((els) => els.map((e) => e.innerText.split("\n")[0]));
      assert.equal(cards[6], "Sun");
      assert.equal(cards[7], "Whole week", "“Can't make this week” comes right after Sunday");
      ok(`${tag} creates this week's poll: seven days, then “Can't make this week”; footer shows ${VERSION}`);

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

      const nameBox = await page.locator("#name").boundingBox();
      const passBox = await page.locator("#password").boundingBox();
      assert.ok(passBox.x > nameBox.x + nameBox.width, "password box is to the right of the name box");
      assert.ok(Math.abs(passBox.y - nameBox.y) < 4, "on the same row");
      assert.equal(await page.locator("#password").getAttribute("type"), "password");
      await page.locator("#password").fill(PW);
      await page.getByRole("button", { name: "Show password" }).click();
      assert.equal(await page.locator("#password").getAttribute("type"), "text");
      await page.getByRole("button", { name: "Hide password" }).click();
      assert.equal(await page.locator("#password").getAttribute("type"), "password");
      await page.locator("#password").fill("");
      ok(`${tag} password box right of the name, masked, Show/Hide works`);

      // Wednesday 19:00, Thursday at a free-choice 21:30
      await day(2).getByRole("button", { name: "19:00" }).click();
      await day(3).getByRole("button", { name: "Other time" }).click();
      await day(3).getByLabel("Hour").selectOption("21");
      await day(3).getByLabel("Minutes").selectOption("30");
      if (size.scheme === "dark") {
        const rgb = await day(3).getByLabel("Hour").evaluate((el) => getComputedStyle(el).color.match(/\d+/g).map(Number));
        assert.ok(rgb.every((c) => c > 200), `time list text is near-white in dark mode: ${rgb}`);
      }
      await page.locator("#name").fill("Ana");
      await page.locator("#submit").click();
      assert.match(await note(), /Enter the password/);
      assert.equal(await page.evaluate(() => document.activeElement.id), "password");
      await page.locator("#password").fill("not-it");
      await page.locator("#submit").click();
      await page.getByText("Wrong password. Nothing was changed.").waitFor();
      assert.equal(await answers(), 0);
      ok(`${tag} submitting without or with a wrong password saves nothing`);

      await page.locator("#password").fill(PW);
      await page.locator("#submit").click();
      await page.getByText("Submitted as Ana. Your answer is saved.").waitFor();
      assert.equal(await answers(), 1);
      assert.deepEqual(await page.locator(".people .what li").allInnerTexts(), ["Wed 11 Nov, 19:00", "Thu 12 Nov, 21:30"]);
      assert.match(await page.locator("#results").innerText(), /Results so far/);
      assert.match(await page.locator("#verdict h1").innerText(), /Wednesday 19:00 or Thursday 21:30/);
      assert.deepEqual(await page.locator("#verdict mark.custom-time").allInnerTexts(), ["21:30"], "headline highlights 21:30 only");
      assert.deepEqual(await page.locator("#results mark.custom-time").allInnerTexts(), ["21:30"], "results highlight 21:30 only");
      assert.deepEqual(await page.locator(".people mark.custom-time").allInnerTexts(), ["21:30"], "answers highlight 21:30 only");
      assert.ok(await page.locator("#name").isDisabled(), "name locked after submitting");
      assert.ok(await page.locator("#password").isEnabled(), "password box still usable");
      const formBottom = (await page.locator("#answer").boundingBox()).y;
      assert.ok((await page.locator("#results").boundingBox()).y > formBottom, "results come after the form");
      ok(`${tag} right password saves; results and the answer (one option per line) appear; 21:30 is highlighted`);

      await page.locator("#password").fill("not-it");
      await page.getByRole("button", { name: "Remove Ana's answer" }).click();
      await page.getByText("Wrong password. Nothing was changed.").waitFor();
      assert.equal(await answers(), 1);
      await page.locator("#password").fill(PW);
      await page.getByRole("button", { name: "Remove Ana's answer" }).click();
      await page.getByRole("heading", { name: "No evening picked yet" }).waitFor();
      assert.equal(await answers(), 0);
      ok(`${tag} removing needs the password; with it the answer is gone`);

      if (size.label === "desktop") {
        await page.locator("#name").fill("Guesser");
        await day(4).getByRole("button", { name: "19:00" }).click();
        await page.locator("#password").fill("guess-1");
        await page.locator("#submit").click();
        await page.getByText("2 tries left before a 15-minute wait").waitFor();
        await page.locator("#password").fill("guess-2");
        await page.locator("#submit").click();
        await page.getByText("1 try left before a 15-minute wait").waitFor();
        await page.locator("#password").fill("guess-3");
        await page.locator("#submit").click();
        await page.getByText("Wrong password, 3 times in a row. Try again in 15 minutes.").waitFor();
        await page.locator("#password").fill(PW);
        await page.locator("#submit").click();
        await page.getByText("Too many wrong passwords. Try again in 15 minutes.").waitFor();
        assert.equal(await answers(), 0);
        ok(`${tag} three wrong passwords time the visitor out, even for the right one`);
      }
    } catch (err) {
      const shot = join(tmpdir(), `poll-browser-${size.label}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
      console.error(`${tag} failed; screenshot: ${shot}`);
      throw err;
    } finally {
      await context.close();
      child.kill();
    }
  }

  // A human check that fails: no poll is created, and the page says why.
  {
    const { child, url } = await startServer(port++, "not-human", FAIL_SECRET);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    if (STUB) await useFakeWidget(context);
    const page = await context.newPage();
    try {
      await page.goto(url);
      await page.getByRole("button", { name: /Create poll for 9–15 Nov/ }).click();
      await page.locator("#verdict").getByText("Could not confirm you are human.").waitFor();
      assert.equal(await page.locator("#answer").isHidden(), true, "no poll, so no answer form");
      assert.match(await page.locator("#verdict h1").innerText(), /No poll for this week yet/);
      const polls = await page.evaluate(() => fetch("/api/poll").then((r) => r.json()).then((j) => Object.keys(j.polls)));
      assert.deepEqual(polls, []);
      ok("[desktop] a failed human check creates no poll and says why under the button");
    } finally {
      await context.close();
      child.kill();
    }
  }

  // ---------- human-check journeys (always with the stand-in, so the box shows on cue) ----------
  // The happy path is: pick a name, enter the password, pick evenings, submit.
  {
    const { child, url } = await startServer(port++, "journeys", PASS_SECRET, true);
    const open = async (plan = [], viewport = { width: 375, height: 812 }, extra = {}) => {
      const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768, ...extra });
      await useFakeWidget(context);
      await context.addInitScript(([p, wait]) => { window.__humanPlan = p; if (wait) window.__humanWaitMs = wait; }, [plan, extra.wait || 0]);
      const page = await context.newPage();
      page.on("dialog", (d) => d.accept());
      await page.goto(url);
      await page.locator("#verdict h1").waitFor();
      return { context, page };
    };
    const humanNote = (page) => page.locator("#humanNote").innerText();
    const box = (page) => page.locator("#human .fake-turnstile");
    const pickAndFill = async (page, name) => {
      await page.locator("#name").fill(name);
      await page.locator("#password").fill(PW);
      await page.locator(".day").nth(4).getByRole("button", { name: "20:00" }).click();
    };
    const saved = (page) => page.evaluate(() => fetch("/api/poll").then((r) => r.json()).then((j) => Object.values(j.polls["2026-11-09"]?.responses || {})));
    let ctx;
    try {
      // 1. Happy path on a phone: the check passes unseen; nothing pops up afterwards.
      ctx = await open();
      let { page } = ctx;
      await page.getByRole("button", { name: /Create poll for 9–15 Nov/ }).click();
      await page.locator("#name").waitFor();
      await pickAndFill(page, "Happy");
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      const checks = await page.evaluate(() => window.__humanChecks);
      await page.locator("#submit").click();
      await page.getByText("Submitted as Happy. Your answer is saved.").waitFor();
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => window.__humanChecks), checks, "no new check starts after a successful submit");
      assert.equal(await box(page).count(), 0);
      assert.equal(await humanNote(page), "");
      ok("[journey] happy path: name, password, evening, submit; the check stays out of sight, and nothing pops up after submitting");

      // 2. Cloudflare asks for a click after submitting (here: removing): the request waits, then goes through by itself.
      await page.evaluate(() => { window.__humanPlan = ["interactive"]; });
      await page.getByRole("button", { name: "Remove Happy's answer" }).click();
      await box(page).waitFor();
      assert.match(await humanNote(page), /Tick the box below to confirm you are human\. Your request goes through straight after/);
      assert.ok(await page.getByRole("button", { name: "Remove Happy's answer" }).isDisabled(), "the page waits while the box is up");
      assert.equal((await saved(page)).length, 1, "nothing sent yet");
      await box(page).locator("input").click();
      await page.getByRole("heading", { name: "No evening picked yet" }).waitFor();
      assert.equal((await saved(page)).length, 0, "removed after ticking, without a second click");
      assert.equal(await humanNote(page), "");
      ok("[journey] a box after clicking: the request waits for the tick, then goes through by itself");
      await ctx.context.close();

      // 3. Cloudflare asks for a click while filling in: Submit is off until it is ticked.
      ctx = await open(["interactive"]);
      page = ctx.page;
      await box(page).waitFor();
      await pickAndFill(page, "Ticker");
      assert.ok(await page.locator("#submit").isDisabled(), "cannot submit while the box is up");
      assert.match(await humanNote(page), /Tick the box below to confirm you are human, then submit/);
      await box(page).locator("input").click();
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      assert.equal(await humanNote(page), "");
      await page.locator("#submit").click();
      await page.getByText("Submitted as Ticker. Your answer is saved.").waitFor();
      ok("[journey] a box while filling in: Submit stays off until it is ticked, then submitting works");
      await ctx.context.close();

      // 4. A failed check asks again; the answer typed so far is kept.
      ctx = await open(["fail", "interactive"]);
      page = ctx.page;
      await pickAndFill(page, "Retry");
      await page.getByText("The human check did not pass. It will ask again below.").waitFor();
      assert.ok(await page.locator("#submit").isDisabled());
      await box(page).waitFor();
      assert.equal(await page.locator("#name").inputValue(), "Retry", "nothing typed is lost");
      await box(page).locator("input").click();
      await page.waitForFunction(() => !document.getElementById("submit").disabled);
      await page.locator("#submit").click();
      await page.getByText("Submitted as Retry. Your answer is saved.").waitFor();
      ok("[journey] a failed check shows the box again; after ticking it, the same answer submits");
      await ctx.context.close();

      // 5. A check that keeps failing says to reload, and Submit stays off.
      ctx = await open(["fail", "fail", "fail", "fail"]);
      page = ctx.page;
      await page.getByText("The human check keeps failing. Reload the page and try again.").waitFor({ timeout: 15000 });
      await pickAndFill(page, "Stuck");
      assert.ok(await page.locator("#submit").isDisabled());
      ok("[journey] a check that keeps failing says to reload; Submit stays off");
      await ctx.context.close();

      // 6. The widget never loads (blocked): submitting explains why instead of hanging, and keeps the answer.
      ctx = { context: await browser.newContext({ viewport: { width: 375, height: 812 } }) };
      await ctx.context.route("https://challenges.cloudflare.com/**", (route) => route.abort());
      await ctx.context.addInitScript(() => { window.__humanWaitMs = 1500; });
      page = await ctx.context.newPage();
      await page.goto(url);
      await page.locator("#name").waitFor();
      await pickAndFill(page, "Blocked");
      await page.locator("#submit").click();
      await page.getByText("The human check did not load.").waitFor();
      assert.ok(await page.locator("#submit").isEnabled(), "Submit works again");
      assert.equal(await page.locator("#name").inputValue(), "Blocked");
      assert.equal(await page.locator(".day").nth(4).getByRole("button", { name: "20:00" }).getAttribute("aria-pressed"), "true");
      assert.ok(!(await saved(page)).some((r) => r.name === "Blocked"));
      ok("[journey] a blocked check: submitting says why after a short wait and keeps the answer");
      await ctx.context.close();

      // 7. "Can't make this week", on a desktop.
      ctx = await open([], { width: 1280, height: 900 });
      page = ctx.page;
      await page.locator("#name").fill("Away");
      await page.locator("#password").fill(PW);
      await page.locator("#submit").click();
      await page.getByText("Pick at least one evening, or choose “Can't make this week”.").waitFor();
      await page.locator(".day").nth(4).getByRole("button", { name: "19:00" }).click();
      const awayChip = page.getByRole("button", { name: "Can't make this week" });
      await awayChip.click();
      assert.equal(await awayChip.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".day").nth(4).getByRole("button", { name: "19:00" }).getAttribute("aria-pressed"), "false", "ticking it clears the evenings");
      const sun = await page.locator(".day").nth(6).boundingBox();
      const card = await page.locator(".away-card").boundingBox();
      assert.ok(card.x > sun.x && Math.abs(card.y - sun.y) < 4, "the card sits next to Sunday");
      await page.locator("#submit").click();
      await page.getByText("Submitted as Away. Your answer is saved.").waitFor();
      assert.deepEqual(await page.locator(".people li:has(.who:text-is('Away')) .what li").allInnerTexts(), ["Can't make this week"]);
      assert.match(await page.locator("#results .away-list").innerText(), /Can't make this week: Away/);
      assert.equal((await saved(page)).find((r) => r.name === "Away").away, true);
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
