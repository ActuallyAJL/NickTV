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
| Plex server | A test server first, the owner's brother's in the end | |

## Rules for the channel

- **Schedule length:** always topped up to the next **168 hours**.
- **When it generates:** only when someone signs in, or when a program ends while someone is
  watching. Nothing runs while nobody is there, so no timer is needed.
- **Cold start:** with no schedule, pick something at once and start it at a random point, as if it
  had already been playing. Fill in the rest in the background. Nobody waits for the full schedule.
- **Viewers** can see the next **24 hours** and no further. The API enforces this, not the page.
- **Admins** can edit the schedule.
- **Chat:** each message records the username, what was playing, and how far into it the message
  arrived. The server fills in all three.

---

## Phase 1 — Plex sign-in  ← *current*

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

## Phase 3 — The schedule

- [ ] Read movies and shows from Plex through the API, so the Plex token stays on the server
- [ ] Storage account (Table Storage) for the schedule
- [ ] Generate and top up by the rules above. Several viewers can trigger it at the same moment, so
      only one may win
- [ ] "What's on now" and the next-24-hours guide
- [ ] Admin page to edit the schedule

## Phase 4 — The synced player

- [x] A simple player first: a random movie or episode, then another when it ends; volume is the
      only control. Arriving starts partway through. Each viewer gets their own random pick
- [x] Formats browsers can't play: Plex converts everything to HLS while streaming
- [ ] Play from the schedule instead, so everyone sees the same thing
- [ ] Join at the live position; correct drift against the server's clock

## Phase 5 — Live chat

- [ ] Messages stored with their stamps. Static Web Apps APIs can't hold a live connection, so choose
      between Azure Web PubSub's free tier and asking for new messages every few seconds

---

## Open questions (decide when we get there)

- **Who is an admin:** the Plex server's owner, plus a list of Plex accounts?
- **Plex reach:** viewers' browsers stream from Plex itself, so the server needs an HTTPS
  `plex.direct` address, Remote Access, and enough upload speed for everyone at once. Plex
  gives each person their own token for the server, so the owner's isn't exposed: the session keeps
  it and the player streams with it. Viewers may also need a Plex Pass or Remote
  Watch Pass to stream away from the server's network, unless its owner has Plex Pass.
- **Between programs:** straight to the next one, or a short filler to land on round times?
- **Chat history:** keep it forever, and can admins delete messages?
