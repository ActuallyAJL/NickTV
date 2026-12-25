import assert from "node:assert/strict";
import { test } from "node:test";
import { editSchedule, isAdmin, search } from "../src/admin.js";
import { guide } from "../src/channel.js";
import { EDIT_AFTER, memoryStore, programsBetween } from "../src/schedule.js";
import { createToken } from "../src/tokens.js";

const settings = {
  SESSION_SECRET: "test-secret",
  TABLE_STORAGE: "memory",
  PLEX_SERVER_ID: "our-server",
  PLEX_OWNER_ID: "100",
  ADMINS: "200, 300",
};
const SERVER = "http://plex.example:32400";
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 20);
const sessionFor = (id, name) =>
  createToken("session", { id, name, serverId: "our-server", plexToken: "server-token", plexUrl: SERVER }, 60, settings.SESSION_SECRET);
const OWNER = sessionFor("100", "seaman187");
const LISTED = sessionFor("200", "DrLeisure");
const VIEWER = sessionFor("400", "Someone");

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const request = ({ session = LISTED, query = {}, body, type = "application/json" } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: `nicktv_session=${session}`, ...(type && { "content-type": type }) }),
  json: async () => body,
});
const quiet = () => {};

/** A schedule of four 30-minute shows from T0: A (on now), B, C, D. */
async function scheduleOfFour() {
  const store = memoryStore();
  const show = (n, i) => ({ start: T0 + i * 30 * MIN, end: T0 + (i + 1) * 30 * MIN, item: `x${n}`, title: n, subtitle: "", season: -1, episode: -1, picture: "" });
  await store.append(["A", "B", "C", "D"].map(show), T0 + 120 * MIN);
  return store;
}
const titles = async (store) => (await programsBetween(store, T0, T0 + 24 * 60 * MIN)).map((p) => `${p.title}@${(p.start - T0) / MIN}`);

/** Plex: search results, a movie (key 7, 90 min), and a show (key 8) with two episodes. */
const plex = async (url) => {
  const { pathname, searchParams } = new URL(url);
  if (pathname === "/hubs/search") {
    assert.equal(searchParams.get("query"), "star");
    return json({
      MediaContainer: {
        Hub: [
          { type: "movie", Metadata: [{ ratingKey: 7, type: "movie", title: "Star Movie", year: 1999, thumb: "/m/7" }] },
          { type: "show", Metadata: [{ ratingKey: 8, type: "show", title: "Star Show", thumb: "/s/8" }] },
          { type: "artist", Metadata: [{ ratingKey: 9, type: "artist", title: "Star Band" }] },
        ],
      },
    });
  }
  if (pathname === "/library/metadata/7") return json({ MediaContainer: { Metadata: [{ ratingKey: 7, type: "movie", title: "Star Movie", duration: 90 * MIN }] } });
  if (pathname === "/library/metadata/8") return json({ MediaContainer: { Metadata: [{ ratingKey: 8, type: "show", title: "Star Show" }] } });
  if (pathname === "/library/metadata/8/allLeaves") {
    const ep = (n) => ({ ratingKey: 80 + n, type: "episode", grandparentTitle: "Star Show", parentIndex: 1, index: n, title: `Ep ${n}`, duration: 20 * MIN });
    return json({ MediaContainer: { Metadata: [ep(1), ep(2)] } });
  }
  if (pathname === "/library/metadata/9") return json({ MediaContainer: { Metadata: [{ ratingKey: 9, type: "artist", title: "Star Band" }] } });
  throw new Error(`unexpected call: ${url}`);
};

test("admins are the server's owner and the listed accounts", async () => {
  const id = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).id;
  assert.ok(isAdmin({ id: id(OWNER) }, settings));
  assert.ok(isAdmin({ id: "200" }, settings) && isAdmin({ id: "300" }, settings));
  assert.ok(!isAdmin({ id: "400" }, settings));
  assert.ok(!isAdmin({ id: "" }, { ...settings, ADMINS: "" }), "an empty list lets nobody in");

  const store = await scheduleOfFour();
  const deps = { store, clock: () => T0, fetch: plex };
  const seen = async (session) => (await guide(request({ session }), settings, quiet, deps)).jsonBody;
  assert.equal((await seen(OWNER)).admin, true);
  assert.equal((await seen(VIEWER)).admin, false);
  assert.equal((await seen(LISTED)).editableFrom, T0 + EDIT_AFTER);

  const edit = { action: "remove", start: T0 + 60 * MIN };
  assert.equal((await editSchedule(request({ session: VIEWER, body: edit }), settings, quiet, deps)).status, 403);
  assert.equal((await search(request({ session: VIEWER, query: { q: "star" } }), settings, quiet, deps)).status, 403);
  assert.equal((await editSchedule(request({ session: "nope", body: edit }), settings, quiet, deps)).status, 401);
  assert.deepEqual(await titles(store), ["A@0", "B@30", "C@60", "D@90"], "nothing changed");
});

test("an admin can take out an upcoming program, and later ones move up", async () => {
  const store = await scheduleOfFour();
  const deps = { store, clock: () => T0 };
  const res = await editSchedule(request({ body: { action: "remove", start: T0 + 30 * MIN } }), settings, quiet, deps);
  assert.equal(res.status, 200);
  assert.deepEqual(await titles(store), ["A@0", "C@30", "D@60"]);
  assert.equal((await store.readTail()).end, T0 + 90 * MIN, "the schedule ends sooner, for the next top-up to fill");
});

test("an admin can put a movie, or a random episode of a show, in front of a program", async () => {
  const store = await scheduleOfFour();
  const deps = { store, clock: () => T0, fetch: plex, random: () => 0.9 };
  const add = (key, before) => editSchedule(request({ body: { action: "add", key, before } }), settings, quiet, deps);

  assert.equal((await add("7", T0 + 60 * MIN)).status, 200);
  assert.deepEqual(await titles(store), ["A@0", "B@30", "Star Movie@60", "C@150", "D@180"]);

  assert.equal((await add("8", T0 + 30 * MIN)).status, 200);
  const [, added] = await programsBetween(store, T0, T0 + 24 * 60 * MIN);
  assert.deepEqual([added.title, added.subtitle, added.end - added.start], ["Star Show", "S1 · E2 · Ep 2", 20 * MIN]);
  assert.deepEqual(await titles(store), ["A@0", "Star Show@30", "B@50", "Star Movie@80", "C@170", "D@200"]);

  assert.equal((await add("9", T0 + 50 * MIN)).status, 400, "music can't go on");
  assert.equal((await add("../../x", T0 + 50 * MIN)).status, 400, "nor anything that isn't a Plex key");
});

test("what's on, what's about to start, and programs that don't exist can't be changed", async () => {
  const store = await scheduleOfFour();
  let now = T0;
  const deps = { store, clock: () => now };
  const remove = async (start) => (await editSchedule(request({ body: { action: "remove", start } }), settings, quiet, deps)).jsonBody.error;
  assert.equal(await remove(T0), "too-soon", "what's on now");
  now = T0 + 30 * MIN - EDIT_AFTER + 1;
  assert.equal(await remove(T0 + 30 * MIN), "too-soon", "starting in under five minutes");
  assert.equal(await remove(T0 + 31 * MIN), "missing", "no program starts then");
  assert.equal(await remove(T0 + 300 * MIN), "missing", "past the end");
  const bad = await editSchedule(request({ body: { action: "shuffle" } }), settings, quiet, deps);
  assert.equal(bad.status, 400);
  const form = await editSchedule(request({ body: {}, type: "application/x-www-form-urlencoded" }), settings, quiet, deps);
  assert.equal(form.status, 415, "JSON only, so other sites can't post edits");
  assert.deepEqual(await titles(store), ["A@0", "B@30", "C@60", "D@90"]);
});

test("a top-up racing an edit can't overlap it", async () => {
  const store = await scheduleOfFour();
  const { etag } = await store.readTail();
  await editSchedule(request({ body: { action: "remove", start: T0 + 60 * MIN } }), settings, quiet, { store, clock: () => T0 });
  const late = await store.append([{ start: T0 + 120 * MIN, end: T0 + 150 * MIN, title: "late" }], T0 + 150 * MIN, etag);
  assert.equal(late, false, "a top-up from before the edit is refused");
});

test("admins search the server's movies, shows and episodes", async () => {
  const deps = { fetch: plex };
  const res = await search(request({ query: { q: " star " } }), settings, quiet, deps);
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.jsonBody.results.map((r) => [r.key, r.type, r.title, r.subtitle]),
    [
      ["7", "movie", "Star Movie", "1999"],
      ["8", "show", "Star Show", "A random episode"],
    ],
  );
  assert.ok(res.jsonBody.pictures.startsWith(`${SERVER}/photo/:/transcode?`));
  assert.equal((await search(request({ query: { q: "  " } }), settings, quiet, deps)).status, 400);
});
