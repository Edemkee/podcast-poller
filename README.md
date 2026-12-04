# Recording night

A weekly poll for picking the podcast recording evening. One page, one small
server function, one JSON file of data.

Live at https://podcast-poller.netlify.app/

## Put it online (free Netlify account, about 10 minutes)

The site needs Netlify to install one package and bundle the function, so deploy
it from a Git repository rather than by dragging the folder into the browser.

1. Create a free account at github.com and a free account at netlify.com
   (you can sign up to Netlify with the GitHub account).
2. On GitHub, create a new repository (private is fine) and upload the contents
   of this folder: "Add file" > "Upload files", drag everything in, commit.
   Keep the folder structure (`public/`, `netlify/`, `src/`, `netlify.toml`,
   `package.json`).
3. On Netlify: "Add new project" > "Import an existing project" > GitHub >
   pick the repository. Leave the build settings as they are (they are read
   from `netlify.toml`) and deploy.
4. In Netlify, add the environment variable `POLL_PASSWORD` with the poll's
   password, which people type once when they sign in (Project configuration >
   Environment variables). Add `SESSION_SECRET` too: a long random string that
   signs the sign-in cookies (for example 40 letters and digits from a password
   generator). Both are secret.
5. Set up the human check (free): at dash.cloudflare.com (a free Cloudflare
   account is enough, no domain needed) open Turnstile > "Add widget", give it
   a name, add your `…netlify.app` hostname, leave the mode on "Managed", and
   create it. Copy the two keys into Netlify's environment variables:
   `TURNSTILE_SITE_KEY` (the site key) and `TURNSTILE_SECRET_KEY` (the secret
   key), then redeploy. Without them no poll can be created and every answer
   is refused.
6. Set up "Sign in with Google" (free): at console.cloud.google.com create a
   project, then open "Google Auth Platform" (or "APIs & Services > OAuth
   consent screen"), give the app a name and a support email, choose
   "External", and publish it ("In production"; the basic sign-in needs no
   review). Then "Clients" > "Create client" > "Web application", and under
   "Authorized JavaScript origins" add `https://podcast-poller.netlify.app`
   (your site's address). No redirect URI is needed. Copy the Client ID into
   Netlify as `GOOGLE_CLIENT_ID`, then redeploy.
7. Open the site, sign in with Google and the password, and open "Account key"
   at the bottom of the page. Put that key into Netlify as `POLL_OWNER_KEYS`
   and redeploy: that makes you the owner, who can change or remove anyone's
   answer.
8. Create this week's poll and share the link together with the password.

If you prefer the command line: `npm install`, then `npx netlify-cli deploy --prod`.

## Each week

Open the page, choose "This week" or "Next week" and press "Create poll".
The link stays the same every week. On Monday, the poll you made as "next week"
becomes "this week" with its answers intact, and the week that just ended is
deleted from the data file.

## Where the data lives

Everything is one JSON document, `polls.json`, in the site's Netlify Blobs store
`podcast-poll` (Netlify dashboard > your project > Blobs). Netlify's own disk is
read-only for a running site, so Blobs is the closest thing to a flat file there.
It survives redeploys. Next to it, `attempts.json` counts wrong passwords per
connection (as a hash of the IP address) for the timeout.

What is kept about people: with each answer, the Google display name and an
account key, a one-way hash of the Google account ID that means nothing without
`SESSION_SECRET`. Nothing else from Google (no email address, no picture) is
read or stored, there is no list of users, and answers are deleted with their
week. The sign-in cookie holds the name and the key, is signed, and ends when
the browser closes (or after 12 hours).

## Settings

- `POLL_PASSWORD` (required, secret): the poll's password, typed once when
  signing in. Set it only in Netlify's environment variables, never in the
  repository. Changing it needs a redeploy (Deploys > Trigger deploy) and signs
  everyone out.
- `SESSION_SECRET` (required, secret): signs the sign-in cookies and the
  account keys. Changing it signs everyone out and changes everyone's account
  key (answers of the current week lose their owner, and `POLL_OWNER_KEYS` must
  be updated).
- `GOOGLE_CLIENT_ID` (required, public): the Client ID of your Google sign-in
  client (step 6 above).
- `POLL_OWNER_KEYS` (optional): the owners' account keys, separated by commas
  (step 7 above). Owners can change or remove anyone's answer.
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (required): the keys of your
  Cloudflare Turnstile widget (step 5 above). The secret key is secret: only in
  Netlify. Changing them needs a redeploy.
- Three wrong passwords in a row from one connection mean a 15-minute wait
  (`MAX_TRIES` and `LOCK_MINUTES` in `src/poll-core.mjs`). A session lasts
  until the browser closes, at most 12 hours (`SESSION_HOURS` in
  `src/session.mjs`).
- Weeks run Monday to Sunday and "today" is judged in Europe/Budapest time.
  To change that, add an environment variable `POLL_TZ` in Netlify
  (for example `Europe/London`).
- Preset start times are the `PRESETS` line at the top of `public/app.js`.

## Try it on your own computer

Needs Node 20 or newer, nothing else. Cloudflare's test keys make the human
check always pass on your computer. Signing in needs a real Google client
whose "Authorized JavaScript origins" include `http://localhost:8888`:

    POLL_PASSWORD=try-me SESSION_SECRET=any-long-string \
    GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com \
    TURNSTILE_SITE_KEY=1x00000000000000000000AA \
    TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA \
    node dev-server.mjs      # then open http://localhost:8888
    node test/core.test.mjs  # checks the poll rules (no Google needed)

The browser walkthrough (phone, tablet, desktop) also needs Playwright:

    npm install --no-save playwright@1.63.0
    npx playwright install chromium
    npm run test:browser
    TURNSTILE_STUB=1 npm run test:browser   # if Cloudflare cannot be reached

The walkthrough never contacts Google: it swaps Google's button for a stand-in
that hands the page a token signed with a key the test makes, and the server
checks it against that key.

Locally the data is written to `data/polls.json` and `data/attempts.json`.

## Working on it

- `FEATURES.md` lists the features, their settings and their tests; `ARCHITECTURE.md` shows how the parts fit together.
- `PLAN.md` lists what is done and what is open; `CHANGELOG.md` says what changed in each version; `CLAUDE.md` logs the decisions.
- Every pull request runs the tests and the version check on GitHub (the "CI" check); merge only when it is green.
- The version is in `VERSION` and in the page footer. Changes arrive as pull requests; merging one to `main` publishes the site and tags the version.

## Good to know

- Nothing about the poll is shown without signing in with Google and the
  poll's password. Anyone with a Google account can try, but without the
  password they see nothing.
- Everyone has one answer per week, tied to their Google account: they can
  change it or clear it ("Clear my answers for this week"), but not anyone
  else's. Owners can change or remove every answer.
- Creating a poll, answering and removing also pass Cloudflare's human check.
