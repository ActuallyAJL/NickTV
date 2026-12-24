import { signInUrl, type SignInError } from "./auth";

const MESSAGES: Record<SignInError, string> = {
  "no-access": "That Plex account can't use the NickTV server. Ask for it to be shared with you, or use another account.",
  expired: "That sign-in has expired. Please try again.",
  failed: "Plex sign-in didn't work. Please try again.",
  cancelled: "Sign-in was cancelled.",
  offline: "Can't reach NickTV right now. Please try again in a moment.",
  unreachable: "The NickTV server can't be reached from the internet right now. Please try again later.",
};

export default function SignIn({ error }: { error?: SignInError }) {
  return (
    <main className="soon">
      <h1>NickTV</h1>
      <p className="soon-app" role="status">
        {error ? MESSAGES[error] : "Members only."}
      </p>
      <a className="plex" href={signInUrl} target="_top">
        <svg viewBox="0 0 24 24" aria-hidden>
          <path fill="currentColor" d="M5 2h6.5L19 12l-7.5 10H5l7.5-10z" />
        </svg>
        Sign in with Plex
      </a>
    </main>
  );
}
