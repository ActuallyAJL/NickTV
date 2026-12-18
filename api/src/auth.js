// Sign in with Discord, for members of one Discord server only. Kept free of the Functions
// runtime so it can be unit-tested.
//
//   /api/auth/login → Discord → /auth/callback (the page) → /api/auth/complete → session cookie
import { randomUUID } from "node:crypto";
import { cookie, createToken, readCookie, readToken } from "./tokens.js";

const DISCORD = "https://discord.com";
const SESSION = "nicktv_session";
const STATE = "nicktv_signin";
// Server membership is only checked at sign-in, so this is how long someone who left can stay.
const SESSION_SECONDS = 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;
const LAUNCHER_URL = "https://leisurelabs.org/?app=nicktv";

// App settings: scripts/deployAzure.ps1 in Azure, api/local.settings.json on this machine.
const SETTINGS = ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_GUILD_ID", "SESSION_SECRET", "SITE_URL"];

export function readSettings(env) {
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing app settings: ${missing.join(", ")}`);
  return env;
}

const redirectUri = (settings) => `${settings.SITE_URL}/auth/callback`;

/** The signed-in user ({ id, name }) or null. Every API that isn't public must check this. */
export function getUser(request, settings) {
  const session = readToken("session", readCookie(request, SESSION), settings.SESSION_SECRET);
  return session && { id: session.id, name: session.name };
}

/** GET /api/auth/login: off to Discord, with a state only this browser knows. */
export function login(request, settings) {
  const state = randomUUID();
  const launcher = request.query.has("launcher");
  const token = createToken("state", { state, launcher }, STATE_SECONDS, settings.SESSION_SECRET);
  const params = new URLSearchParams({
    client_id: settings.DISCORD_CLIENT_ID,
    redirect_uri: redirectUri(settings),
    response_type: "code",
    scope: "identify guilds.members.read",
    state,
    prompt: request.query.has("switch") ? "consent" : "none", // "none" doesn't ask returning users again.
  });
  return {
    status: 302,
    headers: { location: `${DISCORD}/oauth2/authorize?${params}` },
    cookies: [cookie(STATE, token, STATE_SECONDS)],
  };
}

/** POST /api/auth/complete { code, state }: checks the person with Discord and starts a session. */
export async function complete(request, settings, log, fetch = globalThis.fetch) {
  const refuse = (status, error) => ({ status, jsonBody: { error }, cookies: [cookie(STATE, "", 0)] });

  const body = await request.json().catch(() => null);
  const expected = readToken("state", readCookie(request, STATE), settings.SESSION_SECRET);
  if (!expected || body?.state !== expected.state) return refuse(400, "expired");
  if (typeof body.code !== "string") return refuse(400, "failed");

  const tokenRes = await fetch(`${DISCORD}/api/v10/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: settings.DISCORD_CLIENT_ID,
      client_secret: settings.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code: body.code,
      redirect_uri: redirectUri(settings),
    }),
  });
  if (!tokenRes.ok) {
    log(`Discord token exchange: ${tokenRes.status} ${await tokenRes.text()}`);
    return refuse(502, "failed");
  }
  const { access_token } = await tokenRes.json();

  const get = (path) =>
    fetch(`${DISCORD}/api/v10/users/@me${path}`, { headers: { authorization: `Bearer ${access_token}` } });
  const [userRes, memberRes] = await Promise.all([get(""), get(`/guilds/${settings.DISCORD_GUILD_ID}/member`)]);
  if (memberRes.status === 404) return refuse(403, "not-member");
  if (!userRes.ok || !memberRes.ok) {
    log(`Discord user: ${userRes.status}, member: ${memberRes.status}`);
    return refuse(502, "failed");
  }
  const user = await userRes.json();
  const member = await memberRes.json();

  const session = { id: user.id, name: member.nick ?? user.global_name ?? user.username };
  return {
    status: 200,
    jsonBody: { returnTo: expected.launcher ? LAUNCHER_URL : "/" },
    cookies: [
      cookie(SESSION, createToken("session", session, SESSION_SECONDS, settings.SESSION_SECRET), SESSION_SECONDS),
      cookie(STATE, "", 0),
    ],
  };
}

/** GET /api/me → { user } (null when signed out). */
export function me(request, settings) {
  return { status: 200, jsonBody: { user: getUser(request, settings) } };
}

/** POST /api/auth/logout */
export function logout() {
  return { status: 204, cookies: [cookie(SESSION, "", 0)] };
}
