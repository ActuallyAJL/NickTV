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
- **When it generates:** only when someone signs in, or when a program ends while someone is
  watching. Nothing runs while nobody is there, so no timer is needed.
- **Cold start:** with no schedule, pick something at once and start it at a random point, as if it
  had already been playing. Fill in the rest in the background. Nobody waits for the full schedule.
- **Viewers** can see the next **24 hours** and no further. The API enforces this, not the page.
- **Admins** can edit the schedule.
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
- [ ] Discord application and its vault entries deleted

## Phase 2 — The home screen

- [ ] NickTV in the home page's app view: sign-in already opens in the top window and returns to
      `https://leisurelabs.org/?app=nicktv`. Once live, remove `"framed": false` in the home page's
      `apps.json` and test on a phone

## Phase 3 — The schedule  ← *current*

- [x] Read movies and shows from Plex through the API, so the Plex token stays on the server
- [x] Storage account (Table Storage) for the schedule; `TABLE_STORAGE=memory` on one machine
- [x] Generate and top up by the rules above. Several viewers can trigger it at the same moment, so
      only one may win (one transaction per top-up, guarded by the tail row's ETag; checked against
      Azurite with eight at once)
- [x] "What's on now" (tune-in) and the next-24-hours guide (`/api/channel/guide`, API only)
- [x] Deployed: storage account created, `TABLE_STORAGE` set
- [x] The guide on the page: a Schedule panel over the picture
- [x] Switch to the brother's server: his IDs in the vault, deployed with a new, empty `schedule`
      table; sessions name their server, so everyone signed in again
- [ ] Admin page to edit the schedule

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
- [ ] If that isn't close enough: one live stream for everyone, made once on the Plex server

## Phase 5 — Live chat

- [x] Messages stored with their stamps (name, what was on, how far in), filled in by the server
- [x] Asking for new messages every few seconds (3 s with the chat open, 15 s closed), as Static Web
      Apps can't hold a live connection. Costs nothing extra; Azure Web PubSub's free tier is the next
      step if it feels slow
- [x] Chat panel over the picture, with a count of new messages on its button
- [x] Deployed: the `chat` table in Azure (the API also makes it on first use)
- [ ] Limit how fast one person can post

---

## Open questions (decide when we get there)

- **Who is an admin:** the Plex server's owner, plus a list of Plex accounts?
- **Between programs:** straight to the next one, or a short filler to land on round times?
- **Chat history:** keep it forever, and can admins delete messages?
