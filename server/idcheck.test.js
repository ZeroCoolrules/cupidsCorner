// ID check: only a verified adult may broadcast.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

process.env.DB_PATH = path.join(os.tmpdir(), `idcheck-test-${process.pid}.sqlite`);
const { db, initDb } = await import("./db.js");
const id = await import("./idcheck.js");

const sessions = new Map();
const fake = {
  identity: {
    verificationSessions: {
      create: async (args) => {
        const s = { id: `vs_${sessions.size + 1}`, url: "https://verify.example/x", status: "requires_input", metadata: args.metadata };
        sessions.set(s.id, s);
        return s;
      },
      retrieve: async (sid) => sessions.get(sid),
    },
  },
};

let n = 0;
async function member() {
  const info = await db.prepare("INSERT INTO users (username, password_hash) VALUES (?, 'x')").run(`u${++n}`);
  return Number(info.lastInsertRowid);
}
async function start(userId) {
  const s = await fake.identity.verificationSessions.create({ metadata: { userId: String(userId) } });
  await db.prepare("INSERT INTO id_checks (user_id, session_id) VALUES (?, ?)").run(userId, s.id);
  return s;
}
const yearsAgo = (y) => {
  const d = new Date();
  return { year: d.getUTCFullYear() - y, month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

before(async () => {
  await initDb();
  await id.initIdCheck();
});

test("no Stripe key: the requirement is off", async () => {
  id.setIdentityClient(null);
  assert.equal(id.isIdCheckRequired(), false);
  assert.equal(await id.canBroadcast(await member()), true);
});

test("required once configured; pending members cannot broadcast", async () => {
  id.setIdentityClient(fake);
  const u = await member();
  assert.equal(await id.canBroadcast(u), false);
  const s = await start(u);
  assert.equal(await id.syncIdCheck(s.id), "pending");
  assert.equal(await id.canBroadcast(u), false);
});

test("a verified adult can broadcast", async () => {
  const u = await member();
  const s = await start(u);
  Object.assign(s, { status: "verified", verified_outputs: { dob: yearsAgo(30) } });
  assert.equal(await id.syncIdCheck(s.id), "verified");
  assert.equal(await id.canBroadcast(u), true);
});

test("18 today passes", async () => {
  const u = await member();
  const s = await start(u);
  Object.assign(s, { status: "verified", verified_outputs: { dob: yearsAgo(18) } });
  assert.equal(await id.syncIdCheck(s.id), "verified");
});

test("an ID showing under 18 suspends the account", async () => {
  const u = await member();
  const s = await start(u);
  Object.assign(s, { status: "verified", verified_outputs: { dob: yearsAgo(17) } });
  assert.equal(await id.syncIdCheck(s.id), "underage");
  assert.equal(await id.canBroadcast(u), false);
  assert.ok((await db.prepare("SELECT banned_at FROM users WHERE id = ?").get(u)).banned_at);
});

test("verified with no birth date goes to review, not through", async () => {
  const u = await member();
  const s = await start(u);
  Object.assign(s, { status: "verified", verified_outputs: {} });
  assert.equal(await id.syncIdCheck(s.id), "review");
  assert.equal(await id.canBroadcast(u), false);
});

test("a session made for someone else is ignored", async () => {
  const u = await member();
  const other = await member();
  const s = await start(u);
  Object.assign(s, { status: "verified", metadata: { userId: String(other) }, verified_outputs: { dob: yearsAgo(40) } });
  assert.equal(await id.syncIdCheck(s.id), "pending");
  assert.equal(await id.canBroadcast(u), false);
});

test("ID_CHECK_FOR_CAMERA=0 turns it off", async () => {
  process.env.ID_CHECK_FOR_CAMERA = "0";
  assert.equal(await id.canBroadcast(await member()), true);
  delete process.env.ID_CHECK_FOR_CAMERA;
});
