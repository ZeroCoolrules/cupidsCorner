// Finding and removing the demo members.
//
// `npm run seed` creates ten made-up people so the app has something to show
// on a developer's machine. They must never sit in front of real members.
// An account counts as a demo account only when BOTH are true: its username
// is one of the seed's, and it still has the seed's well-known password. A
// real person who happens to be called "ava" is left alone.

import bcrypt from "bcryptjs";
import { db } from "./db.js";

// Keep in step with seed.js.
export const DEMO_USERNAMES = ["ava", "leo", "mira", "sam", "noah", "priya", "diego", "yuki", "theo", "cleo"];
export const DEMO_PASSWORD = "password123";

export async function findDemoMembers() {
  const rows = await db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.created_at, p.display_name, p.city, p.last_seen_at
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id
       WHERE LOWER(u.username) IN (${DEMO_USERNAMES.map(() => "?").join(",")})`
    )
    .all(...DEMO_USERNAMES);
  return rows
    .filter((r) => bcrypt.compareSync(DEMO_PASSWORD, r.password_hash))
    .map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, city: r.city, createdAt: r.created_at, lastSeenAt: r.last_seen_at }));
}

export function registerDemoRoutes(app, { auth, adminOnly, deleteAccount }) {
  app.get("/api/admin/demo-members", auth, adminOnly, async (req, res) => {
    const members = await findDemoMembers();
    const total = Number((await db.prepare("SELECT COUNT(*) AS c FROM users").get()).c);
    res.json({ members, totalMembers: total });
  });

  // Deletes every demo account and what only they left behind: the rooms
  // they opened and chats that now have nobody in them.
  app.post("/api/admin/demo-members/purge", auth, adminOnly, async (req, res) => {
    if (req.body?.confirm !== "REMOVE") return res.status(400).json({ error: 'Send { "confirm": "REMOVE" } to remove the demo members.' });
    const members = await findDemoMembers();
    const ids = members.filter((m) => m.id !== req.userId).map((m) => m.id);
    let rooms = 0;
    for (const id of ids) {
      rooms += Number((await db.prepare("DELETE FROM conversations WHERE type = 'room' AND created_by = ?").run(id)).changes);
      await deleteAccount(id);
    }
    const chats = ids.length
      ? Number(
          (
            await db
              .prepare("DELETE FROM conversations WHERE type IN ('dm', 'group', 'ai') AND id NOT IN (SELECT conversation_id FROM conversation_members)")
              .run()
          ).changes
        )
      : 0;
    res.json({ removed: ids.length, rooms, chats, usernames: members.filter((m) => ids.includes(m.id)).map((m) => m.username) });
  });
}
