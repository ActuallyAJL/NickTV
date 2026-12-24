import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type Message = {
  id: string;
  name: string;
  text: string;
  at: number;
  title: string;
  subtitle: string;
  position: number | null; // Seconds into what was on.
  mine: boolean;
};

const LONGEST = 500; // As the API allows.
const OPEN_MS = 3000; // How often to ask for new messages while the chat is open...
const CLOSED_MS = 15_000; // ...and while it's closed, for the count on the button.
const OVERLAP_MS = 5000; // Asks again from a little before the newest, as two posted at once can land out of order.

async function fetchMessages(since: number | null): Promise<Message[]> {
  const res = await fetch(since === null ? "/api/chat" : `/api/chat?since=${since}`, { cache: "no-store" });
  if (res.status === 401) location.reload(); // The session ended: back to the sign-in page.
  if (!res.ok) throw new Error(`/api/chat: ${res.status}`);
  return (await res.json()).messages;
}

/** Keeps the messages current, whether or not the chat is open, and counts the ones not seen. */
export function useChat(open: boolean) {
  const [messages, setMessages] = useState<Message[]>([]);
  // The newest message id seen: what was there on arriving, then whatever shows with the chat open.
  const [seen, setSeen] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const newest = useRef<number | null>(null);

  const add = useCallback((found: Message[]) => {
    if (!found.length) return;
    setMessages((had) => {
      const ids = new Set(had.map((m) => m.id));
      const added = found.filter((m) => !ids.has(m.id));
      if (!added.length) return had;
      const all = [...had, ...added].sort((a, b) => (a.id < b.id ? -1 : 1));
      newest.current = all[all.length - 1].at;
      return all;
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
        .then((found) => live && (add(found), setLoaded(true)), console.error)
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

  const last = messages.at(-1)?.id ?? null;
  useEffect(() => {
    if (loaded && (open || seen === null)) setSeen(last ?? ""); // "" sorts before every id.
  }, [loaded, open, last, seen]);

  const unseen = seen === null ? 0 : messages.filter((m) => !m.mine && m.id > seen).length;

  const send = useCallback(
    async (text: string) => {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (res.status === 401) location.reload();
      if (!res.ok) throw new Error(`/api/chat: ${res.status}`);
      add([await res.json()]);
    },
    [add],
  );

  return { messages, unseen, send };
}

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** "12:05 in", or "1:02:05 in". */
function into(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s} in` : `${m}:${s} in`;
}

/** The chat panel: messages with what was on when each was sent, and a box to write in. */
export default function Chat({
  messages,
  send,
  onClose,
}: {
  messages: Message[];
  send: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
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
      setFailed(false);
      atBottom.current = true;
    } catch (err) {
      console.error(err);
      setFailed(true);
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
            <p className="tv-chat-who">
              <strong>{m.name}</strong> <time dateTime={new Date(m.at).toISOString()}>{time.format(m.at)}</time>
            </p>
            <p className="tv-chat-text">{m.text}</p>
            {m.title && (
              <p className="tv-chat-during">
                {m.title}
                {m.position !== null && ` · ${into(m.position)}`}
              </p>
            )}
          </li>
        ))}
      </ol>
      <form onSubmit={submit}>
        {failed && <p className="tv-chat-failed">Couldn't send that. Try again.</p>}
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
