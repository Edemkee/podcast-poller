# Architecture

Static pages, two serverless functions (the API and a 15-minute email job) and one JSON document. No framework, no build step for the pages, no database.

```mermaid
flowchart LR
  subgraph Browser
    page["public/index.html + js/*.mjs + style.css<br/>routes: / · /p/… · /new · /admin · /invite/…"]
    cookie[("session cookie<br/>name, account key, expiry<br/>(signed, HttpOnly)")]
    page --- cookie
  end

  subgraph Netlify
    static["Static hosting (public/)<br/>netlify.toml: page routes → index.html"]
    fn["Function /api/poll<br/>netlify/functions/poll.mjs"]
    pagefn["Function /p/*<br/>netlify/functions/page.mjs<br/>(preview title, icon)"]
    pagefn --> lib
    job["Scheduled function, every 15 min<br/>netlify/functions/notify.mjs"]
    lib["netlify/lib/blob-store.mjs<br/>store + settings"]
    core["API rules<br/>src/poll-core.mjs"]
    notify["Email job rules<br/>src/notify.mjs"]
    model["Data model<br/>src/model.mjs, src/time.mjs"]
    mail["src/mailer.mjs + src/emails.mjs"]
    blobs[("Netlify Blobs<br/>store podcast-poll<br/>polls.json")]
    env["Environment<br/>SESSION_SECRET, GOOGLE_CLIENT_ID, ADMIN_KEYS,<br/>TURNSTILE_*, MAILGUN_*, MAIL_FROM, SITE_URL, POLL_TZ"]
    fn --> lib
    job --> lib
    fn --> core
    job --> notify
    core --> model
    notify --> model
    core --> mail
    notify --> mail
    lib --> blobs
    env -.-> lib
  end

  subgraph Google
    gsi["Sign-in button script"]
    jwks["Public signing keys"]
  end

  subgraph Cloudflare
    widget["Turnstile widget script"]
    verify["siteverify"]
  end

  mailgun["Mailgun HTTP API<br/>(sandbox domain)"]

  page -- "GET pages" --> static
  page -- "GET /p/…" --> pagefn
  page -- "GET / POST JSON + cookie" --> fn
  page -- "sign-in button, ID token" --> gsi
  page -- "widget, token" --> widget
  fn -- "checks the ID token (src/google.mjs)" --> jwks
  fn -- "confirms token (src/turnstile.mjs)" --> verify
  mail -- "one message per recipient" --> mailgun

  subgraph Local["Local and CI"]
    dev["dev-server.mjs<br/>(POST /__tick runs the job)"] --> core
    dev --> notify
    dev --> file[("data/polls.json")]
    tests["test/core.test.mjs<br/>test/browser.test.mjs<br/>(stand-ins: Google, Cloudflare, Mailgun)"] --> core
    tests --> dev
  end
```

## Components

- **Pages** (`public/`): one `index.html` for every address; `js/main.mjs` reads the address and draws a screen: sign-in (`signin.mjs`, also for `/invite/<token>`), the poll list (`home.mjs`), a poll (`poll.mjs`, with the owner's panel), creating a poll (`create.mjs`) and the admin page (`admin.mjs`). `api.mjs` talks to `/api/poll`, `human.mjs` runs the Turnstile states, `chrome.mjs` the header and messages, `dom.mjs` small helpers. Nothing is kept in browser storage.
- **API function** (`netlify/functions/poll.mjs`): a thin wrapper: reads the body, Cookie and Content-Type headers, the query string and the client IP, and passes them with the store and settings (`netlify/lib/blob-store.mjs`, three retries per Blobs call) to the core.
- **Email job** (`netlify/functions/notify.mjs`): Netlify Scheduled Function, `*/15 * * * *`, published site only (30-second limit). Calls `runNotifications`.
- **API rules** (`src/poll-core.mjs`): sign-in (human check, Google with a verified email, an optional invite, the address on an access list), sessions (re-checked against the lists on every request), the views (home, poll, admin) and every action with its role check. Saves conditionally (etag), retrying on a clash, and sends emails after a successful save.
- **Data model** (`src/model.mjs`): the shape below, migration from v1, access lists (`syncAccess`, `dropMember`), rounds of repeating polls, tallies (ties to the earliest slot), roles, expiry and purging. **Time** (`src/time.mjs`): dates in the poll's time zone, `zonedToUtc` for reminders.
- **Email job rules** (`src/notify.mjs`): with the site's email switch on, for each poll's current and next round, the automatic decision, the 3-day nudge, "Decided", 24 hours and 30 minutes before. Marks each email as sent and saves, then sends, so a retry never sends twice.
- **Email** (`src/mailer.mjs`: Mailgun's messages API, US or EU, Basic auth, 10-second timeout; `src/emails.mjs`: the templates, text and escaped HTML).
- **Google sign-in** (`src/google.mjs`): RS256 signature against Google's keys (cached an hour), issuer, audience, expiry; returns the ID, the name and the email if verified.
- **Sessions** (`src/session.mjs`): account key = HMAC(Google ID, `SESSION_SECRET`); cookie `{ key, name, expiry }` signed with HMAC(`SESSION_SECRET`, "session|v2"); HttpOnly, Secure, SameSite=Strict; Max-Age 90 days, renewed with any signed-in response more than a day after it was issued.
- **Human check** (`src/turnstile.mjs`): Cloudflare siteverify; fails closed.
- **Local server** (`dev-server.mjs`): serves `public/` (index.html for page addresses) and `/api/poll` with a file store. `FAKE_NOW`, `DATA_FILE`, `GOOGLE_JWKS_URL`, `TURNSTILE_VERIFY_URL`, `MAILGUN_API_BASE` and `DEV_TICK` serve the tests.

## Endpoint: `/api/poll`

- Every POST must be JSON (`415` otherwise). Without a session: `401 { error, signin }`, except signing in and out and the invite preview. Not set up (`SESSION_SECRET` or `GOOGLE_CLIENT_ID` missing): `403`.
- `GET ?invite=<token>`: `{ invite: { status, pollName, by, email (masked) } }`.
- `POST signin { credential, human, invite? }` → cookie, `{ ok, goto? }`; `403` if the address is on no list. `POST signout`.
- `GET` → home: `{ today, emailReady, me, polls: [{ id, url, name, cadence, role, past, expiresOn, next }] }`.
- `GET ?view=poll&id=[&as=owner|member]` → `{ today, me, poll: { …, rounds: [{ k, start, end, dates, responses, final, finalizeOn, leaders }], people?, invites? }, siteKey, emailReady, pollCount }`. `people` (owners only): `[{ email, role, name, userId, signedIn, legacy? }]`. The poll also carries `times`, `allDay`, `color`, `viewAs`, `viewOptions`, and `today: { url, text }` while its today page is on; `as` shows it as a lower role. Others' account keys are never sent, only `mine` and `editable`.
- `GET ?view=today&id=` → `{ today, text, lang, answer, timeOpen, times, pollUrl, name }` (the today page; 404 when switched off).
- `GET ?view=admin` (admins) → `{ me, users, polls, emailReady, emailConfigured, emailSwitch, templates }`.
- Actions (`POST { action, … }`): `vote`, `removeAnswer` (with `human`); `createPoll`, `updatePoll`, `deletePoll`, `finalize`, `unfinalize`, `allow { emails, role }`, `disallow { email }`, `invite`, `removeMember`, `sendEmail` (owners); `setRole`, `deleteUser`, `testEmail`, `setEmail { on }` (admins). `invite` and `sendEmail` need email switched on. Emailing actions add `emailed`, `emailFailed`, `emailError`.
- Errors: `400` bad input, `401` no session or Google, `403` not allowed or failed human check, `404` not found (also for polls you are not in), `409` clash, `410` invite used or expired, `415` not JSON, `503` a service did not answer.

## Data

One document, `polls.json`:

```json
{ "version": 2,
  "settings": { "email": false },
  "users":   { "<account key>": { "id": "<account key>", "email": "ana@…", "name": "Ana", "createdAt": "…", "lastSeen": "…" } },
  "polls":   { "<id>": { "id": "k3x9qa", "slug": "recording-night", "name": "Recording night",
                         "createdBy": "<key>", "createdAt": "…", "cadence": 1, "dates": ["2026-11-09", …], "anchor": "2026-11-09",
                         "members": { "<key>": "owner" | "member" }, "access": { "<email>": "owner" | "member" }, "notify": true,
                         "times": ["19:00", "20:00"], "allDay": false, "color": "red",
                         "todayPage": { "enabled": true, "text": "Lesz-e ma társas?", "lang": "hu" },
                         "finalizeAt": { "date", "time" } | null, "finalizeWeekly": { "weekday", "time" } | null,
                         "rounds": { "0": { "openedAt", "lastAnswerAt", "responses": { "<id>": { "id", "name", "owner", "slots", "away?", "updatedAt" } },
                                            "final": { "date", "time", "by", "at" } | null, "sent": { … } } } } },
  "invites": { "<sha256 of token>": { "pollId", "email", "by", "createdAt", "expiresAt", "usedAt?" } } }
```

Cadence 0 is one-time; 1–4 repeat every N weeks, and round k is the first round's days plus k × N weeks. Purged on every load: one-time polls 7 days after their last day, rounds that are over, invites a day after expiry, users in no poll after 30 days (never admins). Version 1 data (v0.7.0 and before) is migrated on load. A poll saved before v0.9.0 gets an access list from its members' known addresses.

## Delivery

- Pull request → **CI** (`.github/workflows/ci.yml`): core tests, parse check, version check, browser walkthrough (stand-ins for Google, Mailgun and, in the journeys, Cloudflare).
- Merge to `main` → **Netlify** builds and deploys (and schedules the email job); the **Tag version** workflow tags `vX.Y.Z`.

## Changes

- v0.1: page, function, core and Blobs document.
- v0.2: storage retries in the function and the page.
- v0.3.0: password check in the core; `POLL_PASSWORD` environment variable.
- v0.4.0: CI workflow and `scripts/check-version.mjs`.
- v0.4.1: browser walkthrough in CI; `DATA_FILE` for the local server.
- v0.5.0: Cloudflare Turnstile human check (`src/turnstile.mjs`); the gate in the core; `attempts.json` for the wrong-password timeout.
- v0.6.0: the human check also guards `create`; the widget's container moved outside the answer form.
- v0.7.0: Google sign-in (`src/google.mjs`) and sessions (`src/session.mjs`); nothing without a session; answers owned by account keys; `away` answers.
- v0.8.0: data model v2 (users, polls, rounds, invites) with migration; several polls with their own addresses; the page split into modules with routes; Mailgun (`src/mailer.mjs`, `src/emails.mjs`); the scheduled email job (`src/notify.mjs`, `netlify/functions/notify.mjs`); `netlify/lib/blob-store.mjs`; admin view; password and `attempts.json` removed.
- v0.9.0: access lists per poll gate sign-in and every request; `settings.email` switch; 10-day sessions.
- v0.10.0: per-poll `times`, `allDay` and `color`; `public/js/look.mjs`; "View as" (`as`).
- v0.14.0: `netlify/functions/page.mjs` serves `/p/*` (title, og:title and emoji icon written in by `src/share.mjs`); `copyPeople`; `public/js/people.mjs`; poll `icon`, `shareTitle`.
- v0.13.0: rolling 90-day sessions (`shouldRenew`).
- v0.12.0: the today page also answers from a clear leading day (`timeOpen`); today page classes renamed `today-*`.
- v0.11.0: the today page (`todayPage`, `view=today`, `public/js/today.mjs`, route `/p/<poll>/today`).
- v0.10.1: poll addresses `/p/<name>-<id>` (no creator); `ownerSlug` dropped on load.
