import assert from "node:assert/strict";
import { test } from "node:test";
import { complete, getUser, login, logout, me, readSettings } from "../src/auth.js";
import { createToken } from "../src/tokens.js";

const settings = {
  DISCORD_CLIENT_ID: "client",
  DISCORD_CLIENT_SECRET: "shh",
  DISCORD_GUILD_ID: "42",
  SESSION_SECRET: "test-secret",
  SITE_URL: "https://nicktv.example",
};
const USER = { id: "123456789012345678", username: "nick", global_name: "Nick" };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const request = ({ query = "", cookies = {}, body } = {}) => ({
  query: new URLSearchParams(query),
  headers: new Headers({ cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") }),
  json: async () => JSON.parse(body),
});
const setCookie = (res, name) => res.cookies.find((c) => c.name === name);

function fakeDiscord({ token = json({ access_token: "at" }), user = json(USER), member = json({ nick: null }) } = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    return url.endsWith("/oauth2/token") ? token : url.endsWith("/member") ? member : user;
  };
  return { fetch, calls };
}

/** Runs a whole sign-in and returns the result of the last step. */
async function signIn(discord, { query, state } = {}) {
  const started = login(request({ query }), settings);
  const sent = new URL(started.headers.location).searchParams.get("state");
  const cookies = { nicktv_signin: setCookie(started, "nicktv_signin").value };
  const body = JSON.stringify({ code: "c0de", state: state ?? sent });
  return complete(request({ cookies, body }), settings, () => {}, discord.fetch);
}

test("login sends the browser to Discord and remembers the state", () => {
  const res = login(request(), settings);
  const url = new URL(res.headers.location);
  assert.equal(res.status, 302);
  assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), "https://nicktv.example/auth/callback");
  assert.equal(url.searchParams.get("scope"), "identify guilds.members.read");
  assert.equal(url.searchParams.get("prompt"), "none");
  assert.ok(!res.headers.location.includes("shh"));
  const state = setCookie(res, "nicktv_signin");
  assert.ok(state.httpOnly && state.secure);
});

test("switching accounts makes Discord ask", () => {
  const res = login(request({ query: "switch=1" }), settings);
  assert.equal(new URL(res.headers.location).searchParams.get("prompt"), "consent");
});

test("a server member gets a session", async () => {
  const discord = fakeDiscord();
  const res = await signIn(discord);
  assert.equal(res.status, 200);
  assert.equal(res.jsonBody.returnTo, "/");
  assert.ok(discord.calls.includes("https://discord.com/api/v10/users/@me/guilds/42/member"));
  const session = setCookie(res, "nicktv_session");
  assert.ok(session.httpOnly && session.secure);
  const cookies = { other: "1", nicktv_session: session.value };
  assert.deepEqual(me(request({ cookies }), settings).jsonBody, { user: { id: USER.id, name: "Nick" } });
});

test("the server nickname wins over the Discord name", async () => {
  const res = await signIn(fakeDiscord({ member: json({ nick: "Nicky" }) }));
  const cookies = { nicktv_session: setCookie(res, "nicktv_session").value };
  assert.equal(getUser(request({ cookies }), settings).name, "Nicky");
});

test("a sign-in from the home screen returns there", async () => {
  const res = await signIn(fakeDiscord(), { query: "launcher=1" });
  assert.equal(res.jsonBody.returnTo, "https://leisurelabs.org/?app=nicktv");
});

test("someone outside the server is refused", async () => {
  const res = await signIn(fakeDiscord({ member: json({ code: 10004 }, 404) }));
  assert.equal(res.status, 403);
  assert.equal(res.jsonBody.error, "not-member");
  assert.equal(setCookie(res, "nicktv_session"), undefined);
});

test("a Discord failure never signs anyone in", async () => {
  const failures = [
    { token: json({}, 400) },
    { user: json({}, 500) },
    { member: json({}, 403) },
    { member: json({}, 500) },
  ];
  for (const failure of failures) {
    const res = await signIn(fakeDiscord(failure));
    assert.equal(res.status, 502);
    assert.equal(setCookie(res, "nicktv_session"), undefined);
  }
});

test("a wrong or missing state is refused before calling Discord", async () => {
  const discord = fakeDiscord();
  assert.equal((await signIn(discord, { state: "forged" })).jsonBody.error, "expired");
  const body = JSON.stringify({ code: "c0de" });
  assert.equal((await complete(request({ body }), settings, () => {}, discord.fetch)).status, 400);
  assert.equal(discord.calls.length, 0);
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
  assert.throws(() => readSettings({ ...settings, DISCORD_GUILD_ID: "" }), /DISCORD_GUILD_ID/);
});
