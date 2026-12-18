# NickTV

A [Leisure Labs](https://leisurelabs.org) app: one TV channel, fed from a Plex server, that plays
the same thing at the same moment for everyone watching. Members only.

For now it is a "Coming soon" page (TypeScript, React, Vite) behind Discord sign-in.
[PLAN.md](PLAN.md) has the roadmap. The earlier app, a Plex library browser called Remote-Watch, is
in the git history.

## Sign-in

Only members of one Discord server get in. The API (`api/`, Azure Functions inside the Static Web
App) exchanges Discord's one-time code, checks membership, and keeps the session in a signed,
HttpOnly cookie for 24 hours. Membership is checked again at the next sign-in.

The page itself is public and holds nothing private. Anything that is must come from an API that
checks `getUser()` in [`api/src/auth.js`](api/src/auth.js).

## Develop

One-time setup:

1. In the [Discord application](https://discord.com/developers/applications) → *OAuth2* →
   *Redirects*, add `http://localhost:4280/auth/callback`.
2. Copy `api/local.settings.json.example` to `api/local.settings.json` (git-ignored) and fill it in.
   For the server ID, turn on Discord's *Developer Mode*, right-click the server and choose
   *Copy Server ID*.
3. Install [Azure Functions Core Tools](https://learn.microsoft.com/azure/azure-functions/functions-run-local) v4, then:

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
- the local SecretStore vault `LeisureLabs` holding `NickTvDiscordClientId`,
  `NickTvDiscordClientSecret` and `NickTvDiscordGuildId` (the server ID)
- `https://nicktv.leisurelabs.org/auth/callback` in the Discord application's redirects

Code deploys from GitHub Actions ([`deploy.yml`](.github/workflows/deploy.yml)) on every push to
`main`. It signs in to Azure with OIDC, so GitHub holds no credentials.
