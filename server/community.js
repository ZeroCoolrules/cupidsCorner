// The parts of the site that give a new member something to do on day one,
// before there are many members to match with:
//
//   - House rooms: named chat rooms (with cameras) that always exist.
//   - Events: scheduled get-togethers on camera, with RSVP.
//   - Discussions: longer topics with replies.
//   - AI hosts: a small cast that opens topics, replies when a thread is
//     quiet and drops a question into an idle room.
//
// One rule runs through all of it: an AI host is always shown as an AI host.
// Hosts are not members. They have no profile in Discover, can't be liked,
// matched or messaged, and every post of theirs carries the "AI host" label.
// Nothing here creates an account that looks like a real single.
//
// Settings (environment variables, all optional):
//   AI_HOSTS=0             turn the hosts off (topics stay, hosts stop replying)
//   AI_HOST_DAILY_REPLIES  most replies a host will add to one topic per day (default 4)
//   EVENT_OPEN_MINUTES     how long before the start an event's room opens (default 10)

import { db } from "./db.js";
import { llmChat } from "./cupid.js";

const intEnv = (name, fallback, min, max) => {
  const n = Math.round(Number(process.env[name]));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

const hostsOn = () => process.env.AI_HOSTS !== "0";
const AI_HOST_DAILY_REPLIES = intEnv("AI_HOST_DAILY_REPLIES", 4, 0, 50);
const EVENT_OPEN_MINUTES = intEnv("EVENT_OPEN_MINUTES", 10, 0, 120);

export const TOPIC_TITLE_MAX = 120;
export const TOPIC_BODY_MAX = 4000;
export const REPLY_MAX = 2000;

// ---------------------------------------------------------------------------
// AI hosts
// ---------------------------------------------------------------------------

export const AI_HOSTS = [
  { key: "cupid", name: "Cupid", emoji: "💘", color: "#f0545c", about: "Keeps the conversation going and asks the follow-up question." },
  { key: "juno", name: "Juno", emoji: "🌿", color: "#1f8a83", about: "Talks about the long game: trust, family, money, plans." },
  { key: "miles", name: "Miles", emoji: "🎧", color: "#7d5fff", about: "Icebreakers, first dates and keeping it light." },
];
const HOST_BY_KEY = Object.fromEntries(AI_HOSTS.map((h) => [h.key, h]));
const hostView = (key) => {
  const h = HOST_BY_KEY[key] || AI_HOSTS[0];
  return { ai: true, key: h.key, displayName: h.name, emoji: h.emoji, color: h.color, label: "AI host", about: h.about };
};

export const CATEGORIES = [
  { key: "first-dates", title: "First dates", host: "miles" },
  { key: "talking", title: "Talking and arguing", host: "cupid" },
  { key: "money-life", title: "Money and daily life", host: "juno" },
  { key: "family", title: "Family and children", host: "juno" },
  { key: "starting-over", title: "Starting over", host: "cupid" },
  { key: "values", title: "Faith and values", host: "juno" },
  { key: "open", title: "Open floor", host: "miles" },
];
const CATEGORY_BY_KEY = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

// Topics the hosts open so the board isn't empty on day one. All our own wording.
const STARTER_TOPICS = [
  { category: "first-dates", title: "What actually makes a first date good?", body: "Not the restaurant. Think of the best first date you've had, or the one you wish you'd had. What was happening that made it work? And what is the one thing that tells you in the first twenty minutes that it won't?" },
  { category: "talking", title: "How do you want to be argued with?", body: "Every couple disagrees. Some people need to talk it out on the spot, some need an hour, some need a day. Which are you, and what has it been like dating someone who is the opposite?" },
  { category: "money-life", title: "When should money come up?", body: "Debt, saving, who pays, shared accounts. Most people wait too long because it feels unromantic. When do you think it should be talked about, and how would you want someone to raise it with you?" },
  { category: "family", title: "Dating when one of you has children", body: "For parents: when do you bring someone new around your kids, and what do you need from them? For people dating a parent: what was harder than you expected, and what was better?" },
  { category: "starting-over", title: "Back out here after a long relationship", body: "Divorce, a long relationship ending, losing a partner. If you are starting again after years away from dating, what has changed, what scares you, and what are you doing differently this time?" },
  { category: "values", title: "What can you not bend on?", body: "Faith, politics, children, where you live, how you spend a Sunday. Everybody has two or three things that are not up for negotiation. What are yours, and how early do you say them out loud?" },
  { category: "talking", title: "How much texting is the right amount?", body: "All day, a good-morning and a good-night, or only to make plans? Mismatched texting ends a lot of promising starts. What do you like, and what do you read into it when someone texts less than you do?" },
  { category: "open", title: "Introduce yourself", body: "New here? Say hello. Where you are, what you do with a free Saturday, and one thing you are hoping to find. Keep it to what you'd say to a room of friendly strangers." },
];

// What a host says when no language model is set up: an acknowledgement and a
// follow-up question for the topic's category. Plain, and clearly a host.
const FOLLOW_UPS = {
  "first-dates": [
    "What would you want the other person to know about you before that first date, so it starts easier?",
    "Do you plan the date, or would you rather the two of you decide together? Has that ever told you something about a person?",
    "What is a small thing someone did on a first date that you still remember?",
  ],
  talking: [
    "When that goes wrong, what does the other person usually do that makes it worse without meaning to?",
    "What is one sentence a partner could say in the middle of a disagreement that would calm you right down?",
    "Is that how the people you grew up around handled it too, or did you pick it up later?",
  ],
  "money-life": [
    "Is that a rule you'd hold a partner to, or just how you run your own life?",
    "What would a fair split of the everyday work look like to you, if you were living with someone?",
    "Has a difference like that ever ended something for you, or did you find a middle?",
  ],
  family: [
    "What would you need to see from someone before you'd feel good about that step?",
    "How do the people closest to you usually react to someone new, and how much does that weigh on you?",
    "What is one thing you wish people understood before dating someone in your situation?",
  ],
  "starting-over": [
    "What is something you know about yourself now that you didn't the last time you were dating?",
    "What pace feels right to you this time around?",
    "What would make a first conversation here feel easy for you?",
  ],
  values: [
    "How do you bring that up with someone new without it sounding like a test?",
    "Is there a version of that difference you could live with, or is it a clean no?",
    "Where did that come from for you? A lesson, or how you were raised?",
  ],
  open: [
    "What does a really good ordinary weekday look like for you?",
    "What is something you could talk about for an hour without notes?",
    "What are you hoping the next person you meet here is like?",
  ],
};
const OPENERS = ["Thanks for putting that out there, {name}.", "That's a clear way to put it, {name}.", "Glad you said that, {name}.", "Good one to think about, {name}."];
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

const ROOM_STARTERS = [
  "What's the best thing that happened to you this week?",
  "What's your go-to first date, and why does it work?",
  "Early bird or night owl, and could you date the other kind?",
  "What's a song you'd put on to set the mood for a slow dinner at home?",
  "What's one small thing that makes you like someone right away?",
  "If you had a free Saturday and good weather, where would you be?",
  "What did your last relationship teach you that you're glad to know?",
  "What's a green flag you look for in the first conversation?",
];

const HOST_SYSTEM = (host, topic) =>
  `You are ${host.name}, an AI discussion host on a dating site for adults. You are an AI and everyone can see an "AI host" label next to your name. ` +
  `Never claim or imply that you are a person, a member or a single, never invent a personal life, partner, body, age or location, and never flirt. ` +
  `If someone asks whether you are real, say plainly that you are an AI host. ` +
  `Your job is to keep a thoughtful discussion going among members: acknowledge what the last person said in one sentence, add one useful observation, ` +
  `and end with one open question that invites others to answer. Stay on the topic "${topic.title}". 2 to 4 sentences, warm and plain, no emojis, no lists. ` +
  `Do not give medical, legal or financial advice, and if someone seems to be in danger or distress tell them kindly to reach out to local emergency services or a crisis line.`;

// ---------------------------------------------------------------------------
// House rooms
// ---------------------------------------------------------------------------

const HOUSE_ROOMS = [
  { key: "front-porch", title: "The Front Porch", topic: "Pull up a chair. Say hi, no agenda.", emoji: "🪑", color: "#f0545c" },
  { key: "first-date-stories", title: "First Date Stories", topic: "The good, the bad and the ones you still laugh about.", emoji: "🍝", color: "#f4a259" },
  { key: "late-night", title: "The Late Night Lounge", topic: "Music, night owls and slow conversation.", emoji: "🌙", color: "#7d5fff" },
  { key: "starting-over", title: "Starting Over", topic: "Back to dating after a long relationship. Kind company only.", emoji: "🌱", color: "#1f8a83" },
  { key: "single-parents", title: "Single Parents' Table", topic: "Dating with kids in the picture.", emoji: "🧸", color: "#118ab2" },
  { key: "faith-values", title: "Faith and Values", topic: "For people who want that to be part of it.", emoji: "🕊️", color: "#5b8def" },
  { key: "heartland", title: "Heartland Hangout", topic: "Missouri, Illinois, Tennessee, Kentucky and neighbors.", emoji: "🌽", color: "#3ec6a0" },
  { key: "forty-plus", title: "40 and Thriving", topic: "Grown-up dating, grown-up conversation.", emoji: "🥂", color: "#e07a5f" },
];

export async function initCommunity() {
  await db.schema(`
    CREATE TABLE IF NOT EXISTS app_flags (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS house_rooms (
      key             TEXT PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      title           TEXT NOT NULL,
      details         TEXT NOT NULL DEFAULT '',
      starts_at       TEXT NOT NULL,
      ends_at         TEXT NOT NULL,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      cancelled_at    TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_events_ends ON events(ends_at);
    CREATE TABLE IF NOT EXISTS event_rsvps (
      event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (event_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS discussion_topics (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
      ai_host     TEXT,
      category    TEXT NOT NULL DEFAULT 'open',
      title       TEXT NOT NULL,
      body        TEXT NOT NULL,
      pinned      INTEGER NOT NULL DEFAULT 0,
      reply_count INTEGER NOT NULL DEFAULT 0,
      active_at   TEXT NOT NULL DEFAULT (datetime('now')),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_discussion_topics_active ON discussion_topics(active_at);
    CREATE TABLE IF NOT EXISTS discussion_replies (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      topic_id   INTEGER NOT NULL REFERENCES discussion_topics(id) ON DELETE CASCADE,
      author_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
      ai_host    TEXT,
      body       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_discussion_replies_topic ON discussion_replies(topic_id, id);
  `);
  await ensureHouseRooms();
  await seedStarterTopics();
}

const cq = {
  flag: db.prepare("SELECT 1 FROM app_flags WHERE key = ?"),
  setFlag: db.prepare("INSERT INTO app_flags (key) VALUES (?) ON CONFLICT DO NOTHING"),
  houseRoom: db.prepare("SELECT hr.conversation_id FROM house_rooms hr JOIN conversations c ON c.id = hr.conversation_id WHERE hr.key = ?"),
  dropHouseRoom: db.prepare("DELETE FROM house_rooms WHERE key = ?"),
  addHouseRoom: db.prepare("INSERT INTO house_rooms (key, conversation_id) VALUES (?, ?)"),
  isHouseRoom: db.prepare("SELECT 1 FROM house_rooms WHERE conversation_id = ?"),
  insertRoom: db.prepare("INSERT INTO conversations (type, title, topic, emoji, color, is_public, created_by) VALUES ('room', ?, ?, ?, ?, ?, ?)"),
  lastMessage: db.prepare("SELECT created_at FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1"),

  insertEvent: db.prepare("INSERT INTO events (title, details, starts_at, ends_at, created_by) VALUES (?, ?, ?, ?, ?)"),
  eventById: db.prepare("SELECT * FROM events WHERE id = ?"),
  upcomingEvents: db.prepare("SELECT * FROM events WHERE cancelled_at IS NULL AND ends_at > ? ORDER BY starts_at ASC LIMIT ?"),
  cancelEvent: db.prepare("UPDATE events SET cancelled_at = datetime('now') WHERE id = ? AND cancelled_at IS NULL"),
  setEventRoom: db.prepare("UPDATE events SET conversation_id = ? WHERE id = ?"),
  rsvpCount: db.prepare("SELECT COUNT(*) AS c FROM event_rsvps WHERE event_id = ?"),
  hasRsvp: db.prepare("SELECT 1 FROM event_rsvps WHERE event_id = ? AND user_id = ?"),
  addRsvp: db.prepare("INSERT INTO event_rsvps (event_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING"),
  dropRsvp: db.prepare("DELETE FROM event_rsvps WHERE event_id = ? AND user_id = ?"),

  insertTopic: db.prepare("INSERT INTO discussion_topics (author_id, ai_host, category, title, body) VALUES (?, ?, ?, ?, ?)"),
  topicById: db.prepare("SELECT * FROM discussion_topics WHERE id = ?"),
  deleteTopic: db.prepare("DELETE FROM discussion_topics WHERE id = ?"),
  pinTopic: db.prepare("UPDATE discussion_topics SET pinned = ? WHERE id = ?"),
  insertReply: db.prepare("INSERT INTO discussion_replies (topic_id, author_id, ai_host, body) VALUES (?, ?, ?, ?)"),
  replyById: db.prepare("SELECT * FROM discussion_replies WHERE id = ?"),
  deleteReply: db.prepare("DELETE FROM discussion_replies WHERE id = ?"),
  bumpTopic: db.prepare("UPDATE discussion_topics SET reply_count = (SELECT COUNT(*) FROM discussion_replies WHERE topic_id = discussion_topics.id), active_at = datetime('now') WHERE id = ?"),
  recount: db.prepare("UPDATE discussion_topics SET reply_count = (SELECT COUNT(*) FROM discussion_replies WHERE topic_id = discussion_topics.id) WHERE id = ?"),
  lastReplies: db.prepare("SELECT * FROM discussion_replies WHERE topic_id = ? ORDER BY id DESC LIMIT 8"),
  hostRepliesToday: db.prepare("SELECT COUNT(*) AS c FROM discussion_replies WHERE topic_id = ? AND ai_host IS NOT NULL AND created_at > datetime('now', '-1 day')"),
  recentHumans: db.prepare("SELECT COUNT(DISTINCT author_id) AS c FROM discussion_replies WHERE topic_id = ? AND author_id IS NOT NULL AND created_at > datetime('now', '-30 minutes')"),
};

async function ensureHouseRooms() {
  for (const r of HOUSE_ROOMS) {
    if (await cq.houseRoom.get(r.key)) continue;
    await cq.dropHouseRoom.run(r.key);
    const id = Number((await cq.insertRoom.run(r.title, r.topic, r.emoji, r.color, 1, null)).lastInsertRowid);
    await cq.addHouseRoom.run(r.key, id);
  }
}

async function seedStarterTopics() {
  if (await cq.flag.get("starter_topics_v1")) return;
  for (const t of STARTER_TOPICS) {
    await cq.insertTopic.run(null, CATEGORY_BY_KEY[t.category].host, t.category, t.title, t.body);
  }
  await cq.setFlag.run("starter_topics_v1");
}

export const isHouseRoom = async (conversationId) => !!(await cq.isHouseRoom.get(conversationId));

// A question from Cupid for a house room nobody has spoken in for a while.
// Called when someone walks in; returns the line to post, or null.
export async function roomStarterFor(conversationId) {
  if (!hostsOn() || !(await isHouseRoom(conversationId))) return null;
  const last = await cq.lastMessage.get(conversationId);
  const lastAt = last ? Date.parse(String(last.created_at).replace(" ", "T") + "Z") : 0;
  if (Date.now() - lastAt < 3 * 3600 * 1000) return null;
  const question = pick(ROOM_STARTERS, Math.floor(Date.now() / 3600000) + conversationId);
  return `Cupid (AI host) asks the room: ${question}`;
}

// ---------------------------------------------------------------------------

const iso = (d) => new Date(d).toISOString();
const sqlToIso = (s) => (s ? String(s).replace(" ", "T") + (String(s).endsWith("Z") ? "" : "Z") : null);

export function registerCommunityRoutes(app, { auth, adminOnly, isAdmin, q, rateLimit, publicUser, joinRoom }) {
  const postLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: "You're posting a lot. Take a few minutes and come back." });
  const reportLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30, message: "You've sent a lot of reports. Try again later." });

  app.get("/api/public/hosts", (req, res) => {
    res.json({ hosts: AI_HOSTS.map((h) => hostView(h.key)), enabled: hostsOn() });
  });

  // ---- events -------------------------------------------------------------

  const eventView = async (e, userId) => {
    const now = Date.now();
    const start = Date.parse(e.starts_at);
    const end = Date.parse(e.ends_at);
    const open = start - EVENT_OPEN_MINUTES * 60000;
    return {
      id: e.id,
      title: e.title,
      details: e.details,
      startsAt: e.starts_at,
      endsAt: e.ends_at,
      status: now >= end ? "ended" : now >= start ? "live" : "upcoming",
      canJoin: !e.cancelled_at && now >= open && now < end,
      opensAt: iso(open),
      going: Number((await cq.rsvpCount.get(e.id)).c),
      amGoing: userId ? !!(await cq.hasRsvp.get(e.id, userId)) : false,
      cancelled: !!e.cancelled_at,
    };
  };

  // What is coming up, for the landing page. No names, no counts of who.
  app.get("/api/public/events", async (req, res) => {
    const rows = await cq.upcomingEvents.all(iso(Date.now()), 6);
    res.json({ events: await Promise.all(rows.map((e) => eventView(e, null))) });
  });

  app.get("/api/events", auth, async (req, res) => {
    const rows = await cq.upcomingEvents.all(iso(Date.now()), 60);
    const events = [];
    for (const e of rows) events.push(await eventView(e, req.userId));
    res.json({ events, isAdmin: isAdmin(req.username) });
  });

  // { title, details, startsAt (ISO), durationMinutes, repeatWeeks } - one
  // event per week for repeatWeeks weeks, same day and time.
  app.post("/api/admin/events", auth, adminOnly, async (req, res) => {
    const b = req.body || {};
    const title = String(b.title || "").trim().slice(0, 100);
    const details = String(b.details || "").trim().slice(0, 1000);
    const start = Date.parse(String(b.startsAt || ""));
    const minutes = Math.round(Number(b.durationMinutes) || 60);
    const weeks = Math.min(26, Math.max(1, Math.round(Number(b.repeatWeeks) || 1)));
    if (!title) return res.status(400).json({ error: "Give the event a name." });
    if (!Number.isFinite(start)) return res.status(400).json({ error: "Pick a date and time." });
    if (start < Date.now() - 5 * 60000) return res.status(400).json({ error: "That time has already passed." });
    if (minutes < 15 || minutes > 240) return res.status(400).json({ error: "Events run from 15 minutes to 4 hours." });
    const created = [];
    for (let w = 0; w < weeks; w++) {
      const s = start + w * 7 * 86400000;
      const info = await cq.insertEvent.run(title, details, iso(s), iso(s + minutes * 60000), req.userId);
      created.push(await eventView(await cq.eventById.get(Number(info.lastInsertRowid)), req.userId));
    }
    res.json({ events: created });
  });

  app.delete("/api/admin/events/:id", auth, adminOnly, async (req, res) => {
    const info = await cq.cancelEvent.run(Number(req.params.id));
    if (!info.changes) return res.status(404).json({ error: "No such event." });
    res.json({ ok: true });
  });

  const liveEvent = async (req, res) => {
    const e = await cq.eventById.get(Number(req.params.id));
    if (!e || e.cancelled_at || Date.parse(e.ends_at) <= Date.now()) {
      res.status(404).json({ error: "That event is over or was cancelled." });
      return null;
    }
    return e;
  };

  app.post("/api/events/:id/rsvp", auth, async (req, res) => {
    const e = await liveEvent(req, res);
    if (!e) return;
    await cq.addRsvp.run(e.id, req.userId);
    res.json({ event: await eventView(e, req.userId) });
  });

  app.delete("/api/events/:id/rsvp", auth, async (req, res) => {
    const e = await liveEvent(req, res);
    if (!e) return;
    await cq.dropRsvp.run(e.id, req.userId);
    res.json({ event: await eventView(e, req.userId) });
  });

  // Walk into the event's room. The room (chat plus cameras) is made the
  // first time someone joins and is not listed with the public rooms.
  app.post("/api/events/:id/join", auth, async (req, res) => {
    let e = await liveEvent(req, res);
    if (!e) return;
    if (Date.now() < Date.parse(e.starts_at) - EVENT_OPEN_MINUTES * 60000) {
      return res.status(400).json({ error: `The room opens ${EVENT_OPEN_MINUTES} minutes before the start.` });
    }
    if (!e.conversation_id || !(await q.convById.get(e.conversation_id))) {
      const id = Number((await cq.insertRoom.run(e.title, "A scheduled Qpids event", "🎥", "#f0545c", 0, e.created_by ?? null)).lastInsertRowid);
      await cq.setEventRoom.run(id, e.id);
      e = await cq.eventById.get(e.id);
    }
    const joined = await joinRoom(e.conversation_id, req.userId);
    if (joined.error) return res.status(joined.status || 400).json({ error: joined.error });
    await cq.addRsvp.run(e.id, req.userId);
    res.json({ roomId: e.conversation_id, event: await eventView(e, req.userId) });
  });

  // ---- discussions --------------------------------------------------------

  const authorOf = async (row) => {
    if (row.ai_host) return hostView(row.ai_host);
    const u = row.author_id ? await publicUser(row.author_id) : null;
    if (!u) return null;
    return { ai: false, id: u.id, displayName: u.displayName, photoUrl: u.photoUrl, avatarEmoji: u.avatarEmoji, avatarColor: u.avatarColor, isVerified: u.isVerified };
  };
  const hidden = async (row, meId) =>
    !!row.author_id && row.author_id !== meId && !!(await q.isBlocked.get(meId, row.author_id, row.author_id, meId));

  const topicView = async (t, meId, username) => ({
    id: t.id,
    category: t.category,
    categoryTitle: CATEGORY_BY_KEY[t.category]?.title || "Open floor",
    title: t.title,
    body: t.body,
    pinned: !!t.pinned,
    replies: Number(t.reply_count),
    createdAt: sqlToIso(t.created_at),
    activeAt: sqlToIso(t.active_at),
    author: await authorOf(t),
    mine: t.author_id === meId,
    canDelete: t.author_id === meId || isAdmin(username),
  });

  app.get("/api/discussions", auth, async (req, res) => {
    const category = CATEGORY_BY_KEY[String(req.query.category || "")] ? String(req.query.category) : null;
    const rows = await db
      .prepare(
        `SELECT t.* FROM discussion_topics t LEFT JOIN users u ON u.id = t.author_id
         WHERE (t.author_id IS NULL OR u.banned_at IS NULL) ${category ? "AND t.category = ?" : ""}
         ORDER BY t.pinned DESC, t.active_at DESC, t.id DESC LIMIT 100`
      )
      .all(...(category ? [category] : []));
    const topics = [];
    for (const t of rows) if (!(await hidden(t, req.userId))) topics.push(await topicView(t, req.userId, req.username));
    res.json({ topics, categories: CATEGORIES.map(({ key, title }) => ({ key, title })), hosts: AI_HOSTS.map((h) => hostView(h.key)), isAdmin: isAdmin(req.username) });
  });

  app.get("/api/discussions/:id", auth, async (req, res) => {
    const t = await cq.topicById.get(Number(req.params.id));
    if (!t || (await hidden(t, req.userId))) return res.status(404).json({ error: "That topic isn't here any more." });
    const rows = await db
      .prepare(
        `SELECT r.* FROM discussion_replies r LEFT JOIN users u ON u.id = r.author_id
         WHERE r.topic_id = ? AND (r.author_id IS NULL OR u.banned_at IS NULL) ORDER BY r.id ASC LIMIT 500`
      )
      .all(t.id);
    const replies = [];
    for (const r of rows) {
      if (await hidden(r, req.userId)) continue;
      replies.push({ id: r.id, body: r.body, createdAt: sqlToIso(r.created_at), author: await authorOf(r), mine: r.author_id === req.userId, canDelete: r.author_id === req.userId || isAdmin(req.username) });
    }
    res.json({ topic: await topicView(t, req.userId, req.username), replies });
  });

  app.post("/api/discussions", auth, postLimiter, async (req, res) => {
    const title = String(req.body?.title || "").trim();
    const body = String(req.body?.body || "").trim();
    const category = CATEGORY_BY_KEY[String(req.body?.category || "")] ? String(req.body.category) : "open";
    if (title.length < 8) return res.status(400).json({ error: "Give your topic a title of at least 8 characters." });
    if (title.length > TOPIC_TITLE_MAX) return res.status(400).json({ error: `Titles can be up to ${TOPIC_TITLE_MAX} characters.` });
    if (body.length < 40) return res.status(400).json({ error: "Say a bit more to get people talking (at least 40 characters)." });
    if (body.length > TOPIC_BODY_MAX) return res.status(400).json({ error: `Topics can be up to ${TOPIC_BODY_MAX} characters.` });
    const id = Number((await cq.insertTopic.run(req.userId, null, category, title, body)).lastInsertRowid);
    res.json({ topic: await topicView(await cq.topicById.get(id), req.userId, req.username) });
    hostReply(id, req.userId).catch((err) => console.warn("[hosts] reply failed:", err.message));
  });

  app.post("/api/discussions/:id/replies", auth, postLimiter, async (req, res) => {
    const t = await cq.topicById.get(Number(req.params.id));
    if (!t || (await hidden(t, req.userId))) return res.status(404).json({ error: "That topic isn't here any more." });
    const body = String(req.body?.body || "").trim();
    if (!body) return res.status(400).json({ error: "Write something first." });
    if (body.length > REPLY_MAX) return res.status(400).json({ error: `Replies can be up to ${REPLY_MAX} characters.` });
    const id = Number((await cq.insertReply.run(t.id, req.userId, null, body)).lastInsertRowid);
    await cq.bumpTopic.run(t.id);
    const r = await cq.replyById.get(id);
    res.json({ reply: { id, body: r.body, createdAt: sqlToIso(r.created_at), author: await authorOf(r), mine: true, canDelete: true } });
    hostReply(t.id, req.userId).catch((err) => console.warn("[hosts] reply failed:", err.message));
  });

  app.delete("/api/discussions/replies/:id", auth, async (req, res) => {
    const r = await cq.replyById.get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: "That reply is already gone." });
    if (r.author_id !== req.userId && !isAdmin(req.username)) return res.status(403).json({ error: "You can only remove your own replies." });
    await cq.deleteReply.run(r.id);
    await cq.recount.run(r.topic_id);
    res.json({ ok: true });
  });

  app.delete("/api/discussions/:id", auth, async (req, res) => {
    const t = await cq.topicById.get(Number(req.params.id));
    if (!t) return res.status(404).json({ error: "That topic is already gone." });
    if (t.author_id !== req.userId && !isAdmin(req.username)) return res.status(403).json({ error: "You can only remove your own topics." });
    await cq.deleteTopic.run(t.id);
    res.json({ ok: true });
  });

  app.post("/api/admin/discussions/:id/pin", auth, adminOnly, async (req, res) => {
    const info = await cq.pinTopic.run(req.body?.pinned === false ? 0 : 1, Number(req.params.id));
    if (!info.changes) return res.status(404).json({ error: "No such topic." });
    res.json({ ok: true });
  });

  // Reports go to the same queue as every other report.
  const report = (find, what) => async (req, res) => {
    const row = await find.get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: "That post is already gone." });
    if (!row.author_id) return res.status(400).json({ error: "That was posted by an AI host. Tell us about a problem with a host through Support." });
    if (row.author_id === req.userId) return res.status(400).json({ error: "That's your own post." });
    const reason = String(req.body?.reason || "").trim().slice(0, 300);
    await q.insertReport.run(req.userId, row.author_id, `[discussion ${what} #${row.id}] ${reason || "No reason given"}: "${String(row.body).slice(0, 200)}"`);
    res.json({ ok: true });
  };
  app.post("/api/discussions/replies/:id/report", auth, reportLimiter, report(cq.replyById, "reply"));
  app.post("/api/discussions/:id/report", auth, reportLimiter, report(cq.topicById, "topic"));

  // After a member posts: if the thread is quiet (no other member has
  // replied in the last half hour), the topic's host adds a reply and a
  // follow-up question. A busy thread is left to the members.
  async function hostReply(topicId, memberId) {
    if (!hostsOn() || AI_HOST_DAILY_REPLIES === 0) return;
    const topic = await cq.topicById.get(topicId);
    if (!topic) return;
    if (Number((await cq.hostRepliesToday.get(topicId)).c) >= AI_HOST_DAILY_REPLIES) return;
    if (Number((await cq.recentHumans.get(topicId)).c) > 1) return;
    const host = HOST_BY_KEY[CATEGORY_BY_KEY[topic.category]?.host] || AI_HOSTS[0];
    const member = await publicUser(memberId);
    const name = member?.displayName || "there";
    const thread = (await cq.lastReplies.all(topicId)).reverse();

    const messages = [{ role: "user", content: `Topic: ${topic.title}\n\n${topic.body}` }];
    for (const r of thread) {
      if (r.ai_host) messages.push({ role: "assistant", content: r.body });
      else messages.push({ role: "user", content: `${(await publicUser(r.author_id))?.displayName || "A member"}: ${r.body}` });
    }
    let text = await llmChat(HOST_SYSTEM(host, topic), messages);
    if (!text) {
      const asked = new Set(thread.filter((r) => r.ai_host).map((r) => r.body));
      const bank = FOLLOW_UPS[topic.category] || FOLLOW_UPS.open;
      const seed = topicId * 7 + thread.length;
      let question = pick(bank, seed);
      for (let i = 1; i < bank.length && [...asked].some((b) => b.includes(question)); i++) question = pick(bank, seed + i);
      text = thread.length
        ? `${pick(OPENERS, seed).replace("{name}", name)} ${question} Anyone else is welcome to answer too.`
        : `Thanks for opening this one, ${name}. To get it going: what is your own answer, and what happened that made you ask? If anyone here has been in this spot, how did it turn out for you?`;
    }
    await cq.insertReply.run(topicId, null, host.key, text.slice(0, REPLY_MAX));
    await cq.bumpTopic.run(topicId);
  }
}
