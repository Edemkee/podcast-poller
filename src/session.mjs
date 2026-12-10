// Sessions. After signing in with Google, the browser gets a signed cookie holding only the
// display name, the account key and an expiry time. Nothing about the session is stored on
// the server (the user record in the data says who may see which poll).
//
// The cookie is signed with a key derived from SESSION_SECRET, so changing it signs
// everyone out. It is HttpOnly (page scripts cannot read it),
// SameSite=Strict (other sites cannot send it) and Secure. It lasts SESSION_DAYS and rolls:
// a visit more than RENEW_AFTER_DAYS after it was issued gets a fresh one (shouldRenew), so
// people who come back at least once every SESSION_DAYS stay signed in on that browser. After
// SESSION_DAYS without a visit, or "Sign out", they sign in with Google again, and are checked
// against the access lists again (as they are on every request anyway).
import { createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = "recnight_session";
export const SESSION_DAYS = 90;
export const RENEW_AFTER_DAYS = 1;
const FLAGS = "Path=/; HttpOnly; SameSite=Strict; Secure";

// A visitor's key: a keyed one-way hash of their Google account ID. Answers are matched to
// accounts by this key, so the ID itself is never stored, and the key means nothing without
// SESSION_SECRET.
export function accountKey(sub, secret) {
  return createHmac("sha256", secret).update("account|" + sub).digest("base64url").slice(0, 22);
}

const signingKey = (secret) => createHmac("sha256", secret).update("session|v2").digest();

export function sessionCookie({ key, name }, { secret, nowMs }) {
  const payload = Buffer.from(JSON.stringify({ k: key, n: name, e: nowMs + SESSION_DAYS * 86400 * 1000 })).toString("base64url");
  const sig = createHmac("sha256", signingKey(secret)).update(payload).digest("base64url");
  return `${COOKIE}=${payload}.${sig}; ${FLAGS}; Max-Age=${SESSION_DAYS * 86400}`;
}

export const clearedCookie = () => `${COOKIE}=; ${FLAGS}; Max-Age=0`;

// Returns { key, name } for a valid, unexpired cookie, otherwise null.
export function readSession(cookieHeader, { secret, nowMs }) {
  if (!secret || typeof cookieHeader !== "string") return null;
  const raw = cookieHeader.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const [payload, sig, extra] = raw.slice(COOKIE.length + 1).split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const want = createHmac("sha256", signingKey(secret)).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let s;
  try {
    s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!s || typeof s.k !== "string" || typeof s.n !== "string" || typeof s.e !== "number" || s.e <= nowMs) return null;
  return { key: s.k, name: s.n, expires: s.e };
}

// True when the cookie was issued more than RENEW_AFTER_DAYS ago: time to send a fresh one.
export const shouldRenew = (session, nowMs) =>
  session.expires - nowMs < (SESSION_DAYS - RENEW_AFTER_DAYS) * 86400 * 1000;
