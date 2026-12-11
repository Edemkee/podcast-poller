# poll-everything

Polls for picking a recording evening: weekly, every few weeks, or one-off. People
sign in with Google; each poll has a list of the email addresses allowed in, and
the site can email invites and reminders.
Static pages, two small server functions, one JSON file of data.

Live at https://poll-everything.netlify.app/

## Put it online (free Netlify account)

The site needs Netlify to install one package and bundle the functions, so deploy
it from a Git repository rather than by dragging the folder into the browser.

1. Create a free account at github.com and a free account at netlify.com
   (you can sign up to Netlify with the GitHub account).
2. Put this folder in a GitHub repository, keeping its structure (`public/`,
   `netlify/`, `src/`, `netlify.toml`, `package.json`).
3. On Netlify: "Add new project" > "Import an existing project" > GitHub >
   pick the repository. Leave the build settings as they are (they are read
   from `netlify.toml`).
4. Add the environment variables below (Project configuration > Environment
   variables) **before** the deploy that needs them: a changed variable only
   takes effect at the next deploy, and every deploy costs credits.
   - `SESSION_SECRET`: a long random string that signs the sign-in cookies
     (for example 40 letters and digits from a password generator). Secret.
5. Human check (free): at dash.cloudflare.com open Turnstile > "Add widget",
   add your `…netlify.app` hostname, leave the mode on "Managed", and create
   it. Copy the keys into `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`.
6. "Sign in with Google" (free): at console.cloud.google.com create a project,
   open "Google Auth Platform", give the app a name and a support email, choose
   "External" and publish it ("In production"; the basic sign-in needs no
   review). Then "Clients" > "Create client" > "Web application", and under
   "Authorized JavaScript origins" add your site's address. Copy the Client ID
   into `GOOGLE_CLIENT_ID`.
7. Email (free, Mailgun), see "Email" below.
8. Deploy, open the site and sign in. While no admin is set, the site refuses
   the sign-in and shows your account key; put it into `ADMIN_KEYS`. That makes
   you the admin. (An existing `POLL_OWNER_KEYS` does the same job, so a site set
   up before v0.8.0 needs no change here.) This one setting needs one more
   deploy; after it, adding people never needs a deploy.

## Email (Mailgun)

The site sends invites, reminders and the owner's messages through Mailgun's
HTTP API. Without Mailgun everything else works, but invites cannot be sent
and no reminders go out. Even with Mailgun set up, nothing is sent until the
admin ticks "Send emails from this site" on the Admin page.

1. Sign up at mailgun.com (the free plan). Mailgun gives you a sandbox domain,
   `sandbox….mailgun.org`, under Send > Sending > Domains.
2. A sandbox domain only delivers to up to 5 **authorized recipients**. On the
   sandbox domain's page add each person's address (the Gmail address they
   sign in with). Each of them gets an email from Mailgun and must click
   "I agree" before anything reaches them. Use your own address too: test
   emails and the admin's copies go there.
3. Create a sending API key (the account menu > API Security, or the
   domain's "Sending keys"). Put it into Netlify as `MAILGUN_API_KEY`
   (secret), and the sandbox domain as `MAILGUN_DOMAIN`.
4. If the domain is in Mailgun's EU region, also set `MAILGUN_REGION=eu`.
5. Optionally set `MAIL_FROM`, e.g. `Recording night <postmaster@sandbox….mailgun.org>`
   (the default). Sandbox mail may land in spam at first; marking it "Not spam" helps.
6. In the site, open Admin > "Send me a test" to check it works (this works
   while email is off), then tick "Send emails from this site".

To invite more than 5 people, add your own domain to Mailgun instead of the
sandbox (it needs DNS records) and change `MAILGUN_DOMAIN`; that is a settings
change, not a code change.

## Using it

- **Who can sign in**: only the email addresses on some poll's list (and the
  admin). On the poll's page, owners paste addresses under People > "Add email
  addresses" (several at once, separated by commas, spaces or new lines), as
  member or owner, and remove them again. Someone taken off every list is
  signed out at their next click. Signing in lasts as long as someone visits at
  least once every 90 days on that browser; after 90 days away, or after "Sign
  out", the Google button checks the address against the lists again.
- **Your polls**: after signing in you see the polls you are in, with an
  Active/Past switch and a filter by name or address. If you are in just one
  poll and cannot create polls, it opens straight away. A poll's address (`/p/<name>-<id>`)
  always opens that poll.
- **Creating a poll** (the admin, and anyone who owns a poll): name, how often
  (once, or every 1, 2, 3 or 4 weeks), and the days, from today up to 90 days
  ahead (for a repeating poll, within one week); the time slots, either up to 8
  suggested start times on the hour or half hour (19:00 and 20:00 unless
  changed; people can still give another time) or "All day" for days only; and
  the colour of the leading result. Optionally: decide automatically at a given
  day and time, and send emails. All of these except the days and how often
  can be changed later under "Manage this poll".
- **Today page**: under "Manage this poll", switch on a page at the poll's
  address plus `/today` that shows a question you write (for example "Lesz-e
  ma társas?"), today's date and a huge answer: green "Igen"/"Yes" if today is
  the poll's decided day, or the clear leading day while it is undecided
  (a yellow "Igen*"/"Yes*" and a note to check the poll when several times lead
  that day), otherwise red "Nem"/"No", in Hungarian or English. The start time
  is shown after the date.
  Only people on the poll's list can open it.
- **Copying people**: when creating a poll, or under People, "Copy people
  from" another poll you own (the admin: any poll), ticking addresses one by
  one or all at once. People already signed in see the new poll straight away.
- **Tab icon and link previews**: under "Manage this poll", pick an emoji for
  the browser tab, and the title shown when the poll's link (or its today
  page's) is pasted into Messenger and the like. The defaults are the poll's
  name and the today page's question. That title is visible to anyone with
  the link. Messenger keeps a preview for a while, so a changed title can take
  time to show there.
- **View as**: on a poll's page, the admin can switch the view to Owner or
  Member, and an owner to Member, to see what they see. Only the view changes.
- **Inviting** (only while email is on): on the poll's page, "Send invite"
  emails a link that works once, for 15 minutes, and only for the Google
  account with that address; accepting it puts the address on the list.
  Removing someone takes their answers too.
- **Answering**: tick start times (or, in an all-day poll, days; or "Can't make
  this week") and submit. One
  answer per person per round; owners can change or remove anyone's.
- **Deciding**: owners can press "Make final" on a leading evening, or let the
  poll decide automatically. Ties go to the earliest evening.
- **Emails** (when the admin has switched email on for the site, and the owner
  for the poll): a nudge after 3 days
  without new answers to those who have not answered (once per round); "Decided"
  when the evening is final; a reminder 24 hours before, and another 30
  minutes before. Owners can also email everyone in the poll.
- **Admin** (`/admin`): the site-wide email switch; every user and their
  polls; add people to polls as member or owner, remove them, delete a user
  and everything about them (their address comes off every list), and send
  yourself a test of any email.

Repeating polls start a new round automatically: the same days, N weeks later.
One-off polls move to "Past" after their last day and are deleted 7 days later.
People who are in no poll are forgotten after 30 days.

## Where the data lives

Everything is one JSON document, `polls.json`, in the site's Netlify Blobs store
`podcast-poll` (Netlify dashboard > your project > Blobs). It survives redeploys.

What is kept about people: the email addresses on the polls' lists; for those
who have signed in, the Google display name and email address, an
account key (a one-way hash of the Google account ID that means nothing without
`SESSION_SECRET`), when they joined and were last seen, their memberships and
their answers. The email address is used only to decide which polls someone
can open, to send this site's emails, and to check invites. Nothing is stored
about a Google account that is not on a list. Nothing else from Google is read. The admin can delete a
user and all of it at any time; people in no poll are forgotten after 30 days.

## Settings

| Variable | Needed | Secret | What |
|---|---|---|---|
| `SESSION_SECRET` | yes | yes | Signs cookies and account keys. Changing it signs everyone out and changes every account key. |
| `GOOGLE_CLIENT_ID` | yes | no | Google sign-in client. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | yes | secret key | Cloudflare's human check. |
| `ADMIN_KEYS` | yes | no | Admins' account keys, comma-separated (falls back to `POLL_OWNER_KEYS`). |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` | for email | API key | Mailgun sending. |
| `MAILGUN_REGION` | no | no | `eu` for an EU Mailgun domain (default `us`). |
| `MAIL_FROM` | no | no | Sender, default `Recording night <postmaster@<domain>>`. |
| `SITE_URL` | no | no | Address used in email links (default: the site's own). |
| `POLL_TZ` | no | no | Time zone for days and reminders (default `Europe/Budapest`). |

`POLL_PASSWORD` is no longer used (v0.8.0) and can be deleted from Netlify.
Preset start times are `PRESETS` in `public/js/dom.mjs`; email timings are at
the top of `src/notify.mjs`; limits at the top of `src/model.mjs`.

The email job (`netlify/functions/notify.mjs`) runs every 15 minutes on the
published site only.

## Try it on your own computer

Needs Node 20 or newer. Signing in needs a real Google client whose
"Authorized JavaScript origins" include `http://localhost:8888`:

    SESSION_SECRET=any-long-string \
    GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com \
    TURNSTILE_SITE_KEY=1x00000000000000000000AA \
    TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA \
    node dev-server.mjs      # then open http://localhost:8888
    node test/core.test.mjs  # checks the rules (no Google needed)

Locally the data is in `data/polls.json`. With `DEV_TICK=1` the dev server
runs the email job on `POST /__tick` (body `{"now": "<ISO time>"}`).

The browser walkthrough (phone, tablet, desktop) needs Playwright:

    npm install --no-save playwright@1.63.0
    npx playwright install chromium
    npm run test:browser
    TURNSTILE_STUB=1 npm run test:browser   # if Cloudflare cannot be reached

It never contacts Google or Mailgun: stand-ins sign tokens with a key the test
makes, and keep the emails so the test can follow an invite link.

## Working on it

- `FEATURES.md` lists the features, their settings and their tests; `ARCHITECTURE.md` shows how the parts fit together.
- `PLAN.md` lists what is done and what is open; `CHANGELOG.md` says what changed in each version; `CLAUDE.md` logs the decisions.
- Every pull request runs the tests and the version check on GitHub (the "CI" check); merge only when it is green.
- The version is in `VERSION` and in the page footer. Merging to `main` publishes the site and tags the version.
