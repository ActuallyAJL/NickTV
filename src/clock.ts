/** The server's clock as this browser sees it: `skew` is the server's time minus this one's, to
 * within about half of `rtt`, the quickest of a few round trips (ms). */
export type Clock = { skew: number; rtt: number };

const SAMPLES = 5;

/** Asks the server's time a few times and keeps the quickest answer, which is the least uncertain.
 * Null if it couldn't ask at all. */
export async function measureClock(): Promise<Clock | null> {
  let best: Clock | null = null;
  for (let i = 0; i < SAMPLES; i++) {
    try {
      const sent = Date.now();
      const res = await fetch("/api/clock", { cache: "no-store" });
      const got = Date.now();
      if (!res.ok) break;
      const { now } = (await res.json()) as { now: number };
      const rtt = got - sent;
      if (!best || rtt < best.rtt) best = { skew: now - (sent + got) / 2, rtt };
    } catch {
      break;
    }
  }
  return best;
}
