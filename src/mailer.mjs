// Sends email through Mailgun's HTTP API (no library). One message per recipient, so
// nobody sees anyone else's address.
// Settings: MAILGUN_API_KEY (secret), MAILGUN_DOMAIN (e.g. sandbox….mailgun.org),
// MAILGUN_REGION ("us" or "eu", where the Mailgun domain lives), MAIL_FROM (optional).
// Docs: https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages
export const MAILGUN_US = "https://api.mailgun.net";
export const MAILGUN_EU = "https://api.eu.mailgun.net";

export function mailgunMailer({ apiKey, domain, region, from, apiBase, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  if (!apiKey || !domain) return null; // email not set up
  const base = apiBase || (String(region).toLowerCase() === "eu" ? MAILGUN_EU : MAILGUN_US);
  const sender = from || `Recording night <postmaster@${domain}>`;
  const auth = "Basic " + Buffer.from("api:" + apiKey).toString("base64");
  return {
    async send({ to, subject, text, html }) {
      const form = new URLSearchParams({ from: sender, to, subject, text });
      if (html) form.set("html", html);
      const res = await fetchImpl(`${base}/v3/${domain}/messages`, {
        method: "POST", headers: { authorization: auth }, body: form, signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        let detail = "";
        try {
          detail = (await res.text()).slice(0, 200);
        } catch {}
        throw new Error(`Mailgun answered ${res.status}${detail ? ": " + detail : ""}`);
      }
    },
  };
}

// Sends one message to each address; never throws. Returns { sent: [...], failed: [{ to, error }] }.
export async function sendEach(mailer, addresses, build) {
  const out = { sent: [], failed: [] };
  if (!mailer) return out;
  for (const to of [...new Set(addresses.filter(Boolean))]) {
    try {
      await mailer.send({ to, ...build(to) });
      out.sent.push(to);
    } catch (err) {
      console.error(`email to one recipient failed: ${err && err.message}`);
      out.failed.push({ to, error: String(err && err.message) });
    }
  }
  return out;
}
