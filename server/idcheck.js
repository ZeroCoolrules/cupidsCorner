// Government ID check before going on camera (Stripe Identity).
//
// Everyone gives a date of birth at sign-up. Before a member can turn on a
// camera or microphone (rooms, events, video calls, going live) they pass a
// one-time ID check: a photo of a government ID plus a matching selfie,
// handled on Stripe's own page. We never see or store the document. We keep
// only the result and the date it passed. Someone whose ID shows they are
// under 18 is suspended.
//
// Members who haven't done the check can still walk into a room, chat and
// watch; they just can't broadcast.
//
// Settings (environment variables):
//   STRIPE_SECRET_KEY      the same key used for sparks. Identity must be
//                          switched on in the Stripe dashboard.
//   STRIPE_WEBHOOK_SECRET  the existing webhook also needs the events
//                          identity.verification_session.verified and
//                          identity.verification_session.requires_input
//   ID_CHECK_FOR_CAMERA=0  turn the requirement off
//
// Without STRIPE_SECRET_KEY the check can't run, so the requirement is off
// and /api/me/id-check says so. Stripe bills each check (about $1.50).

import Stripe from "stripe";
import { db } from "./db.js";
import { MIN_AGE } from "./onboarding.js";

let stripe = null;
// Tests swap in a fake.
export function setIdentityClient(client) {
  stripe = client;
}
const getStripe = () => {
  if (!stripe && process.env.STRIPE_SECRET_KEY) stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripe;
};

export const isIdCheckConfigured = () => !!getStripe();
export const isIdCheckRequired = () => process.env.ID_CHECK_FOR_CAMERA !== "0" && isIdCheckConfigured();

export async function initIdCheck() {
  await db.schema(`
    CREATE TABLE IF NOT EXISTS id_checks (
      user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      session_id  TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'pending',
      verified_at TEXT,
      updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_id_checks_session ON id_checks(session_id);
  `);
}

const iq = {
  get: db.prepare("SELECT * FROM id_checks WHERE user_id = ?"),
  bySession: db.prepare("SELECT * FROM id_checks WHERE session_id = ?"),
  start: db.prepare(`
    INSERT INTO id_checks (user_id, session_id, status) VALUES (?, ?, 'pending')
    ON CONFLICT(user_id) DO UPDATE SET session_id = excluded.session_id, status = 'pending', updated_at = datetime('now')
  `),
  setStatus: db.prepare("UPDATE id_checks SET status = ?, updated_at = datetime('now') WHERE user_id = ?"),
  verify: db.prepare("UPDATE id_checks SET status = 'verified', verified_at = datetime('now'), updated_at = datetime('now') WHERE user_id = ?"),
  ban: db.prepare("UPDATE users SET banned_at = datetime('now'), ban_reason = ? WHERE id = ? AND banned_at IS NULL"),
  dropSessions: db.prepare("DELETE FROM sessions WHERE user_id = ?"),
};

export async function isIdVerified(userId) {
  return (await iq.get.get(userId))?.status === "verified";
}

// May this member broadcast (camera, microphone, screen)?
export async function canBroadcast(userId) {
  return !isIdCheckRequired() || (await isIdVerified(userId));
}

export const ID_CHECK_NEEDED = {
  error: "Before you go on camera we need to check your ID once, to make sure everyone on camera is an adult.",
  code: "id_check_required",
};

function ageOn(dob, now = new Date()) {
  if (!dob?.year || !dob?.month || !dob?.day) return null;
  let age = now.getUTCFullYear() - dob.year;
  if (now.getUTCMonth() + 1 < dob.month || (now.getUTCMonth() + 1 === dob.month && now.getUTCDate() < dob.day)) age -= 1;
  return age;
}

// Reads the session from Stripe and records where it stands.
export async function syncIdCheck(sessionId) {
  const row = await iq.bySession.get(sessionId);
  const s = getStripe();
  if (!row || !s || row.status === "verified" || row.status === "underage") return row?.status || null;
  const session = await s.identity.verificationSessions.retrieve(sessionId, { expand: ["verified_outputs"] });
  // Only trust a session that was made for this member.
  if (Number(session.metadata?.userId) !== Number(row.user_id)) return row.status;
  if (session.status === "verified") {
    const age = ageOn(session.verified_outputs?.dob);
    if (age === null) {
      // Verified document but no birth date came back: a person has to look.
      await iq.setStatus.run("review", row.user_id);
      return "review";
    }
    if (age < MIN_AGE) {
      await iq.setStatus.run("underage", row.user_id);
      await iq.ban.run("ID check: under 18", row.user_id);
      await iq.dropSessions.run(row.user_id);
      return "underage";
    }
    await iq.verify.run(row.user_id);
    return "verified";
  }
  const status = session.status === "requires_input" && session.last_error ? "failed" : session.status === "canceled" ? "failed" : "pending";
  await iq.setStatus.run(status, row.user_id);
  return status;
}

// Called from the Stripe webhook for identity.* events.
export async function handleIdentityEvent(event) {
  if (!String(event?.type || "").startsWith("identity.verification_session.")) return false;
  const id = event.data?.object?.id;
  if (id) await syncIdCheck(id).catch((err) => console.warn("[idcheck] sync failed:", err.message));
  return true;
}

export function registerIdCheckRoutes(app, { auth, rateLimit }) {
  const startLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 6, message: "Too many ID check attempts. Try again in an hour." });

  const view = async (userId) => {
    const row = await iq.get.get(userId);
    return {
      required: isIdCheckRequired(),
      available: isIdCheckConfigured(),
      status: row?.status || "none",
      verified: row?.status === "verified",
      verifiedAt: row?.verified_at || null,
    };
  };

  app.get("/api/me/id-check", auth, async (req, res) => {
    const row = await iq.get.get(req.userId);
    // Coming back from Stripe's page: the webhook may not have landed yet.
    if (row?.session_id && row.status === "pending" && isIdCheckConfigured()) {
      await syncIdCheck(row.session_id).catch((err) => console.warn("[idcheck] sync failed:", err.message));
    }
    res.json(await view(req.userId));
  });

  // { returnPath: "/rooms/12" } -> { url } to Stripe's hosted check.
  app.post("/api/me/id-check", auth, startLimiter, async (req, res) => {
    const s = getStripe();
    if (!s) return res.status(503).json({ error: "ID checks aren't set up on this site yet." });
    if (await isIdVerified(req.userId)) return res.json({ ...(await view(req.userId)), url: null });
    const origin = req.get("origin") || `${req.protocol}://${req.get("host")}`;
    const wanted = String(req.body?.returnPath || "/");
    const returnPath = /^\/[A-Za-z0-9/_\-?=&.]*$/.test(wanted) && !wanted.startsWith("//") ? wanted : "/";
    try {
      const session = await s.identity.verificationSessions.create({
        type: "document",
        metadata: { userId: String(req.userId) },
        options: { document: { require_matching_selfie: true } },
        return_url: `${origin}${returnPath}`,
      });
      await iq.start.run(req.userId, session.id);
      res.json({ ...(await view(req.userId)), url: session.url });
    } catch (err) {
      console.warn("[idcheck] could not start:", err.message);
      res.status(502).json({ error: "We couldn't start the ID check. Try again in a moment." });
    }
  });
}
