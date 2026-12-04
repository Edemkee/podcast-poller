# Architecture

A static page, one serverless function and one JSON document. No framework, no build step for the page, no database, no user list.

```mermaid
flowchart LR
  subgraph Browser
    page["public/index.html + app.js + style.css"]
    cookie[("session cookie<br/>name, account key, expiry<br/>(signed, HttpOnly)")]
    page --- cookie
  end

  subgraph Netlify
    static["Static hosting<br/>(public/)"]
    fn["Function /api/poll<br/>netlify/functions/poll.mjs"]
    core["Poll rules<br/>src/poll-core.mjs"]
    sess["Sessions<br/>src/session.mjs"]
    blobs[("Netlify Blobs<br/>store podcast-poll<br/>polls.json, attempts.json")]
    env["Environment<br/>POLL_PASSWORD, SESSION_SECRET,<br/>GOOGLE_CLIENT_ID, POLL_OWNER_KEYS,<br/>TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, POLL_TZ"]
    fn --> core
    core --> sess
    fn --> blobs
    env -.-> fn
  end

  subgraph Google
    gsi["Sign-in button script"]
    jwks["Public signing keys"]
  end

  subgraph Cloudflare
    widget["Turnstile widget script"]
    verify["siteverify"]
  end

  page -- "GET page" --> static
  page -- "GET / POST JSON + cookie<br/>(sign-in, creates, votes and removals carry a token)" --> fn
  page -- "sign-in button, ID token" --> gsi
  page -- "loads widget, gets token" --> widget
  fn -- "checks the ID token<br/>src/google.mjs" --> jwks
  fn -- "confirms token<br/>src/turnstile.mjs" --> verify

  subgraph Local["Local and CI"]
    dev["dev-server.mjs"] --> core
    dev --> file[("data/polls.json, data/attempts.json")]
    tests["test/core.test.mjs<br/>test/browser.test.mjs"] --> core
    tests --> dev
  end
```

## Components

- **Page** (`public/`): plain HTML, CSS and JavaScript. Without a session it shows only the sign-in screen: Google's sign-in button (loaded from Google) and the poll's password, sent together with a human-check token; on success the page reloads. With a session it renders the week, the form ("Answering as …"), the results and the answers, with Edit and Remove only where allowed and "Clear my answers for this week"; it polls the server every 30 seconds and when the tab comes back into view, and goes back to the sign-in screen if the session has ended. It keeps nothing about the visitor in browser storage. It renders Cloudflare's Turnstile widget (invisible unless a click is needed) with the site key it is given, sends a fresh token with every sign-in, create, vote or removal, and starts a new check only when the next action needs one.
- **Function** (`netlify/functions/poll.mjs`): a thin wrapper. Reads the body, the Cookie and Content-Type headers and the client IP (`context.ip`), wraps the two Netlify Blobs documents in `{ read, write }` stores with three retries per call, passes the settings and the Google and Turnstile verifiers to the core, sets the cookie the core returns, and turns failures into a 503. The Google verifier is kept while the function stays warm, so Google's keys are not fetched on every request.
- **Google sign-in** (`src/google.mjs`): checks a Google ID token without a library: RS256 signature against Google's published keys (cached for an hour, refetched for an unknown key id), issuer, audience (`GOOGLE_CLIENT_ID`) and expiry. Returns only the account ID and the display name.
- **Sessions** (`src/session.mjs`): the account key (HMAC of the Google account ID with `SESSION_SECRET`), and the session cookie: `{ key, name, expiry }`, base64url, HMAC-signed with a key derived from `SESSION_SECRET` and the password; HttpOnly, Secure, SameSite=Strict, no Max-Age; refused after 12 hours.
- **Human check** (`src/turnstile.mjs`): asks Cloudflare's siteverify whether a token is good, with the secret key and the client IP; fails closed.
- **Poll rules** (`src/poll-core.mjs`): every rule, with no Netlify imports. Signing in passes the gate: timeout, human check, Google, password (wrong passwords counted in the attempts document). Everything else needs a valid session cookie (401 and no data without one); creates, votes and removals also need the human check. Works out "today" and the weeks in the configured time zone, purges ended weeks, applies actions with the ownership rules (your own answer, or anyone's for an owner), returns a view without account keys, and saves conditionally (etag), re-reading and retrying up to six times on a clash.
- **Local server** (`dev-server.mjs`): serves `public/` and `/api/poll` with the same core and a file store. `FAKE_NOW` fixes the date and `DATA_FILE` moves the data file; `GOOGLE_JWKS_URL` and `TURNSTILE_VERIFY_URL` point the checks at the browser test's stand-ins.

## Endpoint: `/api/poll`

- Every POST must be JSON (`415` otherwise).
- Without a valid session: `401 { error, signin: { clientId, siteKey } }` for everything except signing in and out. If the password, `SESSION_SECRET` or `GOOGLE_CLIENT_ID` is missing: `403 { error, signin }`.
- `POST { action: "signin", credential, password, human }`: `credential` is Google's ID token, `human` the Turnstile token. Passes the gate: timeout (`429`), human check (`403`, `503`), Google (`401`, `503`), password (`403`, or `429` on the third wrong one in a row). Success: `200 { ok: true }` and a `Set-Cookie` with the session.
- `POST { action: "signout" }`: clears the cookie.
- `GET` with a session: `{ today, weeks: { this, next }, polls, me: { name, owner, key }, siteKey }`. Each answer in `polls` is `{ id, name, slots, away?, updatedAt, mine, editable }`; account keys of others are never sent.
- `POST` with a session (all carry `human`, the Turnstile token: `403`, or `503` if Cloudflare did not answer); the answer is the same shape as GET, plus `id` after a vote:
  - `create` `{ week: "this" | "next" }`: creates the poll if missing.
  - `vote` `{ weekStart, id?, slots: { "YYYY-MM-DD": ["HH:MM", …] }, away? }`: changes the answer named by `id` (yours, or anyone's for an owner), else your own answer, else adds one. The name comes from the session. Either some slots or `away: true` ("Can't make this week"), never both or neither. Someone else's answer: `403`.
  - `remove` `{ weekStart, id }`: removes your own answer (anyone's for an owner). Someone else's: `403`.
- Errors: `400` bad input, `401` no session or Google not confirmed, `403` wrong password, failed human check, someone else's answer, or not set up, `404` poll gone, `405` other methods, `409` repeated save clash, `415` not JSON, `429` timed out after wrong passwords, `503` storage, Google or Cloudflare did not answer.

## Data

One document, `polls.json`:

```json
{ "polls": { "2026-11-23": { "weekStart": "2026-11-23", "createdAt": "…",
  "responses": { "<uuid>": { "id": "<uuid>", "name": "Ana", "owner": "<account key>", "slots": { "2026-11-25": ["19:00"] }, "updatedAt": "…" },
                 "<uuid>": { "id": "<uuid>", "name": "Ben", "owner": "<account key>", "slots": {}, "away": true, "updatedAt": "…" } } } } }
```

`owner` is the account key: a keyed one-way hash of the Google account ID, meaningless without `SESSION_SECRET`. Answers from before v0.7.0 have no `owner`; only owners can change or remove them.

A second document, `attempts.json`, holds the wrong-password counts: `{ "clients": { "<hash of IP>": { "fails": 2, "last": "…", "until": "…" } } }`. Entries are tidied away once their count has lapsed and any timeout is over.

Weeks whose Sunday has passed are removed, and the document saved, the next time anyone loads the page or acts.

## Delivery

- Pull request → **CI** (`.github/workflows/ci.yml`): core tests, script parse check, version check, browser walkthrough (with stand-ins for Google, and for Cloudflare in the journeys).
- Merge to `main` → **Netlify** builds and deploys; the **Tag version** workflow tags `vX.Y.Z` from `VERSION` with the changelog entry.

## Changes

- v0.1: page, function, core and Blobs document.
- v0.2: storage retries in the function and the page.
- v0.3.0: password check in the core; `POLL_PASSWORD` environment variable.
- v0.4.0: CI workflow and `scripts/check-version.mjs`.
- v0.4.1: browser walkthrough in CI; `DATA_FILE` for the local server.
- v0.5.0: Cloudflare Turnstile human check (`src/turnstile.mjs`); the gate in the core; `attempts.json` for the wrong-password timeout.
- v0.6.0: the human check also guards `create`; the widget's container moved outside the answer form.
- v0.7.0: Google sign-in (`src/google.mjs`) and sessions (`src/session.mjs`); nothing without a session; the gate moved to signing in; answers owned by account keys, owners via `POLL_OWNER_KEYS`; no browser storage; the page's human-check states and `#humanNote`; `away` answers.
