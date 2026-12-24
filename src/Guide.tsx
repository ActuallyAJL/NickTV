import { useEffect, useRef, useState } from "react";

type Listing = { title: string; subtitle: string; start: number; end: number };
type GuideData = { now: number; programs: Listing[] };

const REFRESH_MS = 60_000;
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "long" });

async function loadGuide(): Promise<GuideData> {
  const res = await fetch("/api/channel/guide", { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/channel/guide: ${res.status}`);
  return res.json();
}

/** The next 24 hours of the channel (the API gives no more), with what's on now first. */
export default function Guide({ onClose }: { onClose: () => void }) {
  const [guide, setGuide] = useState<GuideData | null>(null);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      loadGuide().then(
        (g) => live && (setGuide(g), setFailed(false)),
        (err) => live && (console.error(err), setFailed(true)),
      );
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    panel.current?.focus();
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  // A heading wherever the day changes, so "1:00 AM" isn't ambiguous.
  const today = guide && day.format(guide.now);
  let lastDay = today;

  return (
    <aside className="tv-panel tv-guide" aria-label="Schedule" tabIndex={-1} ref={panel}>
      <header>
        <h2>Schedule</h2>
        <button onClick={onClose} aria-label="Close the schedule">
          ✕
        </button>
      </header>
      {!guide && <p className="tv-panel-note">{failed ? "Couldn't load the schedule." : "Loading…"}</p>}
      {guide && (
        <ol>
          {guide.programs.map((p) => {
            const on = p.start <= guide.now && guide.now < p.end;
            const thisDay = day.format(p.start);
            const heading = thisDay !== lastDay && (lastDay = thisDay);
            return (
              <li key={p.start} className={on ? "tv-guide-on" : undefined}>
                {heading && <h3>{heading}</h3>}
                <time dateTime={new Date(p.start).toISOString()}>{on ? "Now" : time.format(p.start)}</time>
                <div>
                  <strong>{p.title}</strong>
                  {p.subtitle && <span>{p.subtitle}</span>}
                  {on && (
                    <progress max={p.end - p.start} value={guide.now - p.start} aria-label="How far in" />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}
