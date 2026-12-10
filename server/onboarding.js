// Joining as a process, not a form.
//
// Three things live here:
//
//   1. Date of birth. Sign-up takes a birthday and works the age out on the
//      server, instead of trusting a typed age.
//   2. "What I'm seeking": the age range a member wants, how far they will
//      look, how they describe themselves and what they want in a partner.
//      This feeds the Discover ranking (see seekingFit in matching.js).
//   3. The joining checklist (what is left before a profile is ready to be
//      matched) and a written summary of what the member told us.
//
// A member's seeking answers are private. Other members only ever see the
// result: who is shown to them and a short reason.

import { db } from "./db.js";
import { QUIZ_AREAS, IMPORTANCE_LABELS, QUIZ_TOTAL, quizAnswersOf } from "./questionnaire.js";

const intEnv = (name, fallback, min, max) => {
  const n = Math.round(Number(process.env[name]));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

// Questionnaire answers needed before the joining checklist counts it done.
export const ONBOARD_QUIZ_MIN = intEnv("ONBOARD_QUIZ_MIN", 20, 0, QUIZ_TOTAL);
const BIO_MIN = 40;
export const MIN_AGE = 18;

// Words a member picks to describe themselves and the partner they want.
// The same list on both sides, so "I want kind" can meet "I am kind".
export const TRAITS = [
  "Kind", "Funny", "Honest", "Loyal", "Ambitious", "Easygoing", "Affectionate", "Adventurous",
  "Family-minded", "Faithful", "Independent", "Patient", "Outgoing", "Quiet", "Hard-working", "Creative",
  "Active", "Homebody", "Spiritual", "Playful", "Dependable", "Open-minded", "Romantic", "Practical",
];
const TRAIT_SET = new Set(TRAITS);
export const TRAITS_MAX = 6;

export const DISTANCES = [
  { key: "city", label: "My city only" },
  { key: "state", label: "My state" },
  { key: "anywhere", label: "Anywhere in the US" },
];

export const US_STATES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA",
  "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX",
  "UT", "VT", "VA", "WA", "WV", "WI", "WY",
];

export async function initOnboarding() {
  if (!(await db.columns("users")).includes("birthdate")) await db.exec("ALTER TABLE users ADD COLUMN birthdate TEXT");
  await db.schema(`
    CREATE TABLE IF NOT EXISTS match_prefs (
      user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      age_min      INTEGER NOT NULL DEFAULT 18,
      age_max      INTEGER NOT NULL DEFAULT 99,
      distance     TEXT NOT NULL DEFAULT 'anywhere',
      state        TEXT NOT NULL DEFAULT '',
      traits       TEXT NOT NULL DEFAULT '[]',
      wants        TEXT NOT NULL DEFAULT '[]',
      seeking_text TEXT NOT NULL DEFAULT '',
      dealbreakers TEXT NOT NULL DEFAULT '',
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

// "1990-07-04" -> whole years old today, or null when it isn't a real date.
export function ageFromBirthdate(value, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() < d)) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

const oq = {
  get: db.prepare("SELECT * FROM match_prefs WHERE user_id = ?"),
  upsert: db.prepare(`
    INSERT INTO match_prefs (user_id, age_min, age_max, distance, state, traits, wants, seeking_text, dealbreakers)
    VALUES (@user_id, @age_min, @age_max, @distance, @state, @traits, @wants, @seeking_text, @dealbreakers)
    ON CONFLICT(user_id) DO UPDATE SET age_min = excluded.age_min, age_max = excluded.age_max,
      distance = excluded.distance, state = excluded.state, traits = excluded.traits, wants = excluded.wants,
      seeking_text = excluded.seeking_text, dealbreakers = excluded.dealbreakers, updated_at = datetime('now')
  `),
  setBirthdate: db.prepare("UPDATE users SET birthdate = ? WHERE id = ?"),
};

const list = (json) => {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.filter((t) => TRAIT_SET.has(t)) : [];
  } catch {
    return [];
  }
};

function prefsView(row) {
  if (!row) return null;
  return {
    ageMin: row.age_min,
    ageMax: row.age_max,
    distance: row.distance,
    state: row.state,
    traits: list(row.traits),
    wants: list(row.wants),
    seekingText: row.seeking_text,
    dealbreakers: row.dealbreakers,
  };
}

export async function prefsOf(userId) {
  return prefsView(await oq.get.get(userId));
}

// Seeking answers for many members in one query: Map(userId -> prefs).
export async function prefsFor(userIds) {
  const ids = [...new Set(userIds.map(Number).filter(Number.isFinite))];
  const out = new Map();
  if (!ids.length) return out;
  const rows = await db.prepare(`SELECT * FROM match_prefs WHERE user_id IN (${ids.map(() => "?").join(",")})`).all(...ids);
  for (const r of rows) out.set(Number(r.user_id), prefsView(r));
  return out;
}

export async function saveBirthdate(userId, birthdate) {
  await oq.setBirthdate.run(birthdate, userId);
}

// What is left before this member is ready to be matched.
export async function onboardingOf(userId, profile) {
  const prefs = await prefsOf(userId);
  const answered = Object.keys(await quizAnswersOf(userId)).length;
  const steps = [
    { key: "seeking", title: "What you're looking for", done: !!prefs, required: true },
    { key: "quiz", title: "The compatibility questionnaire", done: answered >= ONBOARD_QUIZ_MIN, required: true, answered, needed: ONBOARD_QUIZ_MIN, total: QUIZ_TOTAL },
    { key: "about", title: "About you", done: String(profile?.bio || "").trim().length >= BIO_MIN, required: true, minLength: BIO_MIN },
    { key: "photo", title: "A photo of you", done: !!profile?.photo_url, required: true },
    { key: "verify", title: "Photo verification", done: !!profile?.verified_at, required: false },
  ];
  const required = steps.filter((s) => s.required);
  const doneCount = required.filter((s) => s.done).length;
  return { steps, complete: doneCount === required.length, percent: Math.round(((doneCount + 1) / (required.length + 1)) * 100) };
}

// A plain-language read-back of what the member told us, for the member only.
export async function matchReport(userId, profile) {
  const answers = await quizAnswersOf(userId);
  const prefs = await prefsOf(userId);
  const areas = [];
  const mustHaves = [];
  const flexible = [];
  for (const area of QUIZ_AREAS) {
    const lines = [];
    let weight = 0;
    for (const question of area.questions) {
      const a = answers[question.key];
      if (!a) continue;
      const answer = question.options[a.answer];
      lines.push({ question: question.text, answer, importance: IMPORTANCE_LABELS[a.importance] });
      weight += a.importance;
      if (a.importance === 3) mustHaves.push({ area: area.title, question: question.text, answer });
      if (a.importance === 0) flexible.push({ area: area.title, question: question.text });
    }
    if (lines.length) areas.push({ key: area.key, title: area.title, answered: lines.length, of: area.questions.length, care: Math.round((weight / (lines.length * 3)) * 100), lines });
  }
  const answered = Object.keys(answers).length;
  const top = [...areas].sort((a, b) => b.care - a.care).slice(0, 3).map((a) => a.title);

  const summary = [];
  if (!answered) summary.push("You haven't answered the questionnaire yet, so we are matching you on the basics only.");
  else {
    summary.push(`You answered ${answered} of ${QUIZ_TOTAL} questions.${answered < ONBOARD_QUIZ_MIN ? " The more you answer, the better we can place you." : ""}`);
    if (top.length) summary.push(`The areas you care most about a partner matching you on are ${joinWords(top.map((t) => t.toLowerCase()))}.`);
    if (mustHaves.length) summary.push(`You marked ${mustHaves.length} ${mustHaves.length === 1 ? "answer" : "answers"} as "must match". Someone far from you on any of them is moved to the bottom of your list.`);
    else summary.push("You have not marked anything as a must-match. If something is a dealbreaker, say so and we will rank on it.");
    if (flexible.length) summary.push(`You are flexible on ${flexible.length} ${flexible.length === 1 ? "question" : "questions"}, which widens who we can show you.`);
  }
  if (prefs) {
    const where = prefs.distance === "city" ? `in ${profile?.city || "your city"}` : prefs.distance === "state" && prefs.state ? `in ${prefs.state}` : "anywhere in the US";
    summary.push(`You are looking for someone aged ${prefs.ageMin} to ${prefs.ageMax}, ${where}.`);
    if (prefs.wants.length) summary.push(`In a partner you want: ${joinWords(prefs.wants.map((w) => w.toLowerCase()))}.`);
    if (prefs.traits.length) summary.push(`You describe yourself as ${joinWords(prefs.traits.map((w) => w.toLowerCase()))}.`);
  } else summary.push("Tell us what you are looking for (age range, distance, the kind of person) and we will use it to rank your matches.");

  return { answered, total: QUIZ_TOTAL, summary, areas, mustHaves, seeking: prefs };
}

function joinWords(words) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function registerOnboardingRoutes(app, { auth, q, rateLimit }) {
  const saveLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: "Slow down a little and try again in a minute." });

  app.get("/api/public/seeking-options", (req, res) => {
    res.json({ traits: TRAITS, traitsMax: TRAITS_MAX, distances: DISTANCES, states: US_STATES, minAge: MIN_AGE });
  });

  app.get("/api/me/seeking", auth, async (req, res) => {
    res.json({ seeking: await prefsOf(req.userId) });
  });

  app.put("/api/me/seeking", auth, saveLimiter, async (req, res) => {
    const b = req.body || {};
    const ageMin = Math.round(Number(b.ageMin));
    const ageMax = Math.round(Number(b.ageMax));
    if (!(ageMin >= MIN_AGE && ageMax <= 99 && ageMin <= ageMax)) {
      return res.status(400).json({ error: `Pick an age range between ${MIN_AGE} and 99.` });
    }
    const distance = DISTANCES.some((d) => d.key === b.distance) ? b.distance : "anywhere";
    const state = US_STATES.includes(String(b.state || "").toUpperCase()) ? String(b.state).toUpperCase() : "";
    if (distance === "state" && !state) return res.status(400).json({ error: "Choose your state so we can look there." });
    const pickTraits = (v) => JSON.stringify([...new Set((Array.isArray(v) ? v : []).filter((t) => TRAIT_SET.has(t)))].slice(0, TRAITS_MAX));
    await oq.upsert.run({
      user_id: req.userId,
      age_min: ageMin,
      age_max: ageMax,
      distance,
      state,
      traits: pickTraits(b.traits),
      wants: pickTraits(b.wants),
      seeking_text: String(b.seekingText || "").trim().slice(0, 600),
      dealbreakers: String(b.dealbreakers || "").trim().slice(0, 400),
    });
    res.json({ seeking: await prefsOf(req.userId) });
  });

  app.get("/api/onboarding", auth, async (req, res) => {
    res.json(await onboardingOf(req.userId, await q.profileById.get(req.userId)));
  });

  app.get("/api/me/match-report", auth, async (req, res) => {
    res.json(await matchReport(req.userId, await q.profileById.get(req.userId)));
  });
}
