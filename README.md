# NickTV

A [Leisure Labs](https://leisurelabs.org) app: one TV channel, fed from a Plex server, that plays
the same thing at the same moment for everyone watching. Members only.

It plays a shared schedule of movies and episodes from the server, with only a volume control (no
pause, seeking or skipping), a Schedule panel for the week ahead, and a chat (TypeScript, React,
Vite, behind Plex sign-in).
[PLAN.md](PLAN.md) has the roadmap. The earlier app, a Plex library browser called Remote-Watch, is
in the git history.

## Sign-in

Only people who can use one Plex server get in: its owner, and anyone it is shared with. The API
(`api/`, Azure Functions inside the Static Web App) starts a Plex sign-in, asks Plex which servers
the account can use, and keeps the session in a signed, HttpOnly cookie for 24 hours. Access is
checked again at the next sign-in. The account's Plex token is never stored. The session keeps
only the person's token for this one server, which their player needs.

To switch servers, change `PLEX_SERVER_ID` and `PLEX_OWNER_ID`.

## Playing

Everyone watches one schedule, at the same point. It lives in Table Storage
([`api/src/schedule.js`](api/src/schedule.js)): one row per program, back to back. It is made in
blocks ([`api/src/lineup.js`](api/src/lineup.js)), each from a random movie or episode (every one
equally likely):

- **A show** plays several episodes in a row, in order from the one picked: as many as make the
  block last closest to an hour (or two hours, half the time) and end closest to the top of an hour,
  the minutes off each added together. A show under half an hour always plays at least two.
- **A movie** plays alone, but it is the one of three random movies that ends closest to the hour.
- **A marathon:** a movie in a series (a Plex collection of movies that isn't a smart one) now and
  then brings the whole series from its first movie instead: the first three, then each one after
  that half as likely as the last. `MARATHON_CHANCE` (a percentage, default 1) and
  `MARATHON_MOVIES` (default 3) set them. The Schedule panel marks marathons.

Movies can't be cut, so blocks don't all start on the hour: about ten minutes off on average (the
show after a movie pulls it back). It is only made while someone watches: each
`/api/channel/tune-in` (arriving, or a program ending) tops it up to a week ahead, adding only what
the gap needs. Viewers arriving together can't make two schedules: each top-up is one transaction
that only succeeds if nobody else's got there first. With nothing on (the first visit, or after a
week with nobody watching), it starts partway through something, as if it had been on for a while.

Tune-in returns what's on, when it started and ends, and the address of an HLS stream of it from the
right point. The browser streams straight from Plex, with its own HLS player (Safari, Chrome, Edge):
the video never passes through Azure. Plex converts what browsers can't play (HEVC, for one) to 720p,
to spare the server and its upload, and the player tells Plex to stop each stream when it moves on.

### Keeping everyone in step

- **One clock.** The page sets its clock by the server's (`/api/clock`, asked five times, keeping
  the quickest answer) and again every 10 minutes.
- **Starting on time.** Plex takes several seconds to start a stream, so the page asks for one a few
  seconds ahead (`tune-in?at=`, as long as streams usually take to start in that browser, plus 2 s),
  gets it going muted and hidden, stops it at the first picture, and plays it at its moment. The next
  program is got ready the same way behind the current one, so the change happens on the dot.
- **Staying on time.** Every second the page compares the picture with the schedule: under 0.1 s is
  in step; up to 2.5 s off it plays up to 5% faster or slower; further behind, it jumps ahead within
  what it has loaded, and if that isn't enough and it's 10 s behind, it tunes in again (at most once
  a minute). A stream that shows nothing 20 s after its moment is given up and tuned in again.
- **Measuring.** Each page reports its gap every 20 s (`POST /api/channel/sync`, a `viewers` table).
  Add `?sync` to the address to see yours, its speed, the clock's uncertainty and everyone else's.

What it can't see: Plex may start a stream at the nearest keyframe rather than the exact second
asked for (when it copies the video rather than converting it), which would put everyone on that
stream a little off without the page knowing.

The **Schedule** button shows the whole schedule, a week (`/api/channel/guide`), by day: today open,
the other days closed until tapped. Programs and chat messages show a small picture of what was on
(the episode's own, else its season's or show's poster), which the browser fetches straight from
Plex at 128×72 through Plex's photo resizer: the schedule keeps only each picture's path, which Plex
sends with the item anyway, so pictures cost Azure nothing and Plex a few kilobytes each.

**Admins** (the Plex server's owner, plus the Plex account IDs in the `ADMINS` app setting) see an
**Edit** button there. They can take out an upcoming program or put a movie, an episode, or a show
(a random episode of it) in front of one, searching the server's libraries; later programs move up
or back so the schedule stays back to back. What's on and anything starting within five minutes
are locked, as viewers' pages may already be getting it ready. `deployAzure.ps1 -Admins <ids>`
sets the list (or `NickTvAdmins` in the vault), and `-MarathonChance` and `-MarathonMovies` the
marathon settings; an account's ID is in the chat table's `userId`
once it has posted.

The server must be reachable from both the API and every viewer: turn on **Remote Access** in the
server's settings. Each sign-in asks Plex for the server's current HTTPS address on the internet
(a `*.plex.direct` name), so a changing home IP address is fine; someone signed in before a change
has to sign in again. Plex's relay is never used: it is too slow for video. Firefox has no HLS of
its own and Plex won't let other sites' scripts read its streams, so Firefox can't play it.

## Chat

`POST /api/chat` stores a message in the `chat` table, stamped `Show-S2E12@12:05` (`Movie@1:02:05` past the hour) with where the
sender's own picture was, which can lag the schedule. The page sends its program and position; the
server takes them only if they fit the schedule, else uses what's on, and adds the name and title
itself. Messages are ordered by that moment in the program, not by who sent first. Static Web Apps' functions can't keep a connection open, so the page asks
`GET /api/chat?since=…` for new messages every 3 seconds while the chat is open and every 15
while it's closed (for the count on its button), and not at all in a hidden tab. Arriving shows the
last 50 messages from the past 6 hours. Messages are kept; nothing deletes them yet.

The page itself is public and holds nothing private. Anything that is must come from an API that
checks `getUser()` in [`api/src/auth.js`](api/src/auth.js).

## Develop

One-time setup:

1. Copy `api/local.settings.json.example` to `api/local.settings.json` (git-ignored) and fill it in.
   `npm run plex-ids` asks you to sign in to Plex, then prints the IDs of every server you can use.
   `PLEX_URL` is optional and replaces the server's address: `http://127.0.0.1:32400` for a server
   on this machine. `SCHEDULE_STORAGE` is optional too: production's storage connection string
   (`az storage account show-connection-string -n stnicktvprod`) plays production's schedule here,
   while chat stays in memory.
2. Install [Azure Functions Core Tools](https://learn.microsoft.com/azure/azure-functions/functions-run-local) v4, then:

```powershell
npm install
npm install --prefix api
```

Then, in two terminals, and open http://localhost:4280:

```powershell
npm run api
```

```powershell
npm start
```

`npm test` runs the API tests.

## Deploy

URL: https://nicktv.leisurelabs.org

Hosted on one Azure Static Web App (Free plan), site and API together, defined in
[`infra/main.bicep`](infra/main.bicep).

```powershell
./scripts/deployAzure.ps1   # infrastructure, app settings and GitHub sign-in IDs
```

The script runs on its own; the Leisure Labs root deployment (`leisureLabsDeployment` repo,
checked out next to this one) deploys the same Bicep along with every other app. It needs:

- the Azure CLI signed in to the `Leisure_Labs` subscription as an Owner, and the GitHub CLI signed in
- the shared `leisurelabs.org` DNS zone
- the local SecretStore vault `LeisureLabs` holding `NickTvPlexServerId` and `NickTvPlexOwnerId`
- Remote Access on in the Plex server's settings

Code deploys from GitHub Actions ([`deploy.yml`](.github/workflows/deploy.yml)) on every push to
`main`. It signs in to Azure with OIDC, so GitHub holds no credentials.
