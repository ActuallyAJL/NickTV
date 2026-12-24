// The channel's chat. Static Web Apps' functions can't hold a connection open, so the page asks for
// new messages every few seconds; Table Storage makes that nearly free.
import { randomBytes } from "node:crypto";
import { TableClient, odata } from "@azure/data-tables";
import { getSession } from "./auth.js";
import { scheduleStore } from "./channel.js";
import { onAt } from "./schedule.js";

export const LONGEST = 500; // Characters in a message.
export const HISTORY = 6 * 3_600_000; // How far back someone arriving sees.
export const FIRST = 50; // At most this many messages on arriving.
export const MOST = 200; // At most this many in one answer.

const stores = new Map();
const chatStoreFor = (settings) => {
  if (!stores.has(settings.TABLE_STORAGE)) stores.set(settings.TABLE_STORAGE, openChat(settings.TABLE_STORAGE));
  return stores.get(settings.TABLE_STORAGE);
};

// What the page gets: the poster's name but not their Plex ID, and whether it's the reader's own.
const shown = (m, session) => ({
  id: m.id,
  name: m.name,
  text: m.text,
  at: m.at,
  title: m.title,
  subtitle: m.subtitle,
  position: m.position,
  mine: m.userId === session.id,
});

/**
 * GET /api/chat?since=<ms> → { now, messages }: messages stamped at or after `since`, oldest
 * first. Without `since`, the last 50 from the past 6 hours. The page asks again with the newest
 * stamp it has (a little before, and drops the ones it already has: two messages posted at once can
 * be stored a moment apart).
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
  return { status: 200, jsonBody: { now, messages: messages.map((m) => shown(m, session)) } };
}

/**
 * POST /api/chat { text } → the stored message. The server fills in who sent it, what was on, and
 * how far into it (seconds), so nobody can claim otherwise.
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
  const on = await onAt(schedule, at);
  const message = {
    id: `m${String(at).padStart(15, "0")}-${randomBytes(4).toString("hex")}`, // Sorts by time.
    userId: session.id,
    name: session.name,
    text,
    at,
    title: on?.title ?? "",
    subtitle: on?.subtitle ?? "",
    position: on ? Math.max(0, Math.floor((at - on.start) / 1000)) : null,
  };
  await store.add(message);
  return { status: 201, jsonBody: shown(message, session) };
}

// Storage: one row per message, keyed by its id, so a time range is a key range.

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
      await table.createEntity({ partitionKey: PARTITION, rowKey: id, ...data, position: data.position ?? -1 });
    },
    async since(at) {
      await open();
      const filter = odata`PartitionKey eq ${PARTITION} and RowKey ge ${keyAt(at)}`;
      const found = [];
      for await (const row of table.listEntities({ queryOptions: { filter } })) {
        const { rowKey: id, userId, name, text, at: stamp, title, subtitle, position } = row;
        found.push({ id, userId, name, text, at: stamp, title, subtitle, position: position < 0 ? null : position });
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
