import Hls from "hls.js/light"; // Plain HLS only: no DRM, subtitles tracks or ads.
import { useEffect, useRef, useState, type MutableRefObject } from "react";

/** What's on: times in ms by the server's clock (`now` was its time when it answered), and a
 * stream that starts `offset` seconds into the program, and the address that ends it on the server.
 * `asked` is when this page asked for it, by this browser's clock. */
export type Program = {
  title: string;
  subtitle: string;
  start: number;
  end: number;
  offset: number;
  now: number;
  url: string;
  stop: string;
  asked: number;
};

/** Where the picture on screen is: seconds into its program, and how far ahead of the schedule it
 * is (behind is negative). Null until it starts. */
export type Meter = { position: number | null; drift: number | null; rate: number };

// Tells Plex to stop converting a stream nobody is watching any more, or each tune-in would leave
// one running on the server. Plex doesn't let this page read the answer, and it needn't.
const stopStream = (p: Program) => fetch(p.stop, { mode: "no-cors", keepalive: true }).catch(() => {});
// A stream let go of is stopped a moment later, unless it's loaded again at once (React mounts
// everything twice in development), so the second load doesn't find it stopped.
const stopping = new Map<string, ReturnType<typeof setTimeout>>();
const letGo = (p: Program) => {
  clearTimeout(stopping.get(p.stop));
  stopping.set(p.stop, setTimeout(() => (stopping.delete(p.stop), stopStream(p)), 100));
};
const keep = (p: Program) => {
  clearTimeout(stopping.get(p.stop));
  stopping.delete(p.stop);
};

const CHECK_MS = 1000; // How often to compare the picture with the schedule.
const SETTLED_S = 0.1; // Closer than this is in step.
const NUDGE_S = 2.5; // Up to this far off, play a little faster or slower (unnoticeable)...
const GAIN = 0.1; // ...by a tenth of the gap per second...
const NUDGE = 0.05; // ...but by no more than 5%. Further off, jump, if that part has loaded...
const SEEK_LEAD_S = 0.3; // (a jump takes a moment, so land this much further on)
const FAR_S = 10; // ...and this far behind with nothing loaded to jump to, tune in again.
const STUCK_MS = 20_000; // No picture this long after its moment: give up on that stream.

/**
 * One stream in a video element. Its timeline is the whole program (Plex lists the file from 0:00
 * and says where to start), so the video's time is the position in the program. Browsers load
 * nothing until asked to play, so it starts playing
 * at once, muted and hidden, and stops at the first picture, back at the start: that's "ready".
 * While it isn't `showing` it waits like that behind the one that is, so the next program can start
 * on time. Once showing, it plays for real at the moment the schedule says (`start + offset`), then
 * keeps to the schedule: a touch faster or slower to close a small gap, and a jump within what it
 * has loaded to close a big one.
 */
export default function Screen({
  program,
  showing,
  serverNow,
  volume,
  muted,
  meter,
  onReady,
  onPlaying,
  onBlocked,
  onFailed,
  onFarBehind,
}: {
  program: Program;
  showing: boolean;
  serverNow: () => number;
  volume: number;
  muted: boolean;
  meter: MutableRefObject<Meter>;
  onReady: (seconds: number) => void; // How long it took from asking to the first picture.
  onPlaying: () => void;
  onBlocked: () => void; // The browser refused to play with sound.
  onFailed: () => void;
  onFarBehind: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const live = useRef(false); // On screen, and its moment has come.
  const holding = useRef(false); // Paused on purpose: ready and waiting, or ahead of the schedule.
  const ready = useRef(false); // Has shown a picture, live or not.
  const [playing, setPlaying] = useState(false); // Live, with a picture.
  const playingNow = useRef(false);
  playingNow.current = playing;
  const calls = useRef({ onReady, onPlaying, onBlocked, onFailed, onFarBehind });
  calls.current = { onReady, onPlaying, onBlocked, onFailed, onFarBehind };
  const sound = useRef({ volume, muted });
  sound.current = { volume, muted };

  const hear = (el: HTMLVideoElement) => {
    el.volume = sound.current.volume;
    el.muted = sound.current.muted || !live.current;
  };
  const play = () => {
    const el = video.current;
    if (!el) return;
    hear(el);
    el.play().catch((err) => {
      if (err.name !== "NotAllowedError") return; // A stream problem, which "error" handles.
      // Autoplay with sound was refused: play muted, and the page offers to turn it on.
      if (live.current) calls.current.onBlocked();
      el.muted = true;
      el.play().catch(console.error);
    });
  };

  // Load the stream and get it ready. It ends on the Plex server when this goes.
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    keep(program);
    const leave = () => stopStream(program); // When the tab closes.
    window.addEventListener("pagehide", leave);
    const cleanUp = () => {
      window.removeEventListener("pagehide", leave);
      letGo(program);
    };

    // The browser's own HLS comes first (Safari, Chrome and Edge): Plex only lets its own pages
    // and localhost read its streams, and a video element needs no such permission. hls.js does,
    // so it only works here on this machine, and is left for browsers without HLS (Firefox).
    if (el.canPlayType("application/vnd.apple.mpegurl") || !Hls.isSupported()) {
      const onError = () => {
        console.error("Stream failed", el.error);
        calls.current.onFailed();
      };
      el.addEventListener("error", onError);
      el.src = program.url;
      el.currentTime = program.offset; // Chrome ignores the playlist's own "start here".
      play();
      return () => {
        el.removeEventListener("error", onError);
        el.removeAttribute("src");
        el.load();
        cleanUp();
      };
    }
    const hls = new Hls({ startPosition: program.offset });
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;
      console.error("Stream failed", data);
      hls.destroy();
      calls.current.onFailed();
    });
    hls.loadSource(program.url);
    hls.attachMedia(el);
    hls.on(Hls.Events.MANIFEST_PARSED, play);
    return () => {
      hls.destroy();
      cleanUp();
    };
  }, [program]);

  // Once on screen: wait for the scheduled moment of the first picture, then play for real.
  useEffect(() => {
    if (!showing) return;
    const wait = Math.max(0, program.start + program.offset * 1000 - serverNow());
    const timer = setTimeout(() => {
      live.current = true;
      holding.current = false;
      play();
    }, wait);
    const stuck = setTimeout(() => !playingNow.current && calls.current.onFailed(), wait + STUCK_MS);
    return () => {
      clearTimeout(timer);
      clearTimeout(stuck);
    };
  }, [showing, program, serverNow]);

  // Keep to the schedule.
  useEffect(() => {
    const el = video.current;
    if (!el || !showing) return;
    const loaded = (from: number, to: number) => {
      for (let i = 0; i < el.buffered.length; i++) {
        if (el.buffered.start(i) <= from && to <= el.buffered.end(i)) return true;
      }
      return false;
    };
    meter.current = { position: null, drift: null, rate: 1 };
    let hold: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (!live.current || !playingNow.current || (el.paused && !holding.current)) return;
      const position = el.currentTime;
      const drift = position - (serverNow() - program.start) / 1000;
      meter.current = { position, drift, rate: el.playbackRate };
      if (holding.current || el.seeking || el.ended) return;

      const gap = Math.abs(drift);
      if (gap < SETTLED_S) {
        el.playbackRate = 1;
      } else if (gap <= NUDGE_S) {
        el.playbackRate = Math.min(1 + NUDGE, Math.max(1 - NUDGE, 1 - drift * GAIN));
      } else if (drift < 0) {
        const to = el.currentTime - drift + SEEK_LEAD_S;
        if (loaded(to, to + 1)) {
          el.currentTime = to;
          el.playbackRate = 1;
        } else if (drift < -FAR_S) {
          calls.current.onFarBehind();
        } else {
          el.playbackRate = 1 + NUDGE;
        }
      } else {
        const to = el.currentTime - drift;
        if (loaded(to, to + 1)) {
          el.currentTime = to;
          el.playbackRate = 1;
        } else {
          // Ahead with nothing loaded behind: wait for everyone to catch up.
          holding.current = true;
          el.pause();
          hold = setTimeout(() => {
            holding.current = false;
            play();
          }, drift * 1000);
        }
      }
    };
    const timer = setInterval(check, CHECK_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(hold);
    };
  }, [showing, program, serverNow, meter]);

  useEffect(() => {
    const el = video.current;
    if (el) hear(el);
  }, [volume, muted]);

  return (
    <video
      ref={video}
      className={`tv-picture${showing && playing ? "" : " tv-picture-waiting"}`}
      playsInline
      disablePictureInPicture
      onLoadedMetadata={(e) => {
        // In case a browser started at 0:00 after all: everything before the offset is empty.
        if (e.currentTarget.currentTime < program.offset - 5) e.currentTarget.currentTime = program.offset;
      }}
      onPlaying={(e) => {
        const el = e.currentTarget;
        if (!ready.current) {
          ready.current = true;
          calls.current.onReady((Date.now() - program.asked) / 1000);
        }
        if (!live.current) {
          // Ready: wait at the start until its moment.
          if (holding.current) return;
          holding.current = true;
          el.pause();
          el.currentTime = program.offset;
          return;
        }
        if (playing) return;
        setPlaying(true);
        calls.current.onPlaying();
      }}
      // It's TV: undo any pause (media keys, headphones) except its own.
      onPause={(e) => live.current && !holding.current && !e.currentTarget.ended && e.currentTarget.play().catch(() => {})}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
