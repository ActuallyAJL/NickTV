// The channel: what's on, and where to watch it from. No schedule yet: each program is picked at
// random when the last one ends, and nobody can choose or skip.
import { randomUUID } from "node:crypto";
import { getDeviceId, getSession } from "./auth.js";
import { pickRandomItem, startStream } from "./plex.js";

// Joining starts somewhere in the first 80%, as if it had been on for a while (PLAN.md, cold start).
const JOIN_LATEST = 0.8;

/**
 * GET /api/channel/tune-in → { title, subtitle, duration, url } in seconds, where `url` is an HLS
 * stream already at the right point. `?join` is for arriving: it starts partway through.
 */
export async function tuneIn(request, settings, log, fetch = globalThis.fetch, random = Math.random) {
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  const clientId = getDeviceId(request) ?? randomUUID();
  const server = session.plexUrl;

  try {
    const item = await pickRandomItem(server, clientId, session.plexToken, fetch, random);
    if (!item) return { status: 404, jsonBody: { error: "empty" } };

    const duration = Math.floor((item.duration ?? 0) / 1000);
    const offset = request.query.has("join") ? Math.floor(random() * duration * JOIN_LATEST) : 0;
    const url = await startStream(
      server,
      clientId,
      session.plexToken,
      { item: item.ratingKey, offset, session: randomUUID() },
      fetch,
    );
    return { status: 200, jsonBody: { ...describe(item), duration: duration - offset, url } };
  } catch (err) {
    log(err.message);
    return { status: 502, jsonBody: { error: "failed" } };
  }
}

/** A movie is "Title (1999)"; an episode is its show, with "S1 · E2 · Episode title" under it. */
function describe(item) {
  if (item.type === "episode") {
    return { title: item.grandparentTitle, subtitle: `S${item.parentIndex} · E${item.index} · ${item.title}` };
  }
  return { title: item.title, subtitle: item.year ? String(item.year) : "" };
}
