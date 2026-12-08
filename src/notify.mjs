// The emails that go out on their own, checked every 15 minutes by the scheduled function
// (netlify/functions/notify.mjs). For each poll with emails on, and each round still to come:
//   - finalization: at the poll's finalization time, the leading slot becomes final and
//     everyone gets the leading day and its start times (once per round). Finalization
//     itself happens even with emails off.
//   - nudge: after STALE_DAYS with no new answers in the round running now, those who
//     have not answered get the leading day so far (once per round).
//   - reminders: everyone, DAY_BEFORE and SOON before the final (else leading) slot. If the
//     slot changes, the reminder for the new slot goes out too.
// Changes are saved before any email is sent, so two runs at once cannot send twice.
import { DAY, HOUR, MINUTE, todayIn, zonedToUtc, DEFAULT_TZ } from "./time.mjs";
import { ensureRound, finalizeTime, leadingDay, load, pollUrl, purge, roundDates, targetSlot, visibleRounds, ALL_DAY, isAllDay } from "./model.mjs";
import { templates } from "./emails.mjs";
import { sendEach } from "./mailer.mjs";

export const STALE_DAYS = 3;
export const DAY_BEFORE = 24 * HOUR;
export const SOON = 30 * MINUTE;

export async function runNotifications(store, { now = new Date(), tz = DEFAULT_TZ, admins = [], mailer = null, baseUrl = "" } = {}) {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const today = todayIn(tz, now);
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: raw, etag } = await store.read();
    const data = load(raw, { today, admins, nowIso });
    let changed = !raw || raw.version !== 2;
    changed = purge(data, { today, nowMs, admins }) || changed;
    const outbox = [];

    for (const p of Object.values(data.polls)) {
      const link = baseUrl + pollUrl(p);
      const everyone = Object.keys(p.members).map((uid) => data.users[uid]).filter((u) => u && u.email);
      for (const k of visibleRounds(p, today)) {
        const dates = roundDates(p, k);
        if (dates[dates.length - 1] < today) continue; // this round's days are over
        if (!p.rounds[String(k)]) changed = true;
        const round = ensureRound(p, k, nowIso);

        // 1. Finalization time reached.
        const ft = finalizeTime(p, k, tz);
        if (ft !== null && nowMs >= ft && !round.sent.finalized) {
          round.sent.finalized = nowIso;
          changed = true;
          const lead = leadingDay({ ...round, final: null }, dates, isAllDay(p));
          if (lead && !round.final) round.final = { date: lead.date, time: lead.times[0], by: "auto", at: nowIso };
          if (lead && p.notify) {
            outbox.push({ to: everyone.map((u) => u.email), build: () => templates.finalized({ pollName: p.name, lead, link }) });
          }
        }
        if (!p.notify) continue;

        // 2. No answers for a few days: nudge those who have not answered. Only for the round
        //    running now; next week's round, already visible, waits for its own turn.
        if (k === visibleRounds(p, today)[0] && !round.final && !round.sent.stale) {
          const last = Date.parse(round.lastAnswerAt || round.openedAt);
          if (nowMs - last >= STALE_DAYS * DAY) {
            round.sent.stale = nowIso;
            changed = true;
            const answered = new Set(Object.values(round.responses).map((r) => r.owner));
            const waiting = everyone.filter((u) => !answered.has(u.id));
            const lead = leadingDay(round, dates, isAllDay(p));
            if (waiting.length) outbox.push({ to: waiting.map((u) => u.email), build: () => templates.stale({ pollName: p.name, lead, link }) });
          }
        }

        // 3. Reminders before the final (else leading) slot.
        const slot = targetSlot(round, dates, isAllDay(p));
        if (slot) {
          // A whole day has no start time: its day-before reminder goes at 09:00 the day
          // before, and there is no "starting soon".
          const whole = slot.time === ALL_DAY;
          const at = zonedToUtc(slot.date, whole ? "09:00" : slot.time, tz);
          const key = `${slot.date} ${slot.time}`;
          if (!whole && nowMs < at && nowMs >= at - SOON) {
            if (round.sent.soon !== key) {
              round.sent.soon = key;
              changed = true;
              outbox.push({ to: everyone.map((u) => u.email), build: () => templates.soon({ pollName: p.name, slot, link }) });
            }
          } else if (nowMs < at && nowMs >= at - DAY_BEFORE) {
            if (round.sent.dayBefore !== key) {
              round.sent.dayBefore = key;
              changed = true;
              outbox.push({ to: everyone.map((u) => u.email), build: () => templates.dayBefore({ pollName: p.name, slot, link }) });
            }
          }
        }
      }
    }

    if (!changed || (await store.write(data, etag))) {
      // With email switched off (Admin page), nothing goes out, but what was due is marked as
      // done above, so switching it on later does not send a backlog of old reminders.
      if (data.settings.email !== true) outbox.length = 0;
      const results = [];
      for (const m of outbox) results.push(await sendEach(mailer, m.to, m.build));
      return {
        sent: results.reduce((n, r) => n + r.sent.length, 0),
        failed: results.reduce((n, r) => n + r.failed.length, 0),
      };
    }
  }
  return { sent: 0, failed: 0, clash: true };
}
