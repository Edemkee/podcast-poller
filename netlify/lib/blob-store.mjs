// Shared by the Netlify functions: the Blobs store and the settings. Not a function itself
// (it lives outside netlify/functions), so Netlify does not publish it as an endpoint.
import { getStore } from "@netlify/blobs";
import { mailgunMailer } from "../../src/mailer.mjs";
import { turnstileVerifier } from "../../src/turnstile.mjs";

// Netlify's storage now and then refuses a call (seen as "401" in the function log).
// Try each call a few times before giving up. Repeating a conditional save is safe:
// if the first try did land, the repeat is rejected and the core re-reads the file.
async function steady(what, fn) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      console.error(`storage ${what} failed (try ${attempt} of 3):`, err && err.message);
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
  throw last;
}

// One JSON document in the store, read and saved conditionally (etag).
export function document(blobs, key) {
  return {
    async read() {
      const found = await steady(`read ${key}`, () => blobs.getWithMetadata(key, { type: "json" }));
      return found ? { data: found.data, etag: found.etag } : { data: null, etag: null };
    },
    async write(data, etag) {
      // Only save if nobody else saved in between; the core retries on a fresh copy.
      const { modified } = await steady(`save ${key}`, () =>
        blobs.setJSON(key, data, etag ? { onlyIfMatch: etag } : { onlyIfNew: true })
      );
      return modified;
    },
  };
}


export const pollStore = () => document(getStore({ name: "podcast-poll", consistency: "strong" }), "polls.json");

const list = (v) => (v || "").split(",").map((k) => k.trim()).filter(Boolean);

// Every setting is a Netlify environment variable (see .env.example).
export function settings() {
  const env = process.env;
  return {
    tz: env.POLL_TZ,
    sessionSecret: env.SESSION_SECRET,
    googleClientId: env.GOOGLE_CLIENT_ID,
    // ADMIN_KEYS; POLL_OWNER_KEYS is its name from v0.7.0 and still works.
    admins: list(env.ADMIN_KEYS || env.POLL_OWNER_KEYS),
    siteKey: env.TURNSTILE_SITE_KEY,
    verifyHuman: turnstileVerifier({ secret: env.TURNSTILE_SECRET_KEY }),
    mailer: mailgunMailer({ apiKey: env.MAILGUN_API_KEY, domain: env.MAILGUN_DOMAIN, region: env.MAILGUN_REGION, from: env.MAIL_FROM }),
  };
}
