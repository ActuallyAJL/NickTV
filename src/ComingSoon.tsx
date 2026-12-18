import type { User } from "./auth";

const APP_NAME = "NickTV";
const HOME_URL = "https://leisurelabs.org";

/** Placeholder page, shown to signed-in members until the channel replaces it. */
export default function ComingSoon({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  return (
    <main className="soon">
      <h1>Coming soon</h1>
      <p className="soon-app">{APP_NAME} isn't ready yet.</p>
      <a className="soon-home" href={HOME_URL}>
        Back to Leisure Labs
      </a>
      <p className="soon-user">
        Signed in as {user.name} · <button onClick={onSignOut}>Sign out</button>
      </p>
    </main>
  );
}
