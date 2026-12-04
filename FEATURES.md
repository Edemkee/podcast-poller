# Features

The poll's features, their settings, and which tests cover them.

Tests:
- **core**: `node test/core.test.mjs` (`npm test`), the poll rules in `src/poll-core.mjs`, without a browser.
- **browser**: `node test/browser.test.mjs` (`npm run test:browser`), the whole page in Chromium on a phone (375 px, dark), a tablet (768 px, light) and a desktop (1280 px, dark), against the local dev server.
- **ci**: `.github/workflows/ci.yml` runs both on every pull request and every push to `main`.

## Feature: Sign-in and sessions (major)
- Description: nothing about the poll is shown, or even sent to the browser, until the visitor signs in with Google AND enters the poll's password. Google's own button (Google Identity Services) gives the page an ID token; the server checks its signature, issuer, audience and expiry itself (`src/google.mjs`), so no other sign-in service is involved. Signing in passes the timeout, the human check, Google and the password, then sets a signed session cookie (HttpOnly, Secure, SameSite=Strict) that ends with the browser or after 12 hours. Only the Google name is used; the account ID is kept only as a keyed hash (the account key); no user list exists. "Sign out" clears the session.
- Related minor features: the sign-in screen (Google first or the password first, in any order; "Signed in with Google as …"); "Open the poll"; the account bar ("Ana", "(owner)", "Sign out"); the "Account key" in the footer for the owner's setup; a lost session (expired, password or secret changed) returns to the sign-in screen; POSTs must be JSON.
- Config: `GOOGLE_CLIENT_ID` (public), `SESSION_SECRET` (secret), `POLL_PASSWORD` (secret), `POLL_OWNER_KEYS` (owners' account keys); `SESSION_HOURS` (12) in `src/session.mjs`. `GOOGLE_JWKS_URL` (dev server only) points the check at the browser test's stand-in.
- Tests: core: nothing shown or changed without a session; not set up refuses; only JSON; signing out clears the cookie; Google alone, the password alone, a forged or expired Google sign-in, or a failed human check get no session; cookie flags; no raw Google ID in the cookie or the data; tampered, expired, pre-password-change and pre-secret-change cookies refused; the Google verifier (real RSA keys): signature, issuer, audience, expiry, `alg: none`, key rotation, Google unreachable, only the ID and the name returned (email dropped); session cookies among other cookies; account keys depend on the secret. browser: the sign-in screen shows nothing and the API answers 401; Show/Hide; Google alone, the password alone and a wrong password open nothing; Google plus the password opens the poll with an HttpOnly, Secure, SameSite=Strict browser-session cookie and nothing in localStorage; signing out. Not covered: the real Google button (a stand-in signs tokens with a key made by the test).
- Changes:
  - v0.7.0: first release.

## Feature: Weekly poll (major)
- Description: one poll per week, Monday to Sunday, created for "this week" or "next week" with real dates. Each day offers 19:00, 20:00 and a free-choice time; several can be ticked. Days already past are shown but cannot be picked.
- Related minor features: the "This week / Next week" switch; the "Create poll for …" button (needs the human check since v0.6.0, with its message shown under the button); the "Today" and "Passed" day labels; the page opens on next week if only that poll exists.
- Config: `POLL_TZ` (default `Europe/Budapest`) decides "today" and when a week ends; preset times are `PRESETS` in `public/app.js`.
- Tests: core: week maths, month/year rollover, time zone, creating this and next week's poll, creating refused without the human check. browser: creating this week's poll (through the widget), seven days, past days disabled, today marked, a failed human check creating nothing. Not covered: the "Next week" switch in the browser.
- Changes:
  - v0.1: first release.
  - v0.6.0: creating a poll needs the human check.

## Feature: Answers (major)
- Description: a signed-in person ticks the evenings they can record and submits, under their Google name. One answer per Google account per week: submitting again changes it. Submitting locks the answer; "Change my answer" reopens it; "Clear my answers for this week" removes it. Everyone can change or remove only their own answer; owners (`POLL_OWNER_KEYS`) can change or remove anyone's, which stays that person's.
- Related minor features: "Can't make this week" (a card after Sunday, stored as `away: true`; an answer needs evenings or this, never both or neither); "Answering as …" / "Changing …'s answer" above the week; "which answer is mine" (`recnight.mine`); the 24-hour hour and minute lists for the free-choice time; Edit and Remove buttons on every answer; the "(you)" marker; the 50-answers-per-poll limit; the 40-character name limit.
- Config: none.
- Tests: core: saving (name from Google, not the request), trimming, duplicate times, custom time, one answer per account, two accounts with the same name, others refused when changing or removing your answer, the owner changing and removing anyone's (which stays theirs), clearing your own, stored fields (name, account key, slots), bad input refused, "can't make this week" (stored, undone by picking an evening, never mixed with evenings, empty answers refused). browser: "can't make this week" next to Sunday, clearing and cleared by evenings, shown in results and answers; an empty answer refused with a message. browser: submitting with a free-choice time, the answer listed one option per line with "(you)", "Clear my answers for this week", no Edit or Remove on others' answers, the owner editing and removing others' answers. Not covered: the 50-answer limit.
- Changes:
  - v0.1: first release.
  - v0.2: one option per line; the submit control under the week table.
  - v0.7.0: "Can't make this week"; an answer needs at least one evening or that; answers belong to Google accounts (your own only, owners all); the name comes from Google; "Clear my answers for this week".

## Feature: Shared password (major)
- Description: since v0.7.0 the shared password is typed once, on the sign-in screen, with Google; together they open a session. It is checked on the server with a constant-time comparison, after the timeout, human and Google checks; a missing or wrong one opens nothing and the page says so, with the tries left before a timeout. The password box is masked by default, with a Show/Hide button. It is never stored in the browser or in the repository, and changing it signs everyone out.
- Related minor features: the Show/Hide button (`#reveal`); the cursor returns to the password box when the password is missing or refused; the box stays usable after submitting so Remove can use it.
- Config: `POLL_PASSWORD`, required and secret, set only in Netlify's environment variables. If unset, the poll is switched off. Changing it needs a redeploy.
- Tests: core: a missing or wrong password opens no session (and counts towards the timeout); not configured refuses; the password never sent back; a changed password ends existing sessions. browser: masked by default, Show/Hide, no and wrong passwords open nothing, the right one opens the poll.
- Changes:
  - v0.3.0: needed to submit an answer.
  - v0.4.0: also needed to remove one; the box stays usable after submitting.
  - v0.5.0: checked only after the timeout and the human check; refusals say how many tries are left.
  - v0.7.0: typed once at sign-in, with Google, instead of with every answer.

## Feature: Human check (major)
- Description: Cloudflare Turnstile (free plan) confirms that a human is signing in, creating a poll, or saving or removing an answer. The widget sits under the active button ("Open the poll" on the sign-in screen, "Create poll" when there is no poll, else the answer form) and stays invisible unless Cloudflare asks for a click. Each sign-in, create, vote or removal carries a fresh token; the server confirms it with Cloudflare's siteverify (at sign-in before Google and the password), and fails closed (no secret key, no token, Cloudflare unreachable, rejected token).
- Related minor features: the states in the page (loading, ready, interactive, failed, used); the line above the widget (`#humanNote`) saying what to do; Submit and "Create poll" disabled while the box is up or has just failed; a failure shows the box again (3 times, then "reload"); a click made while waiting goes through after the tick; no new check right after a successful submit, only when the next action needs one; a 20-second give-up if the widget never loads, keeping the answer; votes and removals are not retried automatically (a token works once).
- Config: `TURNSTILE_SITE_KEY` (public, served to the page by GET `/api/poll`) and `TURNSTILE_SECRET_KEY` (secret, only in Netlify). Locally and in tests, Cloudflare's dummy keys. `TURNSTILE_VERIFY_URL` (dev server only) points the check at the browser test's stand-in.
- Tests: core: missing, empty and rejected tokens refused for creating, votes and removals; a bot never reaches the password check and does not count towards the timeout; not configured refuses; Cloudflare unreachable gives 503; nothing saved; the verifier's request to Cloudflare (secret, token, IP), its answers, and no call without a usable token. browser: every save and removal goes through the widget (Cloudflare's test keys in CI, a stand-in with `TURNSTILE_STUB=1`); a failing secret key opens nothing at sign-in and says why. Journeys, with a stand-in widget that passes, shows a box or fails on cue: the happy path (no box, and no new check after submitting); a box while filling in (Submit off until ticked); a box after clicking (the request goes through after the tick); a failed check (the box again, the answer kept); one that keeps failing ("reload", Submit off); a blocked widget (a message after the wait, the answer kept). Not covered: Cloudflare's real interactive box (its test keys cannot show one on cue).
- Changes:
  - v0.5.0: first release.
  - v0.6.0: also on creating a poll; the widget moved under the active button.
  - v0.7.0: explicit states; buttons wait for the box; failures ask again; no new check after a successful submit; journey tests; also on signing in.

## Feature: Timeout after wrong passwords (major)
- Description: 3 wrong passwords in a row from one connection mean a 15-minute wait for signing in (votes and removals before v0.7.0), even with the right password. A right password clears the count; wrong passwords more than an hour apart do not add up; failed human checks do not count. Each connection is one client IP address, stored only as a hash.
- Related minor features: "N tries left before a 15-minute wait" on a wrong password; "Try again in N minutes" while timed out; old entries are tidied away.
- Config: `MAX_TRIES` (3), `LOCK_MINUTES` (15) and `FORGET_MINUTES` (60) in `src/poll-core.mjs`. Counts live in `attempts.json` in the Blobs store `podcast-poll` (locally `data/attempts.json`).
- Tests: core: tries-left messages, the timeout on the third wrong password, the right password refused while timed out (no session), another connection unaffected, no plain IP stored, the timeout ending, a right password or an hour's quiet resetting the count. browser: three wrong passwords, then the right one refused with the wait message. Not covered: many connections at once (a spread-out attack is left to the human check).
- Changes:
  - v0.5.0: first release.

## Feature: Results (major)
- Description: once one answer exists, everyone sees a ranked list of evenings, most votes first, with the leading count highlighted and labelled ("Leading" or "Tied for the lead"). The headline names up to three leading evenings.
- Related minor features: the headline ("No evening picked yet" before any votes); the list of answers with a count; "Can't make this week: …" under the results; start times other than 19:00 and 20:00 highlighted in the headline, the results and the answers.
- Config: none.
- Tests: browser: results appear after an answer, headline names the picked evenings, results come after the form, 21:30 highlighted (and 19:00 not) in the headline, results and answers, the away list. Not covered: ranking order with several people; ties beyond three.
- Changes:
  - v0.2: ranked results list for every visitor.
  - v0.7.0: custom times highlighted; "Can't make this week" list.

## Feature: Storage (major)
- Description: all poll data is one rolling JSON document, `polls.json`, in the Netlify Blobs store `podcast-poll` (wrong-password counts are a second document, `attempts.json`). A week is deleted once its Sunday has passed; next week's poll becomes this week's on Monday. Saves are conditional (etag) and retried on a clash; each storage call is retried three times, and the page retries a failed request.
- Related minor features: the "storage did not answer" message (503); the "someone else saved at the same moment" message (409).
- Config: store name and key are constants in `netlify/functions/poll.mjs`. Locally, `dev-server.mjs` writes `data/polls.json` (or `DATA_FILE`).
- Tests: core: nothing written on a plain read, clashing saves retried then given up, past weeks purged on Monday in Budapest time. Not covered: the Netlify Blobs wrapper and its retries (needs Netlify).
- Changes:
  - v0.1: first release.
  - v0.2: retries for Netlify Blobs' occasional 401s (confirmed on the live site in v0.2.2).

## Feature: Layout and look (minor)
- Description: stacked day rows on a phone, two columns on a tablet, eight on a wide screen (seven days and "Can't make this week"); readable in light and dark mode; the version number in the footer.
- Config: none.
- Tests: browser: column count on each size, no sideways scrolling, near-white time lists in dark mode, footer version matches `VERSION`.
- Changes:
  - v0.2: dark-mode time lists fixed; version in the footer.

## Feature: Versioning and release (auxiliary)
- Description: VERSION, package.json, the footer and the newest CHANGELOG heading must agree; each pull request raises the version once; merging to `main` deploys (Netlify) and tags `vX.Y.Z` ("Tag version" workflow).
- Config: none.
- Tests: ci: `scripts/check-version.mjs` (and `--unreleased` on pull requests); the browser test checks the footer.
- Changes:
  - v0.2.1: MAJOR.MINOR.PATCH and pull requests.
  - v0.4.0: CI with the version check.
