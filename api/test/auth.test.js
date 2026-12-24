import assert from "node:assert/strict";
import { test } from "node:test";
import { complete, getSession, getUser, login, logout, me, readSettings } from "../src/auth.js";
import { createToken } from "../src/tokens.js";

const settings = {
  PLEX_SERVER_ID: "our-server",
  PLEX_OWNER_ID: "7",
  SESSION_SECRET: "test-secret",
  SITE_URL: "https://nicktv.example",
  TABLE_STORAGE: "memory",
};
const USER = { id: 1234, username: "nick", title: "nick", friendlyName: "Nick" };
const SHARED = {
  clientIdentifier: "our-server",
  name: "Den",
  provides: "server",
  owned: false,
  ownerId: 7,
  accessToken: "server-token",
  connections: [
    { protocol: "https", uri: "https://192-168-1-5.abc.plex.direct:32400", local: true, relay: false, IPv6: false },
    { protocol: "https", uri: "https://relay.abc.plex.direct:8443", local: false, relay: true, IPv6: false },
    { protocol: "https", uri: "https://2001-db8--1.abc.plex.direct:32400", local: false, relay: false, IPv6: true },
    { protocol: "https", uri: "https://203-0-113-9.abc.plex.direct:32400", local: false, relay: false, IPv6: false },
  ],
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const request = ({ query = "", cookies = {} } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") }),
});
const setCookie = (res, name) => res.cookies.find((c) => c.name === name);
const quiet = () => {};

function fakePlex({ create, claim, user, resources } = {}) {
  const calls = [];
  const fetch = async (url, { method, headers }) => {
    const path = url.replace("https://plex.tv/api/v2", "").replace("/resources?includeHttps=1", "/resources");
    calls.push({ path, headers });
    if (method === "POST") return create ?? json({ id: 55, code: "c0de" }, 201);
    if (path === "/pins/55") return claim ?? json({ id: 55, authToken: "plex-token" });
    if (path === "/user") return user ?? json(USER);
    if (path === "/resources") return resources ?? json([SHARED]);
    throw new Error(`unexpected call: ${path}`);
  };
  return { fetch, calls };
}

/** Runs a whole sign-in and returns the result of the last step. */
async function signIn(plex, { query, using = settings } = {}) {
  const started = await login(request({ query }), using, quiet, plex.fetch);
  const cookies = { nicktv_signin: setCookie(started, "nicktv_signin").value };
  return complete(request({ cookies }), using, quiet, plex.fetch);
}
const sessionOf = (res, using = settings) =>
  getSession(request({ cookies: { nicktv_session: setCookie(res, "nicktv_session").value } }), using);

test("login sends the browser to Plex and back to us", async () => {
  const res = await login(request(), settings, quiet, fakePlex().fetch);
  const [page, query] = res.headers.location.split("#?");
  const params = new URLSearchParams(query);
  assert.equal(res.status, 302);
  assert.equal(page, "https://app.plex.tv/auth");
  assert.equal(params.get("code"), "c0de");
  assert.equal(params.get("forwardUrl"), "https://nicktv.example/auth/callback");
  assert.equal(params.get("clientID"), setCookie(res, "nicktv_device").value);
  for (const c of res.cookies) assert.ok(c.httpOnly && c.secure);
});

test("every browser gets its own unguessable Plex client ID, and keeps it", async () => {
  const start = async (cookies) =>
    setCookie(await login(request({ cookies }), settings, quiet, fakePlex().fetch), "nicktv_device").value;
  const first = await start();
  assert.notEqual(await start(), first);
  assert.equal(await start({ nicktv_device: first }), first);
  assert.notEqual(await start({ nicktv_device: "junk" }), "junk");
});

test("login goes back to the page when Plex is down", async () => {
  const res = await login(request(), settings, quiet, fakePlex({ create: json({}, 503) }).fetch);
  assert.equal(res.headers.location, "/?error=failed");
  assert.equal(setCookie(res, "nicktv_signin"), undefined);
});

test("someone the server is shared with gets a session", async () => {
  const plex = fakePlex();
  const res = await signIn(plex);
  assert.equal(res.status, 200);
  assert.equal(res.jsonBody.returnTo, "/");
  assert.equal(new Set(plex.calls.map((c) => c.headers["x-plex-client-identifier"])).size, 1);
  const session = setCookie(res, "nicktv_session");
  assert.ok(session.httpOnly && session.secure);
  const cookies = { other: "1", nicktv_session: session.value };
  assert.deepEqual(me(request({ cookies }), settings).jsonBody, { user: { id: "1234", name: "Nick" } });
});

test("the account's Plex token is never kept; only its token for our server is", async () => {
  const other = { ...SHARED, clientIdentifier: "other", accessToken: "other-token" };
  const res = await signIn(fakePlex({ resources: json([other, SHARED]) }));
  const cookies = { nicktv_session: setCookie(res, "nicktv_session").value };
  const session = Buffer.from(cookies.nicktv_session.split(".")[0], "base64url").toString();
  assert.ok(!/plex-token|other-token/.test(JSON.stringify(res) + session));
  assert.equal(getSession(request({ cookies }), settings).plexToken, "server-token");
  assert.ok(!JSON.stringify(me(request({ cookies }), settings)).includes("server-token"), "never sent to the page");
});

test("the session keeps the server's address on the internet, not its local or relay one", async () => {
  const res = await signIn(fakePlex());
  assert.equal(sessionOf(res).plexUrl, "https://203-0-113-9.abc.plex.direct:32400");
});

test("PLEX_URL overrides the server's address", async () => {
  const using = { ...settings, PLEX_URL: "http://127.0.0.1:32400" };
  assert.equal(sessionOf(await signIn(fakePlex(), { using }), using).plexUrl, "http://127.0.0.1:32400");
});

test("no session while the server can't be reached from the internet", async () => {
  const offline = { ...SHARED, connections: SHARED.connections.filter((c) => c.local || c.relay) };
  const logged = [];
  const plex = fakePlex({ resources: json([offline]) });
  const started = await login(request(), settings, quiet, plex.fetch);
  const cookies = { nicktv_signin: setCookie(started, "nicktv_signin").value };
  const res = await complete(request({ cookies }), settings, (m) => logged.push(m), plex.fetch);
  assert.equal(res.status, 503);
  assert.deepEqual(logged, ["No internet HTTPS address for Den; it has: https local, https relay"]);
  assert.equal(res.jsonBody.error, "unreachable");
  assert.equal(setCookie(res, "nicktv_session"), undefined);
});

test("the server's owner gets in", async () => {
  const own = { ...SHARED, owned: true, ownerId: null };
  const res = await signIn(fakePlex({ user: json({ ...USER, id: 7 }), resources: json([own]) }));
  assert.equal(res.status, 200);
});

test("a sign-in from the home screen returns there", async () => {
  const res = await signIn(fakePlex(), { query: "launcher=1" });
  assert.equal(res.jsonBody.returnTo, "https://leisurelabs.org/?app=nicktv");
});

test("anyone without access to the server is refused", async () => {
  const lists = {
    none: [],
    "another server": [{ ...SHARED, clientIdentifier: "other" }],
    "own device under our ID": [{ ...SHARED, owned: true, ownerId: null }],
    "someone else's device under our ID": [{ ...SHARED, ownerId: 8 }],
    "not a server": [{ ...SHARED, provides: "player" }],
  };
  for (const [name, list] of Object.entries(lists)) {
    const res = await signIn(fakePlex({ resources: json(list) }));
    assert.equal(res.status, 403, name);
    assert.equal(res.jsonBody.error, "no-access");
    assert.equal(setCookie(res, "nicktv_session"), undefined);
  }
});

test("an unapproved sign-in is refused", async () => {
  const res = await signIn(fakePlex({ claim: json({ id: 55, authToken: null }) }));
  assert.equal(res.jsonBody.error, "cancelled");
  assert.equal(setCookie(res, "nicktv_session"), undefined);
});

test("a Plex failure never signs anyone in", async () => {
  const failures = [
    { claim: json({}, 404) },
    { user: json({}, 401) },
    { resources: json({}, 500) },
    { resources: json({ unexpected: true }) },
  ];
  for (const failure of failures) {
    const res = await signIn(fakePlex(failure));
    assert.equal(res.status, 502);
    assert.equal(setCookie(res, "nicktv_session"), undefined);
  }
});

test("a missing or forged sign-in cookie is refused before calling Plex", async () => {
  const plex = fakePlex();
  const forged = createToken("state", { clientId: "x", pinId: 55 }, 60, "another-secret");
  for (const cookies of [{}, { nicktv_signin: forged }]) {
    const res = await complete(request({ cookies }), settings, quiet, plex.fetch);
    assert.equal(res.jsonBody.error, "expired");
  }
  assert.equal(plex.calls.length, 0);
});

test("forged, expired and wrong-kind sessions are ignored", () => {
  const user = { id: "1", name: "x" };
  const [body, signature] = createToken("session", user, 60, settings.SESSION_SECRET).split(".");
  const altered = Buffer.from(JSON.stringify({ ...user, id: "2", exp: 9e9 })).toString("base64url");
  const bad = [
    "",
    "junk",
    `${altered}.${signature}`,
    `${body}.`,
    createToken("session", user, 60, "another-secret"),
    createToken("session", user, -1, settings.SESSION_SECRET),
    createToken("state", user, 60, settings.SESSION_SECRET),
  ];
  for (const value of bad) {
    assert.equal(getUser(request({ cookies: { nicktv_session: value } }), settings), null);
  }
});

test("logout clears the session", () => {
  assert.equal(setCookie(logout(), "nicktv_session").maxAge, 0);
});

test("missing settings are named", () => {
  assert.throws(() => readSettings({ ...settings, PLEX_OWNER_ID: "" }), /PLEX_OWNER_ID/);
});

test("a session for another server, or from before sessions named theirs, counts as signed out", () => {
  const made = (data) => ({ cookies: { nicktv_session: createToken("session", data, 60, settings.SESSION_SECRET) } });
  const user = { id: "1234", name: "Nick", plexToken: "server-token", plexUrl: "https://x.plex.direct:32400" };
  assert.deepEqual(getUser(request(made({ ...user, serverId: "our-server" })), settings), { id: "1234", name: "Nick" });
  assert.equal(getUser(request(made({ ...user, serverId: "old-server" })), settings), null);
  assert.equal(getUser(request(made(user)), settings), null);
});

test("a connection that fails before Plex answers is tried once more", async () => {
  const plex = fakePlex();
  let failures = 1;
  const flaky = async (url, init) => {
    if (failures-- > 0) throw new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    return plex.fetch(url, init);
  };
  const res = await login(request(), settings, quiet, flaky);
  assert.equal(res.status, 302);
  assert.ok(res.headers.location.startsWith("https://app.plex.tv/auth"));

  failures = 2;
  const down = await login(request(), settings, quiet, flaky);
  assert.equal(down.headers.location, "/?error=failed");
});
