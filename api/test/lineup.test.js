import assert from "node:assert/strict";
import { test } from "node:test";
import { episodeRun, lineUp, marathonOf, marathonSettings, offHour } from "../src/lineup.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 24, 20); // 8 pm, on the hour.

const show = (key, count, minutes, season = 1) =>
  Array.from({ length: count }, (_, i) => ({
    ratingKey: `${key}${i}`,
    type: "episode",
    grandparentRatingKey: key,
    parentIndex: season,
    index: i + 1,
    duration: minutes * MIN,
  }));
const movie = (key, minutes) => ({ ratingKey: key, type: "movie", duration: minutes * MIN });
const keys = (items) => items.map((i) => i.ratingKey);
const minutes = (items) => items.reduce((sum, i) => sum + i.duration, 0) / MIN;
const sequence = (...values) => () => (values.length ? values.shift() : 0.5);

test("off the hour counts either way", () => {
  assert.equal(offHour(T0), 0);
  assert.equal(offHour(T0 + 10 * MIN), 10 * MIN);
  assert.equal(offHour(T0 - 10 * MIN), 10 * MIN);
  assert.equal(offHour(T0 + 30 * MIN), 30 * MIN);
});

test("a run fills the hour or two and ends on the hour", () => {
  const sitcom = show("s", 20, 22);
  // 22-minute episodes from 8 pm: three (66 min) miss an hour by 6 and end 6 past; five (110 min)
  // miss two hours by 10 and end 10 to.
  assert.equal(episodeRun(sitcom, sitcom[4], T0, HOUR).length, 3);
  assert.equal(episodeRun(sitcom, sitcom[4], T0, 2 * HOUR).length, 5);
  assert.deepEqual(keys(episodeRun(sitcom, sitcom[4], T0, HOUR)), ["s4", "s5", "s6"], "in order, from the one picked");

  const drama = show("d", 20, 44);
  assert.equal(episodeRun(drama, drama[0], T0, HOUR).length, 1);
  assert.equal(episodeRun(drama, drama[0], T0, 2 * HOUR).length, 3);

  // Starting late pulls the block back to the hour: from 8:20, two sitcom episodes end at 9:04.
  assert.equal(episodeRun(sitcom, sitcom[0], T0 + 20 * MIN, HOUR).length, 2);
});

test("a show under half an hour plays at least two; a half-hour one may play one", () => {
  const short = show("q", 10, 29);
  const half = show("h", 10, 30);
  for (let late = 0; late < 60; late += 5) {
    assert.ok(episodeRun(short, short[0], T0 + late * MIN, HOUR).length >= 2, `from ${late} past`);
  }
  assert.equal(episodeRun(half, half[0], T0 + 30 * MIN, HOUR).length, 1);
});

test("near a show's end the run starts earlier; specials stay apart; a show of one is one", () => {
  const sitcom = show("s", 6, 22);
  assert.deepEqual(keys(episodeRun(sitcom, sitcom[5], T0, 2 * HOUR)), ["s1", "s2", "s3", "s4", "s5"]);
  const specials = show("x", 3, 22, 0);
  const all = [...specials, ...sitcom];
  assert.ok(episodeRun(all, sitcom[0], T0, 2 * HOUR).every((e) => e.parentIndex === 1));
  assert.deepEqual(keys(episodeRun([], sitcom[0], T0, HOUR)), ["s0"], "unknown show: just the one");
});

test("a marathon plays the series from the first, more past the aim only now and then", () => {
  const series = ["a", "b", "c", "d", "e", "f"].map((k) => movie(k, 100));
  assert.deepEqual(keys(marathonOf(series, 3, () => 0.9)), ["a", "b", "c"]);
  assert.deepEqual(keys(marathonOf(series, 3, () => 0.4)), ["a", "b", "c", "d"], "a 4th one time in 2");
  assert.deepEqual(keys(marathonOf(series, 3, () => 0.2)), ["a", "b", "c", "d", "e"], "a 5th one in 4");
  assert.deepEqual(keys(marathonOf(series, 3, () => 0)), keys(series), "never past the series");
  assert.deepEqual(keys(marathonOf(series.slice(0, 2), 3, () => 0)), ["a", "b"]);
  assert.equal(marathonOf(series, 5, () => 0.9).length, 5);
});

test("marathon settings come from the app's, with sane defaults", () => {
  assert.deepEqual(marathonSettings({}), { chance: 0.01, movies: 3 });
  assert.deepEqual(marathonSettings({ MARATHON_CHANCE: "25", MARATHON_MOVIES: "4" }), { chance: 0.25, movies: 4 });
  assert.deepEqual(marathonSettings({ MARATHON_CHANCE: "500", MARATHON_MOVIES: "0" }), { chance: 1, movies: 3 });
  assert.deepEqual(marathonSettings({ MARATHON_CHANCE: "lots" }), { chance: 0.01, movies: 3 });
});

/** A library handing out `pool` in order, with shows' episodes and one series. */
const library = (pool, { shows = {}, series = null } = {}) => ({
  asked: [],
  async pick(n) {
    this.asked.push(n);
    return pool.splice(0, n);
  },
  async episodes(e) {
    return shows[e.grandparentRatingKey] ?? [e];
  },
  async series() {
    return series;
  },
});
const settings = { chance: 0, movies: 3 };

test("blocks are back to back, and movies are picked to end near the hour", async () => {
  const sitcom = show("s", 20, 22);
  // From 8 pm: five sitcom episodes (two hours, 0.9 picks), to 9:50; then of these movies, the one
  // that ends on the hour (130 min, to midnight).
  const pool = [sitcom[0], movie("m95", 95), movie("m120", 120), movie("m130", 130)];
  const out = await lineUp(library(pool, { shows: { s: sitcom } }), { from: T0, until: T0 + 4 * HOUR, now: T0, most: 40, marathon: settings }, () => 0.9);
  for (let i = 1; i < out.length; i++) assert.equal(out[i].start, out[i - 1].start + out[i - 1].item.duration);
  assert.deepEqual(keys(out.map((p) => p.item)), ["s0", "s1", "s2", "s3", "s4", "m130"]);
  assert.ok(out.every((p) => !p.marathon));
});

test("a marathon is labelled, part by part, and starts from the series' first", async () => {
  const series = { title: "The Trilogy", movies: [movie("t1", 100), movie("t2", 110), movie("t3", 120), movie("t4", 90)] };
  const lib = library([series.movies[2]], { series });
  const out = await lineUp(lib, { from: T0, until: T0 + 10 * HOUR, now: T0, most: 40, marathon: { chance: 1, movies: 3 } }, () => 0.9);
  assert.deepEqual(keys(out.map((p) => p.item)), ["t1", "t2", "t3"]);
  assert.deepEqual(out.map((p) => p.marathon), [1, 2, 3].map((part) => ({ title: "The Trilogy", part, parts: 3 })));

  const none = await lineUp(library([series.movies[2]], { series }), { from: T0, until: T0 + 10 * HOUR, now: T0, most: 40, marathon: { chance: 0, movies: 3 } });
  assert.deepEqual(keys(none.map((p) => p.item)), ["t3"], "no marathon without the chance");
  const alone = await lineUp(library([movie("solo", 90)]), { from: T0, until: T0 + 10 * HOUR, now: T0, most: 40, marathon: { chance: 1, movies: 3 } });
  assert.deepEqual(keys(alone.map((p) => p.item)), ["solo"], "a movie in no series plays alone");
});

test("over a long run, blocks start close to the hour and last an hour or two", async () => {
  // A mixed library: sitcoms, dramas and movies of all lengths, picked at random.
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const shows = { a: show("a", 200, 22), b: show("b", 100, 43), c: show("c", 150, 24), d: show("d", 80, 52) };
  const movies = Array.from({ length: 60 }, (_, i) => movie(`m${i}`, 85 + Math.floor(random() * 80)));
  const everything = [...Object.values(shows).flat(), ...movies];
  const lib = {
    pick: async (n) => Array.from({ length: n }, () => everything[Math.floor(random() * everything.length)]),
    episodes: async (e) => shows[e.grandparentRatingKey],
    series: async () => null,
  };
  let from = T0;
  const starts = [];
  const runs = [];
  while (from < T0 + 30 * 24 * HOUR) {
    const out = await lineUp(lib, { from, until: from + 12 * HOUR, now: from, most: 40, marathon: settings }, random);
    let block = null;
    for (const p of out) {
      // A new block, unless it's the next episode of the same show.
      const first = !block || p.item.type !== "episode" || p.item.grandparentRatingKey !== block.show || p.item.index !== block.last + 1;
      if (first) {
        starts.push(p.start);
        block = { show: p.item.type === "episode" ? p.item.grandparentRatingKey : null, minutes: 0 };
        if (block.show) runs.push(block);
      }
      block.minutes += p.item.duration / MIN;
      block.last = p.item.index;
    }
    from = out.at(-1).start + out.at(-1).item.duration;
  }
  const average = starts.reduce((sum, s) => sum + offHour(s), 0) / starts.length / MIN;
  assert.ok(average < 12, `blocks start ${average.toFixed(1)} min off the hour on average`);
  assert.ok(runs.every((r) => r.minutes >= 40 && r.minutes <= 160), "show runs last about one to two hours");
});
