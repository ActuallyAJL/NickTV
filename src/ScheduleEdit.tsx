import { useEffect, useRef, useState } from "react";
import Picture from "./Picture";

// Admins' tools in the Schedule panel: take a program out, or put something in front of it. The
// API refuses anyone else, and anything starting within five minutes (it's already on its way).

type Choice = { key: string; type: string; title: string; subtitle: string; picture: string };
type Edit = { action: "remove"; start: number } | { action: "add"; before: number; key: string };

const WHY: Record<string, string> = {
  "too-soon": "That's starting too soon to change.",
  missing: "The schedule moved on. Try again.",
  busy: "The schedule changed meanwhile. Try again.",
  "not-playable": "That can't be played.",
};

/** Sends an edit; resolves to null when done, or why it wasn't. */
export async function sendEdit(edit: Edit): Promise<string | null> {
  const res = await fetch("/api/channel/schedule", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edit),
  });
  if (res.ok) return null;
  const { error } = await res.json().catch(() => ({ error: "" }));
  return WHY[error] ?? "Couldn't change the schedule.";
}

/** A search of the server's movies, shows and episodes; choosing one adds it before `before`. */
export function AddBefore({ before, onDone, onCancel }: { before: number; onDone: () => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ pictures: string; results: Choice[] } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  // Searches as the admin types, a moment after they stop.
  useEffect(() => {
    const text = q.trim();
    if (!text) return setFound(null);
    let live = true;
    const timer = setTimeout(async () => {
      const res = await fetch(`/api/channel/search?q=${encodeURIComponent(text)}`, { cache: "no-store" }).catch(() => null);
      if (!live) return;
      if (res?.ok) {
        setFound(await res.json());
        setNote(null);
      } else setNote("Couldn't search the server.");
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  const choose = async (c: Choice) => {
    setBusy(true);
    const why = await sendEdit({ action: "add", before, key: c.key });
    setBusy(false);
    if (why) setNote(why);
    else onDone();
  };

  return (
    <div className="tv-edit-add">
      <input
        ref={input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onCancel())}
        placeholder="Search movies and shows"
        aria-label="Search movies and shows"
        autoComplete="off"
      />
      {note && <p className="tv-edit-note" role="alert">{note}</p>}
      {found && !found.results.length && <p className="tv-edit-note">Nothing found.</p>}
      {found && found.results.length > 0 && (
        <ul>
          {found.results.map((c) => (
            <li key={c.key}>
              <button disabled={busy} onClick={() => choose(c)}>
                <Picture pictures={found.pictures} path={c.picture} />
                <span>
                  <strong>{c.title}</strong>
                  {c.subtitle && <small>{c.subtitle}</small>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="tv-edit-cancel" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
