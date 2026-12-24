const SAMPLES = 5;
/** Asks the server's time a few times and keeps the quickest answer, which is the least uncertain.
 * Null if it couldn't ask at all. */
export async function measureClock() {
    let best = null;
    for (let i = 0; i < SAMPLES; i++) {
        try {
            const sent = Date.now();
            const res = await fetch("/api/clock", { cache: "no-store" });
            const got = Date.now();
            if (!res.ok)
                break;
            const { now } = (await res.json());
            const rtt = got - sent;
            if (!best || rtt < best.rtt)
                best = { skew: now - (sent + got) / 2, rtt };
        }
        catch {
            break;
        }
    }
    return best;
}
