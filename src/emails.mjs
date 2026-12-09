// The emails. Each template returns { subject, text, html }. Plain words, one link.
import { longDate } from "./time.mjs";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function wrap(lines, link, linkText) {
  const text = [...lines, "", `${linkText}: ${link}`].join("\n");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#141b33;max-width:520px">`
    + lines.map((l) => (l ? `<p style="margin:0 0 12px">${esc(l)}</p>` : "")).join("")
    + `<p style="margin:20px 0"><a href="${esc(link)}" style="background:#2b3fbf;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700">${esc(linkText)}</a></p>`
    + `<p style="margin:0;color:#667;font-size:13px">${esc(link)}</p></div>`;
  return { text, html };
}

const slots = (lead) => lead.times.join(" or ");
// "day" is a whole day (an all-day poll): no start time to name.
const whole = (t) => t === "day";

export const templates = {
  invite: ({ pollName, by, link, minutes }) => ({
    subject: `You're invited to “${pollName}”`,
    ...wrap([
      `${by} invited you to the poll “${pollName}”.`,
      `Open the link and sign in with Google using this email address. The link works once, for ${minutes} minutes.`,
    ], link, "Open the invite"),
  }),

  manual: ({ pollName, by, subject, message, link }) => ({
    subject: subject || `A message about “${pollName}”`,
    ...wrap([...String(message || "").split(/\r?\n/), "", `— ${by}, about “${pollName}”`], link, "Open the poll"),
  }),

  // No answers for a few days: nudge those who have not answered yet.
  stale: ({ pollName, lead, link }) => ({
    subject: `Still waiting for your answer: “${pollName}”`,
    ...wrap([
      `Nobody has answered “${pollName}” for a few days, and you have not picked your evenings yet.`,
      lead
        ? `The leading day so far is ${longDate(lead.date)}${whole(lead.times[0]) ? "" : `, at ${slots(lead)}`}.`
        : "No evening has been picked yet.",
      "Mark the evenings you can make, so the group can settle on one.",
    ], link, "Answer the poll"),
  }),

  finalized: ({ pollName, lead, link }) => ({
    subject: `Decided: ${longDate(lead.date)}${whole(lead.times[0]) ? "" : `, ${lead.times[0]}`} (“${pollName}”)`,
    ...wrap([
      `“${pollName}” is decided.`,
      whole(lead.times[0]) ? `It is ${longDate(lead.date)}.` : lead.times.length > 1
        ? `${longDate(lead.date)}: the leading start times were ${slots(lead)}; it is ${lead.times[0]}.`
        : `It is ${longDate(lead.date)} at ${lead.times[0]}.`,
    ], link, "See the poll"),
  }),

  // Sent about a day ahead (later, if the leading slot changes within the last day).
  dayBefore: ({ pollName, slot, link }) => ({
    subject: `Coming up: ${longDate(slot.date)}${whole(slot.time) ? "" : ` at ${slot.time}`} (“${pollName}”)`,
    ...wrap([`A reminder: “${pollName}” is on ${longDate(slot.date)}${whole(slot.time) ? "" : ` at ${slot.time}`}.`], link, "See the poll"),
  }),

  soon: ({ pollName, slot, link }) => ({
    subject: `Starting soon, at ${slot.time}: “${pollName}”`,
    ...wrap([`“${pollName}” starts soon: today, ${longDate(slot.date)}, at ${slot.time}.`], link, "See the poll"),
  }),
};

export const TEMPLATE_NAMES = Object.keys(templates);

// Made-up values for a test email of any template.
export function sample(name, { baseUrl, adminName }) {
  const lead = { date: "2026-12-10", times: ["20:00", "21:30"] };
  const link = `${baseUrl}/`;
  const args = {
    invite: { pollName: "Sample poll", by: adminName, link, minutes: 15 },
    manual: { pollName: "Sample poll", by: adminName, subject: "A test message", message: "This is a test of the manual email.", link },
    stale: { pollName: "Sample poll", lead, link },
    finalized: { pollName: "Sample poll", lead, link },
    dayBefore: { pollName: "Sample poll", slot: { date: lead.date, time: "20:00" }, link },
    soon: { pollName: "Sample poll", slot: { date: lead.date, time: "20:00" }, link },
  }[name];
  const t = templates[name](args);
  return { ...t, subject: `[Test] ${t.subject}` };
}
