// Every rule of the site, so the same code runs on Netlify and in the local dev server.
// The data is one JSON document (see src/model.mjs). Nothing is shown or changed without a
// session from signing in with Google (src/google.mjs, src/session.mjs); what a person may
// see and do depends on their role:
//   admin  (account keys in ADMIN_KEYS): everything, including the admin dashboard
//   owner  of a poll: change it, invite and remove members, decide, email everyone
//   member of a poll: see it and answer
// Anyone who owns a poll (and every admin) may create polls.
import { createHash, randomBytes } from "node:crypto";
import { accountKey, clearedCookie, readSession, sessionCookie } from "./session.mjs";
import {
  INVITE_MINUTES, MAX_USERS, Refusal, canManage, canSee, checkDates, currentRound, ensureRound, expiresOn,
  finalizeDate, finalizeTime, isPast, leadingDay, load, newPollId, ownsAny, pollUrl, purge, roleIn,
  roundDates, roundEnd, roundStart, slugify, tally, visibleRounds,
} from "./model.mjs";
import { DEFAULT_TZ, isDate, isTime, mondayOf, todayIn } from "./time.mjs";
import { TEMPLATE_NAMES, sample, templates } from "./emails.mjs";
import { sendEach } from "./mailer.mjs";

export { DEFAULT_TZ, addDays, mondayOf, todayIn } from "./time.mjs";

const HUMAN_ACTIONS = new Set(["signin", "vote", "removeAnswer"]);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const hashToken = (t) => createHash("sha256").update(String(t)).digest("hex");
// "j•••@gmail.com", to say which address an invite was for without spelling it out.
const maskEmail = (e) => e.replace(/^(.)[^@]*/, "$1•••");

async function checkHuman(body, opts) {
  const human = opts.verifyHuman ? await opts.verifyHuman(body.human, opts.client) : { ok: false, reason: "not-configured" };
  if (!human.ok) {
    if (human.reason === "not-configured") throw new Refusal(403, "The site is switched off: the human check has not been set up yet.");
    if (human.reason === "unreachable") throw new Refusal(503, "Could not reach the human check. Try again in a moment.");
    throw new Refusal(403, "Could not confirm you are human. Wait for the human check under the button to finish, then try again.");
  }
}

async function checkGoogle(body, opts) {
  const google = opts.verifyGoogle ? await opts.verifyGoogle(body.credential) : { ok: false, reason: "not-configured" };
  if (!google.ok) {
    if (google.reason === "unreachable") throw new Refusal(503, "Could not reach Google to check the sign-in. Try again in a moment.");
    if (google.reason === "expired") throw new Refusal(401, "The Google sign-in has expired. Sign in with Google again.");
    if (google.reason === "missing") throw new Refusal(401, "Sign in with Google first.");
    throw new Refusal(401, "Google did not confirm the sign-in. Sign in with Google again.");
  }
  if (!google.email) throw new Refusal(401, "This Google account has no verified email address, which the site needs.");
  return google;
}

function cleanSlots(slots, dates) {
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) {
    throw new Refusal(400, "The answer is missing its day choices.");
  }
  const allowed = new Set(dates);
  const out = {};
  for (const [day, times] of Object.entries(slots)) {
    if (!allowed.has(day)) throw new Refusal(400, "One of the days is not in this poll.");
    if (!Array.isArray(times) || times.some((t) => !isTime(t))) throw new Refusal(400, "Start times must look like 19:00.");
    const unique = [...new Set(times)].sort();
    if (unique.length > 6) throw new Refusal(400, "Too many start times for one day.");
    if (unique.length) out[day] = unique;
  }
  return out;
}

function cleanFinalize(body, cadence, dates) {
  if (!cadence) {
    const f = body.finalizeAt;
    if (f == null) return { finalizeAt: null, finalizeWeekly: null };
    if (!isDate(f.date) || !isTime(f.time)) throw new Refusal(400, "The finalization time needs a date and a time.");
    if (f.date > dates[dates.length - 1]) throw new Refusal(400, "The finalization date must not be after the poll's last day.");
    return { finalizeAt: { date: f.date, time: f.time }, finalizeWeekly: null };
  }
  const f = body.finalizeWeekly;
  if (f == null) return { finalizeAt: null, finalizeWeekly: null };
  if (!Number.isInteger(f.weekday) || f.weekday < 0 || f.weekday > 6 || !isTime(f.time)) {
    throw new Refusal(400, "The weekly finalization needs a weekday and a time.");
  }
  return { finalizeAt: null, finalizeWeekly: { weekday: f.weekday, time: f.time } };
}

const cleanName = (name) => {
  const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  if (!n) throw new Refusal(400, "Give the poll a name.");
  if (n.length > 60) throw new Refusal(400, "Keep the poll's name to 60 characters.");
  return n;
};

// ---------- what each page gets ----------
function pollSummary(p, uid, admin, today) {
  const dates = visibleRounds(p, today).flatMap((k) => roundDates(p, k));
  return {
    id: p.id, url: pollUrl(p), name: p.name, cadence: p.cadence,
    role: roleIn(p, uid) || (admin ? "admin" : null),
    past: isPast(p, today), expiresOn: expiresOn(p),
    next: dates.find((d) => d >= today) || null,
  };
}

function visiblePolls(data, uid, admin) {
  return Object.values(data.polls).filter((p) => canSee(p, uid, admin));
}

function meView(data, me, admin) {
  const u = data.users[me.key];
  return { name: me.name, email: u ? u.email : null, key: me.key, admin, canCreate: admin || ownsAny(data, me.key) };
}

function homeView(data, me, admin, today, opts) {
  return {
    today, emailReady: !!opts.mailer,
    me: meView(data, me, admin),
    polls: visiblePolls(data, me.key, admin).map((p) => pollSummary(p, me.key, admin, today))
      .sort((a, b) => Number(a.past) - Number(b.past) || a.name.localeCompare(b.name)),
  };
}

function pollView(data, p, me, admin, today, opts) {
  const manage = canManage(p, me.key, admin);
  const rounds = visibleRounds(p, today).map((k) => {
    const round = p.rounds[String(k)] || { responses: {}, final: null };
    const dates = roundDates(p, k);
    const responses = {};
    for (const r of Object.values(round.responses || {})) {
      const mine = !!r.owner && r.owner === me.key;
      responses[r.id] = { id: r.id, name: r.name, slots: r.slots || {}, ...(r.away ? { away: true } : {}),
        updatedAt: r.updatedAt, mine, editable: mine || manage };
    }
    return { k, start: roundStart(p, k), end: roundEnd(p, k), dates, responses, final: round.final || null,
      finalizeOn: finalizeDate(p, k), leaders: tally(round, dates).leaders };
  });
  const view = {
    id: p.id, url: pollUrl(p), name: p.name, cadence: p.cadence, role: roleIn(p, me.key) || (admin ? "admin" : null),
    manage, past: isPast(p, today), expiresOn: expiresOn(p), rounds,
    notify: !!p.notify, finalizeAt: p.finalizeAt || null, finalizeWeekly: p.finalizeWeekly || null,
  };
  if (manage) {
    view.members = Object.entries(p.members).map(([uid, role]) => {
      const u = data.users[uid];
      if (u) return { id: uid, role, name: u.name, email: u.email };
      // Carried over from v0.7.0 and not signed in since: the name from their answers.
      const answer = Object.values(p.rounds).flatMap((r) => Object.values(r.responses)).find((r) => r.owner === uid);
      return { id: uid, role, name: answer ? answer.name : "Someone", email: null, pending: true };
    }).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "owner" ? -1 : 1));
    view.invites = Object.values(data.invites).filter((i) => i.pollId === p.id && !i.usedAt)
      .map((i) => ({ email: i.email, expiresAt: i.expiresAt }));
  }
  return {
    today, me: meView(data, me, admin), poll: view, siteKey: opts.siteKey || null, emailReady: !!opts.mailer,
    pollCount: visiblePolls(data, me.key, admin).length,
  };
}

function adminView(data, me, today, opts) {
  const users = Object.values(data.users).map((u) => ({
    id: u.id, name: u.name, email: u.email, createdAt: u.createdAt, lastSeen: u.lastSeen,
    admin: (opts.admins || []).includes(u.id),
    polls: Object.values(data.polls).filter((p) => roleIn(p, u.id)).map((p) => ({ id: p.id, name: p.name, role: roleIn(p, u.id) })),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const polls = Object.values(data.polls).map((p) => ({ ...pollSummary(p, me.key, true, today),
    members: Object.keys(p.members).length })).sort((a, b) => a.name.localeCompare(b.name));
  return { me: meView(data, me, true), users, polls, emailReady: !!opts.mailer, templates: TEMPLATE_NAMES };
}

// ---------- changes ----------
function needPoll(data, id, me, admin) {
  const p = typeof id === "string" ? data.polls[id] : null;
  if (!p || !canSee(p, me.key, admin)) throw new Refusal(404, "That poll does not exist, or you are not in it.");
  return p;
}
function needManage(p, me, admin) {
  if (!canManage(p, me.key, admin)) throw new Refusal(403, "Only the poll's owner can do that.");
}
function needRound(p, k, today) {
  if (!visibleRounds(p, today).includes(k)) throw new Refusal(404, "That round of the poll is over. Reload the page.");
}
function needMailer(opts) {
  if (!opts.mailer) throw new Refusal(503, "Email has not been set up for this site yet.");
}

// Returns { extra, outbox }: what to add to the answer, and emails to send once saved.
function apply(data, body, ctx) {
  const { me, admin, today, nowIso, nowMs, newId, opts } = ctx;
  const outbox = [];
  const link = (p) => (opts.baseUrl || "") + pollUrl(p);
  const emailsOf = (p) => Object.keys(p.members).map((uid) => data.users[uid]).filter((u) => u && u.email).map((u) => u.email);

  switch (body.action) {
    case "vote": {
      const p = needPoll(data, body.pollId, me, admin);
      const k = body.round;
      needRound(p, k, today);
      const dates = roundDates(p, k);
      const away = body.away === true;
      const slots = cleanSlots(body.slots, dates);
      if (away && Object.keys(slots).length) throw new Refusal(400, "Choose evenings or “Can't make it”, not both.");
      if (!away && !Object.keys(slots).length) throw new Refusal(400, "Pick at least one evening, or choose “Can't make it”.");
      const round = ensureRound(p, k, nowIso);
      // Change the answer named by id (yours, or anyone's for an owner), else your own answer
      // for this round, else start a new one. One answer per account per round.
      let target = typeof body.id === "string" ? round.responses[body.id] || null : null;
      if (target && target.owner !== me.key && !canManage(p, me.key, admin)) throw new Refusal(403, "You can only change your own answer.");
      if (!target) target = Object.values(round.responses).find((r) => r.owner === me.key) || null;
      if (!target) {
        if (Object.keys(round.responses).length >= 50) throw new Refusal(400, "This poll already has 50 answers.");
        const id = newId();
        target = round.responses[id] = { id, name: me.name, owner: me.key };
      }
      if (target.owner === me.key) target.name = me.name;
      target.slots = slots;
      if (away) target.away = true;
      else delete target.away;
      target.updatedAt = nowIso;
      round.lastAnswerAt = nowIso;
      return { extra: { id: target.id }, outbox };
    }

    case "removeAnswer": {
      const p = needPoll(data, body.pollId, me, admin);
      needRound(p, body.round, today);
      const round = p.rounds[String(body.round)];
      const target = round && typeof body.id === "string" ? round.responses[body.id] : null;
      if (!target) return { extra: {}, outbox }; // already gone
      if (target.owner !== me.key && !canManage(p, me.key, admin)) throw new Refusal(403, "You can only remove your own answer.");
      delete round.responses[body.id];
      return { extra: {}, outbox };
    }

    case "createPoll": {
      if (!admin && !ownsAny(data, me.key)) throw new Refusal(403, "Only poll owners and admins can create polls.");
      const name = cleanName(body.name);
      const cadence = body.cadence;
      if (![0, 1, 2, 3, 4].includes(cadence)) throw new Refusal(400, "Choose one time, or every 1, 2, 3 or 4 weeks.");
      const dates = checkDates(body.dates, cadence, today);
      const fin = cleanFinalize(body, cadence, dates);
      const id = newPollId();
      const p = data.polls[id] = {
        id, slug: slugify(name), ownerSlug: slugify(me.name), name, createdBy: me.key, createdAt: nowIso,
        cadence, dates, anchor: mondayOf(dates[0]),
        members: { [me.key]: "owner" }, notify: body.notify === true, ...fin, rounds: {},
      };
      return { extra: { pollId: id, url: pollUrl(p) }, outbox };
    }

    case "updatePoll": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      if (body.name !== undefined) {
        p.name = cleanName(body.name);
      }
      if (body.notify !== undefined) p.notify = body.notify === true;
      if (body.finalizeAt !== undefined || body.finalizeWeekly !== undefined) {
        Object.assign(p, cleanFinalize(body, p.cadence, p.dates));
        // A new finalization time can decide rounds that are still open.
        for (const k of visibleRounds(p, today)) {
          const round = p.rounds[String(k)];
          const ft = finalizeTime(p, k, opts.tz);
          if (round && !round.final && (ft === null || nowMs < ft)) delete round.sent.finalized;
        }
      }
      return { extra: {}, outbox };
    }

    case "deletePoll": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      delete data.polls[p.id];
      for (const [h, inv] of Object.entries(data.invites)) if (inv.pollId === p.id) delete data.invites[h];
      return { extra: {}, outbox };
    }

    case "finalize": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      needRound(p, body.round, today);
      const dates = roundDates(p, body.round);
      if (!dates.includes(body.date) || !isTime(body.time)) throw new Refusal(400, "Choose one of the poll's days and a start time.");
      const round = ensureRound(p, body.round, nowIso);
      round.final = { date: body.date, time: body.time, by: me.key, at: nowIso };
      round.sent.finalized = nowIso; // no automatic finalization after this
      if (p.notify && opts.mailer) {
        const lead = { date: body.date, times: [body.time] };
        outbox.push({ to: emailsOf(p), build: () => templates.finalized({ pollName: p.name, lead, link: link(p) }) });
      }
      return { extra: {}, outbox };
    }

    case "unfinalize": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      needRound(p, body.round, today);
      const round = p.rounds[String(body.round)];
      if (round) {
        round.final = null;
        const ft = finalizeTime(p, body.round, opts.tz);
        if (ft === null || nowMs < ft) delete round.sent.finalized;
      }
      return { extra: {}, outbox };
    }

    case "invite": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      needMailer(opts);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!EMAIL.test(email)) throw new Refusal(400, "That does not look like an email address.");
      const already = Object.values(data.users).find((u) => u.email === email && roleIn(p, u.id));
      if (already) throw new Refusal(400, `${already.name} is already in this poll.`);
      for (const [h, inv] of Object.entries(data.invites)) if (inv.pollId === p.id && inv.email === email) delete data.invites[h];
      const token = randomBytes(24).toString("base64url");
      const expiresAt = new Date(nowMs + INVITE_MINUTES * 60 * 1000).toISOString();
      data.invites[hashToken(token)] = { pollId: p.id, email, by: me.key, createdAt: nowIso, expiresAt };
      const inviteLink = `${opts.baseUrl || ""}/invite/${token}`;
      outbox.push({ to: [email], build: () => templates.invite({ pollName: p.name, by: me.name, link: inviteLink, minutes: INVITE_MINUTES }), report: true });
      return { extra: { invited: email, expiresAt }, outbox };
    }

    case "removeMember": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      const uid = body.userId;
      if (!roleIn(p, uid)) return { extra: {}, outbox };
      const owners = Object.entries(p.members).filter(([, r]) => r === "owner").map(([id]) => id);
      if (p.members[uid] === "owner" && owners.length === 1) {
        throw new Refusal(400, "A poll needs an owner. Make someone else an owner first.");
      }
      delete p.members[uid];
      for (const round of Object.values(p.rounds)) {
        for (const [id, r] of Object.entries(round.responses)) if (r.owner === uid) delete round.responses[id];
      }
      return { extra: {}, outbox };
    }

    case "sendEmail": {
      const p = needPoll(data, body.pollId, me, admin);
      needManage(p, me, admin);
      needMailer(opts);
      const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 150) : "";
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message) throw new Refusal(400, "Write a message first.");
      if (message.length > 5000) throw new Refusal(400, "Keep the message under 5000 characters.");
      outbox.push({ to: emailsOf(p), build: () => templates.manual({ pollName: p.name, by: me.name, subject, message, link: link(p) }), report: true });
      return { extra: {}, outbox };
    }

    // ---------- admin only ----------
    case "setRole": {
      if (!admin) throw new Refusal(403, "Only an admin can do that.");
      const p = data.polls[body.pollId];
      if (!p) throw new Refusal(404, "That poll does not exist.");
      if (!data.users[body.userId]) throw new Refusal(404, "That user does not exist.");
      if (!["owner", "member"].includes(body.role)) throw new Refusal(400, "The role must be owner or member.");
      const owners = Object.entries(p.members).filter(([, r]) => r === "owner").map(([id]) => id);
      if (body.role === "member" && owners.length === 1 && owners[0] === body.userId) {
        throw new Refusal(400, "A poll needs an owner. Make someone else an owner first.");
      }
      p.members[body.userId] = body.role;
      return { extra: {}, outbox };
    }

    case "deleteUser": {
      if (!admin) throw new Refusal(403, "Only an admin can do that.");
      const u = data.users[body.userId];
      if (!u) return { extra: {}, outbox };
      if (u.id === me.key) throw new Refusal(400, "You cannot delete your own account here.");
      // Everything about them goes: the record, their places in polls, their answers and
      // invites to their address. Polls left without an owner pass to the admin.
      for (const p of Object.values(data.polls)) {
        if (!roleIn(p, u.id)) continue;
        delete p.members[u.id];
        for (const round of Object.values(p.rounds)) {
          for (const [id, r] of Object.entries(round.responses)) if (r.owner === u.id) delete round.responses[id];
        }
        if (!Object.values(p.members).includes("owner")) p.members[me.key] = "owner";
      }
      for (const [h, inv] of Object.entries(data.invites)) if (inv.email === u.email) delete data.invites[h];
      delete data.users[u.id];
      return { extra: {}, outbox };
    }

    case "testEmail": {
      if (!admin) throw new Refusal(403, "Only an admin can do that.");
      needMailer(opts);
      if (!TEMPLATE_NAMES.includes(body.template)) throw new Refusal(400, "Choose one of the email templates.");
      const u = data.users[me.key];
      if (!u || !u.email) throw new Refusal(400, "Your account has no email address.");
      outbox.push({ to: [u.email], build: () => sample(body.template, { baseUrl: opts.baseUrl || "", adminName: me.name }), report: true });
      return { extra: { to: u.email }, outbox };
    }

    default:
      throw new Refusal(400, "Unknown action.");
  }
}

const refused = (err) => {
  if (err instanceof Refusal) return { status: err.status, json: { error: err.message } };
  throw err;
};

// opts: tz, now, newId, sessionSecret, googleClientId, siteKey, admins (account keys), cookie,
// client (IP), contentType, query ({ view, id, invite }), verifyHuman, verifyGoogle, mailer,
// baseUrl. Returns { status, json, setCookie? }.
export async function handle(store, method, body, opts = {}) {
  if (method !== "GET" && method !== "POST") return { status: 405, json: { error: "Use GET or POST." } };
  // Only JSON is accepted, which other websites cannot send without the browser asking first.
  if (method === "POST" && !/^application\/json\b/i.test(opts.contentType || "")) {
    return { status: 415, json: { error: "Send JSON." } };
  }
  if (method === "POST" && (!body || typeof body !== "object")) return { status: 400, json: { error: "Nothing was sent." } };
  const now = opts.now || new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const tz = opts.tz || DEFAULT_TZ;
  const today = todayIn(tz, now);
  const admins = opts.admins || [];
  const query = opts.query || {};
  const action = method === "POST" ? body.action : null;
  const signin = { clientId: opts.googleClientId || null, siteKey: opts.siteKey || null };
  const ctxBase = { today, nowIso, nowMs, newId: opts.newId || (() => randomBytes(9).toString("base64url")), opts: { ...opts, tz } };

  if (action === "signout") return { status: 200, json: { ok: true }, setCookie: clearedCookie() };
  if (!opts.sessionSecret || !opts.googleClientId) {
    return { status: 403, json: { error: "The site is switched off: its sign-in has not been set up yet.", signin } };
  }

  // What an invite link is for, before signing in.
  if (method === "GET" && typeof query.invite === "string") {
    const { data: raw } = await store.read();
    const data = load(raw, { today, admins, nowIso });
    const inv = data.invites[hashToken(query.invite)];
    if (!inv || !data.polls[inv.pollId]) return { status: 404, json: { error: "This invite link is not valid.", signin } };
    const by = data.users[inv.by];
    const status = inv.usedAt ? "used" : Date.parse(inv.expiresAt) < nowMs ? "expired" : "valid";
    return { status: 200, json: { invite: { poll: data.polls[inv.pollId].name, by: by ? by.name : "The poll's owner",
      email: maskEmail(inv.email), status, expiresAt: inv.expiresAt }, signin } };
  }

  let pre = null; // the result of the checks that need no data: human, Google
  if (action && HUMAN_ACTIONS.has(action)) {
    try {
      await checkHuman(body, opts);
      if (action === "signin") pre = await checkGoogle(body, opts);
    } catch (err) {
      return refused(err);
    }
  }

  const me0 = action === "signin" ? null : readSession(opts.cookie, { secret: opts.sessionSecret, nowMs });
  if (action !== "signin" && !me0) {
    return { status: 401, json: { error: "Sign in with Google to see your polls.", signin } };
  }

  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: raw, etag } = await store.read();
    const data = load(raw, { today, admins, nowIso });
    let changed = !!raw && raw.version !== 2; // migrated
    changed = purge(data, { today, nowMs, admins }) || changed;
    let result;
    let outbox = [];
    let setCookie;

    try {
      if (action === "signin") {
        const key = accountKey(pre.sub, opts.sessionSecret);
        let u = data.users[key];
        if (!u && Object.keys(data.users).length >= MAX_USERS) throw new Refusal(403, "The site is not taking new sign-ins right now.");
        u = data.users[key] = { id: key, email: pre.email, name: pre.name, createdAt: u ? u.createdAt : nowIso, lastSeen: nowIso };
        // Polls carried over from before multi-poll support get their creator's name in the address.
        for (const p of Object.values(data.polls)) if (!p.ownerSlug && p.createdBy === key) p.ownerSlug = slugify(u.name);
        let goto = null;
        if (typeof body.invite === "string" && body.invite) {
          const inv = data.invites[hashToken(body.invite)];
          const p = inv && data.polls[inv.pollId];
          if (!inv || !p) throw new Refusal(404, "This invite link is not valid.");
          const by = data.users[inv.by] ? data.users[inv.by].name : "the poll's owner";
          if (inv.usedAt) throw new Refusal(410, `This invite has already been used. Ask ${by} for a new one.`);
          if (Date.parse(inv.expiresAt) < nowMs) throw new Refusal(410, `This invite has expired. Ask ${by} for a new one.`);
          if (inv.email !== u.email) {
            throw new Refusal(403, `This invite was sent to ${maskEmail(inv.email)}. Sign in with that Google account.`);
          }
          if (!roleIn(p, key)) p.members[key] = "member";
          inv.usedAt = nowIso;
          goto = pollUrl(p);
        }
        changed = true;
        setCookie = sessionCookie({ key, name: u.name }, { secret: opts.sessionSecret, nowMs });
        result = { status: 200, json: { ok: true, goto } };
      } else {
        const me = me0;
        if (!data.users[me.key]) {
          // Deleted by an admin (or never recorded): sign in again.
          return { status: 401, json: { error: "Sign in with Google to see your polls.", signin }, setCookie: clearedCookie() };
        }
        const admin = admins.includes(me.key);
        const ctx = { ...ctxBase, me, admin };
        if (method === "GET") {
          if (query.view === "admin") {
            if (!admin) throw new Refusal(403, "Only an admin can see this page.");
            result = { status: 200, json: adminView(data, me, today, opts) };
          } else if (query.view === "poll") {
            const p = needPoll(data, query.id, me, admin);
            result = { status: 200, json: pollView(data, p, me, admin, today, opts) };
          } else {
            result = { status: 200, json: homeView(data, me, admin, today, opts) };
          }
        } else {
          const out = apply(data, body, ctx);
          outbox = out.outbox;
          changed = true;
          result = { status: 200, json: { ok: true, ...out.extra } };
        }
      }
    } catch (err) {
      return refused(err);
    }

    if (!changed || (await store.write(data, etag))) {
      // Emails go out only after the change is saved.
      for (const m of outbox) {
        const r = await sendEach(opts.mailer, m.to, m.build);
        if (m.report) {
          result.json.emailed = r.sent.length;
          if (r.failed.length) {
            result.json.emailFailed = r.failed.length;
            result.json.emailError = r.failed[0].error;
          }
        }
      }
      return setCookie ? { ...result, setCookie } : result;
    }
  }
  return { status: 409, json: { error: "Someone else saved at the same moment. Try again." } };
}

export { currentRound, leadingDay };
