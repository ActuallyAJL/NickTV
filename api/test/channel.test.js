import assert from "node:assert/strict";
import { test } from "node:test";
import { tuneIn } from "../src/channel.js";
import { createToken } from "../src/tokens.js";

const settings = { SESSION_SECRET: "test-secret" };
const DEVICE = "6f1c2a8e-0d4b-4c3a-9e7f-1a2b3c4d5e6f";
const session = createToken("session", { id: "1", name: "Nick", plexToken: "server-token", plexUrl: "http://plex.example:32400" }, 60, settings.SESSION_SECRET);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const request = ({ query = "", cookies = { nicktv_session: session, nicktv_device: DEVICE } } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") }),
});
const quiet = () => {};
const MOVIE = { ratingKey: "11", type: "movie", title: "Heat", year: 1995, duration: 10_000_000 };
const EPISODE = {
  ratingKey: "22",
  type: "episode",
  grandparentTitle: "Frasier",
  parentIndex: 3,
  index: 4,
  title: "Fool Me Once",
  duration: 1_320_000,
};

/** A Plex server with a movie library of 3, a show library of 2 episodes, and music. */
function fakeServer({ decision = json({}), movies = 3, episodes = 2 } = {}) {
  const calls = [];
  const fetch = async (url, { headers }) => {
    calls.push({ url, headers });
    const { pathname, searchParams } = new URL(url);
    const counting = searchParams.get("X-Plex-Container-Size") === "0";
    const container = (c) => json({ MediaContainer: c });
    if (pathname === "/library/sections") {
      const sections = [{ key: "1", type: "movie" }, { key: "2", type: "show" }, { key: "3", type: "artist" }];
      return container({ Directory: sections });
    }
    if (pathname === "/library/sections/1/all") return container(counting ? { totalSize: movies } : { Metadata: [MOVIE] });
    if (pathname === "/library/sections/2/all") return container(counting ? { totalSize: episodes } : { Metadata: [EPISODE] });
    if (pathname.endsWith("/decision")) return decision;
    throw new Error(`unexpected call: ${url}`);
  };
  return { fetch, calls };
}

test("nobody signed out can tune in", async () => {
  const res = await tuneIn(request({ cookies: {} }), settings, quiet, fakeServer().fetch);
  assert.equal(res.status, 401);
});

test("every movie and episode is equally likely", async () => {
  // Five items in all: 0–2 are movies in library 1, 3–4 are episodes in library 2.
  const cases = [
    [0, "1", 0],
    [0.59, "1", 2],
    [0.6, "2", 0],
    [0.99, "2", 1],
  ];
  for (const [random, section, start] of cases) {
    const server = fakeServer();
    await tuneIn(request(), settings, quiet, server.fetch, () => random);
    const picked = server.calls.find((c) => new URL(c.url).searchParams.get("X-Plex-Container-Size") === "1");
    const url = new URL(picked.url);
    assert.equal(url.pathname, `/library/sections/${section}/all`);
    assert.equal(url.searchParams.get("X-Plex-Container-Start"), String(start));
    assert.equal(url.searchParams.get("type"), section === "1" ? "1" : "4");
  }
  const server = fakeServer();
  await tuneIn(request(), settings, quiet, server.fetch);
  assert.ok(!server.calls.some((c) => c.url.includes("/sections/3/")), "music is never counted");
});

test("tuning in gives a browser stream of what's on, from the start", async () => {
  const server = fakeServer();
  const res = await tuneIn(request(), settings, quiet, server.fetch, () => 0);
  assert.equal(res.status, 200);
  const { url: stream, ...shown } = res.jsonBody;
  assert.deepEqual(shown, { title: "Heat", subtitle: "1995", duration: 10_000 });

  const url = new URL(stream);
  assert.equal(url.origin + url.pathname, "http://plex.example:32400/video/:/transcode/universal/start.m3u8");
  assert.equal(url.searchParams.get("path"), "/library/metadata/11");
  assert.equal(url.searchParams.get("protocol"), "hls");
  assert.equal(url.searchParams.get("offset"), "0");
  assert.equal(url.searchParams.get("X-Plex-Token"), "server-token");
  assert.equal(url.searchParams.get("X-Plex-Client-Identifier"), DEVICE);

  const decision = server.calls.find((c) => c.url.includes("/decision"));
  assert.equal(new URL(decision.url).searchParams.get("session"), url.searchParams.get("session"));
  assert.ok(!decision.url.includes("server-token"), "the API sends the token in a header");
  assert.equal(decision.headers["x-plex-token"], "server-token");
});

test("joining starts partway through, and says how long is left", async () => {
  const res = await tuneIn(request({ query: "join" }), settings, quiet, fakeServer().fetch, () => 0.7);
  // 0.7 of five items is item 3, the first episode (1,320 s); 0.7 of its first 80% is 739 s in.
  assert.equal(new URL(res.jsonBody.url).searchParams.get("offset"), "739");
  const { url, ...shown } = res.jsonBody;
  assert.deepEqual(shown, { title: "Frasier", subtitle: "S3 · E4 · Fool Me Once", duration: 581 });
});

test("an empty library says so", async () => {
  const res = await tuneIn(request(), settings, quiet, fakeServer({ movies: 0, episodes: 0 }).fetch);
  assert.equal(res.status, 404);
  assert.equal(res.jsonBody.error, "empty");
});

test("a server that can't stream it fails cleanly", async () => {
  const logged = [];
  const res = await tuneIn(request(), settings, (m) => logged.push(m), fakeServer({ decision: json({}, 400) }).fetch);
  assert.equal(res.status, 502);
  assert.match(logged[0], /decision: 400/);
  assert.ok(!logged[0].includes("server-token"));
});
