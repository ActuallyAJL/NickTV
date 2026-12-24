import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Picture from "./Picture";
import { clockOf } from "./time";

/** A message, stamped with what its sender's picture showed: a title, season and episode for an
 * episode, and seconds into it. `showAt` is that moment by the schedule, which orders the chat. */
export type Message = {
  id: string;
  name: string;
  text: string;
  at: number;
  title: string;
  season: number | null;
  episode: number | null;
  position: number | null;
  showAt: number;
  picture?: string; // Of what was on: its path on the Plex server.
  mine: boolean;
};

/** Where the sender's picture was: a program's start (ms) and seconds into it. */
export type Where = { program?: number; position?: number };

// By what the senders were watching, not by who sent first; arrival breaks ties.
const inOrder = (a: Message, b: Message) => a.showAt - b.showAt || (a.id < b.id ? -1 : 1);

const LONGEST = 500; // As the API allows.
const OPEN_MS = 3000; // How often to ask for new messages while the chat is open...
const CLOSED_MS = 15_000; // ...and while it's closed, for the count on the button.
const OVERLAP_MS = 5000; // Asks again from a little before the newest, as two posted at once can land out of order.

/** Sending too fast: the server says how many seconds to wait. */
export class TooFast extends Error {
  constructor(readonly wait: number) {
    super("too-fast");
  }
}

async function fetchMessages(since: number | null): Promise<{ messages: Message[]; pictures: string | null }> {
  const res = await fetch(since === null ? "/api/chat" : `/api/chat?since=${since}`, { cache: "no-store" });
  if (res.status === 401) location.reload(); // The session ended: back to the sign-in page.
  if (!res.ok) throw new Error(`/api/chat: ${res.status}`);
  const body = await res.json();
  return { messages: body.messages, pictures: body.pictures ?? null };
}

/** Keeps the messages current, whether or not the chat is open, and counts the ones not seen. */
export function useChat(open: boolean) {
  const [messages, setMessages] = useState<Message[]>([]);
  // The newest message id seen: what was there on arriving, then whatever shows with the chat open.
  const [seen, setSeen] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pictures, setPictures] = useState<string | null>(null); // Where messages' pictures are.
  const newest = useRef<number | null>(null);

  const add = useCallback((found: Message[]) => {
    if (!found.length) return;
    setMessages((had) => {
      const ids = new Set(had.map((m) => m.id));
      const added = found.filter((m) => !ids.has(m.id));
      if (!added.length) return had;
      newest.current = Math.max(newest.current ?? 0, ...added.map((m) => m.at));
      return [...had, ...added].sort(inOrder);
    });
  }, []);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      clearTimeout(timer);
      if (document.hidden) return; // Asks again when the tab comes back.
      const since = newest.current === null ? null : newest.current - OVERLAP_MS;
      fetchMessages(since)
        .then((found) => live && (add(found.messages), setPictures(found.pictures), setLoaded(true)), console.error)
        .finally(() => live && (timer = setTimeout(ask, open ? OPEN_MS : CLOSED_MS)));
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [open, add]);

  const last = messages.reduce<string | null>((max, m) => (max === null || m.id > max ? m.id : max), null);
  useEffect(() => {
    if (loaded && (open || seen === null)) setSeen(last ?? ""); // "" sorts before every id.
  }, [loaded, open, last, seen]);

  const unseen = seen === null ? 0 : messages.filter((m) => !m.mine && m.id > seen).length;

  const send = useCallback(
    async (text: string, where: Where = {}) => {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, ...where }),
      });
      if (res.status === 401) location.reload();
      if (res.status === 429) throw new TooFast((await res.json().catch(() => null))?.wait ?? 5);
      if (!res.ok) throw new Error(`/api/chat: ${res.status}`);
      add([await res.json()]);
    },
    [add],
  );

  return { messages, pictures, unseen, send };
}

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** "Frasier-S2E12@12:05", or "Jurassic World@1:02:05" for a movie: no hour under an hour, and
 * nothing padded at the front. */
function stamp(m: Message) {
  if (!m.title) return "";
  const episode = m.season !== null && m.episode !== null ? `-S${m.season}E${m.episode}` : "";
  if (m.position === null) return m.title + episode;
  return `${m.title}${episode}@${clockOf(m.position)}`;
}

/** The chat panel: messages with what was on when each was sent, and a box to write in. */
export default function Chat({
  messages,
  pictures,
  send,
  onClose,
}: {
  messages: Message[];
  pictures: string | null;
  send: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null); // Why the last send failed.
  const list = useRef<HTMLOListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    input.current?.focus();
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  // Follow new messages, unless the reader has scrolled up to read older ones.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await send(text);
      setDraft("");
      setFailed(null);
      atBottom.current = true;
    } catch (err) {
      if (err instanceof TooFast) {
        setFailed(`Slow down a little: you can send again in ${err.wait} s.`); // The draft stays.
      } else {
        console.error(err);
        setFailed("Couldn't send that. Try again.");
      }
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  return (
    <aside className="tv-panel tv-chat" aria-label="Chat">
      <header>
        <h2>Chat</h2>
        <button onClick={onClose} aria-label="Close the chat">
          ✕
        </button>
      </header>
      <ol
        ref={list}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!messages.length && <li className="tv-panel-note">No messages yet. Say hello!</li>}
        {messages.map((m) => (
          <li key={m.id} className={m.mine ? "tv-chat-mine" : undefined}>
            <Picture pictures={pictures} path={m.picture} />
            <p className="tv-chat-who">
              <strong>{m.name}</strong>{" "}
              <time dateTime={new Date(m.at).toISOString()} title={`Sent at ${time.format(m.at)}`}>
                {stamp(m) || time.format(m.at)}
              </time>
            </p>
            <p className="tv-chat-text">{m.text}</p>
          </li>
        ))}
      </ol>
      <form onSubmit={submit}>
        {failed && <p className="tv-chat-failed" role="alert">{failed}</p>}
        <input
          ref={input}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={LONGEST}
          placeholder="Say something"
          aria-label="Message"
          autoComplete="off"
        />
        <button type="submit" disabled={sending || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  );
}
