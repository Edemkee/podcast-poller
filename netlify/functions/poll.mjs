// Netlify Function: GET/POST /api/poll. A thin wrapper around src/poll-core.mjs.
import { handle } from "../../src/poll-core.mjs";
import { googleVerifier } from "../../src/google.mjs";
import { pollStore, settings } from "../lib/blob-store.mjs";

// Kept between requests while the function stays warm, so Google's keys are not fetched every time.
let google = null;

export default async (req, context) => {
  let body = null;
  if (req.method === "POST") {
    try {
      body = await req.json();
    } catch {
      body = null;
    }
  }
  const url = new URL(req.url);
  const headers = new Headers({ "cache-control": "no-store" });
  google ||= googleVerifier({ clientId: process.env.GOOGLE_CLIENT_ID });
  try {
    const { status, json, setCookie } = await handle(pollStore(), req.method, body, {
      ...settings(),
      verifyGoogle: google,
      client: (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || "",
      cookie: req.headers.get("cookie") || "",
      contentType: req.headers.get("content-type") || "",
      query: Object.fromEntries(url.searchParams),
      baseUrl: process.env.SITE_URL || url.origin,
    });
    if (setCookie) headers.append("set-cookie", setCookie);
    return Response.json(json, { status, headers });
  } catch (err) {
    console.error("poll function failed:", err);
    return Response.json({ error: "The poll's storage did not answer. Try again in a moment." }, { status: 503, headers });
  }
};

export const config = { path: "/api/poll" };
