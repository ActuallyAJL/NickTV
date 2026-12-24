import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST, HISTORY, LONGEST, memoryChat, postChat, readChat } from "../src/chat.js";
import { memoryStore } from "../src/schedule.js";
import { createToken } from "../src/tokens.js";

const settings = { SESSION_SECRET: "test-secret", TABLE_STORAGE: "memory", PLEX_SERVER_ID: "our-server" };
const T0 = Date.UTC(2026, 11, 24, 20);
const sessionFor = (id, name) =>
  createToken("session", { id, name, serverId: "our-server", plexToken: "t", plexUrl: "https://x" }, 60, settings.SESSION_SECRET);
const NICK = sessionFor("1", "Nick");
const AJ = sessionFor("2", "AJ");

const request = ({ session = NICK, query = {}, body, type = "application/json" } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: session ? `nicktv_session=${session}` : "", ...(type && { "content-type": type }) }),
  json: async () => (typeof body === "string" ? JSON.parse(body) : body),
});
const quiet = () => {};

/** A schedule with Frasier on from T0 - 10 min to T0 + 20 min. */
async function scheduleWithFrasier() {
  const schedule = memoryStore();
  const start = T0 - 600_000;
  await schedule.append([{ start, end: start + 1_800_000, item: "e1", title: "Frasier", subtitle: "S2 · E12 · Roz in the Doghouse" }], start + 1_800_000);
  return schedule;
}

test("signed out, chat can be neither read nor posted to", async () => {
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => T0 };
  assert.equal((await readChat(request({ session: null }), settings, quiet, deps)).status, 401);
  assert.equal((await postChat(request({ session: null, body: { text: "hi" } }), settings, quiet, deps)).status, 401);
});

test("the server stamps who sent it, what was on and how far in", async () => {
  const deps = { store: memoryChat(), schedule: await scheduleWithFrasier(), clock: () => T0 };
  const res = await postChat(request({ body: { text: "  ha!  ", name: "Someone else", position: 1 } }), settings, quiet, deps);
  assert.equal(res.status, 201);
  assert.deepEqual(
    { ...res.jsonBody, id: undefined },
    { id: undefined, name: "Nick", text: "ha!", at: T0, title: "Frasier", subtitle: "S2 · E12 · Roz in the Doghouse", position: 600, mine: true },
  );
});

test("with nothing on, a message says so", async () => {
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => T0 };
  const res = await postChat(request({ body: { text: "anyone?" } }), settings, quiet, deps);
  assert.equal(res.jsonBody.title, "");
  assert.equal(res.jsonBody.position, null);
});

test("empty, too long, or not JSON is refused", async () => {
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => T0 };
  const post = (options) => postChat(request(options), settings, quiet, deps);
  assert.equal((await post({ body: { text: " \n " } })).jsonBody.error, "empty");
  assert.equal((await post({ body: { text: 5 } })).jsonBody.error, "empty");
  assert.equal((await post({ body: { text: "x".repeat(LONGEST + 1) } })).jsonBody.error, "too-long");
  assert.equal((await post({ body: { text: "x".repeat(LONGEST) } })).status, 201);
  assert.equal((await post({ body: "text=hi", type: "application/x-www-form-urlencoded" })).status, 415);
  assert.equal((await post({ body: "{not json" })).jsonBody.error, "empty");
});

test("everyone reads the same messages in order, each marked as theirs or not", async () => {
  const store = memoryChat();
  let now = T0;
  const deps = { store, schedule: memoryStore(), clock: () => now };
  await postChat(request({ body: { text: "first" } }), settings, quiet, deps);
  now += 1000;
  await postChat(request({ session: AJ, body: { text: "second" } }), settings, quiet, deps);

  const read = await readChat(request({ session: AJ }), settings, quiet, deps);
  assert.deepEqual(read.jsonBody.messages.map((m) => [m.name, m.text, m.mine]), [["Nick", "first", false], ["AJ", "second", true]]);
  assert.equal(read.jsonBody.now, now);
  assert.ok(!("userId" in read.jsonBody.messages[0])); // Plex account IDs stay on the server.
});

test("asking again with since gets only what's new", async () => {
  const store = memoryChat();
  let now = T0;
  const deps = { store, schedule: memoryStore(), clock: () => now };
  await postChat(request({ body: { text: "old" } }), settings, quiet, deps);
  now += 5000;
  await postChat(request({ body: { text: "new" } }), settings, quiet, deps);
  const read = await readChat(request({ query: { since: String(T0 + 1) } }), settings, quiet, deps);
  assert.deepEqual(read.jsonBody.messages.map((m) => m.text), ["new"]);
});

test("arriving shows the last 50 from the past 6 hours", async () => {
  const store = memoryChat();
  let now = T0 - HISTORY - 1000;
  const deps = { store, schedule: memoryStore(), clock: () => now };
  await postChat(request({ body: { text: "too old" } }), settings, quiet, deps);
  for (let n = 0; n < FIRST + 5; n++) {
    now = T0 - 60_000 + n;
    await postChat(request({ body: { text: `m${n}` } }), settings, quiet, deps);
  }
  now = T0;
  const texts = (await readChat(request(), settings, quiet, deps)).jsonBody.messages.map((m) => m.text);
  assert.equal(texts.length, FIRST);
  assert.equal(texts[0], "m5");
  assert.equal(texts.at(-1), `m${FIRST + 4}`);
  // Nor can since reach further back.
  const back = (await readChat(request({ query: { since: "0" } }), settings, quiet, deps)).jsonBody.messages;
  assert.ok(!back.some((m) => m.text === "too old"));
});
