import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
// By what the senders were watching, not by who sent first; arrival breaks ties.
const inOrder = (a, b) => a.showAt - b.showAt || (a.id < b.id ? -1 : 1);
const LONGEST = 500; // As the API allows.
const OPEN_MS = 3000; // How often to ask for new messages while the chat is open...
const CLOSED_MS = 15_000; // ...and while it's closed, for the count on the button.
const OVERLAP_MS = 5000; // Asks again from a little before the newest, as two posted at once can land out of order.
async function fetchMessages(since) {
    const res = await fetch(since === null ? "/api/chat" : `/api/chat?since=${since}`, { cache: "no-store" });
    if (res.status === 401)
        location.reload(); // The session ended: back to the sign-in page.
    if (!res.ok)
        throw new Error(`/api/chat: ${res.status}`);
    return (await res.json()).messages;
}
/** Keeps the messages current, whether or not the chat is open, and counts the ones not seen. */
export function useChat(open) {
    const [messages, setMessages] = useState([]);
    // The newest message id seen: what was there on arriving, then whatever shows with the chat open.
    const [seen, setSeen] = useState(null);
    const [loaded, setLoaded] = useState(false);
    const newest = useRef(null);
    const add = useCallback((found) => {
        if (!found.length)
            return;
        setMessages((had) => {
            const ids = new Set(had.map((m) => m.id));
            const added = found.filter((m) => !ids.has(m.id));
            if (!added.length)
                return had;
            newest.current = Math.max(newest.current ?? 0, ...added.map((m) => m.at));
            return [...had, ...added].sort(inOrder);
        });
    }, []);
    useEffect(() => {
        let live = true;
        let timer;
        const ask = () => {
            clearTimeout(timer);
            if (document.hidden)
                return; // Asks again when the tab comes back.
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
    const last = messages.reduce((max, m) => (max === null || m.id > max ? m.id : max), null);
    useEffect(() => {
        if (loaded && (open || seen === null))
            setSeen(last ?? ""); // "" sorts before every id.
    }, [loaded, open, last, seen]);
    const unseen = seen === null ? 0 : messages.filter((m) => !m.mine && m.id > seen).length;
    const send = useCallback(async (text, where = {}) => {
        const res = await fetch("/api/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text, ...where }),
        });
        if (res.status === 401)
            location.reload();
        if (!res.ok)
            throw new Error(`/api/chat: ${res.status}`);
        add([await res.json()]);
    }, [add]);
    return { messages, unseen, send };
}
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
/** "Frasier-S2E12@12:05", or "Jurassic World@1:02:05" for a movie: no hour under an hour, and
 * nothing padded at the front. */
function stamp(m) {
    if (!m.title)
        return "";
    const episode = m.season !== null && m.episode !== null ? `-S${m.season}E${m.episode}` : "";
    if (m.position === null)
        return m.title + episode;
    const h = Math.floor(m.position / 3600);
    const min = Math.floor((m.position % 3600) / 60);
    const two = (n) => String(n).padStart(2, "0");
    const clock = h > 0 ? `${h}:${two(min)}` : String(min);
    return `${m.title}${episode}@${clock}:${two(m.position % 60)}`;
}
/** The chat panel: messages with what was on when each was sent, and a box to write in. */
export default function Chat({ messages, send, onClose, }) {
    const [draft, setDraft] = useState("");
    const [sending, setSending] = useState(false);
    const [failed, setFailed] = useState(false);
    const list = useRef(null);
    const input = useRef(null);
    const atBottom = useRef(true);
    useEffect(() => {
        input.current?.focus();
        const close = (e) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", close);
        return () => window.removeEventListener("keydown", close);
    }, [onClose]);
    // Follow new messages, unless the reader has scrolled up to read older ones.
    useLayoutEffect(() => {
        const el = list.current;
        if (el && atBottom.current)
            el.scrollTop = el.scrollHeight;
    }, [messages]);
    const submit = async (e) => {
        e.preventDefault();
        const text = draft.trim();
        if (!text || sending)
            return;
        setSending(true);
        try {
            await send(text);
            setDraft("");
            setFailed(false);
            atBottom.current = true;
        }
        catch (err) {
            console.error(err);
            setFailed(true);
        }
        finally {
            setSending(false);
            input.current?.focus();
        }
    };
    return (_jsxs("aside", { className: "tv-panel tv-chat", "aria-label": "Chat", children: [_jsxs("header", { children: [_jsx("h2", { children: "Chat" }), _jsx("button", { onClick: onClose, "aria-label": "Close the chat", children: "\u2715" })] }), _jsxs("ol", { ref: list, "aria-live": "polite", onScroll: (e) => {
                    const el = e.currentTarget;
                    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                }, children: [!messages.length && _jsx("li", { className: "tv-panel-note", children: "No messages yet. Say hello!" }), messages.map((m) => (_jsxs("li", { className: m.mine ? "tv-chat-mine" : undefined, children: [_jsxs("p", { className: "tv-chat-who", children: [_jsx("strong", { children: m.name }), " ", _jsx("time", { dateTime: new Date(m.at).toISOString(), title: `Sent at ${time.format(m.at)}`, children: stamp(m) || time.format(m.at) })] }), _jsx("p", { className: "tv-chat-text", children: m.text })] }, m.id)))] }), _jsxs("form", { onSubmit: submit, children: [failed && _jsx("p", { className: "tv-chat-failed", children: "Couldn't send that. Try again." }), _jsx("input", { ref: input, value: draft, onChange: (e) => setDraft(e.target.value), maxLength: LONGEST, placeholder: "Say something", "aria-label": "Message", autoComplete: "off" }), _jsx("button", { type: "submit", disabled: sending || !draft.trim(), children: "Send" })] })] }));
}
