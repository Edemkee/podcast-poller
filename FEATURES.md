# Features

The site's features, their settings, and which tests cover them.

Tests:
- **core**: `node test/core.test.mjs` (`npm test`): the rules in `src/`, without a browser (fakes for the store, Google, Cloudflare and Mailgun; the real RSA check for Google).
- **browser**: `node test/browser.test.mjs` (`npm run test:browser`): every screen in Chromium on a phone (375 px, dark), a tablet (768 px, light) and a desktop (1280 px, dark), against the local dev server, with stand-ins for Google, Mailgun and (in the journeys) Cloudflare, and the email job run on demand.
- **ci**: `.github/workflows/ci.yml` runs both on every pull request and every push to `main`.

## Feature: Sign-in and sessions (major)
- Description: nothing is shown or sent without signing in with Google (Google's own button, the token checked by the site's server), passing the human check, and having the address on some poll's access list (admins excepted). The session is a signed cookie (HttpOnly, Secure, SameSite=Strict) kept by the browser for 90 days and renewed on a visit after a day (rolling), so regular visitors stay signed in. A user record is created or updated on sign-in; a deleted user's session stops working, and so does the session of someone taken off every list. A new site with no admin shows the first visitor their account key.
- Related minor features: the sign-in screen with the privacy note; in apps' built-in browsers (Messenger and the like), a notice to open the page in the phone's browser instead of Google's button (v0.14.1); the account bar (name, "(admin)", "Admin", "Sign out"); "Account key" in the footer; an expired session returns to the sign-in screen; POSTs must be JSON; at most 200 users.
- Config: `GOOGLE_CLIENT_ID`, `SESSION_SECRET` (secret), `ADMIN_KEYS`; `SESSION_DAYS` (10) in `src/session.mjs`; `GOOGLE_JWKS_URL` (dev server only).
- Tests: core: nothing without a session; not set up; JSON only; sign-out; human check and verified email needed; refused (and nothing stored) when not on a list; the key shown when no admin is set; 90-day rolling cookie (not renewed within a day, renewed on day 89, the old one refused on day 90, the renewed one valid until 90 days after the visit); user record; cookies signed, expiring, found among others; account keys depend on the secret; Google verifier (signature, issuer, audience, expiry, verified email only). browser: signed out shows only sign-in and the API answers 401; Messenger's browser on Android (Chrome button) and iPhone (menu steps) gets the notice, and Google's button only on request; no password box; cookie flags and 90 days; an unlisted account refused; nothing in localStorage; a failed human check opens nothing; signing out; a deleted user is signed out. Not covered: the real Google button.
- Changes:
  - v0.7.0: first release, with the poll password.
  - v0.8.0: no password; the verified email is used; user records.
  - v0.9.0: access lists gate sign-in; 10-day sessions.
  - v0.13.0: rolling 90-day sessions.

## Feature: Polls and the poll list (major)
- Description: several polls, each with a name, a cadence (one-time, or every 1–4 weeks), days from today up to 90 days ahead, and its own address `/p/<name>-<id>` (older links with the creator's name still work). Admins and owners of any poll create them. "Your polls" lists yours with Active/Past tabs and a filter by name or address; with one poll and nothing to create it opens straight away; "← All polls" goes back. Repeating polls show this round and the next; one-time polls go to Past after their last day and are deleted 7 days later. The poll from v0.7.0 was carried over as the admin's weekly "Recording night".
- Related minor features: the calendar picker; "a weekly poll's days must fit in one week" hint; round tabs ("This week / Next week"); "Poll not found" for polls you are not in; deleting a poll; renaming.
- Config: `MAX_DAYS_AHEAD` (90), `KEEP_PAST_DAYS` (7) in `src/model.mjs`; `POLL_TZ`.
- Tests: core: creating (who, name, cadence, days, address); lists; migration; expiry and deletion. browser: migrated poll on the list and its address; creating a one-time poll (90-day limit, automatic decision); weekly days hint; filter and tabs; a stranger gets "Poll not found".
- Changes:
  - v0.1: one weekly poll.
  - v0.8.0: several polls, cadence, addresses, list.
  - v0.10.1: addresses without the creator's name.

## Feature: Access lists, members, invites and roles (major)
- Description: roles are admin (`ADMIN_KEYS`, everything), owner (per poll: settings, people, deciding, emailing) and member (answers). Each poll lists the email addresses allowed in, with their role; owners add several at once and remove them (their answers go too; never the last owner). Memberships follow the lists. While email is on, owners can also invite by email: a link that works once, for 15 minutes, only for the Google account with that address (only a hash of the token is stored); accepting it puts the address on the list.
- Related minor features: "not signed in yet" next to listed addresses; members from v0.7.0 shown by the name on their answer; pending (unexpired) invites listed for owners; the masked address on the invite screen; "This invite was sent to …" for the wrong account.
- Config: `MAX_ACCESS` (100 addresses per poll), `INVITE_MINUTES` (15) in `src/model.mjs`; invites need Mailgun and email switched on.
- Tests: core: adding several addresses (bad ones refused, duplicates once), owners only, last owner kept, removing (answers go, signed out, cannot sign in again); invites (owners only, email on, one use, expiry, email match, hash only, joins the list); roles go onto the lists; deleting a user takes their address off every list. browser: adding addresses, an unlisted account refused, a listed one lands in the poll; invites after email is switched on; removing someone signs them out; the admin adds them back.
- Changes:
  - v0.8.0: first release (members and invites).
  - v0.9.0: access lists.

## Feature: Time slots and look (major)
- Description: each poll offers 1–8 suggested start times (on the hour or half hour, 24-hour, default 19:00 and 20:00) with "Other time" beside them, or "All day", where people pick days only. Set when creating a poll and under "Manage this poll"; switching keeps the times, and answers with times count as their day in an all-day poll. Times outside the suggestions are highlighted. The owner chooses the leading result's colour (8 colours, red by default).
- Related minor features: the time-slot editor and colour picker (`public/js/look.mjs`); a whole day made final; all-day reminders at 09:00 the day before.
- Config: `DEFAULT_TIMES`, `MAX_TIMES` (8), `COLORS`, `ALL_DAY` in `src/model.mjs`; colours in `public/style.css` (`--lead`).
- Tests: core: bad times refused (not :00/:30, not 24-hour, none, more than 8), defaults, sorting, colours; all-day answers, earlier answers counting as the day, finalizing a whole day, emails without a time, switching back keeps the times; reminder at 09:00 the day before and no "starting soon". browser: creating with custom times (half-hour list, 8 at most, at least one) and a colour; the poll's chips; highlight only outside the suggestions; changing the colour; "All day" end to end.
- Changes:
  - v0.10.0: first release.

## Feature: Today page (minor)
- Description: `/p/<poll>/today` shows the poll's question (a link to the poll), today's date in Hungarian or English, and a very large answer: green yes when today is a decided day of the poll, or (undecided) the clear leading day, with a yellow "Yes*" and a note to check the poll when several leading times are today; red no otherwise. The start time (or the tied times) follows the date. Switched on, worded and given a language by owners and admins under "Manage this poll". Same access as the poll; refreshes every 5 minutes. While it is on, the poll page links to it under the poll's name, for owners and members alike.
- Config: `todayPage` in the poll; `TODAY_LANGS` in `src/poll-core.mjs`; `public/js/today.mjs`; styles `.today*`.
- Tests: core: off by default (404), bad settings refused, text tidied, yes on the decided day, yes from a clear leading day (one time, or several with the time open), no when the lead is shared with another day, owners see the setting, members get only the link, someone not on the list gets 404. browser: Hungarian "NEM" in red with the Hungarian date, English "YES" in green, the question links to the poll and the poll (as a member) links back, signed out → sign in → back to the page.
- Changes:
  - v0.11.0: first release.
  - v0.12.0: a clear leading day counts; "Yes*" when its time is open.

## Feature: Copying people between polls (minor)
- Description: "Copy people from" when creating a poll and under People: pick a poll you manage (admins: any), tick addresses or all, then add them (as member or owner under People; as members when creating). Addresses already there keep their role. People already signed in get in at once.
- Config: `copyPeople` action, `copyFrom` in `createPoll`; `public/js/people.mjs`.
- Tests: core: creating with copied people, owners only from their own polls (404 otherwise), only addresses on the source's list, members cannot copy, admins copy all from any poll, existing entries kept, a signed-in person sees the new poll with the same session. browser: "All" when creating, one by one under People.
- Changes:
  - v0.14.0: first release.

## Feature: Tab icon and link previews (minor)
- Description: one emoji per poll as the browser tab's icon (grid of common ones, or paste any), on the poll and its today page. Link-preview titles for the poll (default its name) and its today page (default its question), written into the page's HTML by `netlify/functions/page.mjs` so Messenger and the like can read them.
- Config: `icon`, `shareTitle`, `todayPage.shareTitle`; `src/share.mjs`; `EMOJI` in `public/js/look.mjs`.
- Tests: core: one emoji only (flags, skin tones, families pass; text and two emoji fail), titles and defaults, escaping, unknown polls and switched-off today pages, members cannot change them, members get the icon. browser: choosing the die, the tab icon becomes a PNG of it, the raw HTML (signed out, no scripts) carries the title, og:title and the emoji icon and nothing else of the poll; the today page's default title. Not covered: Netlify's own routing of `/p/*` to the function.
- Changes:
  - v0.14.0: first release.

## Feature: View as (minor)
- Description: on a poll's page, admins can view it as Admin, Owner or Member, owners as Owner or Member. The server returns the poll as that role sees it; what they may do is unchanged. Kept in the address (`?as=`).
- Tests: core: options per role, a member view hides owner data and editing, an owner cannot view as admin, actions still allowed. browser: Member view hides owner tools and the Admin link, survives a reload, back to Admin.
- Changes:
  - v0.10.0: first release.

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
- Description: through Mailgun, one message per recipient, and only while an admin has switched email on for the site (off by default; while off, due reminders are marked done, not sent later). Owners email everyone in a poll at any time; invites; and, when the poll's emails are on: a nudge after 3 days without new answers (current round, once, to those who have not answered, with the leading day and its times and a link), "Decided", 24 hours before and 30 minutes before the chosen (or leading) evening. The job runs every 15 minutes and never sends one email twice. The admin can send any template to themselves as a test.
- Config: the switch (`settings.email` in the data, Admin page); `MAILGUN_API_KEY` (secret), `MAILGUN_DOMAIN`, `MAILGUN_REGION`, `MAIL_FROM`, `SITE_URL`; `STALE_DAYS`, `DAY_BEFORE`, `SOON` in `src/notify.mjs`; schedule in `netlify/functions/notify.mjs`.
- Tests: core: Mailgun request (region, auth, fields), failures reported; each reminder once; nudge; emails off per poll; the switch (off by default, admins only, no invites or messages while off, no backlog after switching on, tests still work). browser: nothing emailed while off, test email while off, the switch, invite email, owner's email to all, 30-minute reminder through the job. Not covered: real Mailgun delivery, the Netlify schedule itself.
- Changes:
  - v0.8.0: first release.
  - v0.9.0: the site-wide switch.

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
