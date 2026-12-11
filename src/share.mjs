// What a poll shows outside the page itself: the emoji in the browser tab, and the title in
// link previews (Messenger and the like read the page's HTML without running its scripts, so
// the server writes the title into the page for /p/… addresses: see netlify/functions/page.mjs).
// Only what the owner chose for sharing goes into these tags, and nothing else about the poll.
import { Refusal } from "./model.mjs";

// One emoji, as one character on screen (flags, skin tones and joined emoji count as one).
export function cleanIcon(raw) {
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 32) throw new Refusal(400, "Choose one emoji for the tab icon.");
  const text = raw.trim();
  const parts = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)];
  if (parts.length !== 1 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)) {
    throw new Refusal(400, "Choose one emoji for the tab icon.");
  }
  return text;
}

// A link preview's title: up to 80 characters, or null for the default.
export function cleanShareTitle(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new Refusal(400, "Bad link preview title.");
  const text = raw.trim().replace(/\s+/g, " ");
  if (text.length > 80) throw new Refusal(400, "Keep the link preview title to 80 characters.");
  return text || null;
}

// The emoji as a tab icon: a small SVG with the emoji as its text.
export const emojiIconHref = (emoji) =>
  "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${emoji}</text></svg>`);

// For /p/<poll> and /p/<poll>/today (also the older /p/<creator>/<poll>): the poll's preview
// title (its own, else the poll's name; on the today page its own, else the question) and its
// emoji. Null when the address names no poll, or a today page that is switched off.
export function pageMeta(data, pathname) {
  const today = /^\/p\/([^/]+)\/today\/?$/.exec(pathname || "");
  const m = today || /^\/p\/(?:[^/]+\/)?([^/]+?)\/?$/.exec(pathname || "");
  if (!m) return null;
  const p = data && data.polls && data.polls[m[1].split("-").pop()];
  if (!p) return null;
  const icon = p.icon || null;
  if (today) {
    const page = p.todayPage || {};
    if (!page.enabled) return null;
    return { title: page.shareTitle || page.text, icon };
  }
  return { title: p.shareTitle || p.name, icon };
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// The page (public/index.html) with the title, the preview tags and the icon written in.
export function renderPage(html, meta) {
  if (!meta) return html;
  let out = html.replace(/<title>[^<]*<\/title>/, `<title>${escape(meta.title)}</title>\n  <meta property="og:title" content="${escape(meta.title)}">\n  <meta property="og:type" content="website">\n  <meta name="twitter:title" content="${escape(meta.title)}">`);
  if (meta.icon) out = out.replace(/<link rel="icon" href="[^"]*">/, `<link rel="icon" href="${escape(emojiIconHref(meta.icon))}">`);
  return out;
}
