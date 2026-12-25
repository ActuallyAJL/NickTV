// The channel: what's on, and where to watch it from. Everyone watches the same schedule
// (schedule.js), at the same point, and nobody can choose or skip.
import { randomUUID } from "node:crypto";
import { isAdmin } from "./admin.js";
import { getDeviceId, getSession } from "./auth.js";
import { marathonSettings } from "./lineup.js";
import { movieSeries, pickRandomItems, picturesAt, showEpisodes, startStream } from "./plex.js";
import { AHEAD, EDIT_AFTER, onAt, openStore, pictureOf, programsBetween, topUp } from "./schedule.js";

// Tuning in during a program's last moments gets the next one instead.
const LEAD = 2000;
// The page may ask for a stream that starts showing up to this far ahead (ms), to have it ready.
export const FURTHEST = 60_000;

// SCHEDULE_STORAGE, if set, holds the schedule apart from the rest (TABLE_STORAGE): this machine
// points it at production's storage account, to watch the same schedule, while its chat and drift
// reports stay in memory, out of production's.
const stores = new Map();
export const scheduleStore = (settings) => {
  const where = settings.SCHEDULE_STORAGE || settings.TABLE_STORAGE;
  if (!stores.has(where)) stores.set(where, openStore(where));
  return stores.get(where);
};

/**
 * GET /api/channel/tune-in?at=<ms> → { title, subtitle, start, end, offset, now, url, stop }: what's
 * on at `at`, when it started and ends (ms since 1970, by the server's clock, which `now` gives), an
 * HLS stream of it from `offset` seconds in, and the address that ends that stream on the Plex
 * server. `at` is when the page means to start showing it, up to a minute ahead (default now), as Plex
 * takes a few seconds to start a stream: the page holds the first picture until `start + offset`, so
 * it begins in step with everyone. Also tops up the schedule, as watching is what keeps it going.
 */
export async function tuneIn(request, settings, log, deps = {}) {
  const { fetch = globalThis.fetch, random = Math.random, clock = Date.now, store = scheduleStore(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  const clientId = getDeviceId(request) ?? randomUUID();
  const server = session.plexUrl;

  try {
    const now = clock();
    const asked = Number(request.query.get("at"));
    const at = Number.isFinite(asked) && request.query.has("at") ? Math.min(now + FURTHEST, Math.max(now, asked)) : now;
    const token = session.plexToken;
    const library = {
      pick: (count) => pickRandomItems(server, clientId, token, count, fetch, random),
      episodes: (episode) => showEpisodes(server, clientId, token, episode, fetch),
      series: (movie) => movieSeries(server, clientId, token, movie, fetch, random),
    };
    await topUp(store, library, now, marathonSettings(settings), random);
    const on = await onAt(store, at + LEAD);
    if (!on) return { status: 404, jsonBody: { error: "empty" } };

    const offset = Math.max(0, Math.floor((at - on.start) / 1000));
    const stream = { item: on.item, offset, session: randomUUID() };
    const { url, stop } = await startStream(server, clientId, session.plexToken, stream, fetch);
    const { title, subtitle, start, end } = on;
    return { status: 200, jsonBody: { title, subtitle, start, end, offset, now, url, stop } };
  } catch (err) {
    log(err.message);
    return { status: 502, jsonBody: { error: "failed" } };
  }
}

/**
 * GET /api/channel/guide → { now, pictures, programs: [{ title, subtitle, start, end, picture,
 * marathon? }],
 * admin, editableFrom }: the whole schedule, from what's on now. A program's picture is at
 * `pictures` + its `picture`, URL-encoded: the address carries the viewer's server token, as the
 * stream's does. A marathon's movies carry `marathon`: { title, part, parts }. `admin` says whether this viewer may change programs starting from `editableFrom`.
 */
export async function guide(request, settings, log, deps = {}) {
  const { clock = Date.now, store = scheduleStore(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  const now = clock();
  const programs = (await programsBetween(store, now, now + AHEAD)).map((p) => ({
    title: p.title,
    subtitle: p.subtitle,
    start: p.start,
    end: p.end,
    picture: pictureOf(p),
    ...(p.marathon && { marathon: { title: p.marathon, part: p.part, parts: p.parts } }),
  }));
  const pictures = picturesAt(session.plexUrl, session.plexToken);
  const admin = isAdmin(session, settings);
  return { status: 200, jsonBody: { now, pictures, programs, admin, editableFrom: now + EDIT_AFTER } };
}
