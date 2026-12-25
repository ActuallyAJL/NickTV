// How the channel fills its time (PLAN.md, "Rules for the channel"): in blocks, each one a movie, a
// run of a show's episodes in order, or now and then a marathon of a movie series. Each block is
// made to last about an hour or two (half the time each) and to end close to the top of an hour,
// so the next one starts there. Both are judged in minutes off, added together.
// Free of Plex and storage: `library` brings the items, so it can be tested.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SHORT = 30 * MINUTE; // Shows shorter than this always play at least two episodes.
const MOST_EPISODES = 12; // In one run.
const MOVIE_CHOICES = 3; // Movies weighed against each other for the best fit with the hour.
const MOST_MOVIES = 20; // In one marathon, whatever the series.
const JOIN_LATEST = 0.8; // A cold start begins somewhere in the first 80%, as if already on.

/** The marathon settings, from the app's: MARATHON_CHANCE is a percentage (default 1) and
 * MARATHON_MOVIES the number of movies a marathon aims for (default 3). */
export function marathonSettings(settings = {}) {
  const chance = Number(settings.MARATHON_CHANCE ?? 1);
  const movies = Math.floor(Number(settings.MARATHON_MOVIES ?? 3));
  return {
    chance: Number.isFinite(chance) ? Math.min(100, Math.max(0, chance)) / 100 : 0.01,
    movies: Number.isFinite(movies) && movies >= 1 ? movies : 3,
  };
}

/** How far `at` is from the nearest top of an hour. */
export const offHour = (at) => Math.min(((at % HOUR) + HOUR) % HOUR, HOUR - (((at % HOUR) + HOUR) % HOUR));

const length = (items) => items.reduce((sum, item) => sum + item.duration, 0);

/** How far a block starting at `start` misses: its length against `target`, plus how far its end
 * is from the top of an hour. */
export const miss = (start, items, target) => Math.abs(length(items) - target) + offHour(start + length(items));

/**
 * The episodes to play from `picked`, in order: as many as make the best block from `start` (at
 * least two of a short show). `episodes` is the show's, in order; near its end the run starts
 * earlier instead of running short.
 */
export function episodeRun(episodes, picked, start, target) {
  const special = (e) => e.parentIndex === 0; // Specials only run with specials.
  let list = episodes.filter((e) => e.duration > 0 && special(e) === special(picked));
  let at = list.findIndex((e) => String(e.ratingKey) === String(picked.ratingKey));
  if (at < 0) [list, at] = [[picked], 0];
  const least = Math.min(list.length, picked.duration < SHORT ? 2 : 1);
  let best = null;
  for (let n = least; n <= Math.min(list.length, MOST_EPISODES); n++) {
    const from = Math.min(at, list.length - n);
    const run = list.slice(from, from + n);
    if (n > least && length(run) > target + HOUR) break; // Longer only misses by more.
    if (!best || miss(start, run, target) < miss(start, best, target)) best = run;
  }
  return best;
}

/**
 * A marathon of `movies` (the series, in order), from the first: the first `aim` always, then
 * each one past that half as likely as the one before (a 4th of 3 one time in 2, a 5th one in 4…).
 */
export function marathonOf(movies, aim, random = Math.random) {
  const playable = movies.filter((m) => m.duration > 0).slice(0, MOST_MOVIES);
  let count = Math.min(aim, playable.length);
  for (let past = 1; count < playable.length && random() < 0.5 ** past; past++) count++;
  return playable.slice(0, count);
}

/**
 * Blocks of programs from `from` (the schedule's end, or null when nothing is on) until `until`,
 * at most about `most` programs. `library` gives random items (`pick(n)`), a show's episodes in
 * order (`episodes(episode)`) and a movie's series (`series(movie)`: { title, movies } or null).
 * Returns [{ item, start, marathon? }] back to back, where `marathon` is { title, part, parts }.
 */
export async function lineUp(library, { from, until, now, most, marathon }, random = Math.random) {
  const blocks = Math.max(1, Math.min(most, Math.ceil((until - (from ?? now)) / HOUR)));
  const pool = await library.pick(blocks + MOVIE_CHOICES);
  // Every show in the pool, asked for at once rather than one block at a time.
  const shows = new Map();
  for (const item of pool) {
    const key = item.type === "episode" && item.grandparentRatingKey;
    if (key && !shows.has(key)) shows.set(key, library.episodes(item).catch(() => null));
  }
  const used = new Set();
  const out = [];
  let end = from;
  for (const item of pool) {
    if (out.length >= most || (end !== null && end >= until)) break;
    if (used.has(item)) continue;
    used.add(item);
    const target = random() < 0.5 ? HOUR : 2 * HOUR;
    const at = end ?? now; // A cold start is placed once its length is known.
    let block;
    let series = null;
    if (item.type === "episode") {
      block = episodeRun((await shows.get(item.grandparentRatingKey)) ?? [item], item, at, target);
    } else {
      // The best fit with the hour among this movie and the next few in the pool.
      const choices = [item, ...pool.filter((m) => m.type !== "episode" && !used.has(m)).slice(0, MOVIE_CHOICES - 1)];
      const movie = choices.reduce((a, b) => (offHour(at + b.duration) < offHour(at + a.duration) ? b : a));
      used.add(movie);
      block = [movie];
      if (random() < marathon.chance) {
        series = await library.series(movie).catch(() => null);
        const movies = series && marathonOf(series.movies, marathon.movies, random);
        if (movies?.length > 1) block = movies;
        else series = null;
      }
    }
    let start = end ?? coldStart(now, length(block), random);
    block.forEach((it, i) => {
      out.push({ item: it, start, ...(series && { marathon: { title: series.title, part: i + 1, parts: block.length } }) });
      start += it.duration;
    });
    end = start;
  }
  return out;
}

/** Where a first block begins: partway in, as if it had been on, and ending on the hour if it can. */
function coldStart(now, duration, random) {
  const earliest = now + duration * (1 - JOIN_LATEST); // Its end, at the soonest and latest.
  const latest = now + duration;
  const hours = [];
  for (let h = Math.ceil(earliest / HOUR) * HOUR; h <= latest; h += HOUR) hours.push(h);
  if (hours.length) return hours[Math.floor(random() * hours.length)] - duration;
  return now - Math.floor(random() * duration * JOIN_LATEST);
}
