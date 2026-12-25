// The channel's schedule: one list of programs, the same for everyone, each starting when the last
// one ends. It is only made while someone is watching (PLAN.md, "Rules for the channel").
import { TableClient, odata } from "@azure/data-tables";

const HOUR = 60 * 60 * 1000;
export const AHEAD = 168 * HOUR; // Always topped up this far ahead.
const LONGEST = 24 * HOUR; // No program runs longer, so this far back finds the one that's on.
export const BATCH = 40; // Most programs added per top-up: one transaction, and quick enough to wait for.
const SHORTEST = HOUR / 2; // For guessing how many programs fill a gap; extra picks go unused.
const JOIN_LATEST = 0.8; // A cold start begins somewhere in the first 80%, as if already on.
// Admins can't change programs starting sooner than this: pages may already be getting them ready.
export const EDIT_AFTER = 5 * 60_000;

/** A program: { start, end } in ms since 1970, the Plex item, how to show it, for an episode its
 * season and episode numbers (-1 for a movie), and its picture's path on the server: the episode's
 * own, else its season's poster, else its show's (a movie's poster for a movie). Plex sends these
 * with the item, so keeping one costs nothing. */
export function program(item, start) {
  const episode = item.type === "episode";
  return {
    start,
    end: start + item.duration,
    item: String(item.ratingKey),
    title: episode ? item.grandparentTitle : item.title,
    subtitle: episode ? `S${item.parentIndex} · E${item.index} · ${item.title}` : item.year ? String(item.year) : "",
    season: episode ? (item.parentIndex ?? -1) : -1,
    episode: episode ? (item.index ?? -1) : -1,
    picture: item.thumb || item.parentThumb || item.grandparentThumb || "",
  };
}

/** A program's picture path on the Plex server. Programs made before pictures were kept use the
 * item's own, which Plex also serves. */
export function pictureOf(p) {
  return p.picture || (p.item ? `/library/metadata/${p.item}/thumb` : "");
}

/** A program's season and episode, or nulls. Programs made before they were kept have them only in
 * the subtitle. */
export function episodeOf(p) {
  if (p.season >= 0 && p.episode >= 0) return { season: p.season, episode: p.episode };
  const [, season, episode] = /^S(\d+) · E(\d+)/.exec(p.subtitle ?? "") ?? [];
  return season ? { season: Number(season), episode: Number(episode) } : { season: null, episode: null };
}

/**
 * Tops the schedule up to AHEAD from `now`, if it's running low. `pick(n)` gives up to n random
 * Plex items with a duration. When several viewers do this at once, one wins and the others read
 * its result and go on from there, so programs never overlap.
 */
export async function topUp(store, pick, now, random = Math.random) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const tail = await store.readTail();
    let end = tail && tail.end > now ? tail.end : null; // null: nothing on now (new, or ran out).
    if (end !== null && end >= now + AHEAD) return;

    // Only about as many as the gap needs: once it's full, each program that ends adds one or two.
    const gap = end === null ? AHEAD : now + AHEAD - end;
    const programs = [];
    for (const item of await pick(Math.min(BATCH, Math.ceil(gap / SHORTEST)))) {
      if (end !== null && end >= now + AHEAD) break;
      const start = end ?? now - Math.floor(random() * item.duration * JOIN_LATEST);
      programs.push(program(item, start));
      end = start + item.duration;
    }
    if (!programs.length) return; // Nothing to play.
    if (await store.append(programs, end, tail?.etag)) return;
    // Someone else topped it up first. If that left something on, theirs will do: later visits
    // add the rest. Otherwise try again from what they wrote.
    const theirs = await store.readTail();
    if (theirs && theirs.end > now) return;
  }
  throw new Error("Schedule: couldn't top it up");
}

/**
 * Changes the schedule from the program starting at `at` on, for admins: `change(programs)` gets
 * the programs from there to the end and returns the new list, which is laid back to back from
 * `at`, so later programs move up or back. Returns "done", or why not: "too-soon" (see
 * EDIT_AFTER), "missing" (no program starts at `at`) or "busy" (the schedule changed meanwhile).
 */
export async function editFrom(store, at, change, now) {
  if (!(at >= now + EDIT_AFTER)) return "too-soon";
  const tail = await store.readTail();
  if (!tail) return "missing";
  const old = (await store.list(at, tail.end + 1)).sort((a, b) => a.start - b.start);
  if (old[0]?.start !== at) return "missing";
  let start = at;
  const laid = change(old).map((p) => {
    const moved = { ...p, start, end: start + (p.end - p.start) };
    start = moved.end;
    return moved;
  });
  const ok = await store.replaceFrom(old.map((p) => p.start), laid, start, tail.etag);
  return ok ? "done" : "busy";
}

/** Programs on at any time from `from` to `to`, in order. */
export async function programsBetween(store, from, to) {
  const found = await store.list(from - LONGEST, to);
  return found.filter((p) => p.end > from && p.start < to).sort((a, b) => a.start - b.start);
}

/** What's on at `at`, or null. */
export async function onAt(store, at) {
  return (await programsBetween(store, at, at + 1))[0] ?? null;
}

// Storage. Both kinds keep one row per program (keyed by its start time, so a time range is a key
// range) and a "tail" row saying where the schedule ends, whose version guards each top-up.

const PARTITION = "channel";
const TAIL = "tail";
const rowKey = (start) => `p${String(start).padStart(15, "0")}`; // Sorts by time; "tail" sorts after.

/** TABLE_STORAGE: "memory" (this process only; for working on one machine) or a connection string.
 * `name` is the table's, which only checks of the storage itself change. */
export function openStore(connection, name = "schedule") {
  return connection === "memory" ? memoryStore() : tableStore(connection, name);
}

function tableStore(connection, name) {
  const table = TableClient.fromConnectionString(connection, name, {
    allowInsecureConnection: connection.includes("UseDevelopmentStorage"), // Azurite is plain HTTP.
  });
  let ready; // The table exists in Azure (infra/main.bicep); elsewhere it's made on first use.
  const open = () => (ready ??= table.createTable().catch((err) => ((ready = undefined), Promise.reject(err))));
  const lost = (err) => err.statusCode === 409 || err.statusCode === 412;

  return {
    async readTail() {
      await open();
      try {
        const row = await table.getEntity(PARTITION, TAIL);
        return { end: row.end, etag: row.etag };
      } catch (err) {
        if (err.statusCode === 404) return null;
        throw err;
      }
    },
    async list(from, to) {
      await open();
      const filter = odata`PartitionKey eq ${PARTITION} and RowKey ge ${rowKey(Math.max(0, from))} and RowKey lt ${rowKey(to)}`;
      const found = [];
      for await (const row of table.listEntities({ queryOptions: { filter } })) {
        const { start, end, item, title, subtitle, season, episode, picture } = row;
        found.push({ start, end, item, title, subtitle, season, episode, picture });
      }
      return found;
    },
    async append(programs, end, etag) {
      await open();
      const row = (key, data) => ({ partitionKey: PARTITION, rowKey: key, ...data });
      const actions = programs.map((p) => ["create", row(rowKey(p.start), p)]);
      actions.push(etag ? ["update", row(TAIL, { end }), "Replace", { etag }] : ["create", row(TAIL, { end })]);
      try {
        await table.submitTransaction(actions);
        return true;
      } catch (err) {
        if (lost(err)) return false;
        throw err;
      }
    },
    // An admin's edit: the tail first, so a top-up racing it loses and reads the new end; then the
    // new rows; then the old rows that are no longer used. A transaction holds at most 100 changes,
    // so this takes a few, and someone reading meanwhile may see both for a moment, never a gap.
    async replaceFrom(oldStarts, programs, end, etag) {
      await open();
      try {
        await table.updateEntity({ partitionKey: PARTITION, rowKey: TAIL, end }, "Replace", { etag });
      } catch (err) {
        if (lost(err)) return false;
        throw err;
      }
      const row = (p) => ({ partitionKey: PARTITION, rowKey: rowKey(p.start), ...p });
      const kept = new Set(programs.map((p) => p.start));
      const actions = [
        ...programs.map((p) => ["upsert", row(p), "Replace"]),
        ...oldStarts.filter((s) => !kept.has(s)).map((s) => ["delete", { partitionKey: PARTITION, rowKey: rowKey(s) }]),
      ];
      for (let i = 0; i < actions.length; i += 100) await table.submitTransaction(actions.slice(i, i + 100));
      return true;
    },
  };
}

/** The same rules in memory, for tests and for working on one machine. */
export function memoryStore() {
  const programs = new Map();
  let tail = null;
  let version = 0;
  return {
    async readTail() {
      return tail && { end: tail.end, etag: String(tail.version) };
    },
    async list(from, to) {
      return [...programs.values()].filter((p) => p.start >= from && p.start < to).map((p) => ({ ...p }));
    },
    async append(added, end, etag) {
      if (tail ? etag !== String(tail.version) : etag) return false;
      if (added.some((p) => programs.has(p.start))) return false;
      for (const p of added) programs.set(p.start, { ...p });
      tail = { end, version: ++version };
      return true;
    },
    async replaceFrom(oldStarts, replaced, end, etag) {
      if (!tail || etag !== String(tail.version)) return false;
      for (const start of oldStarts) programs.delete(start);
      for (const p of replaced) programs.set(p.start, { ...p });
      tail = { end, version: ++version };
      return true;
    },
  };
}
