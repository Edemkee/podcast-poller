// Netlify Scheduled Function: every 15 minutes, sends the emails that are due (reminders,
// nudges, finalization; see src/notify.mjs). Runs only on the published site.
import { runNotifications } from "../../src/notify.mjs";
import { pollStore, settings } from "../lib/blob-store.mjs";

export default async (req, context) => {
  const s = settings();
  const baseUrl = process.env.SITE_URL || (context && context.site && context.site.url) || process.env.URL || "";
  try {
    const result = await runNotifications(pollStore(), { tz: s.tz, admins: s.admins, mailer: s.mailer, baseUrl });
    if (result.sent || result.failed) console.log(`notifications: ${result.sent} sent, ${result.failed} failed`);
  } catch (err) {
    console.error("notifications failed:", err);
  }
};

export const config = { schedule: "*/15 * * * *" };
