import Hls from "hls.js/light"; // Plain HLS only: no DRM, subtitles tracks or ads.
import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "./auth";
import Chat, { useChat } from "./Chat";
import Guide from "./Guide";

/** What's on: times in ms by the server's clock (`now` was its time when it answered), and a
 * stream that starts `offset` seconds into the program, and the address that ends it on the server. */
type Program = {
  title: string;
  subtitle: string;
  start: number;
  end: number;
  offset: number;
  now: number;
  url: string;
  stop: string;
};

// Tells Plex to stop converting a stream nobody is watching any more, or each tune-in would leave
// one running on the server. Plex doesn't let this page read the answer, and it needn't.
const stopStream = (p: Program) => fetch(p.stop, { mode: "no-cors", keepalive: true }).catch(() => {});

const VOLUME_KEY = "nicktv-volume";
const RETRY_MS = 5000;
const IDLE_MS = 3000;
const CHECK_MS = 5000; // How often to compare the picture with the schedule.
const BEHIND_S = 10; // Falling this much further behind (buffering, a sleeping laptop) tunes in again...
const RETUNE_MS = 60_000; // ...but not more often than this.
const LATE_MS = 30_000; // Moves on this long after the scheduled end if the stream hasn't ended.

async function tuneIn(): Promise<Program> {
  const res = await fetch("/api/channel/tune-in", { cache: "no-store" });
  if (res.status === 401) location.reload(); // The session ended: back to the sign-in page.
  if (!res.ok) throw new Error(`/api/channel/tune-in: ${res.status}`);
  return res.json();
}

function savedVolume(): number {
  const saved = Number(localStorage.getItem(VOLUME_KEY) ?? "1");
  return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
}

/**
 * The channel, like a TV: it plays whatever is on, and the only control is the volume. No pause,
 * no seeking, no skipping. The static shows through whenever there is no picture.
 */
export default function Player({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [program, setProgram] = useState<Program | null>(null);
  const [trouble, setTrouble] = useState(false);
  const [volume, setVolume] = useState(savedVolume);
  const [muted, setMuted] = useState(false);
  const [needsTap, setNeedsTap] = useState(false); // The browser blocked sound until a click.
  const [showBar, setShowBar] = useState(true);
  const [panel, setPanel] = useState<"schedule" | "chat" | null>(null); // One at a time.
  const chat = useChat(panel === "chat");

  // Each mount gets its own run number, so a retry left over from an earlier mount (React mounts
  // twice in development) stops instead of tuning in alongside the new one.
  const run = useRef(0);
  // One tune-in at a time per mount (a program's end and "ended" can coincide): the run asking.
  const asking = useRef<number | null>(null);
  const skew = useRef(0); // The server's clock minus this one's.
  const retuned = useRef(0); // When it last tuned in again for falling behind.
  const first = useRef<number | null>(null); // The picture's time when this program started showing.
  const next = useCallback(() => {
    const mine = run.current;
    if (asking.current === mine) return;
    asking.current = mine;
    const done = () => asking.current === mine && (asking.current = null);
    tuneIn().then(
      (p) => {
        done();
        if (run.current !== mine) return;
        skew.current = p.now - Date.now();
        setTrouble(false);
        setProgram(p);
      },
      (err) => {
        done();
        console.error(err);
        if (run.current !== mine) return;
        setTrouble(true);
        setTimeout(() => run.current === mine && next(), RETRY_MS);
      },
    );
  }, []);

  useEffect(() => {
    run.current += 1;
    next();
    return () => {
      run.current += 1;
    };
  }, [next]);

  // Load each program into the video element and start it.
  useEffect(() => {
    const el = video.current;
    if (!el || !program) return;
    const start = () =>
      el.play().catch((err) => {
        if (err.name !== "NotAllowedError") return; // A stream problem, which "error" handles.
        // Autoplay with sound was refused: play muted, and offer to turn it on.
        el.muted = true;
        setNeedsTap(true);
        el.play().catch(console.error);
      });

    const mine = run.current;
    const leave = () => stopStream(program); // Also when the tab closes.
    window.addEventListener("pagehide", leave);
    const failed = (why: unknown) => {
      console.error("Stream failed", why);
      setTrouble(true);
      setTimeout(() => run.current === mine && next(), RETRY_MS);
    };

    // The browser's own HLS comes first (Safari, Chrome and Edge): Plex only lets its own pages
    // and localhost read its streams, and a video element needs no such permission. hls.js does,
    // so it only works here on this machine, and is left for browsers without HLS (Firefox).
    if (el.canPlayType("application/vnd.apple.mpegurl") || !Hls.isSupported()) {
      const onError = () => failed(el.error);
      el.addEventListener("error", onError);
      el.src = program.url;
      start();
      return () => {
        el.removeEventListener("error", onError);
        el.removeAttribute("src");
        el.load();
        window.removeEventListener("pagehide", leave);
        leave();
      };
    }
    const hls = new Hls();
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;
      hls.destroy();
      failed(data);
    });
    hls.loadSource(program.url);
    hls.attachMedia(el);
    hls.on(Hls.Events.MANIFEST_PARSED, start);
    return () => {
      hls.destroy();
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [program, next]);

  // Keep to the schedule. A stream starts a few seconds behind everyone (Plex has to start
  // converting it), so it moves on when its stream ends, which keeps the end of every program, or
  // soon after the scheduled end if it doesn't. If the picture then falls well behind where it
  // started, it has stalled: tune in again, back to where everyone is.
  useEffect(() => {
    const el = video.current;
    if (!el || !program) return;
    const serverNow = () => Date.now() + skew.current;
    const ends = setTimeout(next, Math.max(0, program.end + LATE_MS - serverNow()));

    first.current = null; // Counts from where the picture starts, as the stream may not begin at 0.
    let late = 0; // How far behind the schedule it was when it started, in seconds.
    const behind = () => (serverNow() - program.start) / 1000 - (program.offset + (el.currentTime - (first.current ?? 0)));
    const started = () => {
      if (first.current !== null) return;
      first.current = el.currentTime;
      late = behind();
    };
    el.addEventListener("playing", started);
    const check = setInterval(() => {
      if (first.current === null) return;
      if (behind() - late > BEHIND_S && Date.now() - retuned.current > RETUNE_MS) {
        retuned.current = Date.now();
        next();
      }
    }, CHECK_MS);
    return () => {
      clearTimeout(ends);
      clearInterval(check);
      el.removeEventListener("playing", started);
    };
  }, [program, next]);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted || needsTap;
    localStorage.setItem(VOLUME_KEY, String(volume));
  }, [volume, muted, needsTap]);

  // It's TV: undo any pause (media keys, headphones, picture-in-picture), and give the system's
  // media controls nothing to do.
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
  const sendChat = useCallback(
    (text: string) => {
      const el = video.current;
      const showing = program && el && first.current !== null;
      return chat.send(text, showing ? { program: program.start, position: program.offset + el.currentTime - first.current! } : {});
    },
    [program, chat.send],
  );

  return (
    <main className={`tv${showBar || panel ? "" : " tv-idle"}`}>
      <video
        ref={video}
        className="tv-picture"
        playsInline
        disablePictureInPicture
        onPause={(e) => !e.currentTarget.ended && e.currentTarget.play().catch(() => {})}
        onEnded={next}
        onContextMenu={(e) => e.preventDefault()}
      />

      {(trouble || !program) && (
        <p className="tv-status" role="status">
          {trouble ? "Trouble tuning in. Trying again…" : "Tuning in…"}
        </p>
      )}

      {needsTap && (
        <button className="tv-sound" onClick={() => setNeedsTap(false)}>
          Turn on sound
        </button>
      )}

      <div className="tv-bar">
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
        <p className="tv-user">
          {user.name} · <button onClick={onSignOut}>Sign out</button>
        </p>
      </div>

      {panel === "schedule" && <Guide onClose={closePanel} />}
      {panel === "chat" && <Chat messages={chat.messages} send={sendChat} onClose={closePanel} />}
    </main>
  );
}
