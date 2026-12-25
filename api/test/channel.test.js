import assert from "node:assert/strict";
import { test } from "node:test";
import { guide, tuneIn } from "../src/channel.js";
import { pickRandomItems } from "../src/plex.js";
import { AHEAD, memoryStore, programsBetween } from "../src/schedule.js";
import { createToken } from "../src/tokens.js";

const settings = { SESSION_SECRET: "test-secret", TABLE_STORAGE: "memory", PLEX_SERVER_ID: "our-server" };
const DEVICE = "6f1c2a8e-0d4b-4c3a-9e7f-1a2b3c4d5e6f";
const SERVER = "http://plex.example:32400";
const session = createToken("session", { id: "1", name: "Nick", serverId: "our-server", plexToken: "server-token", plexUrl: SERVER }, 60, settings.SESSION_SECRET);
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 24, 20); // A fixed "now".

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const request = ({ cookies = { nicktv_session: session, nicktv_device: DEVICE }, query = {} } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") }),
});
const quiet = () => {};

// Library 1 has movies m0, m1, … (2 h each); library 2 has episodes e0, e1, … (30 min each).
const movie = (n) => ({ ratingKey: `m${n}`, type: "movie", title: `Movie ${n}`, year: 1990 + n, duration: 2 * HOUR });
const episode = (n) => ({
  ratingKey: `e${n}`,
  thumb: n % 2 ? undefined : `/library/metadata/e${n}/thumb/1`, // Odd episodes have no picture of their own...
  parentThumb: `/library/metadata/s3/thumb/1`, // ...so they get their season's.
  grandparentThumb: `/library/metadata/show/thumb/1`,
  type: "episode",
  grandparentTitle: "Frasier",
  parentIndex: 3,
  index: n + 1,
  title: `Episode ${n}`,
  duration: HOUR / 2,
});

/** A Plex server with a movie library, a show library, and music (never played). */
function fakeServer({ decision = () => json({}), movies = 3, episodes = 2 } = {}) {
  const calls = [];
  const fetch = async (url, { headers }) => {
    calls.push({ url, headers });
    const { pathname, searchParams } = new URL(url);
    const n = Number(searchParams.get("X-Plex-Container-Start"));
    const counting = searchParams.get("X-Plex-Container-Size") === "0";
    const container = (c) => json({ MediaContainer: c });
    if (pathname === "/library/sections") {
      const sections = [{ key: "1", type: "movie" }, { key: "2", type: "show" }, { key: "3", type: "artist" }];
      return container({ Directory: sections });
    }
    if (pathname === "/library/sections/1/all") return container(counting ? { totalSize: movies } : { Metadata: [movie(n)] });
    if (pathname === "/library/sections/2/all") return container(counting ? { totalSize: episodes } : { Metadata: [episode(n)] });
    if (pathname.endsWith("/decision")) return decision();
    throw new Error(`unexpected call: ${url}`);
  };
  return { fetch, calls };
}

/** Random numbers from a list, then 0.5 forever. */
const sequence = (...values) => () => (values.length ? values.shift() : 0.5);
const tune = (deps, req = request()) => tuneIn(req, settings, quiet, deps);
const offsetOf = (res) => Number(new URL(res.jsonBody.url).searchParams.get("offset"));

test("nobody signed out can tune in or see the guide", async () => {
  const deps = { fetch: fakeServer().fetch, store: memoryStore(), clock: () => T0 };
  assert.equal((await tune(deps, request({ cookies: {} }))).status, 401);
  assert.equal((await guide(request({ cookies: {} }), settings, quiet, deps)).status, 401);
});

test("random picks are different items, every one equally likely, never music", async () => {
  // Five items in all: positions 0–2 are movies in library 1, 3–4 are episodes in library 2.
  const server = fakeServer();
  const random = sequence(0, 0.1, 0.6); // Positions 0, 0 again (so the next free one, 1), then 3.
  const items = await pickRandomItems(SERVER, DEVICE, "server-token", 3, server.fetch, random);
  assert.deepEqual(items.map((i) => i.ratingKey).sort(), ["e0", "m0", "m1"]);
  assert.ok(!server.calls.some((c) => c.url.includes("/sections/3/")), "music is never counted");
  assert.equal((await pickRandomItems(SERVER, DEVICE, "t", 50, server.fetch)).length, 5, "no more than there are");
});

test("everyone tuning in sees the same program at the same point", async () => {
  const store = memoryStore();
  let now = T0 + 10 * 60_000;
  const deps = { fetch: fakeServer().fetch, store, clock: () => now, random: sequence(0, 0.5) };
  const first = await tune(deps);
  assert.equal(first.status, 200);
  // A cold start begins partway in, as if it had been on, and ends on the hour: this 2-hour movie
  // could end at 9 or 10 pm, and 0.5 picks 10, so it began at 8, ten minutes ago.
  assert.equal(first.jsonBody.title, "Movie 0");
  assert.equal(offsetOf(first), 10 * 60);
  assert.equal(first.jsonBody.start, T0);
  assert.equal(first.jsonBody.end, first.jsonBody.start + 2 * HOUR);

  now += 90_000; // Someone else, a minute and a half later.
  const second = await tune({ ...deps, random: sequence(0.9, 0.9) });
  assert.equal(second.jsonBody.title, "Movie 0");
  assert.equal(offsetOf(second), 10 * 60 + 90);
  assert.equal(second.jsonBody.now, now);
});

test("a stream asked for ahead starts where the schedule will be then, up to a minute ahead", async () => {
  const deps = { fetch: fakeServer().fetch, store: memoryStore(), clock: () => T0, random: sequence(0, 0.5) };
  const at = (value) => tune(deps, request({ query: { at: String(value) } }));
  const now = offsetOf(await tune(deps)); // 48 minutes into Movie 0.
  assert.equal(offsetOf(await at(T0 + 12_000)), now + 12);
  assert.equal(offsetOf(await at(T0 + 5 * 60_000)), now + 60, "no further ahead than a minute");
  assert.equal(offsetOf(await at(T0 - 30_000)), now, "never behind now");
  assert.equal(offsetOf(await at("soon")), now, "nonsense means now");

  // At the end of a program: the next one, from its very start.
  const first = (await tune(deps)).jsonBody;
  const later = { ...deps, clock: () => first.end - 20_000 };
  const next = await tune(later, request({ query: { at: String(first.end) } }));
  assert.equal(next.jsonBody.start, first.end);
  assert.equal(offsetOf(next), 0);
});

test("the stream is a browser-ready HLS address, with the token sent in a header to start it", async () => {
  const server = fakeServer();
  const res = await tune({ fetch: server.fetch, store: memoryStore(), clock: () => T0, random: () => 0 });
  const url = new URL(res.jsonBody.url);
  assert.equal(url.origin + url.pathname, `${SERVER}/video/:/transcode/universal/start.m3u8`);
  assert.equal(url.searchParams.get("path"), "/library/metadata/m0");
  assert.equal(url.searchParams.get("protocol"), "hls");
  assert.equal(url.searchParams.get("offset"), String((T0 - res.jsonBody.start) / 1000));
  assert.equal(url.searchParams.get("X-Plex-Token"), "server-token");
  assert.equal(url.searchParams.get("X-Plex-Client-Identifier"), DEVICE);
  assert.equal(url.searchParams.get("videoResolution"), "1280x720"); // Light on the server's upload.

  // And the address that ends the same stream on the server, when the player moves on.
  const stop = new URL(res.jsonBody.stop);
  assert.equal(stop.origin + stop.pathname, `${SERVER}/video/:/transcode/universal/stop`);
  assert.equal(stop.searchParams.get("session"), url.searchParams.get("session"));
  assert.equal(stop.searchParams.get("X-Plex-Token"), "server-token");

  const decision = server.calls.find((c) => c.url.includes("/decision"));
  assert.equal(new URL(decision.url).searchParams.get("session"), url.searchParams.get("session"));
  assert.ok(!decision.url.includes("server-token"));
  assert.equal(decision.headers["x-plex-token"], "server-token");
});

test("the schedule fills up to a week ahead, back to back, then leaves Plex alone", async () => {
  const store = memoryStore();
  const server = fakeServer({ movies: 30, episodes: 30 });
  const deps = { fetch: server.fetch, store, clock: () => T0 };
  for (let i = 0; i < 10; i++) await tune(deps);

  const programs = await programsBetween(store, T0, T0 + AHEAD + 10 * HOUR);
  assert.ok(programs.at(-1).end >= T0 + AHEAD, "a week ahead");
  for (let i = 1; i < programs.length; i++) assert.equal(programs[i].start, programs[i - 1].end, "no gaps or overlaps");

  const before = server.calls.length;
  await tune(deps);
  const since = server.calls.slice(before).map((c) => new URL(c.url).pathname);
  assert.deepEqual(since, ["/video/:/transcode/universal/decision"], "only the stream, no picking");
});

test("viewers arriving at the same moment still get one schedule", async () => {
  const store = memoryStore();
  const deps = (r) => ({ fetch: fakeServer({ movies: 30, episodes: 30 }).fetch, store, clock: () => T0, random: r });
  const results = await Promise.all([tune(deps(sequence(0.1))), tune(deps(sequence(0.7))), tune(deps(sequence(0.4)))]);
  const shown = results.map((r) => `${r.jsonBody.title} @ ${r.jsonBody.start}`);
  assert.equal(new Set(shown).size, 1, shown.join(" / "));

  const programs = await programsBetween(store, T0 - 3 * HOUR, T0 + AHEAD);
  for (let i = 1; i < programs.length; i++) assert.equal(programs[i].start, programs[i - 1].end);
});

test("after a week with nobody watching, it starts again partway through something", async () => {
  const store = memoryStore();
  let now = T0;
  const deps = { fetch: fakeServer().fetch, store, clock: () => now, random: () => 0.25 };
  await tune(deps);
  now = T0 + AHEAD + 30 * 24 * HOUR;
  const res = await tune(deps);
  assert.equal(res.status, 200);
  assert.ok(res.jsonBody.start <= now && res.jsonBody.end > now);
  assert.ok(offsetOf(res) > 0);
});

test("in a program's last two seconds, tuning in gets the next one", async () => {
  const store = memoryStore();
  let now = T0;
  const deps = { fetch: fakeServer().fetch, store, clock: () => now, random: () => 0 };
  const first = await tune(deps);
  now = first.jsonBody.end - 1000;
  const next = await tune(deps);
  assert.equal(next.jsonBody.start, first.jsonBody.end);
  assert.equal(offsetOf(next), 0);
});

test("the guide shows the whole schedule, from what's on now", async () => {
  const store = memoryStore();
  const deps = { fetch: fakeServer({ movies: 30, episodes: 30 }).fetch, store, clock: () => T0 };
  for (let i = 0; i < 10; i++) await tune(deps);
  const res = await guide(request(), settings, quiet, deps);
  const { now, programs } = res.jsonBody;
  assert.equal(now, T0);
  assert.ok(programs[0].start <= T0 && programs[0].end > T0, "starts with what's on");
  assert.ok(programs.every((p) => p.start < T0 + AHEAD));
  assert.ok(programs.at(-1).end >= T0 + AHEAD, "to the end of the week");
  assert.ok(programs.every((p, i) => i === 0 || p.start === programs[i - 1].end), "back to back");
  assert.deepEqual(Object.keys(programs[0]).sort(), ["end", "picture", "start", "subtitle", "title"], "no other Plex details");

  // Pictures: the episode's own, else its season's; one small size, straight from the viewer's server.
  const pictures = new Set(programs.map((p) => p.picture));
  assert.ok(pictures.has("/library/metadata/e0/thumb/1") && pictures.has("/library/metadata/s3/thumb/1"));
  assert.ok(!pictures.has("/library/metadata/show/thumb/1"), "the show's poster only when there's nothing better");
  const at = new URL(res.jsonBody.pictures + encodeURIComponent("/library/metadata/e0/thumb/1"));
  assert.equal(at.origin + at.pathname, `${SERVER}/photo/:/transcode`);
  assert.deepEqual(
    [at.searchParams.get("width"), at.searchParams.get("height"), at.searchParams.get("X-Plex-Token")],
    ["128", "72", "server-token"],
  );
  assert.equal(at.searchParams.get("url"), "/library/metadata/e0/thumb/1");
});

test("an empty library says so", async () => {
  const res = await tune({ fetch: fakeServer({ movies: 0, episodes: 0 }).fetch, store: memoryStore(), clock: () => T0 });
  assert.equal(res.status, 404);
  assert.equal(res.jsonBody.error, "empty");
});

test("a server that can't stream it fails cleanly", async () => {
  const logged = [];
  const deps = { fetch: fakeServer({ decision: () => json({}, 400) }).fetch, store: memoryStore(), clock: () => T0 };
  const res = await tuneIn(request(), settings, (m) => logged.push(m), deps);
  assert.equal(res.status, 502);
  assert.match(logged[0], /decision: 400/);
  assert.ok(!logged[0].includes("server-token"));
});
