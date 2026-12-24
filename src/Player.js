import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import Chat, { useChat } from "./Chat";
import { measureClock } from "./clock";
import Guide from "./Guide";
import Screen from "./Screen";
import SyncReadout from "./SyncReadout";
const VOLUME_KEY = "nicktv-volume";
const STARTUP_KEY = "nicktv-startup"; // How long a stream usually takes to start here (s).
const RETRY_MS = 5000;
const IDLE_MS = 3000;
const RETUNE_MS = 60_000; // Tune in again for falling far behind no more often than this.
const CLOCK_MS = 10 * 60_000; // How often to set the clock by the server's again.
const REPORT_MS = 20_000; // How often to report how far from the schedule the picture is.
const MARGIN_S = 2; // Ask for a stream to show this much later than one usually takes to start...
const SOONEST_S = 4; // ...but at least this far ahead...
const LATEST_S = 30; // ...and at most this.
const PREPARE_S = 10; // Get the next program ready this much earlier still.
const SHOW_SYNC = new URLSearchParams(location.search).has("sync");
let keys = 0;
/** What's on at `at` (by the server's clock), as a stream that starts showing then. */
async function tuneIn(at) {
    const asked = Date.now();
    const res = await fetch(`/api/channel/tune-in?at=${Math.round(at)}`, { cache: "no-store" });
    if (res.status === 401)
        location.reload(); // The session ended: back to the sign-in page.
    if (!res.ok)
        throw new Error(`/api/channel/tune-in: ${res.status}`);
    return { ...(await res.json()), asked, key: ++keys };
}
function savedVolume() {
    const saved = Number(localStorage.getItem(VOLUME_KEY) ?? "1");
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
}
function savedStartup() {
    const saved = Number(localStorage.getItem(STARTUP_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : 10;
}
/**
 * The channel, like a TV: it plays whatever is on, and the only control is the volume. No pause,
 * no seeking, no skipping. The static shows through whenever there is no picture.
 *
 * Everyone sees the same moment: the clock is set by the server's; each stream is asked for a few
 * seconds ahead (as long as one usually takes to start, here) and held until its moment; the next
 * program gets ready behind the current one; and each Screen keeps its picture to the schedule.
 */
export default function Player({ user, onSignOut }) {
    const [program, setProgram] = useState(null); // On screen.
    const [upcoming, setUpcoming] = useState(null); // Getting ready behind it.
    const [playingKey, setPlayingKey] = useState(null); // The one showing a picture.
    const [trouble, setTrouble] = useState(false);
    const [volume, setVolume] = useState(savedVolume);
    const [muted, setMuted] = useState(false);
    const [needsTap, setNeedsTap] = useState(false); // The browser blocked sound until a click.
    const [showBar, setShowBar] = useState(true);
    const [panel, setPanel] = useState(null); // One at a time.
    const [rtt, setRtt] = useState(null);
    const chat = useChat(panel === "chat");
    // Each mount gets its own run number, so a retry left over from an earlier mount (React mounts
    // twice in development) stops instead of tuning in alongside the new one.
    const run = useRef(0);
    // One tune-in at a time per mount (a failure and falling behind can coincide): the run asking.
    const asking = useRef(null);
    const skew = useRef(0); // The server's clock minus this one's.
    const clockSet = useRef(false);
    const startup = useRef(savedStartup());
    const retuned = useRef(0); // When it last tuned in again for falling behind.
    const meter = useRef({ position: null, drift: null, rate: 1 });
    const upcomingNow = useRef(null);
    upcomingNow.current = upcoming;
    const serverNow = useCallback(() => Date.now() + skew.current, []);
    const lead = () => Math.min(LATEST_S, Math.max(SOONEST_S, startup.current + MARGIN_S));
    // Tune in to what's on a few seconds from now, so the stream is ready by then.
    const tuneNow = useCallback(() => {
        const mine = run.current;
        if (asking.current === mine)
            return;
        asking.current = mine;
        const done = () => asking.current === mine && (asking.current = null);
        tuneIn(serverNow() + lead() * 1000).then((p) => {
            done();
            if (run.current !== mine)
                return;
            if (!clockSet.current)
                skew.current = p.now - p.asked; // Until the clock is set properly.
            setTrouble(false);
            setUpcoming(null);
            setProgram(p);
        }, (err) => {
            done();
            console.error(err);
            if (run.current !== mine)
                return;
            setTrouble(true);
            setTimeout(() => run.current === mine && tuneNow(), RETRY_MS);
        });
    }, [serverNow]);
    // Set the clock by the server's, then tune in; set it again now and then.
    useEffect(() => {
        run.current += 1;
        const mine = run.current;
        const setClock = () => measureClock().then((c) => {
            if (!c || run.current !== mine)
                return;
            skew.current = c.skew;
            clockSet.current = true;
            setRtt(c.rtt);
        });
        setClock().finally(() => run.current === mine && tuneNow());
        const timer = setInterval(setClock, CLOCK_MS);
        return () => {
            run.current += 1;
            clearInterval(timer);
        };
    }, [tuneNow]);
    // Get the next program ready before this one ends, and change over on the dot.
    useEffect(() => {
        if (!program)
            return;
        let current = true;
        const until = (at) => Math.max(0, at - serverNow());
        const prepare = setTimeout(() => {
            tuneIn(program.end).then((p) => current && setUpcoming(p), (err) => console.error("Couldn't get the next program ready", err));
        }, until(program.end - (lead() + PREPARE_S) * 1000));
        const change = setTimeout(() => {
            const next = upcomingNow.current;
            if (next && next.end > serverNow()) {
                setUpcoming(null);
                setProgram(next);
            }
            else {
                tuneNow();
            }
        }, until(program.end));
        return () => {
            current = false;
            clearTimeout(prepare);
            clearTimeout(change);
        };
    }, [program, serverNow, tuneNow]);
    // How long streams take to start here, from asking to having enough to play: quick to grow, slow
    // to shrink, so one slow start makes the next ask further ahead.
    const noteStartup = useCallback((seconds) => {
        if (!(seconds > 0 && seconds < 120))
            return;
        const was = startup.current;
        startup.current = seconds > was ? (was + seconds) / 2 : was * 0.8 + seconds * 0.2;
        localStorage.setItem(STARTUP_KEY, startup.current.toFixed(1));
    }, []);
    const failed = useCallback(() => {
        const mine = run.current;
        setTrouble(true);
        setTimeout(() => run.current === mine && tuneNow(), RETRY_MS);
    }, [tuneNow]);
    // Stalled well behind (buffering, a sleeping laptop): tune in again, back to where everyone is.
    const fellBehind = useCallback(() => {
        if (Date.now() - retuned.current < RETUNE_MS)
            return;
        retuned.current = Date.now();
        tuneNow();
    }, [tuneNow]);
    // Tell the server how far off this picture is, so everyone's can be compared (?sync).
    useEffect(() => {
        const timer = setInterval(() => {
            const { drift } = meter.current;
            if (drift === null)
                return;
            fetch("/api/channel/sync", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ drift }),
            }).catch(() => { });
        }, REPORT_MS);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => localStorage.setItem(VOLUME_KEY, String(volume)), [volume]);
    // It's TV: give the system's media controls nothing to do.
    useEffect(() => {
        const session = navigator.mediaSession;
        if (!session)
            return;
        for (const action of ["pause", "seekbackward", "seekforward", "seekto", "previoustrack", "nexttrack"]) {
            try {
                session.setActionHandler(action, () => { });
            }
            catch {
                // Not every browser knows every action.
            }
        }
    }, []);
    useEffect(() => {
        if (program && navigator.mediaSession && typeof MediaMetadata === "function") {
            navigator.mediaSession.metadata = new MediaMetadata({ title: program.title, artist: program.subtitle });
        }
    }, [program]);
    // Hide the bar and the cursor while nobody is moving the mouse.
    useEffect(() => {
        let timer = setTimeout(() => setShowBar(false), IDLE_MS);
        const wake = () => {
            setShowBar(true);
            clearTimeout(timer);
            timer = setTimeout(() => setShowBar(false), IDLE_MS);
        };
        window.addEventListener("pointermove", wake);
        window.addEventListener("keydown", wake);
        return () => {
            clearTimeout(timer);
            window.removeEventListener("pointermove", wake);
            window.removeEventListener("keydown", wake);
        };
    }, []);
    const quiet = muted || needsTap || volume === 0;
    const closePanel = useCallback(() => setPanel(null), []);
    // Where this viewer's picture is, which may lag the schedule: chat messages are stamped with it.
    const sendChat = useCallback((text) => {
        const { position } = meter.current;
        return chat.send(text, program && position !== null ? { program: program.start, position } : {});
    }, [program, chat.send]);
    return (_jsxs("main", { className: `tv${showBar || panel ? "" : " tv-idle"}`, children: [[program, upcoming].map((p) => p && (_jsx(Screen, { program: p, showing: p === program, serverNow: serverNow, volume: volume, muted: muted || needsTap, meter: meter, onReady: noteStartup, onPlaying: () => setPlayingKey(p.key), onBlocked: () => setNeedsTap(true), onFailed: () => (p === program ? failed() : setUpcoming(null)), onFarBehind: fellBehind }, p.key))), (trouble || !program || playingKey !== program.key) && (_jsx("p", { className: "tv-status", role: "status", children: trouble ? "Trouble tuning in. Trying again…" : "Tuning in…" })), SHOW_SYNC && _jsx(SyncReadout, { meter: meter, rtt: rtt }), needsTap && (_jsx("button", { className: "tv-sound", onClick: () => setNeedsTap(false), children: "Turn on sound" })), _jsxs("div", { className: "tv-bar", children: [_jsx("div", { className: "tv-now", children: program && (_jsxs(_Fragment, { children: [_jsx("strong", { children: program.title }), program.subtitle && _jsx("span", { children: program.subtitle })] })) }), _jsxs("div", { className: "tv-volume", children: [_jsx("button", { onClick: () => (needsTap ? setNeedsTap(false) : setMuted(!muted)), "aria-label": quiet ? "Unmute" : "Mute", children: _jsxs("svg", { viewBox: "0 0 24 24", "aria-hidden": true, children: [_jsx("path", { fill: "currentColor", d: "M3 9v6h4l5 5V4L7 9H3z" }), quiet ? (_jsx("path", { stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", d: "M16 9l6 6M22 9l-6 6" })) : (_jsx("path", { fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", d: "M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" }))] }) }), _jsx("input", { type: "range", min: 0, max: 1, step: 0.05, value: quiet ? 0 : volume, onChange: (e) => {
                                    setVolume(Number(e.target.value));
                                    setMuted(false);
                                    setNeedsTap(false);
                                }, "aria-label": "Volume" })] }), _jsxs("button", { className: "tv-guide-button", onClick: () => setPanel(panel === "chat" ? null : "chat"), "aria-expanded": panel === "chat", children: ["Chat", chat.unseen > 0 && (_jsx("span", { className: "tv-unseen", "aria-label": `${chat.unseen} new`, children: chat.unseen > 99 ? "99+" : chat.unseen }))] }), _jsx("button", { className: "tv-guide-button", onClick: () => setPanel(panel === "schedule" ? null : "schedule"), "aria-expanded": panel === "schedule", children: "Schedule" }), _jsxs("p", { className: "tv-user", children: [user.name, " \u00B7 ", _jsx("button", { onClick: onSignOut, children: "Sign out" })] })] }), panel === "schedule" && _jsx(Guide, { onClose: closePanel }), panel === "chat" && _jsx(Chat, { messages: chat.messages, send: sendChat, onClose: closePanel })] }));
}
