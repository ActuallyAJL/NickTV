import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST, HISTORY, LONGEST, memoryChat, postChat, readChat, BURST, BURST_MS, SUSTAINED, SUSTAINED_MS } from "../src/chat.js";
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

const FRASIER = T0 - 600_000; // Frasier S2 E12 is on from 10 minutes ago...
const MOVIE = FRASIER - 7_200_000; // ...after a 2-hour movie.

/** A schedule with a movie, then Frasier from T0 - 10 min to T0 + 20 min. The episode's numbers
 * are only in its subtitle, as in programs made before they were kept, unless `numbered`. */
async function scheduleWithFrasier({ numbered = false } = {}) {
  const schedule = memoryStore();
  const frasier = { start: FRASIER, end: FRASIER + 1_800_000, item: "e1", title: "Frasier", subtitle: "S2 · E12 · Roz in the Doghouse" };
  const movie = { start: MOVIE, end: FRASIER, item: "m1", title: "Jurassic World", subtitle: "2015", season: -1, episode: -1 };
  const kept = { ...frasier, season: 2, episode: 12, picture: "/library/metadata/e1/thumb/99" };
  await schedule.append([movie, numbered ? kept : frasier], FRASIER + 1_800_000);
  return schedule;
}

test("signed out, chat can be neither read nor posted to", async () => {
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => T0 };
  assert.equal((await readChat(request({ session: null }), settings, quiet, deps)).status, 401);
  assert.equal((await postChat(request({ session: null, body: { text: "hi" } }), settings, quiet, deps)).status, 401);
});

test("without the sender's position, the server stamps who sent it, what the schedule has on, and how far in", async () => {
  for (const numbered of [false, true]) {
    const deps = { store: memoryChat(), schedule: await scheduleWithFrasier({ numbered }), clock: () => T0 };
    const res = await postChat(request({ body: { text: "  ha!  ", name: "Someone else" } }), settings, quiet, deps);
    assert.equal(res.status, 201);
    assert.deepEqual(
      { ...res.jsonBody, id: undefined },
      {
        id: undefined,
        name: "Nick",
        text: "ha!",
        at: T0,
        title: "Frasier",
        season: 2,
        episode: 12,
        position: 600,
        showAt: T0,
        // The program's own picture, or for an older program, the item's.
        picture: numbered ? "/library/metadata/e1/thumb/99" : "/library/metadata/e1/thumb",
        mine: true,
      },
    );
  }
});

test("a message is stamped with where the sender's own picture was, even behind the schedule", async () => {
  const deps = { store: memoryChat(), schedule: await scheduleWithFrasier(), clock: () => T0 };
  const post = (body) => postChat(request({ body: { text: "ha", ...body } }), settings, quiet, deps).then((r) => r.jsonBody);

  const behind = await post({ program: FRASIER, position: 540.7 }); // A minute behind.
  assert.deepEqual([behind.title, behind.season, behind.episode, behind.position], ["Frasier", 2, 12, 540]);
  assert.equal(behind.showAt, FRASIER + 540_000);

  const stillOnTheMovie = await post({ program: MOVIE, position: 7100 });
  assert.deepEqual([stillOnTheMovie.title, stillOnTheMovie.season, stillOnTheMovie.position], ["Jurassic World", null, 7100]);
});

test("a position that doesn't fit the schedule falls back to what's on", async () => {
  const deps = { store: memoryChat(), schedule: await scheduleWithFrasier(), clock: () => T0 };
  const post = (body) => postChat(request({ body: { text: "ha", ...body } }), settings, quiet, deps).then((r) => r.jsonBody);
  for (const body of [
    { program: FRASIER + 1, position: 10 }, // No program starts then.
    { program: FRASIER, position: 1801 }, // Past its end.
    { program: FRASIER, position: -5 },
    { program: String(FRASIER), position: 10 },
    { program: FRASIER, position: "10" },
  ]) {
    const m = await post(body);
    assert.deepEqual([m.title, m.position, m.showAt], ["Frasier", 600, T0], JSON.stringify(body));
  }
  // Nor a program long over: the movie, read two hours after it ended.
  const later = { store: memoryChat(), schedule: await scheduleWithFrasier(), clock: () => FRASIER + 7_200_000 };
  const old = await postChat(request({ body: { text: "ha", program: MOVIE, position: 60 } }), settings, quiet, later);
  assert.equal(old.jsonBody.title, ""); // And nothing is on by then.
});

test("with nothing on, a message says so", async () => {
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => T0 };
  const res = await postChat(request({ body: { text: "anyone?" } }), settings, quiet, deps);
  assert.deepEqual([res.jsonBody.title, res.jsonBody.season, res.jsonBody.position, res.jsonBody.showAt], ["", null, null, T0]);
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
  assert.equal(read.jsonBody.messages[0].picture, "", "nothing on, no picture");
  assert.ok(read.jsonBody.pictures.startsWith("https://x/photo/:/transcode?"), "pictures come from the viewer's server");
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
    const someone = sessionFor(String(100 + n), `Viewer ${n}`); // Many people, as one may only send a few at once.
    await postChat(request({ session: someone, body: { text: `m${n}` } }), settings, quiet, deps);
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

test("one person can't flood the chat, and others can still talk", async () => {
  let now = T0;
  const deps = { store: memoryChat(), schedule: memoryStore(), clock: () => now };
  const send = (session) => postChat(request({ session, body: { text: "hi" } }), settings, quiet, deps);

  for (let i = 0; i < BURST; i++, now += 100) assert.equal((await send()).status, 201);
  const refused = await send();
  assert.equal(refused.status, 429);
  assert.equal(refused.jsonBody.error, "too-fast");
  assert.ok(refused.jsonBody.wait > 0 && refused.jsonBody.wait <= BURST_MS / 1000);
  assert.equal(refused.headers["retry-after"], String(refused.jsonBody.wait));
  assert.equal((await send(AJ)).status, 201, "someone else isn't held up");

  now += refused.jsonBody.wait * 1000;
  assert.equal((await send()).status, 201, "free again once the wait is over");

  // A steady stream, just under the burst limit, is still capped over two minutes.
  let sent = BURST + 1;
  while (sent < SUSTAINED) {
    now += BURST_MS / BURST + 1;
    if ((await send()).status === 201) sent++;
  }
  now += BURST_MS / BURST + 1;
  const capped = await send();
  assert.equal(capped.status, 429);
  assert.ok(capped.jsonBody.wait > BURST_MS / 1000 && capped.jsonBody.wait <= SUSTAINED_MS / 1000);
});
