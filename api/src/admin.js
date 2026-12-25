// Admins: the Plex server's owner, plus the Plex account IDs in ADMINS (comma-separated). They can
// change the schedule from five minutes ahead on (schedule.js, EDIT_AFTER); nobody can change what's
// on now, as everyone is watching it.
import { randomUUID } from "node:crypto";
import { getDeviceId, getSession } from "./auth.js";
import { scheduleStore } from "./channel.js";
import { getItem, picturesAt, searchItems } from "./plex.js";
import { editFrom, program } from "./schedule.js";

/** Whether this signed-in person may change the schedule. */
export function isAdmin(session, settings) {
  const listed = (settings.ADMINS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  return session.id === String(settings.PLEX_OWNER_ID) || listed.includes(session.id);
}

/** The session, if it's an admin's, or the response that refuses. */
function admin(request, settings) {
  const session = getSession(request, settings);
  if (!session) return { refused: { status: 401, jsonBody: { error: "signed-out" } } };
  if (!isAdmin(session, settings)) return { refused: { status: 403, jsonBody: { error: "admins-only" } } };
  return { session };
}

/**
 * GET /api/channel/search?q=<text> → { pictures, results: [{ key, type, title, subtitle, picture }] }:
 * movies, shows and episodes on the server, for an admin to add. Pictures work as in the guide.
 */
export async function search(request, settings, log, deps = {}) {
  const { fetch = globalThis.fetch } = deps;
  const { session, refused } = admin(request, settings);
  if (refused) return refused;
  const q = (request.query.get("q") ?? "").trim();
  if (!q || q.length > 100) return { status: 400, jsonBody: { error: "query" } };
  const clientId = getDeviceId(request) ?? randomUUID();
  try {
    const results = await searchItems(session.plexUrl, clientId, session.plexToken, q, fetch);
    return { status: 200, jsonBody: { pictures: picturesAt(session.plexUrl, session.plexToken), results } };
  } catch (err) {
    log(err.message);
    return { status: 502, jsonBody: { error: "failed" } };
  }
}

const REASONS = { "too-soon": 409, missing: 404, busy: 409 };

/**
 * POST /api/channel/schedule, JSON:
 * - { action: "remove", start } takes out the program starting then; later ones move up.
 * - { action: "add", before, key } puts the movie or episode with that Plex key (a show's: a random
 *   episode of it) in front of the program starting at `before`; it and later ones move back.
 * → 200 { done: true }, or 409 { error: "too-soon" | "busy" }, 404 { error: "missing" }.
 */
export async function editSchedule(request, settings, log, deps = {}) {
  const { fetch = globalThis.fetch, random = Math.random, clock = Date.now, store = scheduleStore(settings) } = deps;
  const { session, refused } = admin(request, settings);
  if (refused) return refused;
  // Only JSON: a form on another site can't send that without the browser asking first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return { status: 415, jsonBody: { error: "json-only" } };
  }
  const body = await request.json().catch(() => null);
  const now = clock();
  let result;
  if (body?.action === "remove" && Number.isSafeInteger(body.start)) {
    result = await editFrom(store, body.start, (programs) => programs.slice(1), now);
  } else if (body?.action === "add" && Number.isSafeInteger(body.before) && typeof body.key === "string") {
    const clientId = getDeviceId(request) ?? randomUUID();
    let item;
    try {
      item = await getItem(session.plexUrl, clientId, session.plexToken, body.key, fetch, random);
    } catch (err) {
      log(err.message);
      return { status: 502, jsonBody: { error: "failed" } };
    }
    if (!item) return { status: 400, jsonBody: { error: "not-playable" } };
    result = await editFrom(store, body.before, (programs) => [program(item, 0), ...programs], now);
  } else {
    return { status: 400, jsonBody: { error: "bad-edit" } };
  }
  if (result !== "done") return { status: REASONS[result], jsonBody: { error: result } };
  log(`Schedule edited by ${session.name}: ${body.action} at ${body.start ?? body.before}`);
  return { status: 200, jsonBody: { done: true } };
}
