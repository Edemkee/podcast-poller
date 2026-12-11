// Netlify Function: every /p/… address (a poll, its today page). Sends the page
// (public/index.html) with the poll's link-preview title and tab emoji written in, because
// Messenger and the like read the HTML without running its scripts. Everything else on the
// page still comes from the scripts after signing in; nothing private goes into these tags.
import { load } from "../../src/model.mjs";
import { pageMeta, renderPage } from "../../src/share.mjs";
import { pollStore } from "../lib/blob-store.mjs";

// The page itself, fetched from the site's own static files and kept for a few minutes.
let page = null;
async function shell(origin) {
  if (page && Date.now() - page.at < 5 * 60 * 1000) return page.html;
  const res = await fetch(new URL("/index.html", origin));
  if (!res.ok) throw new Error(`index.html answered ${res.status}`);
  page = { html: await res.text(), at: Date.now() };
  return page.html;
}

export default async (req) => {
  const url = new URL(req.url);
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" };
  let html;
  try {
    html = await shell(url.origin);
  } catch (err) {
    console.error("page function: no page:", err);
    return new Response("The page did not load. Try again in a moment.", { status: 503, headers });
  }
  try {
    const { data } = await pollStore().read();
    const meta = pageMeta(data ? load(data, { today: "", admins: [], nowIso: new Date().toISOString() }) : null, url.pathname);
    return new Response(renderPage(html, meta), { status: 200, headers });
  } catch (err) {
    // Without the data the page still works; only the preview title is the general one.
    console.error("page function: no data:", err);
    return new Response(html, { status: 200, headers });
  }
};

export const config = { path: "/p/*" };
