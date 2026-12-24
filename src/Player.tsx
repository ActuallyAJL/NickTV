import Hls from "hls.js/light"; // Plain HLS only: no DRM, subtitles tracks or ads.
import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "./auth";

type Program = { title: string; subtitle: string; duration: number; url: string };

const VOLUME_KEY = "nicktv-volume";
const RETRY_MS = 5000;
const IDLE_MS = 3000;

async function tuneIn(join: boolean): Promise<Program> {
  const res = await fetch(`/api/channel/tune-in${join ? "?join" : ""}`, { cache: "no-store" });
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

  // Each mount gets its own run number, so a retry left over from an earlier mount (React mounts
  // twice in development) stops instead of tuning in alongside the new one.
  const run = useRef(0);
  const next = useCallback((join: boolean) => {
    const mine = run.current;
    tuneIn(join).then(
      (p) => {
        if (run.current !== mine) return;
        setTrouble(false);
        setProgram(p);
      },
      (err) => {
        console.error(err);
        if (run.current !== mine) return;
        setTrouble(true);
        setTimeout(() => run.current === mine && next(join), RETRY_MS);
      },
    );
  }, []);

  useEffect(() => {
    run.current += 1;
    next(true);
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
    const failed = (why: unknown) => {
      console.error("Stream failed", why);
      setTrouble(true);
      setTimeout(() => run.current === mine && next(false), RETRY_MS);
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
    return () => hls.destroy();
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

  return (
    <main className={`tv${showBar ? "" : " tv-idle"}`}>
      <video
        ref={video}
        className="tv-picture"
        playsInline
        disablePictureInPicture
        onPause={(e) => !e.currentTarget.ended && e.currentTarget.play().catch(() => {})}
        onEnded={() => next(false)}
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
        <p className="tv-user">
          {user.name} · <button onClick={onSignOut}>Sign out</button>
        </p>
      </div>
    </main>
  );
}
