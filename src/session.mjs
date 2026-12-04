// Sessions without a user database. After signing in with Google and the poll's password,
// the browser gets a signed cookie holding only the display name, a one-way account key and
// an expiry time. Nothing about the session is stored on the server.
//
// The cookie is signed with a key derived from SESSION_SECRET and the poll's password, so
// changing either signs everyone out. It is HttpOnly (page scripts cannot read it),
// SameSite=Strict (other sites cannot send it) and Secure, and it has no Max-Age, so the
// browser drops it when it closes; the server stops accepting it after SESSION_HOURS anyway.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = "recnight_session";
export const SESSION_HOURS = 12;
const FLAGS = "Path=/; HttpOnly; SameSite=Strict; Secure";

// A visitor's key: a keyed one-way hash of their Google account ID. Answers are matched to
// accounts by this key, so the ID itself is never stored, and the key means nothing without
// SESSION_SECRET.
export function accountKey(sub, secret) {
  return createHmac("sha256", secret).update("account|" + sub).digest("base64url").slice(0, 22);
}

function signingKey(secret, password) {
  const pw = createHash("sha256").update(password, "utf8").digest("hex");
  return createHmac("sha256", secret).update("session|" + pw).digest();
}

export function sessionCookie({ key, name }, { secret, password, nowMs }) {
  const payload = Buffer.from(JSON.stringify({ k: key, n: name, e: nowMs + SESSION_HOURS * 3600 * 1000 })).toString("base64url");
  const sig = createHmac("sha256", signingKey(secret, password)).update(payload).digest("base64url");
  return `${COOKIE}=${payload}.${sig}; ${FLAGS}`;
}

export const clearedCookie = () => `${COOKIE}=; ${FLAGS}; Max-Age=0`;

// Returns { key, name } for a valid, unexpired cookie, otherwise null.
export function readSession(cookieHeader, { secret, password, nowMs }) {
  if (!secret || !password || typeof cookieHeader !== "string") return null;
  const raw = cookieHeader.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const [payload, sig, extra] = raw.slice(COOKIE.length + 1).split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const want = createHmac("sha256", signingKey(secret, password)).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let s;
  try {
    s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!s || typeof s.k !== "string" || typeof s.n !== "string" || typeof s.e !== "number" || s.e <= nowMs) return null;
  return { key: s.k, name: s.n };
}
