// Keeping viewers in step. The page sets its clock by the server's (GET /api/clock, asked a few
// times, keeping the quickest answer), and reports now and then how far its picture is from the
// schedule, so anyone can see how far apart everyone is (GET /api/channel/sync).
import { TableClient, odata } from "@azure/data-tables";
import { getSession } from "./auth.js";

export const FRESH = 2 * 60_000; // A viewer's report counts as current for this long.
const FARTHEST = 3600; // Drift is kept within an hour either way (s).

const stores = new Map();
const syncStoreFor = (settings) => {
  if (!stores.has(settings.TABLE_STORAGE)) stores.set(settings.TABLE_STORAGE, openSync(settings.TABLE_STORAGE));
  return stores.get(settings.TABLE_STORAGE);
};

/** GET /api/clock → { now }: the server's time, in ms since 1970. */
export async function readClock(request, settings, log, deps = {}) {
  const { clock = Date.now } = deps;
  if (!getSession(request, settings)) return { status: 401, jsonBody: { error: "signed-out" } };
  return { status: 200, jsonBody: { now: clock() } };
}

/**
 * POST /api/channel/sync { drift } → 204. `drift` is how far this viewer's picture is ahead of the
 * schedule, in seconds (behind is negative). One row per viewer, replaced each time.
 */
export async function reportSync(request, settings, log, deps = {}) {
  const { clock = Date.now, store = syncStoreFor(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return { status: 415, jsonBody: { error: "json-only" } };
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.drift !== "number" || !Number.isFinite(body.drift)) return { status: 400, jsonBody: { error: "drift" } };
  const drift = Math.round(Math.min(FARTHEST, Math.max(-FARTHEST, body.drift)) * 1000) / 1000;
  await store.put({ userId: session.id, name: session.name, drift, at: clock() });
  return { status: 204 };
}

/** GET /api/channel/sync → { now, viewers: [{ name, drift, at, mine }] }: the last two minutes' reports. */
export async function readSync(request, settings, log, deps = {}) {
  const { clock = Date.now, store = syncStoreFor(settings) } = deps;
  const session = getSession(request, settings);
  if (!session) return { status: 401, jsonBody: { error: "signed-out" } };
  const now = clock();
  const viewers = (await store.since(now - FRESH))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ userId, name, drift, at }) => ({ name, drift, at, mine: userId === session.id }));
  return { status: 200, jsonBody: { now, viewers } };
}

// Storage: a `viewers` table with one row per viewer, keyed by their Plex ID.

const PARTITION = "viewers";

/** TABLE_STORAGE: "memory" (this process only; for working on one machine) or a connection string. */
export function openSync(connection) {
  return connection === "memory" ? memorySync() : tableSync(connection);
}

function tableSync(connection) {
  const table = TableClient.fromConnectionString(connection, "viewers", {
    allowInsecureConnection: connection.includes("UseDevelopmentStorage"), // Azurite is plain HTTP.
  });
  let ready; // The table exists in Azure (infra/main.bicep); elsewhere it's made on first use.
  const open = () => (ready ??= table.createTable().catch((err) => ((ready = undefined), Promise.reject(err))));
  return {
    async put({ userId, ...data }) {
      await open();
      await table.upsertEntity({ partitionKey: PARTITION, rowKey: userId, ...data }, "Replace");
    },
    async since(at) {
      await open();
      const filter = odata`PartitionKey eq ${PARTITION} and at ge ${at}`;
      const found = [];
      for await (const row of table.listEntities({ queryOptions: { filter } })) {
        found.push({ userId: row.rowKey, name: row.name, drift: row.drift, at: row.at });
      }
      return found;
    },
  };
}

/** The same in memory, for tests and for working on one machine. */
export function memorySync() {
  const viewers = new Map();
  return {
    async put(report) {
      viewers.set(report.userId, { ...report });
    },
    async since(at) {
      return [...viewers.values()].filter((v) => v.at >= at).map((v) => ({ ...v }));
    },
  };
}
