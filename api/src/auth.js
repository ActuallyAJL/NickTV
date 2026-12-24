// Sign in with Plex, for people who can use one Plex server only. Kept free of the Functions
// runtime so it can be unit-tested.
//
//   /api/auth/login → Plex → /auth/callback (the page) → /api/auth/complete → session cookie
import { randomUUID } from "node:crypto";
import { claimToken, createPin, getAccount, getServers } from "./plex.js";
import { cookie, createToken, readCookie, readToken } from "./tokens.js";

const SESSION = "nicktv_session";
const STATE = "nicktv_signin";
const DEVICE = "nicktv_device";
// Server access is only checked at sign-in, so this is how long someone who lost it can stay.
const SESSION_SECONDS = 24 * 60 * 60;
const STATE_SECONDS = 30 * 60; // As long as Plex's own.
const DEVICE_SECONDS = 365 * 24 * 60 * 60;
const LAUNCHER_URL = "https://leisurelabs.org/?app=nicktv";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// App settings: scripts/deployAzure.ps1 in Azure, api/local.settings.json on this machine.
// PLEX_URL is optional: it overrides the server's address, for working on the server's own machine.
// TABLE_STORAGE holds the schedule: a connection string, or "memory" on one machine.
const SETTINGS = ["PLEX_SERVER_ID", "PLEX_OWNER_ID", "SESSION_SECRET", "SITE_URL", "TABLE_STORAGE"];

export function readSettings(env) {
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing app settings: ${missing.join(", ")}`);
  return env;
}

/**
 * The signed-in user ({ id, name, plexToken, plexUrl }) or null. Every API that isn't public must
 * check this. `plexToken` lets them use our Plex server, and nothing else unless they own it;
 * `plexUrl` is where that server was when they signed in.
 */
export function getSession(request, settings) {
  const session = readToken("session", readCookie(request, SESSION), settings.SESSION_SECRET);
  // A session is for one server: after a switch to another, everyone signs in again.
  return session?.serverId === settings.PLEX_SERVER_ID ? session : null;
}

/** The signed-in user ({ id, name }) or null, safe to send to the page. */
export function getUser(request, settings) {
  const session = getSession(request, settings);
  return session && { id: session.id, name: session.name };
}

/** This browser's Plex client ID, set at sign-in. */
export function getDeviceId(request) {
  const id = readCookie(request, DEVICE);
  return UUID.test(id) ? id : null;
}

/** GET /api/auth/login: off to Plex, remembering in this browser which sign-in is its own. */
export async function login(request, settings, log, fetch = globalThis.fetch) {
  // Random per browser (see createPin), and kept, so Plex lists each browser as one device.
  const clientId = getDeviceId(request) ?? randomUUID();
  const device = cookie(DEVICE, clientId, DEVICE_SECONDS);
  const launcher = request.query.has("launcher");

  let pin;
  try {
    pin = await createPin(clientId, `${settings.SITE_URL}/auth/callback`, fetch);
  } catch (err) {
    log(err.message);
    return { status: 302, headers: { location: "/?error=failed" }, cookies: [device] };
  }
  const state = createToken("state", { clientId, pinId: pin.id, launcher }, STATE_SECONDS, settings.SESSION_SECRET);
  return { status: 302, headers: { location: pin.url }, cookies: [device, cookie(STATE, state, STATE_SECONDS)] };
}

/** POST /api/auth/complete: checks the person with Plex and starts a session. */
export async function complete(request, settings, log, fetch = globalThis.fetch) {
  const refuse = (status, error) => ({ status, jsonBody: { error }, cookies: [cookie(STATE, "", 0)] });

  const state = readToken("state", readCookie(request, STATE), settings.SESSION_SECRET);
  if (!state) return refuse(400, "expired");

  let account, servers;
  try {
    // This token opens the person's whole Plex account: it stays in here and is never kept.
    const token = await claimToken(state.clientId, state.pinId, fetch);
    if (!token) return refuse(400, "cancelled");
    account = await getAccount(state.clientId, token, fetch);
    servers = await getServers(state.clientId, token, account, fetch);
  } catch (err) {
    log(err.message);
    return refuse(502, "failed");
  }

  // The owner is checked too, in case someone registers a device of their own under our server's ID.
  const server = servers.find((s) => s.id === settings.PLEX_SERVER_ID && s.ownerId === settings.PLEX_OWNER_ID);
  if (!server) return refuse(403, "no-access");

  // The address is looked up at each sign-in, as it changes when the home connection's does.
  const plexUrl = settings.PLEX_URL || server.url;
  if (!plexUrl) {
    log(`No internet HTTPS address for ${server.name}; it has: ${server.kinds.join(", ") || "none"}`);
    return refuse(503, "unreachable");
  }

  // Kept instead: their token for our server only, which the player needs.
  const data = { ...account, serverId: server.id, plexToken: server.token, plexUrl };
  const session = createToken("session", data, SESSION_SECONDS, settings.SESSION_SECRET);
  return {
    status: 200,
    jsonBody: { returnTo: state.launcher ? LAUNCHER_URL : "/" },
    cookies: [cookie(SESSION, session, SESSION_SECONDS), cookie(STATE, "", 0)],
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
