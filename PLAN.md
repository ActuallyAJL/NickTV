# NickTV — Plan

One TV channel that plays the same thing, at the same position, for everyone watching, from a
schedule generated out of a Plex library, with a live chat.

Started over in December 2026. The old library browser (Remote-Watch) is in the git history; it may
or may not come back as a second mode.

---

## Decisions

| Topic | Choice | Why |
|---|---|---|
| Language / framework | **TypeScript + React 19 + Vite**; API in plain JavaScript | Same as the home page. |
| Hosting | **One Azure Static Web App, Free plan**, API as its managed functions | $0, same origin (no CORS), one deploy. Replaced a separate Function App, plan and storage account. |
| Who gets in | Anyone who can use **the Plex server** (its owner, or shared with them), by signing in with Plex. No Microsoft or Discord login | Viewers need that access to watch anyway, so there is one list of people. NickTV stands on its own, apart from the Leisure Labs login. |
| Session | Signed HttpOnly cookie, 24 hours | No database. Someone the server is no longer shared with loses access within a day. |
| Programming | Movies and TV shows, mixed | |
| Plex server | A test server first, the owner's brother's in the end | His ("NickTV", owner 4949677) is a dedicated server with Plex Pass and Remote Access already in heavy use, so remote viewers, reach and transcoding are covered. |
| What plays | Movies and TV episodes from the server that grants access, and nothing else | Everyone who can get in has the same libraries, so whoever's visit tops up the schedule picks from what all can play. |

## Rules for the channel

- **Schedule length:** always topped up to the next **168 hours**.
- **Blocks on the hour:** programs come in blocks that start as close to the top of an hour as they
  can. A show plays enough episodes in a row to last about an hour, or two hours half the time, and
  a show under 30 minutes always plays at least two; the two aims are weighed equally, in minutes
  off either way. A movie is the one of three random movies that ends closest to the hour.
- **Marathons:** a movie picked at random that belongs to a series plays the whole series from its
  first, 1% of the time (`MARATHON_CHANCE`). It aims for 3 movies (`MARATHON_MOVIES`); each one past
  that is half as likely as the one before. Marked as a marathon in the schedule.
- **When it generates:** only when someone signs in, or when a program ends while someone is
  watching. Nothing runs while nobody is there, so no timer is needed.
- **Cold start:** with no schedule, pick something at once and start it at a random point, as if it
  had already been playing. Fill in the rest in the background. Nobody waits for the full schedule.
- **Viewers** can see the whole schedule (the next 168 hours), shown by day.
- **Admins** can edit the schedule: the Plex server's owner, plus the accounts in `ADMINS` (DrLeisure and seaman187).
- **Chat:** each message records the username, what the sender's own picture was showing, and how
  far into it, shown as `Show-S2E12@0:12:05` (`Title@1:02:05` for a movie). The picture may lag
  the schedule, so the page sends its program and position; the server checks them against the
  schedule (or uses what's on) and fills in the name and title itself. The chat is ordered by that
  moment in the program, not by who sent first.

---

## Phase 1 — Plex sign-in

- [x] New Vite + React + TypeScript project with the shared "Coming soon" page over TV static
- [x] Bicep, script and workflow for a single Static Web App
- [x] Old Function App, plan and storage account deleted
- [x] Plex sign-in, limited to people who can use one server (replaced Discord sign-in); unit-tested
- [x] A real Plex sign-in works on this machine
- [x] Deployed, with the server's address taken from Plex at each sign-in (Remote Access on, port 32400 forwarded)
- [ ] An account without access to the server is refused
- [x] Discord Azure app settings deleted

## Phase 2 — The home screen

- [x] Open as an app from the home page, on Android and iOS, like the other Leisure Labs apps.
      Sign-in already opens in the top window and returns to `https://leisurelabs.org/?app=nicktv`,
      NickTV already lets `leisurelabs.org` frame it, and the home page's frame allows autoplay and
      fullscreen. `"framed": false` is gone from the home page's `apps.json`. Still to test on both
      phones: sign-in and back, the picture starting (muted
      until a tap, as phones require), chat typing with the keyboard up, and the home bar

## Phase 3 — The schedule  ← *current*

- [x] Read movies and shows from Plex through the API, so the Plex token stays on the server
- [x] Storage account (Table Storage) for the schedule; `TABLE_STORAGE=memory` on one machine
- [x] Generate and top up by the rules above. Several viewers can trigger it at the same moment, so
      only one may win (one transaction per top-up, guarded by the tail row's ETag; checked against
      Azurite with eight at once)
- [x] "What's on now" (tune-in) and the guide (`/api/channel/guide`)
- [x] Deployed: storage account created, `TABLE_STORAGE` set
- [x] The guide on the page: a Schedule panel over the picture
- [x] Switch to the brother's server: his IDs in the vault, deployed with a new, empty `schedule`
      table; sessions name their server, so everyone signed in again
- [x] The whole schedule in the Schedule panel, not just the next 24 hours: the API sends all of it
      (168 h, a few hundred rows). Days as prominent headings that open and close; on opening, today
      is open and every other day closed
- [x] The same schedule here as in production: `SCHEDULE_STORAGE` in `api/local.settings.json`
      holds production's storage connection string (never in the repo), so only the schedule is
      shared; local chat and drift reports stay in memory, out of production's
- [x] Admins edit the schedule in the Schedule panel (Edit): take out an upcoming program, or put a
      movie, an episode or a random episode of a show in front of one; later programs move. Nothing
      starting within five minutes can change
- [ ] Add seaman187's Plex account ID to `ADMINS`, unless he is the server's owner (already an admin)
- [x] Blocks that start near the hour: runs of episodes lasting an hour or two, movies chosen to
      end near the hour (blocks start about 10 minutes off on average, a third within 5)
- [x] Marathons of a movie series, labelled in the Schedule panel, with their chance and length in
      the app settings
- [ ] Check a week of the real schedule after it has rebuilt: runs, the hour, a marathon if one comes

## Phase 4 — The synced player

- [x] A simple player first: a random movie or episode, then another when it ends; volume is the
      only control. Arriving starts partway through. Each viewer gets their own random pick
- [x] Formats browsers can't play: Plex converts everything to HLS while streaming, at 720p, and the
      player stops each conversion when it moves on (they piled up on the server and stalled it)
- [x] Play from the schedule instead, so everyone sees the same thing
- [x] Join at the live position; correct drift against the server's clock
- [x] Keep everyone in step: the clock set by the server's (quickest of five), streams asked for a
      few seconds ahead and held for their moment, the next program ready behind the current one, and
      drift corrected every second (5% faster or slower under 2.5 s, a jump within what's loaded
      beyond that, a new tune-in 10 s behind)
- [x] Measure it: each page reports its gap every 20 s; `?sync` shows everyone's
- [ ] Check how far apart viewers really are, on different devices and networks (`?sync`)
- [x] A progress bar and timer for what's on (`12:05 … 22:30`), across the top of the bar, from
      where the viewer's own picture is (by the schedule until it starts)
- [x] Tapping or clicking the page shows the bar and buttons, like moving the mouse does; a second
      tap on the picture (not the bar or a panel) hides them again, as video players do
- [x] A fullscreen button in the bar, and F on the keyboard (the Fullscreen API on the whole page, so the bar and panels
      stay usable). It works inside the home page's frame, which allows it. iPhone Safari can only
      make a bare video fullscreen, with its own pause and seek controls, so leave the button out
      there: the home-screen app is already full screen
- [ ] If that isn't close enough: one live stream for everyone, made once on the Plex server

## Phase 5 — Live chat

- [x] Messages stored with their stamps (name, what was on, how far in), filled in by the server
- [x] Asking for new messages every few seconds (3 s with the chat open, 15 s closed), as Static Web
      Apps can't hold a live connection. Costs nothing extra; Azure Web PubSub's free tier is the next
      step if it feels slow
- [x] Chat panel over the picture, with a count of new messages on its button
- [x] Deployed: the `chat` table in Azure (the API also makes it on first use)
- [x] Limit how fast one person can post: 5 in 10 s and 20 in 2 min, counted from the chat table

## Phase 6 — Pictures

- [x] A small promotional picture of what's on, in the Schedule panel and in chat (beside each
      message's stamp): the episode's own picture if Plex has one, else the season's poster, else the
      show's or movie's. Kept cheap for both Azure and Plex:
      - Plex already sends the picture addresses (`thumb`, `parentThumb`, `grandparentThumb`) with
        each item when the schedule picks it, so store the best one in the program's row: no extra
        call to Plex. Older rows have none and show no picture
      - The browser fetches each picture straight from Plex, never through Azure, at the size it is
        shown, through Plex's photo resizer (`/photo/:/transcode?width=…&height=…`), so Plex sends a
        few kilobytes, not a full poster. Pictures load only when scrolled into view, and the browser
        caches each one; programs and messages for the same episode share one picture
      - The address carries the viewer's server token, like the stream's does already

---

## Open questions (decide when we get there)

- **Between programs:** straight to the next one, or a short filler to land on round times?
- **Chat history:** keep it forever, and can admins delete messages?
