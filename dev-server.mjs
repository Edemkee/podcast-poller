// Local preview without Netlify: `node dev-server.mjs` then open http://localhost:8888
// Uses the same rules as the live site, with data kept in ./data/polls.json (or the file
// named by DATA_FILE, which the browser test uses). Settings come from the same environment
// variables as on Netlify (see .env.example). Only for tests:
//   FAKE_NOW               pretend it is this moment
//   GOOGLE_JWKS_URL        Google's keys from a stand-in
//   TURNSTILE_VERIFY_URL   Cloudflare's check from a stand-in
//   MAILGUN_API_BASE       Mailgun from a stand-in
//   DEV_TICK=1             POST /__tick runs the 15-minute email job now
import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "./src/poll-core.mjs";
import { runNotifications } from "./src/notify.mjs";
import { turnstileVerifier, SITEVERIFY } from "./src/turnstile.mjs";
import { googleVerifier, GOOGLE_JWKS } from "./src/google.mjs";
import { mailgunMailer } from "./src/mailer.mjs";
import { load } from "./src/model.mjs";
import { pageMeta, renderPage } from "./src/share.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const dataFile = process.env.DATA_FILE || join(root, "data", "polls.json");
const port = Number(process.env.PORT || 8888);
const baseUrl = `http://localhost:${port}`;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml" };

// A JSON file standing in for a Netlify Blobs document.
const store = {
  async read() {
    try {
      return { data: JSON.parse(await readFile(dataFile, "utf8")), etag: null };
    } catch {
      return { data: null, etag: null };
    }
  },
  async write(data) {
    await mkdir(dirname(dataFile), { recursive: true });
    await writeFile(dataFile, JSON.stringify(data, null, 2));
    return true;
  },
};
const env = process.env;
const admins = (env.ADMIN_KEYS || env.POLL_OWNER_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const verifyGoogle = googleVerifier({ clientId: env.GOOGLE_CLIENT_ID, jwksUrl: env.GOOGLE_JWKS_URL || GOOGLE_JWKS });
const verifyHuman = turnstileVerifier({ secret: env.TURNSTILE_SECRET_KEY, url: env.TURNSTILE_VERIFY_URL || SITEVERIFY });
const mailer = mailgunMailer({ apiKey: env.MAILGUN_API_KEY, domain: env.MAILGUN_DOMAIN, region: env.MAILGUN_REGION,
  from: env.MAIL_FROM, apiBase: env.MAILGUN_API_BASE });
const now = () => (env.FAKE_NOW ? new Date(env.FAKE_NOW) : undefined);

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, baseUrl);
    if (url.pathname === "/api/poll") {
      const body = req.method === "POST" ? await readJson(req) : null;
      const { status, json, setCookie } = await handle(store, req.method, body, {
        tz: env.POLL_TZ, sessionSecret: env.SESSION_SECRET, googleClientId: env.GOOGLE_CLIENT_ID, admins,
        siteKey: env.TURNSTILE_SITE_KEY, verifyHuman, verifyGoogle, mailer, baseUrl,
        client: req.socket.remoteAddress, cookie: req.headers.cookie || "", contentType: req.headers["content-type"] || "",
        query: Object.fromEntries(url.searchParams), now: now(),
      });
      res.writeHead(status, {
        "content-type": "application/json", "cache-control": "no-store",
        ...(setCookie ? { "set-cookie": setCookie } : {}),
      });
      return res.end(JSON.stringify(json));
    }
    if (url.pathname === "/__tick" && env.DEV_TICK === "1" && req.method === "POST") {
      const body = (await readJson(req)) || {};
      const result = await runNotifications(store, { now: body.now ? new Date(body.now) : now(), tz: env.POLL_TZ, admins, mailer, baseUrl });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(result));
    }
    // A poll's address: the page with its link-preview title and emoji, as on Netlify.
    if (url.pathname.startsWith("/p/")) {
      const html = await readFile(join(root, "public", "index.html"), "utf8");
      const { data } = await store.read();
      const meta = pageMeta(data ? load(data, { today: "", admins: [], nowIso: new Date().toISOString() }) : null, url.pathname);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(renderPage(html, meta));
    }
    // Files from public/; every other address (/invite/…, /new, /admin) is the page.
    let path = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
    if (!extname(path)) path = "/index.html";
    try {
      const file = await readFile(join(root, "public", path));
      res.writeHead(200, { "content-type": types[extname(path)] || "application/octet-stream" });
      res.end(file);
    } catch {
      res.writeHead(404).end("Not found");
    }
  })
  .listen(port, () => console.log(baseUrl));
