# Plan

States: `open`, `in progress`, `rejected`, `done`.

| # | Item | State | Notes |
|---|------|-------|-------|
| 1 | Weekly poll with the seven dated days, 19:00 / 20:00 / free-choice start times | done | v0.1 |
| 2 | Names remembered in the browser; submit, edit and remove answers | done | v0.1 |
| 3 | One rolling JSON file in Netlify Blobs, past weeks purged | done | v0.1 |
| 4 | Results list with the leading count highlighted; answers one option per line; name above and submit below the week table | done | v0.2 |
| 5 | Retry storage calls so creating a poll works on the first click | done | v0.2; confirmed on the live site, see 7 |
| 6 | Adopt the dev workflow: PLAN.md, VERSION, decision log, pull requests, secret hygiene | done | v0.2.1 |
| 7 | Confirm on the live site that the 401 errors no longer block creating a poll | done | v0.2.2; 2026-11-12, v0.2.1 live: next week's poll created on the first click (one POST, 200) |
| 8 | Keep the browser walkthrough (phone, tablet, desktop) in the repository as an automated test | done | v0.4.1; `test/browser.test.mjs`, run by CI |
| 9 | CI: run the tests on every pull request | done | v0.4.0; also checks the version rule |
| 10 | FEATURES.md and ARCHITECTURE.md | done | v0.4.1; owner asked for them 2026-11-23 |
| 11 | Limit who can edit or remove other people's answers | done | v0.4.0 with the password; since v0.7.0 by Google account: your own only, owners all |
| 12 | Password needed to submit an answer, field right of the name, masked with a Show button | done | v0.3.0; owner request 2026-11-23; password set in Netlify as `POLL_PASSWORD` |
| 13 | Human check with Cloudflare Turnstile (free) on submitting, changing and removing answers | done | v0.5.0; owner request 2026-11-23; keys in Netlify as `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` |
| 14 | Timeout after 3 wrong passwords | done | v0.5.0; owner request 2026-11-23; 15 minutes per connection (hashed IP) |
| 15 | Human check on creating a poll too | done | v0.6.0; owner agreed 2026-11-23; no password needed for creating |
| 16 | Human check must not break the journey: buttons wait while the box is up, a failure asks again, tests for the journeys | done | v0.7.0; owner request 2026-12-04 after a user report |
| 17 | "Can't make this week" option next to Sunday | done | v0.7.0; owner request 2026-12-04 |
| 18 | Highlight start times other than 19:00 and 20:00 in the results | done | v0.7.0; owner request 2026-12-04 |
| 19 | Sign in with Google, on top of the password | done | v0.7.0; owner request 2026-12-04: Google's own button, required, anyone may sign in but sees nothing without the password, only the name used, no user data kept, owner can change anything, others only their own |
| 20 | "Clear my answers for this week" button | done | v0.7.0; owner request 2026-12-04 |
| 21 | Remove the poll password | done | v0.8.0; owner chose this 2026-12-04: access now comes from invites and membership |
| 22 | Several polls: one-time or every 1-4 weeks, days up to 90 days ahead, a name, own address per poll; list with Active/Past and a filter; back link | done | v0.8.0; owner request 2026-12-04 |
| 23 | Email invites: one use, 15 minutes, only for the invited Google address; owners remove people | done | v0.8.0 |
| 24 | Emails through Mailgun (sandbox): owner's message to all, 3-day nudge, "Decided", 24 hours and 30 minutes before; on/off per poll | done | v0.8.0; the job runs every 15 minutes (owner's choice) |
| 25 | "Make final" for owners; automatic decision at a set time (weekly for repeating polls) | done | v0.8.0 |
| 26 | Admin dashboard: users, delete a user, add to polls as member or owner, remove, test emails | done | v0.8.0; the owner is the admin (`ADMIN_KEYS`, falls back to `POLL_OWNER_KEYS`) |
| 27 | Own email domain in Mailgun, for more than 5 people | open | settings only (`MAILGUN_DOMAIN`), no code change |
| 28 | Change a poll's days or cadence after creating it | open | idea from 2026-12-04; fixed after creation for now |
| 29 | Email off until the admin switches it on (site-wide switch on the Admin page) | done | v0.9.0; owner request 2026-12-08 |
| 30 | Access lists: each poll lists the email addresses allowed in (member or owner); only listed addresses can sign in | done | v0.9.0; owner request 2026-12-08; the owner adds the three addresses on the live site (not in the public repo) |
| 31 | Stay signed in for 10 days; then the Google button checks the lists again | done | v0.9.0; owner request 2026-12-08 |
| 32 | "Home" instead of "Recording night" in the top link and the tab titles | done | v0.10.0; owner request 2026-12-08 |
| 33 | "View as" for admins (Admin/Owner/Member) and owners (Owner/Member): the view changes, the role does not | done | v0.10.0; owner request 2026-12-08 |
| 34 | Results colour per poll, chosen by the owner (8 colours) | done | v0.10.0; owner request 2026-12-08 |
| 35 | Suggested start times per poll (1-8, :00 or :30, 24-hour, default 19:00 and 20:00, "Other time" kept) or "All day" (days only) | done | v0.10.0; owner request 2026-12-08 |
| 36 | Poll addresses without the creator's name (`/p/<name>-<id>`) | done | v0.10.1; owner request 2026-12-09 |
| 37 | Rename the repository to poll-everything | in progress | v0.10.1 renames it in the files; the owner renames it on GitHub (Settings > Repository name) |
| 38 | A "today" page per poll: question, date, green yes / red no (Hungarian or English), owner-configured | done | v0.11.0; owner request 2026-12-09 |
| 39 | Fix: the current day's card stretched by the today page's styles | done | v0.12.0; owner report 2026-12-09 |
| 40 | Today page: yes from a clear leading day too; "Yes*" with a note when its time is open | done | v0.12.0; owner request 2026-12-09 |
| 41 | Rolling 90-day sign-ins, so regular users are not asked to sign in again | done | v0.13.0; owner request 2026-12-10 |
| 42 | Copy people (one by one or all) from another poll you own (admins: any) when creating a poll or under People; no new sign-in needed | done | v0.14.0; owner request 2026-12-11 |
| 43 | Emoji tab icon per poll | done | v0.14.0; owner request 2026-12-11; a hand-picked grid plus "paste any emoji", no library |
| 44 | Link-preview titles for the poll and its today page | done | v0.14.0; owner request 2026-12-11 |
| 45 | Messenger's built-in browser: send people to their own browser to sign in | done | v0.14.1; owner report 2026-12-11 |
