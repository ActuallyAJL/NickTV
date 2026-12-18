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
| Who gets in | **Both** the home page's Microsoft login (Leisure Labs tenant) **and** Discord, with membership of one Discord server | Every viewer needs a tenant account or guest invite as well as being in the server. |
| Session | Signed HttpOnly cookie, 24 hours | No database. Someone removed from the server loses access within a day. |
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

## Phase 1 — Discord sign-in  ← *current*

- [x] New Vite + React + TypeScript project with the shared "Coming soon" page over TV static
- [x] Discord sign-in, limited to members of one server; unit-tested, and run locally with Discord's
      replies faked
- [x] Bicep, script and workflow for a single Static Web App
- [ ] Old Function App, plan and storage account deleted
- [ ] Deployed, and a real Discord sign-in works (also confirms cookies pass through the Static Web App)
- [ ] An account outside the server is refused

## Phase 2 — Microsoft login and the home screen

- [ ] Require the Leisure Labs Microsoft login too. Built-in tenant-only sign-in needs the Standard
      plan (~$9/month), so do it in our own API, the same way as Discord, with its own app registration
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

- [ ] Join at the live position; correct drift against the server's clock
- [ ] Formats browsers can't play need Plex to convert them while streaming

## Phase 5 — Live chat

- [ ] Messages stored with their stamps. Static Web Apps APIs can't hold a live connection, so choose
      between Azure Web PubSub's free tier and asking for new messages every few seconds

---

## Open questions (decide when we get there)

- **Who is an admin:** a role in the Discord server?
- **Plex reach:** viewers' browsers stream from Plex itself, so the server needs an HTTPS
  `plex.direct` address, Remote Access, and enough upload speed for everyone at once. Its token would
  be visible to signed-in viewers unless the video is relayed.
- **Between programs:** straight to the next one, or a short filler to land on round times?
- **Chat history:** keep it forever, and can admins delete messages?
