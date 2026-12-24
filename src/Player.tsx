import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { User } from "./auth";
import Chat, { useChat } from "./Chat";
import { measureClock } from "./clock";
import Guide from "./Guide";
import Screen, { type Meter, type Program } from "./Screen";
import SyncReadout from "./SyncReadout";
import { clockOf } from "./time";

type Tuned = Program & { key: number };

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
async function tuneIn(at: number): Promise<Tuned> {
  const asked = Date.now();
  const res = await fetch(`/api/channel/tune-in?at=${Math.round(at)}`, { cache: "no-store" });
  if (res.status === 401) location.reload(); // The session ended: back to the sign-in page.
  if (!res.ok) throw new Error(`/api/channel/tune-in: ${res.status}`);
  return { ...(await res.json()), asked, key: ++keys };
}

function savedVolume(): number {
  const saved = Number(localStorage.getItem(VOLUME_KEY) ?? "1");
  return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
}

function savedStartup(): number {
  const saved = Number(localStorage.getItem(STARTUP_KEY));
  return Number.isFinite(saved) && saved > 0 ? saved : 10;
}

// Fullscreen for the whole page, so the bar and panels still work. iPad Safari has only the
// prefixed version; iPhone Safari has neither (only a bare video, with its own pause and seek), so
// the button isn't shown there.
type Prefixed = { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
const doc = document as Document & Prefixed;
const canFullscreen = Boolean(document.fullscreenEnabled || doc.webkitFullscreenEnabled);
const isFullscreen = () => Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
function toggleFullscreen() {
  if (isFullscreen()) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else doc.webkitExitFullscreen?.();
    return;
  }
  const page = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (page.requestFullscreen) page.requestFullscreen().catch(() => {});
  else page.webkitRequestFullscreen?.();
}

/** How far into what's on this viewer's picture is, as a bar and "12:05 / 22:30". By the schedule
 * until the picture starts. */
function Progress({ program, meter, serverNow }: { program: Program; meter: MutableRefObject<Meter>; serverNow: () => number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const length = (program.end - program.start) / 1000;
  const at = Math.min(length, Math.max(0, meter.current.position ?? (serverNow() - program.start) / 1000));
  return (
    <div className="tv-progress">
      <span>{clockOf(at)}</span>
      <div
        className="tv-progress-track"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(at)}
        aria-valuetext={`${clockOf(at)} of ${clockOf(length)}`}
      >
        <div style={{ width: `${(at / length) * 100}%` }} />
      </div>
      <span>{clockOf(length)}</span>
    </div>
  );
}

/**
 * The channel, like a TV: it plays whatever is on, and the only control is the volume. No pause,
 * no seeking, no skipping. The static shows through whenever there is no picture.
 *
 * Everyone sees the same moment: the clock is set by the server's; each stream is asked for a few
 * seconds ahead (as long as one usually takes to start, here) and held until its moment; the next
 * program gets ready behind the current one; and each Screen keeps its picture to the schedule.
 */
export default function Player({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [program, setProgram] = useState<Tuned | null>(null); // On screen.
  const [upcoming, setUpcoming] = useState<Tuned | null>(null); // Getting ready behind it.
  const [playingKey, setPlayingKey] = useState<number | null>(null); // The one showing a picture.
  const [trouble, setTrouble] = useState(false);
  const [volume, setVolume] = useState(savedVolume);
  const [muted, setMuted] = useState(false);
  const [needsTap, setNeedsTap] = useState(false); // The browser blocked sound until a click.
  const [showBar, setShowBar] = useState(true);
  const [panel, setPanel] = useState<"schedule" | "chat" | null>(null); // One at a time.
  const [rtt, setRtt] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(isFullscreen);
  const chat = useChat(panel === "chat");

  // Each mount gets its own run number, so a retry left over from an earlier mount (React mounts
  // twice in development) stops instead of tuning in alongside the new one.
  const run = useRef(0);
  // One tune-in at a time per mount (a failure and falling behind can coincide): the run asking.
  const asking = useRef<number | null>(null);
  const skew = useRef(0); // The server's clock minus this one's.
  const clockSet = useRef(false);
  const startup = useRef(savedStartup());
  const retuned = useRef(0); // When it last tuned in again for falling behind.
  const meter = useRef<Meter>({ position: null, drift: null, rate: 1 });
  const upcomingNow = useRef<Tuned | null>(null);
  upcomingNow.current = upcoming;

  const serverNow = useCallback(() => Date.now() + skew.current, []);
  const lead = () => Math.min(LATEST_S, Math.max(SOONEST_S, startup.current + MARGIN_S));

  // Tune in to what's on a few seconds from now, so the stream is ready by then.
  const tuneNow = useCallback(() => {
    const mine = run.current;
    if (asking.current === mine) return;
    asking.current = mine;
    const done = () => asking.current === mine && (asking.current = null);
    tuneIn(serverNow() + lead() * 1000).then(
      (p) => {
        done();
        if (run.current !== mine) return;
        if (!clockSet.current) skew.current = p.now - p.asked; // Until the clock is set properly.
        setTrouble(false);
        setUpcoming(null);
        setProgram(p);
      },
      (err) => {
        done();
        console.error(err);
        if (run.current !== mine) return;
        setTrouble(true);
        setTimeout(() => run.current === mine && tuneNow(), RETRY_MS);
      },
    );
  }, [serverNow]);

  // Set the clock by the server's, then tune in; set it again now and then.
  useEffect(() => {
    run.current += 1;
    const mine = run.current;
    const setClock = () =>
      measureClock().then((c) => {
        if (!c || run.current !== mine) return;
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
    if (!program) return;
    let current = true;
    const until = (at: number) => Math.max(0, at - serverNow());
    const prepare = setTimeout(() => {
      tuneIn(program.end).then(
        (p) => current && setUpcoming(p),
        (err) => console.error("Couldn't get the next program ready", err),
      );
    }, until(program.end - (lead() + PREPARE_S) * 1000));
    const change = setTimeout(() => {
      const next = upcomingNow.current;
      if (next && next.end > serverNow()) {
        setUpcoming(null);
        setProgram(next);
      } else {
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
  const noteStartup = useCallback((seconds: number) => {
    if (!(seconds > 0 && seconds < 120)) return;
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
    if (Date.now() - retuned.current < RETUNE_MS) return;
    retuned.current = Date.now();
    tuneNow();
  }, [tuneNow]);

  // Tell the server how far off this picture is, so everyone's can be compared (?sync).
  useEffect(() => {
    const timer = setInterval(() => {
      const { drift } = meter.current;
      if (drift === null) return;
      fetch("/api/channel/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ drift }),
      }).catch(() => {});
    }, REPORT_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => localStorage.setItem(VOLUME_KEY, String(volume)), [volume]);

  // Fullscreen: the button, F on the keyboard, and Escape or the system's own way out.
  useEffect(() => {
    const changed = () => setFullscreen(isFullscreen());
    const key = (e: KeyboardEvent) => {
      if ((e.key === "f" || e.key === "F") && !(e.target instanceof Element && e.target.closest("input, textarea")) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        toggleFullscreen();
      }
    };
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
      window.removeEventListener("keydown", key);
    };
  }, []);

  // It's TV: give the system's media controls nothing to do.
  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    for (const action of ["pause", "seekbackward", "seekforward", "seekto", "previoustrack", "nexttrack"] as const) {
      try {
        session.setActionHandler(action, () => {});
      } catch {
        // Not every browser knows every action.
      }
    }
  }, []);
  useEffect(() => {
    if (program && navigator.mediaSession && typeof MediaMetadata === "function") {
      navigator.mediaSession.metadata = new MediaMetadata({ title: program.title, artist: program.subtitle });
    }
  }, [program]);

  // Hide the bar and the cursor while nobody is moving the mouse, tapping or typing. A tap on the
  // picture itself (not the bar or a panel) with the bar up hides it again, as video players do.
  const barShown = useRef(showBar);
  barShown.current = showBar;
  useEffect(() => {
    let timer = setTimeout(() => setShowBar(false), IDLE_MS);
    let hidAt = 0; // A finger moves a little during a tap: that mustn't bring the bar straight back.
    const wake = () => {
      if (Date.now() - hidAt < 500) return;
      setShowBar(true);
      clearTimeout(timer);
      timer = setTimeout(() => setShowBar(false), IDLE_MS);
    };
    const tap = (e: PointerEvent) => {
      const onPicture = e.target instanceof Element && !e.target.closest(".tv-bar, .tv-panel, button, input");
      if (onPicture && barShown.current && e.pointerType !== "mouse") {
        clearTimeout(timer);
        hidAt = Date.now();
        setShowBar(false);
      } else {
        hidAt = 0;
        wake();
      }
    };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", tap);
    window.addEventListener("keydown", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", tap);
      window.removeEventListener("keydown", wake);
    };
  }, []);

  const quiet = muted || needsTap || volume === 0;
  const closePanel = useCallback(() => setPanel(null), []);

  // Where this viewer's picture is, which may lag the schedule: chat messages are stamped with it.
  const sendChat = useCallback(
    (text: string) => {
      const { position } = meter.current;
      return chat.send(text, program && position !== null ? { program: program.start, position } : {});
    },
    [program, chat.send],
  );

  return (
    <main className={`tv${showBar || panel ? "" : " tv-idle"}`}>
      {/* The upcoming one is always the newer, so it comes second and nothing moves at a change. */}
      {[program, upcoming].map(
        (p) =>
          p && (
            <Screen
              key={p.key}
              program={p}
              showing={p === program}
              serverNow={serverNow}
              volume={volume}
              muted={muted || needsTap}
              meter={meter}
              onReady={noteStartup}
              onPlaying={() => setPlayingKey(p.key)}
              onBlocked={() => setNeedsTap(true)}
              onFailed={() => (p === program ? failed() : setUpcoming(null))}
              onFarBehind={fellBehind}
            />
          ),
      )}

      {(trouble || !program || playingKey !== program.key) && (
        <p className="tv-status" role="status">
          {trouble ? "Trouble tuning in. Trying again…" : "Tuning in…"}
        </p>
      )}

      {SHOW_SYNC && <SyncReadout meter={meter} rtt={rtt} />}

      {needsTap && (
        <button className="tv-sound" onClick={() => setNeedsTap(false)}>
          Turn on sound
        </button>
      )}

      <div className="tv-bar">
        {program && <Progress program={program} meter={meter} serverNow={serverNow} />}
        <div className="tv-now">
          {program && (
            <>
              <strong>{program.title}</strong>
              {program.subtitle && <span>{program.subtitle}</span>}
            </>
          )}
        </div>
        <div className="tv-volume">
          <button
            onClick={() => (needsTap ? setNeedsTap(false) : setMuted(!muted))}
            aria-label={quiet ? "Unmute" : "Mute"}
          >
            <svg viewBox="0 0 24 24" aria-hidden>
              <path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3z" />
              {quiet ? (
                <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M16 9l6 6M22 9l-6 6" />
              ) : (
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"
                />
              )}
            </svg>
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={quiet ? 0 : volume}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              setMuted(false);
              setNeedsTap(false);
            }}
            aria-label="Volume"
          />
        </div>
        <button
          className="tv-guide-button"
          onClick={() => setPanel(panel === "chat" ? null : "chat")}
          aria-expanded={panel === "chat"}
        >
          Chat
          {chat.unseen > 0 && (
            <span className="tv-unseen" aria-label={`${chat.unseen} new`}>
              {chat.unseen > 99 ? "99+" : chat.unseen}
            </span>
          )}
        </button>
        <button
          className="tv-guide-button"
          onClick={() => setPanel(panel === "schedule" ? null : "schedule")}
          aria-expanded={panel === "schedule"}
        >
          Schedule
        </button>
        {canFullscreen && (
          <button
            className="tv-icon-button"
            onClick={toggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
            title={fullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)"}
          >
            <svg viewBox="0 0 24 24" aria-hidden>
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                d={
                  fullscreen
                    ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"
                    : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
                }
              />
            </svg>
          </button>
        )}
        <p className="tv-user">
          {user.name} · <button onClick={onSignOut}>Sign out</button>
        </p>
      </div>

      {panel === "schedule" && <Guide onClose={closePanel} />}
      {panel === "chat" && <Chat messages={chat.messages} pictures={chat.pictures} send={sendChat} onClose={closePanel} />}
    </main>
  );
}
