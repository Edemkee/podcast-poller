// "Sign in with Google": checks the ID token that Google's sign-in button hands the page.
// The token is a JWT signed by Google; it is checked here with Google's public keys, with
// no library and no Netlify imports, so the site can move to another host.
// Three things are taken from it: the account's ID ("sub"), which never leaves this server
// unhashed (see accountKey in src/session.mjs), the display name, and the email address
// (only if Google says it is verified), for invites and notifications. Everything else in
// the token (picture, locale, …) is ignored.
// Docs: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
import { createPublicKey, verify as verifySignature } from "node:crypto";

export const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const KEYS_FOR_MS = 60 * 60 * 1000; // Google rotates its keys every few weeks; refetch hourly
const SKEW_S = 60;                   // tolerate small clock differences

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
export const cleanName = (name) =>
  (typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 40) : "") || "Someone";

// Returns verify(idToken) -> { ok: true, sub, name, email } or { ok: false, reason }.
// email is null unless Google marks it verified.
// reason: "not-configured", "missing", "malformed", "unreachable", "unknown-key",
// "bad-signature", "wrong-issuer", "wrong-audience", "expired".
export function googleVerifier({ clientId, jwksUrl = GOOGLE_JWKS, fetchImpl = fetch, now = () => Date.now(), timeoutMs = 8000 } = {}) {
  let keys = null;
  let fetchedAt = 0;
  async function loadKeys(force) {
    if (!force && keys && now() - fetchedAt < KEYS_FOR_MS) return keys;
    const res = await fetchImpl(jwksUrl, { signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json();
    keys = new Map((json.keys || []).filter((k) => k && k.kid).map((k) => [k.kid, k]));
    fetchedAt = now();
    return keys;
  }

  return async function verify(token) {
    if (typeof clientId !== "string" || !clientId) return { ok: false, reason: "not-configured" };
    if (typeof token !== "string" || !token || token.length > 4096) return { ok: false, reason: "missing" };
    const parts = token.split(".");
    if (parts.length !== 3) return { ok: false, reason: "malformed" };
    let header, claims;
    try {
      header = decode(parts[0]);
      claims = decode(parts[1]);
    } catch {
      return { ok: false, reason: "malformed" };
    }
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !claims || typeof claims !== "object") {
      return { ok: false, reason: "malformed" };
    }

    let jwk;
    try {
      jwk = (await loadKeys(false)).get(header.kid) || (await loadKeys(true)).get(header.kid);
    } catch {
      return { ok: false, reason: "unreachable" };
    }
    if (!jwk) return { ok: false, reason: "unknown-key" };
    let good = false;
    try {
      good = verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`),
        createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"));
    } catch {
      good = false;
    }
    if (!good) return { ok: false, reason: "bad-signature" };

    const t = now() / 1000;
    if (!ISSUERS.has(claims.iss)) return { ok: false, reason: "wrong-issuer" };
    if (claims.aud !== clientId) return { ok: false, reason: "wrong-audience" };
    if (typeof claims.exp !== "number" || claims.exp < t - SKEW_S) return { ok: false, reason: "expired" };
    if (typeof claims.iat === "number" && claims.iat > t + SKEW_S) return { ok: false, reason: "malformed" };
    if (typeof claims.sub !== "string" || !claims.sub) return { ok: false, reason: "malformed" };
    const email = claims.email_verified === true && typeof claims.email === "string" ? claims.email.trim().toLowerCase() : null;
    return { ok: true, sub: claims.sub, name: cleanName(claims.name), email };
  };
}
