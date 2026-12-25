import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Picture from "./Picture";
import { AddBefore, sendEdit } from "./ScheduleEdit";

type Marathon = { title: string; part: number; parts: number };
type Listing = { title: string; subtitle: string; start: number; end: number; picture?: string; marathon?: Marathon };
type GuideData = { now: number; pictures?: string; programs: Listing[]; admin?: boolean; editableFrom?: number };
type Day = { key: string; label: string; programs: Listing[] };

const REFRESH_MS = 60_000;
const DAY_MS = 86_400_000;
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const dayKey = (ms: number) => new Date(ms).toDateString(); // This browser's own days.

async function loadGuide(): Promise<GuideData> {
  const res = await fetch("/api/channel/guide", { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/channel/guide: ${res.status}`);
  return res.json();
}

/** The programs by day. What's on now counts as today's even if it began before midnight. */
function byDay({ now, programs }: GuideData): Day[] {
  const today = dayKey(now);
  const tomorrow = dayKey(now + DAY_MS);
  const days: Day[] = [];
  for (const p of programs) {
    const at = Math.max(p.start, now);
    const key = dayKey(at);
    if (days.at(-1)?.key !== key) {
      const label = key === today ? "Today" : key === tomorrow ? "Tomorrow" : date.format(at);
      days.push({ key, label, programs: [] });
    }
    days.at(-1)!.programs.push(p);
  }
  return days;
}

/** The whole schedule (a week), by day: today open, the other days closed until opened. */
export default function Guide({ onClose }: { onClose: () => void }) {
  const [guide, setGuide] = useState<GuideData | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Set<string> | null>(null); // Days shown; today's at first.
  const [editing, setEditing] = useState(false); // Admins only.
  const [adding, setAdding] = useState<number | null>(null); // The program being added in front of.
  const [note, setNote] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const onNow = useRef<HTMLLIElement>(null);
  const live = useRef(true);

  const load = useCallback(
    () =>
      loadGuide().then(
        (g) => {
          if (!live.current) return;
          setGuide(g);
          setFailed(false);
          setOpen((o) => o ?? new Set([dayKey(g.now)]));
        },
        (err) => live.current && (console.error(err), setFailed(true)),
      ),
    [],
  );

  useEffect(() => {
    live.current = true;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [load]);

  const remove = async (p: Listing) => {
    if (!confirm(`Take ${p.title} at ${time.format(p.start)} off the schedule? Later programs move up.`)) return;
    setNote(await sendEdit({ action: "remove", start: p.start }));
    load();
  };

  useEffect(() => {
    panel.current?.focus();
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  // Bring what's on now into view once, when the schedule first arrives.
  const shown = Boolean(guide);
  useEffect(() => {
    if (shown) onNow.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  const toggle = (key: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <aside className="tv-panel tv-guide" aria-label="Schedule" tabIndex={-1} ref={panel}>
      <header>
        <h2>Schedule</h2>
        {guide?.admin && (
          <button
            className="tv-edit-toggle"
            aria-pressed={editing}
            onClick={() => (setEditing(!editing), setAdding(null), setNote(null))}
          >
            {editing ? "Done" : "Edit"}
          </button>
        )}
        <button onClick={onClose} aria-label="Close the schedule">
          ✕
        </button>
      </header>
      {!guide && <p className="tv-panel-note">{failed ? "Couldn't load the schedule." : "Loading…"}</p>}
      {editing && (
        <p className="tv-edit-note tv-edit-banner" role="status">
          {note ?? "Programs starting in the next five minutes are locked."}
        </p>
      )}
      {guide && (
        <div className="tv-guide-days">
          {byDay(guide).map((d) => {
            const expanded = open?.has(d.key) ?? false;
            return (
              <section key={d.key}>
                <h3>
                  <button aria-expanded={expanded} aria-controls={`day-${d.key}`} onClick={() => toggle(d.key)}>
                    <span className="tv-guide-chevron" aria-hidden>
                      ›
                    </span>
                    {d.label}
                    <small>{d.programs.length}</small>
                  </button>
                </h3>
                {expanded && (
                  <ol id={`day-${d.key}`}>
                    {d.programs.map((p, i) => {
                      const on = p.start <= guide.now && guide.now < p.end;
                      const m = p.marathon;
                      // A marathon is announced where it begins, or where the day's list picks it up.
                      const before = d.programs[i - 1]?.marathon;
                      const announce = m && (m.part === 1 || i === 0 || before?.title !== m.title || before.part !== m.part - 1);
                      const classes = [on && "tv-guide-on", m && "tv-guide-in-marathon"].filter(Boolean).join(" ");
                      return (
                        <Fragment key={p.start}>
                          {announce && (
                            <li className="tv-guide-marathon-head">
                              <span className="tv-marathon-badge">Marathon</span>
                              <strong>{m.title}</strong>
                              <span>
                                {m.parts} movies{m.part > 1 ? `, from part ${m.part}` : ""}
                              </span>
                            </li>
                          )}
                          <li className={classes || undefined} ref={on ? onNow : undefined}>
                            <time dateTime={new Date(p.start).toISOString()}>{on ? "Now" : time.format(p.start)}</time>
                            <Picture pictures={guide.pictures ?? null} path={p.picture} />
                            <div>
                              <strong>{p.title}</strong>
                              {m && (
                                <span className="tv-marathon-part">
                                  Marathon · {m.part} of {m.parts}
                                </span>
                              )}
                              {p.subtitle && <span>{p.subtitle}</span>}
                              {on && (
                                <progress max={p.end - p.start} value={guide.now - p.start} aria-label="How far in" />
                              )}
                            </div>
                            {editing && p.start >= (guide.editableFrom ?? Infinity) && (
                              <div className="tv-edit-actions">
                                {adding === p.start ? (
                                  <AddBefore
                                    before={p.start}
                                    onDone={() => (setAdding(null), setNote(null), load())}
                                    onCancel={() => setAdding(null)}
                                  />
                                ) : (
                                  <>
                                    <button onClick={() => setAdding(p.start)}>Add before</button>
                                    <button onClick={() => remove(p)}>Remove</button>
                                  </>
                                )}
                              </div>
                            )}
                          </li>
                        </Fragment>
                      );
                    })}
                  </ol>
                )}
              </section>
            );
          })}
        </div>
      )}
    </aside>
  );
}
