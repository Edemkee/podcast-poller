// Talking to the server: GET views and POST actions on /api/poll.
const API = "/api/poll";
const unreachable = "Could not reach the site. Check your connection and try again.";

async function request(url, init, tries) {
  let failure = unreachable;
  let last = { status: 0, json: null };
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 700 * attempt));
    let res, json = null;
    try {
      res = await fetch(url, init);
      json = await res.json();
    } catch {}
    if (res && res.ok && json) return json;
    failure = (json && json.error) || unreachable;
    last = { status: res ? res.status : 0, json };
    if (res && res.status < 500) break; // a refusal: do not repeat
  }
  throw Object.assign(new Error(failure), last);
}

// Reads are retried quietly after a hiccup (5xx, dropped connection).
export const view = (params = {}) =>
  request(`${API}?${new URLSearchParams(params)}`, { cache: "no-store" }, 3);

// Changes too, except those carrying a human-check token, which works only once.
export const send = (body) =>
  request(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    body && body.human !== undefined ? 1 : 3);

export const signedOut = (err) => err && err.status === 401 && err.json && err.json.signin;
