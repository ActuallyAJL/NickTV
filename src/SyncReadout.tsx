import { useEffect, useState, type MutableRefObject } from "react";
import type { Meter } from "./Screen";

type Viewer = { name: string; drift: number; at: number; mine: boolean };

const ASK_MS = 10_000;

const seconds = (drift: number | null) =>
  drift === null ? "—" : `${drift >= 0 ? "+" : "−"}${Math.abs(drift).toFixed(2)} s`;

/**
 * How far this picture and everyone else's are from the schedule (+ ahead, − behind), shown with
 * ?sync in the address. Others' numbers are what they last reported, every 20 seconds or so.
 */
export default function SyncReadout({ meter, rtt }: { meter: MutableRefObject<Meter>; rtt: number | null }) {
  const [mine, setMine] = useState<Meter>(meter.current);
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setMine({ ...meter.current }), 500);
    return () => clearInterval(timer);
  }, [meter]);

  useEffect(() => {
    let stopped = false;
    const ask = () =>
      fetch("/api/channel/sync", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body) => {
          if (stopped || !body) return;
          setViewers(body.viewers);
          setNow(body.now);
        })
        .catch(() => {});
    ask();
    const timer = setInterval(ask, ASK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="tv-sync" role="status">
      <div>
        You {seconds(mine.drift)} · {mine.rate.toFixed(2)}× · clock ±{rtt === null ? "?" : Math.round(rtt / 2)} ms
      </div>
      {viewers
        .filter((v) => !v.mine)
        .map((v, i) => (
          <div key={i}>
            {v.name} {seconds(v.drift)} · {Math.max(0, Math.round((now - v.at) / 1000))} s ago
          </div>
        ))}
    </div>
  );
}
