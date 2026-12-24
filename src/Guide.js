import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
const REFRESH_MS = 60_000;
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "long" });
async function loadGuide() {
    const res = await fetch("/api/channel/guide", { cache: "no-store" });
    if (!res.ok)
        throw new Error(`/api/channel/guide: ${res.status}`);
    return res.json();
}
/** The next 24 hours of the channel (the API gives no more), with what's on now first. */
export default function Guide({ onClose }) {
    const [guide, setGuide] = useState(null);
    const [failed, setFailed] = useState(false);
    const panel = useRef(null);
    useEffect(() => {
        let live = true;
        const load = () => loadGuide().then((g) => live && (setGuide(g), setFailed(false)), (err) => live && (console.error(err), setFailed(true)));
        load();
        const timer = setInterval(load, REFRESH_MS);
        return () => {
            live = false;
            clearInterval(timer);
        };
    }, []);
    useEffect(() => {
        panel.current?.focus();
        const close = (e) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", close);
        return () => window.removeEventListener("keydown", close);
    }, [onClose]);
    // A heading wherever the day changes, so "1:00 AM" isn't ambiguous.
    const today = guide && day.format(guide.now);
    let lastDay = today;
    return (_jsxs("aside", { className: "tv-panel tv-guide", "aria-label": "Schedule", tabIndex: -1, ref: panel, children: [_jsxs("header", { children: [_jsx("h2", { children: "Schedule" }), _jsx("button", { onClick: onClose, "aria-label": "Close the schedule", children: "\u2715" })] }), !guide && _jsx("p", { className: "tv-panel-note", children: failed ? "Couldn't load the schedule." : "Loading…" }), guide && (_jsx("ol", { children: guide.programs.map((p) => {
                    const on = p.start <= guide.now && guide.now < p.end;
                    const thisDay = day.format(p.start);
                    const heading = thisDay !== lastDay && (lastDay = thisDay);
                    return (_jsxs("li", { className: on ? "tv-guide-on" : undefined, children: [heading && _jsx("h3", { children: heading }), _jsx("time", { dateTime: new Date(p.start).toISOString(), children: on ? "Now" : time.format(p.start) }), _jsxs("div", { children: [_jsx("strong", { children: p.title }), p.subtitle && _jsx("span", { children: p.subtitle }), on && (_jsx("progress", { max: p.end - p.start, value: guide.now - p.start, "aria-label": "How far in" }))] })] }, p.start));
                }) }))] }));
}
