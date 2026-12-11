# Changelog

## v0.14.1 - 2026-12-11

Patch: signing in from a link opened inside Messenger.

### Fixed
- Inside an app's built-in browser (Messenger, Facebook, Instagram and others), Google refuses to sign anyone in and shows "400. That's an error." The sign-in screen now recognises these browsers and, instead of Google's button, says to open the page in the phone's browser: an "Open in Chrome" button on Android, the menu steps on iPhone, and "Copy the link". "Try signing in here anyway" still shows Google's button.

## v0.14.0 - 2026-12-11

Minor: copying people between polls, an emoji tab icon, and link-preview titles.

### Added
- Copying people from another poll: "Copy people from" when creating a poll and under People, one by one or all at once. Admins can copy from any poll, owners only from polls they own. Anyone already signed in gets into the new poll straight away, without signing in again.
- A tab icon per poll: one emoji, chosen from a set under the results colour or pasted. It shows in the browser tab of the poll and its today page.
- Link-preview titles: what Messenger and the like show when a poll's link is pasted. Set under "Manage this poll" for the poll (default: its name) and for its today page (default: its question). Poll addresses are now served by a small function (`netlify/functions/page.mjs`) that writes the title and the icon into the page; nothing else about the poll goes into it.

## v0.13.0 - 2026-12-10

Minor: people stay signed in.

### Changed
- Signing in now rolls: the sign-in lasts 90 days, and a visit more than a day after it was issued renews it for another 90. Anyone who comes back at least once every 90 days stays signed in on that browser until they sign out. Before, it ended exactly 10 days after signing in. The access lists are still checked on every request, so someone taken off them is still signed out at once.

## v0.12.0 - 2026-12-09

Minor: the today page also answers from a clear leading day; today's card fixed; the new address in the docs.

### Changed
- The today page says yes (green) not only on the decided day but also when the poll is undecided and today is the clear leading day: every leading slot is today. If those are several times, it shows "Yes*"/"Igen*" in yellow and a note linking to the poll: the time isn't settled yet. A lead shared with another day is still no.
- The today page shows the start time after the date ("2026. december 9., 20:00"), or the times still tied ("19:00 vagy 20:00").
- The docs give the live site as https://poll-everything.netlify.app/.

### Fixed
- In a poll, the card for the current day was stretched to the full screen height with its contents centred: the today page's styles (class `today`) also applied to it. The today page now uses `today-view`, and the walkthrough checks the current day's card is as tall as the others.

## v0.11.0 - 2026-12-09

Minor: a "today" page per poll, the project's new name, and a stale message fix.

### Added
- A poll's today page, `/p/<name>-<id>/today`: the owner's question (a link to the poll), today's date, and a very large answer, green "Igen"/"Yes" when today is the poll's decided day, red "Nem"/"No" otherwise. Set under "Manage this poll" (on or off, the question, Hungarian or English). Only people on the poll's list can open it; signed-out visitors sign in first and come back to it. It checks again every 5 minutes. While it is on, everyone in the poll finds a link to it under the poll's name.

### Changed
- The project is named poll-everything (package name and documents), to match the repository's new name.

### Fixed
- Under "Manage this poll", the previous "Saved." message no longer stays on screen while the next change is being saved.
- The browser walkthrough waits for the right "Saved." (it could match "Your answer is saved.").

## v0.10.1 - 2026-12-09

Patch: shorter poll addresses.

### Changed
- A poll's address is `/p/<name>-<id>`, without the creator's name. Older links with the name still open the poll, and the address bar switches to the short form.

## v0.10.0 - 2026-12-08

Minor: suggested start times per poll, all-day polls, a results colour, and "View as".

### Added
- Suggested start times per poll, set when creating it and under "Manage this poll": 1 to 8 times, on the hour or half hour, 24-hour (19:00 and 20:00 unless changed). "Other time" stays available next to them; only times outside the suggestions are highlighted.
- "All day" instead of start times: people pick whole days only. Switching keeps the suggested times for later, and answers given with times count as that day. A whole day can be made final; its reminder goes out at 09:00 the day before, with no "starting soon".
- A results colour per poll, chosen by the owner: red (default), orange, yellow, green, teal, blue, purple or pink.
- "View as" on a poll's page: admins can see it as Admin, Owner or Member, owners as Owner or Member. Only the view changes, never the role; the choice stays in the address (`?as=member`) across reloads.

### Changed
- The link at the top left says "Home", and tab titles show only the page or poll name, without "Recording night".

## v0.9.0 - 2026-12-08

Minor: access lists, an email switch, and longer sign-ins.

### Added
- Each poll has a list of the email addresses allowed in, as member or owner. Owners paste several at once under People > "Add email addresses", and remove them. Only addresses on some poll's list (and admins) can sign in; nothing is stored about anyone else. Someone taken off every list is signed out at their next request.
- A site-wide email switch on the Admin page, off by default. While it is off, nothing is emailed (invites, reminders, nudges, "Decided", messages) and reminders that fall due are not sent later; polls still decide automatically. Test emails to yourself work either way.
- On a new site with no admin set, the first sign-in shows the person's account key to put into `ADMIN_KEYS`.

### Changed
- Signing in lasts 10 days on that browser (it used to end when the browser closed, or after 12 hours).
- Invites appear only while email is on; accepting one puts the address on the poll's list. Removing someone, deleting a user and the admin's roles all keep the lists in step.
- Expired invites are no longer listed as pending.

## v0.8.0 - 2026-12-04

Minor: several polls, invites, emails, deciding, and an admin page. Adding people no longer needs a deploy.

### Added
- Several polls. Admins and poll owners create them: a name, one-time or every 1, 2, 3 or 4 weeks, days from today up to 90 days ahead. Each poll has its own address, `/p/<creator>/<name>-<id>`.
- "Your polls": the polls you are in, with Active/Past tabs and a filter by name or part of the address; "← All polls" on every poll page. With a single poll (and nothing to create) it opens straight away.
- Invites by email: a link that works once, for 15 minutes, only for the Google account with the invited address. Owners can remove people (their answers go too).
- Emails through Mailgun, on or off per poll: the owner's message to everyone; a nudge after 3 days without new answers, once, to those who have not answered; "Decided"; reminders 24 hours and 30 minutes before. A job runs every 15 minutes.
- "Make final" on a leading evening for owners, and "Undo the decision". Optionally the poll decides itself at a set day and time (each week for repeating polls). Ties go to the earliest evening.
- Admin page (`/admin`): every user with their polls; add to a poll as member or owner, change the role, remove, delete a user and everything about them, send yourself a test of any email.
- New settings: `MAILGUN_API_KEY` (secret), `MAILGUN_DOMAIN`, `MAILGUN_REGION`, `MAIL_FROM`, `SITE_URL`, `ADMIN_KEYS` (falls back to `POLL_OWNER_KEYS`).

### Changed
- The current weekly poll is carried over as "Recording night", repeating every week, owned by the admin, with its answers.
- The email address from Google is now used (only when Google confirms it), to send this site's emails and check invites. People in no poll are forgotten after 30 days.
- The front end is split into modules (`public/js/`); every screen has its own address.
- Owners' actions (creating, inviting, emailing, deciding) no longer need the human check; signing in, answering and removing still do.

### Removed
- The poll password and the wrong-password timeout (`POLL_PASSWORD` and `attempts.json` are no longer used). Everyone is signed out once, because the session key no longer includes the password.

## v0.7.0 - 2026-12-04

Minor: sign in with Google, one answer per person, a smoother human check, "Can't make this week", and highlighted custom times.

### Added
- Sign in with Google (Google's own button, checked by the site's server; no Netlify sign-in, so the site can move to another host). Together with the poll's password it opens a session for as long as the browser is open (at most 12 hours). Without both, the server sends nothing about the poll.
- One answer per person per week, tied to their Google account. Everyone can change or remove only their own answer; owners (`POLL_OWNER_KEYS`) can change or remove anyone's.
- "Clear my answers for this week".
- New settings: `GOOGLE_CLIENT_ID`, `SESSION_SECRET` (secret) and `POLL_OWNER_KEYS`.
- "Can't make this week": a card next to Sunday. Ticking it clears the evenings picked; picking an evening clears it. It shows in the results ("Can't make this week: …") and in the answers.
- Start times other than 19:00 and 20:00 are highlighted in the headline, the results and the answers.
- Browser tests for the human-check journeys: the happy path, a box while filling in, a box after clicking, a failed check, one that keeps failing, and a blocked widget.

### Changed
- The password is typed once, when signing in, instead of with every answer. Three wrong passwords still mean a 15-minute wait.
- The name shown with an answer is the Google account's name. Only that name is used: the email address and everything else Google sends are ignored. With each answer the server keeps only the name and a one-way account key; there is no list of users.
- When Cloudflare shows its "Verify you are human" box, the buttons wait: a line next to the box says to tick it. A failed check shows the box again. If you had already clicked, your answer goes through as soon as you tick, with no second click.
- After a successful submit, no new check starts in the background, so no box pops up under a finished answer. A new check starts only when the next action needs one.
- If the check never loads (a blocker, a bad connection), submitting explains why after 20 seconds and keeps the answer typed so far.
- An answer now needs at least one evening or "Can't make this week".

### Removed
- The name box and the per-answer password box. The browser no longer keeps the name or "which answer is mine".

### Fixed
- A visitor could submit and then see nothing happen while the human check waited unnoticed.

## v0.6.0 - 2026-11-23

Minor: creating a poll needs the human check too.

### Changed
- "Create poll" goes through Cloudflare Turnstile's human check, like answers do (no password needed). Without it, no poll is created.
- The human-check widget now sits under the active button: under "Create poll" when there is no poll yet, and under the answer form's buttons otherwise.

### Fixed
- A refused "Create poll" now shows its message under the button. Before, the message went to the hidden answer form.

## v0.5.0 - 2026-11-23

Minor: a human check and a timeout for wrong passwords.

### Added
- Cloudflare Turnstile (free) checks that a human is submitting, changing or removing an answer. The widget stays invisible unless Cloudflare asks for a click. The server confirms every token with Cloudflare before it looks at the password.
- 3 wrong passwords in a row from the same connection mean a 15-minute wait, even for the right password. The page says how many tries are left. Connections are recorded only as a hash of the IP address.
- New settings `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (Netlify environment variables; the secret key is secret).

### Changed
- A vote or removal is no longer retried automatically after a server error, because its human-check token works only once.

## v0.4.1 - 2026-11-23

Patch: tests and documentation, no change to how the poll behaves.

### Added
- Browser walkthrough test (`npm run test:browser`): the whole page on a phone, a tablet and a desktop, in light and dark mode. CI runs it on every pull request.
- FEATURES.md (features, settings and test coverage) and ARCHITECTURE.md (components, endpoint, data, diagram).
- The local server can keep its data elsewhere with `DATA_FILE`.

## v0.4.0 - 2026-11-23

Minor: changing or removing an answer also needs the password; tests run on every pull request.

### Changed
- Removing an answer needs the shared password, like submitting and changing one. The password box stays usable after you submit, so you can remove an answer without reopening yours.

### Added
- CI: every pull request and every push to `main` runs the poll-rule tests, checks that the scripts parse, and checks the version rule (VERSION, package.json, footer and changelog agree; a pull request must raise the version).
- `scripts/check-version.mjs`, also used by the tagging script.

## v0.3.0 - 2026-11-23

Minor: submitting an answer now needs the shared password.

### Added
- A password box to the right of the name box, masked by default, with a Show/Hide button.
- The server checks the password before saving an answer; a missing or wrong one saves nothing and says so.
- New setting `POLL_PASSWORD` (a Netlify environment variable). The password is never stored in the repository or in the browser.

## v0.2.2 - 2026-11-12

Patch: documentation only, no change to how the poll behaves.

### Changed
- Confirmed on the live site that creating a poll works on the first click (plan item 7 done).
- README and CLAUDE.md now give the live address, https://podcast-poller.netlify.app/.

## v0.2.1 - 2026-11-12

Patch: project housekeeping, no change to how the poll behaves.

### Added
- PLAN.md with done and open items.
- VERSION file and .env.example.

### Changed
- Versions are now MAJOR.MINOR.PATCH, raised once per pull request; changes go through pull requests.
- CLAUDE.md is a dated log of decisions.
- .gitignore also covers .env files, keys and certificates, and OS and editor clutter.
- The tagging workflow reads VERSION and the new changelog headings.

## v0.2 - 2026-11-10

- Results so far: a ranked list every visitor sees once one answer is in, with the leading vote count highlighted and labelled.
- Each person's answer now lists its options one per line.
- The name box sits above the week table and the submit control under it on the left, replacing the bar fixed to the bottom of the screen.
- The free-choice time lists are readable in dark mode (near-white text).
- Storage hiccups are retried by the server function and by the page, so creating a poll no longer needs several clicks.
- Per-day vote lists inside the day cards are replaced by the results list.
- The version number is shown in the page footer.
- Added CLAUDE.md with the project's decisions and the versioning rules.
- Every version is tagged on GitHub automatically, with this change list as the tag message.

## v0.1 - 2026-11-10

- First release: create a poll for this week or next week with the seven dated days.
- Start times 19:00, 20:00 and a free-choice time per day.
- Name remembered in the browser; submit, edit and remove answers, for anyone by anyone.
- All answers kept in one rolling JSON file in Netlify Blobs; past weeks are purged.
- Layout for phone, tablet and desktop.
