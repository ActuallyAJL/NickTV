import assert from "node:assert/strict";
import { test } from "node:test";
import { FRESH, memorySync, readClock, readSync, reportSync } from "../src/sync.js";
import { createToken } from "../src/tokens.js";

const settings = { SESSION_SECRET: "test-secret", TABLE_STORAGE: "memory", PLEX_SERVER_ID: "our-server" };
const T0 = Date.UTC(2026, 11, 24, 20);
const quiet = () => {};
const sessionOf = (id, name) => createToken("session", { id, name, serverId: "our-server", plexToken: "t", plexUrl: "http://plex" }, 60, settings.SESSION_SECRET);
const NICK = sessionOf("1", "Nick");
const ANA = sessionOf("2", "Ana");

const request = ({ session = NICK, body, type = "application/json" } = {}) => ({
  query: new URLSearchParams(),
  headers: new Headers({ cookie: session ? `nicktv_session=${session}` : "", ...(type && { "content-type": type }) }),
  json: async () => (typeof body === "string" ? JSON.parse(body) : body),
});

test("nobody signed out can read the clock, report or read reports", async () => {
  const deps = { clock: () => T0, store: memorySync() };
  assert.equal((await readClock(request({ session: null }), settings, quiet, deps)).status, 401);
  assert.equal((await reportSync(request({ session: null, body: { drift: 0 } }), settings, quiet, deps)).status, 401);
  assert.equal((await readSync(request({ session: null }), settings, quiet, deps)).status, 401);
});

test("the clock is the server's", async () => {
  const res = await readClock(request(), settings, quiet, { clock: () => T0 });
  assert.deepEqual(res.jsonBody, { now: T0 });
});

test("each viewer's latest report shows for two minutes, without their Plex ID", async () => {
  const store = memorySync();
  let now = T0;
  const deps = { clock: () => now, store };
  const report = (session, body) => reportSync(request({ session, body }), settings, quiet, deps);
  assert.equal((await report(NICK, { drift: -0.4 })).status, 204);
  assert.equal((await report(ANA, { drift: 1.23456 })).status, 204);
  now += 10_000;
  await report(NICK, { drift: 0.2 }); // Replaces the first.

  let res = await readSync(request(), settings, quiet, deps);
  assert.deepEqual(res.jsonBody.viewers, [
    { name: "Ana", drift: 1.235, at: T0, mine: false },
    { name: "Nick", drift: 0.2, at: T0 + 10_000, mine: true },
  ]);

  now = T0 + FRESH + 1;
  res = await readSync(request(), settings, quiet, deps);
  assert.deepEqual(res.jsonBody.viewers.map((v) => v.name), ["Nick"], "Ana's is too old");
});

test("a report must be JSON with a number", async () => {
  const deps = { clock: () => T0, store: memorySync() };
  const report = (opts) => reportSync(request(opts), settings, quiet, deps);
  assert.equal((await report({ body: { drift: 0 }, type: "text/plain" })).status, 415);
  assert.equal((await report({ body: { drift: "1" } })).status, 400);
  assert.equal((await report({ body: {} })).status, 400);
  assert.equal((await report({ body: "{" })).status, 400);
  assert.equal((await report({ body: { drift: 99999 } })).status, 204);
  assert.equal((await deps.store.since(0))[0].drift, 3600, "kept within an hour");
});
