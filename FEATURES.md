# Features

The site's features, their settings, and which tests cover them.

Tests:
- **core**: `node test/core.test.mjs` (`npm test`): the rules in `src/`, without a browser (fakes for the store, Google, Cloudflare and Mailgun; the real RSA check for Google).
- **browser**: `node test/browser.test.mjs` (`npm run test:browser`): every screen in Chromium on a phone (375 px, dark), a tablet (768 px, light) and a desktop (1280 px, dark), against the local dev server, with stand-ins for Google, Mailgun and (in the journeys) Cloudflare, and the email job run on demand.
- **ci**: `.github/workflows/ci.yml` runs both on every pull request and every push to `main`.

## Feature: Sign-in and sessions (major)
- Description: nothing is shown or sent without signing in with Google (Google's own button, the token checked by the site's server) and passing the human check. The session is a signed cookie (HttpOnly, Secure, SameSite=Strict) that ends with the browser or after 12 hours. A user record is created or updated on sign-in; a deleted user's session stops working.
- Related minor features: the sign-in screen with the privacy note; the account bar (name, "(admin)", "Admin", "Sign out"); "Account key" in the footer; an expired session returns to the sign-in screen; POSTs must be JSON; at most 200 users.
- Config: `GOOGLE_CLIENT_ID`, `SESSION_SECRET` (secret), `ADMIN_KEYS`; `SESSION_HOURS` in `src/session.mjs`; `GOOGLE_JWKS_URL` (dev server only).
- Tests: core: nothing without a session; not set up; JSON only; sign-out; human check and verified email needed; user record; cookies signed, expiring, found among others; account keys depend on the secret; Google verifier (signature, issuer, audience, expiry, verified email only). browser: signed out shows only sign-in and the API answers 401; no password box; cookie flags; nothing in localStorage; a failed human check opens nothing; signing out; a deleted user is signed out. Not covered: the real Google button.
- Changes:
  - v0.7.0: first release, with the poll password.
  - v0.8.0: no password; the verified email is used; user records.

## Feature: Polls and the poll list (major)
- Description: several polls, each with a name, a cadence (one-time, or every 1–4 weeks), days from today up to 90 days ahead, and its own address `/p/<creator>/<name>-<id>`. Admins and owners of any poll create them. "Your polls" lists yours with Active/Past tabs and a filter by name or address; with one poll and nothing to create it opens straight away; "← All polls" goes back. Repeating polls show this round and the next; one-time polls go to Past after their last day and are deleted 7 days later. The poll from v0.7.0 was carried over as the admin's weekly "Recording night".
- Related minor features: the calendar picker; "a weekly poll's days must fit in one week" hint; round tabs ("This week / Next week"); "Poll not found" for polls you are not in; deleting a poll; renaming.
- Config: `MAX_DAYS_AHEAD` (90), `KEEP_PAST_DAYS` (7) in `src/model.mjs`; `POLL_TZ`.
- Tests: core: creating (who, name, cadence, days, address); lists; migration; expiry and deletion. browser: migrated poll on the list and its address; creating a one-time poll (90-day limit, automatic decision); weekly days hint; filter and tabs; a stranger gets "Poll not found".
- Changes:
  - v0.1: one weekly poll.
  - v0.8.0: several polls, cadence, addresses, list.

## Feature: Members, invites and roles (major)
- Description: roles are admin (`ADMIN_KEYS`, everything), owner (per poll: settings, people, deciding, emailing) and member (answers). Owners invite by email: a link that works once, for 15 minutes, only for the Google account with that address (only a hash of the token is stored). Owners remove people (their answers go too; never the last owner).
- Related minor features: pending invites listed for owners; the masked address on the invite screen; "This invite was sent to …" for the wrong account.
- Config: `INVITE_MINUTES` (15) in `src/model.mjs`; needs Mailgun.
- Tests: core: invites (owners only, one use, expiry, email match, hash only); members and removal; roles. browser: invite emailed, wrong account refused, right account lands in the poll; members see no owner tools; removing a member.
- Changes:
  - v0.8.0: first release.

## Feature: Answers (major)
- Description: tick evenings, or "Can't make this week" (a card after the last day), and submit. One answer per person per round; your own only, owners any (it stays that person's). "Clear my answers for this week". Days already past cannot be picked.
- Related minor features: "Answering as …"; the 24-hour lists for the free-choice time; Edit and Remove where allowed; "(you)".
- Config: `PRESETS` in `public/js/dom.mjs`.
- Tests: core: one per person per round, round days only, own only (owner any), human check. browser: the happy path, past days locked, custom time, clearing, "Can't make this week".
- Changes:
  - v0.1: first release.
  - v0.7.0: one per Google account; "Can't make this week"; clear.
  - v0.8.0: per poll round.

## Feature: Results and deciding (major)
- Description: ranked evenings, leading count highlighted; ties go to the earliest slot. Owners press "Make final" on a leading evening, or "Undo the decision". Optionally the poll decides itself at a set date and time (each week on a set weekday for repeating polls). Start times other than 19:00 and 20:00 are highlighted.
- Config: none.
- Tests: core: make final and undo; automatic decision at its time. browser: "Make final", members see "Decided", 21:30 highlighted, the away list.
- Changes:
  - v0.2: ranked results.
  - v0.7.0: custom times highlighted.
  - v0.8.0: "Make final", automatic decision.

## Feature: Emails (major)
- Description: through Mailgun, one message per recipient. Owners email everyone in a poll at any time; invites; and, when the poll's emails are on: a nudge after 3 days without new answers (current round, once, to those who have not answered, with the leading day and its times and a link), "Decided", 24 hours before and 30 minutes before the chosen (or leading) evening. The job runs every 15 minutes and never sends one email twice. The admin can send any template to themselves as a test.
- Config: `MAILGUN_API_KEY` (secret), `MAILGUN_DOMAIN`, `MAILGUN_REGION`, `MAIL_FROM`, `SITE_URL`; `STALE_DAYS`, `DAY_BEFORE`, `SOON` in `src/notify.mjs`; schedule in `netlify/functions/notify.mjs`.
- Tests: core: Mailgun request (region, auth, fields), failures reported; each reminder once; nudge; emails off. browser: invite email, owner's email to all, 30-minute reminder through the job, test email. Not covered: real Mailgun delivery, the Netlify schedule itself.
- Changes:
  - v0.8.0: first release.

## Feature: Admin page (major)
- Description: `/admin` for admins: every user with email, join and last-seen dates and polls; add a user to a poll as member or owner, change the role, remove; delete a user and everything about them (their polls pass to the admin if they were the only owner); test emails. Users in no poll are forgotten after 30 days.
- Config: `ADMIN_KEYS` (falls back to `POLL_OWNER_KEYS`); `FORGET_USERS_DAYS` (30) in `src/model.mjs`.
- Tests: core: admin view, roles, test emails, deleting a user, forgetting. browser: add to a poll, test email, delete a user; a stranger gets 403.
- Changes:
  - v0.8.0: first release.

## Feature: Human check (major)
- Description: Cloudflare Turnstile confirms a human for signing in, answering and removing. The widget sits under the active button, invisible unless needed; buttons wait while its box is up; a failure asks again (3 times, then "reload"); a click made while waiting goes through after the tick; no new check after a successful submit; gives up after 20 seconds if it never loads.
- Config: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (secret); `HUMAN_WAIT_MS` in `public/js/human.mjs`.
- Tests: core: the verifier, fails closed; answers refused without it. browser: the journeys (happy path, box while picking, box after clicking, a failure, repeated failures, blocked widget), and a failed check at sign-in.
- Changes:
  - v0.5.0: first release.
  - v0.6.0: on creating a poll.
  - v0.7.0: states and journeys; on signing in.
  - v0.8.0: no longer on owners' actions.

## Feature: Storage (major)
- Description: one JSON document, `polls.json`, in the Netlify Blobs store `podcast-poll`; conditional saves (etag), retried on a clash; three retries per Blobs call. Purged on every load (see ARCHITECTURE.md).
- Config: `netlify/lib/blob-store.mjs`; locally `data/polls.json` or `DATA_FILE`.
- Tests: core: clashing saves retried, then 409. Not covered: the Netlify Blobs wrapper.
- Changes:
  - v0.1: first release.
  - v0.2: retries.
  - v0.8.0: data model v2 with migration; `attempts.json` no longer used.

## Feature: Layout and look (minor)
- Description: stacked days on a phone, two columns on a tablet, eight on a wide screen (with "Can't make this week"); light and dark mode; the version in the footer.
- Tests: browser: columns, no sideways scrolling, dark-mode lists, footer version.
- Changes:
  - v0.2: dark-mode lists; version in the footer.

## Feature: Versioning and release (auxiliary)
- Description: VERSION, package.json, the footer and the newest CHANGELOG heading must agree; each pull request raises the version once; merging to `main` deploys and tags `vX.Y.Z`.
- Tests: ci: `scripts/check-version.mjs` (and `--unreleased` on pull requests); the browser test checks the footer.
- Changes:
  - v0.2.1: MAJOR.MINOR.PATCH and pull requests.
  - v0.4.0: CI with the version check.
