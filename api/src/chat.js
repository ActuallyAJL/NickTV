// The channel's chat. Static Web Apps' functions can't hold a connection open, so the page asks for
// new messages every few seconds; Table Storage makes that nearly free.
import { randomBytes } from "node:crypto";
import { TableClient, odata } from "@azure/data-tables";
import { getSession } from "./auth.js";
import { scheduleStore } from "./channel.js";
import { picturesAt } from "./plex.js";
import { episodeOf, onAt, pictureOf, programsBetween } from "./schedule.js";

export const LONGEST = 500; // Characters in a message.
export const HISTORY = 6 * 3_600_000; // How far back someone arriving sees.
export const FIRST = 50; // At most this many messages on arriving.
export const MOST = 200; // At most this many in one answer.
const BEHIND = 3_600_000; // A viewer's picture may be this far behind the schedule (ms)...
const AHEAD = 60_000; // ...or this far ahead, and still count.
// Each person may send at most BURST messages in any BURST_MS, and SUSTAINED in any SUSTAINED_MS:
// plenty for a conversation, too few to flood it. Counted from the chat table itself, so it holds
// however many copies of the API are running.
export const BURST = 5;
export const BURST_MS = 10_000;
export const SUSTAINED = 20;
export const SUSTAINED_MS = 120_000;

/** Seconds until `userId` may send again, or 0. */
async function waitFor(store, userId, at) {
  const theirs = (await store.since(at - SUSTAINED_MS)).filter((m) => m.userId === userId).map((m) => m.at);
  const free = (count, span) => {
    const recent = theirs.filter((t) => t > at - span).sort((a, b) => a - b);
    return recent.length < count ? 0 : recent[recent.length - count] + span - at;
  };
  return Math.ceil(Math.max(free(BURST, BURST_MS), free(SUSTAINED, SUSTAINED_MS)) / 1000);
}

const stores = new Map();
const chatStoreFor = (settings) => {
  if (!stores.has(settings.TABLE_STORAGE)) stores.set(settings.TABLE_STORAGE, openChat(settings.TABLE_STORAGE));
  return stores.get(settings.TABLE_STORAGE);
};

// What the page gets: the poster's name but not their Plex ID, and whether it's the reader's own.
// `showAt` is the scheduled moment of what the sender was seeing: the page sorts by it, so a
// message lands where it belongs in the program, not where its sender's picture happened to be.
const shown = (m, session) => ({
  id: m.id,
  name: m.name,
  text: m.text,
  at: m.at,
  title: m.title,
  season: m.season,
  episode: m.episode,
  position: m.position,
  showAt: m.showAt,
  picture: m.picture,
  mine: m.userId === session.id,
});

/**
 * GET /api/chat?since=<ms> → { now, pictures, messages }: messages stamped at or after `since`, oldest
 * first. Without `since`, the last 50 from the past 6 hours. The page asks again with the newest
 * stamp it has (a little before, and drops the ones it already has: two messages posted at once can
 * be stored a moment apart). Each message's picture, of what was on, is at `pictures` + its
 * `picture`, URL-encoded, as in the guide.
 */
export async function readChat(request, settings, log, deps = {}) {
  const { clock = Date.now, store = chatStoreFor(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  const now = clock();
  const asked = Number(request.query.get("since"));
  const arriving = !request.query.has("since") || !Number.isFinite(asked);
  const since = arriving ? now - HISTORY : Math.max(asked, now - HISTORY);
  const found = await store.since(since);
  const messages = arriving ? found.slice(-FIRST) : found.slice(0, MOST);
  const pictures = picturesAt(session.plexUrl, session.plexToken);
  return { status: 200, jsonBody: { now, pictures, messages: messages.map((m) => shown(m, session)) } };
}

/**
 * POST /api/chat { text, program?, position? } → the stored message. `program` (its start, in ms)
 * and `position` (seconds into it) say where the sender's own picture was, which may lag the
 * schedule. The server takes them only if that program is in the schedule, around now, and the
 * position falls inside it; otherwise it uses what the schedule has on. Either way the title,
 * season and episode come from the schedule and the name from the session. Too many at once →
 * 429 { error: "too-fast", wait } (seconds), with Retry-After.
 */
export async function postChat(request, settings, log, deps = {}) {
  const { clock = Date.now, store = chatStoreFor(settings), schedule = scheduleStore(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  // Only JSON: a form on another site can't send that without the browser asking first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return { status: 415, jsonBody: { error: "json-only" } };
  }
  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  if (!text) return { status: 400, jsonBody: { error: "empty" } };
  if (text.length > LONGEST) return { status: 400, jsonBody: { error: "too-long" } };

  const at = clock();
  const wait = await waitFor(store, session.id, at);
  if (wait > 0) {
    return { status: 429, headers: { "retry-after": String(wait) }, jsonBody: { error: "too-fast", wait } };
  }
  const where = (await watching(schedule, body, at)) ?? (await scheduled(schedule, at));
  const { season, episode } = where ? episodeOf(where.program) : { season: null, episode: null };
  const message = {
    id: `m${String(at).padStart(15, "0")}-${randomBytes(4).toString("hex")}`, // Sorts by arrival.
    userId: session.id,
    name: session.name,
    text,
    at,
    title: where?.program.title ?? "",
    season,
    episode,
    position: where?.position ?? null,
    showAt: where ? where.program.start + where.position * 1000 : at,
    picture: where ? pictureOf(where.program) : "",
  };
  await store.add(message);
  return { status: 201, jsonBody: shown(message, session) };
}

/** Where the sender says their picture was, if it checks out against the schedule. */
async function watching(schedule, body, at) {
  const start = body.program;
  const position = typeof body.position === "number" ? Math.floor(body.position) : NaN;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(position) || position < 0) return null;
  const program = (await programsBetween(schedule, start, start + 1)).find((p) => p.start === start);
  if (!program || program.start > at + AHEAD || program.end < at - BEHIND) return null;
  if (position * 1000 > program.end - program.start) return null;
  return { program, position };
}

/** What the schedule has on at `at`. */
async function scheduled(schedule, at) {
  const program = await onAt(schedule, at);
  return program && { program, position: Math.max(0, Math.floor((at - program.start) / 1000)) };
}

// Storage: one row per message, keyed by its id, so a time range is a key range. Table Storage
// can't hold nulls, so a missing number is kept as -1.

const PARTITION = "chat";
const keyAt = (at) => `m${String(Math.max(0, at)).padStart(15, "0")}`;

/** TABLE_STORAGE: "memory" (this process only; for working on one machine) or a connection string. */
export function openChat(connection) {
  return connection === "memory" ? memoryChat() : tableChat(connection);
}

function tableChat(connection) {
  const table = TableClient.fromConnectionString(connection, "chat", {
    allowInsecureConnection: connection.includes("UseDevelopmentStorage"), // Azurite is plain HTTP.
  });
  let ready; // The table exists in Azure (infra/main.bicep); elsewhere it's made on first use.
  const open = () => (ready ??= table.createTable().catch((err) => ((ready = undefined), Promise.reject(err))));
  return {
    async add({ id, ...data }) {
      await open();
      const { season, episode, position } = data;
      await table.createEntity({
        partitionKey: PARTITION,
        rowKey: id,
        ...data,
        season: season ?? -1,
        episode: episode ?? -1,
        position: position ?? -1,
      });
    },
    async since(at) {
      await open();
      const filter = odata`PartitionKey eq ${PARTITION} and RowKey ge ${keyAt(at)}`;
      const found = [];
      for await (const row of table.listEntities({ queryOptions: { filter } })) {
        const { rowKey: id, userId, name, text, at: stamp, title, showAt, picture } = row;
        const number = (n) => (typeof n === "number" && n >= 0 ? n : null);
        found.push({
          id,
          userId,
          name,
          text,
          at: stamp,
          title,
          season: number(row.season),
          episode: number(row.episode),
          position: number(row.position),
          showAt: showAt ?? stamp,
          picture: picture ?? "",
        });
      }
      return found;
    },
  };
}

/** The same in memory, for tests and for working on one machine. */
export function memoryChat() {
  const messages = [];
  return {
    async add(message) {
      messages.push({ ...message });
      messages.sort((a, b) => (a.id < b.id ? -1 : 1));
    },
    async since(at) {
      return messages.filter((m) => m.id >= keyAt(at)).map((m) => ({ ...m }));
    },
  };
}
