// Cloudflare Turnstile, the human check. Signing in, and every answer or removal, carries a
// token from the widget; the server confirms it with Cloudflare. The widget (#human, with
// its line #humanNote) sits under the active button and is invisible unless Cloudflare
// wants a click. Its states:
//   off          no site key: the server will say the check is not set up
//   loading      the check is running (or the script is still loading)
//   ready        a token is waiting to be sent
//   interactive  Cloudflare shows a box: the button waits until it is ticked
//   failed       the check failed: the box is shown again (a few times, then "reload")
//   used         the token went with a request. A new one is fetched only when the screen
//                needs one, so no box pops up after a successful submit.
import { $ } from "./dom.mjs";

const MAX_FAILURES = 3;

// siteKey: Turnstile's public key. needsCheck(): whether the screen has an action waiting for
// a check (e.g. an open answer form). onChange(): redraw buttons that depend on the state.
// verb: what the button does, for "Tick the box below…, then <verb>."
export function createHuman({ siteKey, needsCheck = () => true, onChange = () => {}, verb = () => "continue" }) {
  const waitMs = Number(window.__humanWaitMs) || 20000; // give up if the check has not even started (tests shorten it)
  const self = { id: null, token: "", state: siteKey ? "loading" : "off", waiters: [], failures: 0, waiting: false };

  function show() {
    const texts = {
      interactive: self.waiting
        ? "Tick the box below to confirm you are human. Your request goes through straight after."
        : `Tick the box below to confirm you are human, then ${verb()}.`,
      failed: self.failures > MAX_FAILURES
        ? "The human check keeps failing. Reload the page and try again."
        : "The human check did not pass. It will ask again below.",
      loading: self.waiting ? "Confirming you are human…" : "",
    };
    $("humanNote").textContent = texts[self.state] || "";
    $("humanNote").classList.toggle("bad", self.state === "failed");
    onChange();
  }
  const set = (state) => {
    self.state = state;
    show();
  };

  function failed() {
    self.token = "";
    self.failures++;
    set("failed");
    if (self.failures > MAX_FAILURES) {
      self.waiters.splice(0).forEach((w) => w.fail(new Error("The human check keeps failing. Reload the page and try again.")));
      return;
    }
    setTimeout(() => {
      if (self.state !== "failed" || !window.turnstile) return;
      set("loading");
      window.turnstile.reset(self.id);
    }, 1200);
  }

  function setup() {
    if (!siteKey || self.id !== null) return;
    if (!window.turnstile) return setTimeout(setup, 200); // the script is still loading
    self.id = window.turnstile.render("#human", {
      sitekey: siteKey,
      appearance: "interaction-only", // shows a box only if Cloudflare wants a click
      theme: "auto",
      retry: "never",                // failures are handled here, so the box comes back predictably
      callback: (token) => {
        self.token = token;
        self.failures = 0;
        set("ready");
        self.waiters.splice(0).forEach((w) => w.done(token));
      },
      "before-interactive-callback": () => {
        set("interactive");
        if (self.waiting) $("human").scrollIntoView({ block: "center", behavior: "smooth" });
      },
      "after-interactive-callback": () => set("loading"),
      "expired-callback": () => { self.token = ""; set("loading"); }, // refreshes by itself
      "timeout-callback": () => failed(),
      "error-callback": () => { failed(); return true; },
    });
  }

  // Start a new check after a used token, when the screen needs one (or when forced).
  function freshen(force = false) {
    if (self.state !== "used" || self.id === null || !window.turnstile) return;
    if (!force && !needsCheck()) return;
    self.state = "loading";
    window.turnstile.reset(self.id);
  }

  // While Cloudflare shows its box (or just failed), the buttons that need it wait.
  const blocks = () => self.state === "interactive" || self.state === "failed";

  // Resolves with a token, waiting for the check (and the visitor's tick) if needed.
  function token() {
    if (self.state === "off") return Promise.resolve(""); // not set up: the server says so
    if (self.state === "ready" && self.token) return Promise.resolve(self.token);
    freshen(true);
    return new Promise((resolve, reject) => {
      let timer;
      const w = {
        done: (t) => { clearTimeout(timer); resolve(t); },
        fail: (err) => { clearTimeout(timer); self.waiters = self.waiters.filter((x) => x !== w); reject(err); },
      };
      // Only give up if nothing is happening; never while the visitor is dealing with the box.
      const arm = () => {
        timer = setTimeout(() => {
          if (blocks()) return arm();
          w.fail(new Error(window.turnstile
            ? "The human check did not finish. Try again in a moment."
            : "The human check did not load. Check your connection or turn off content blockers for this page, then try again."));
        }, waitMs);
      };
      arm();
      self.waiters.push(w);
    });
  }

  // Runs send(token) with a fresh token: marks the start and end of the wait, and the token
  // as used afterwards. Throws what the wait or send throws.
  async function run(send) {
    self.waiting = true;
    show();
    let t;
    try {
      t = await token();
    } finally {
      self.waiting = false;
      show();
    }
    if (t) {
      self.token = "";
      self.state = "used";
    }
    // No new check here: the screen asks for one (freshen) once it has drawn what comes
    // next, so a finished answer does not start one, and the next action fetches its own.
    try {
      return await send(t);
    } finally {
      show();
    }
  }

  setup();
  return { setup, freshen, blocks, run, show, get state() { return self.state; }, get waiting() { return self.waiting; } };
}
