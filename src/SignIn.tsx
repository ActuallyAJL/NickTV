import { signInUrl, type SignInError } from "./auth";

const MESSAGES: Record<SignInError, string> = {
  "not-member": "That Discord account isn't in the NickTV server. Ask for an invite, or use another account.",
  expired: "That sign-in has expired. Please try again.",
  failed: "Discord sign-in didn't work. Please try again.",
  cancelled: "Sign-in was cancelled.",
  offline: "Can't reach NickTV right now. Please try again in a moment.",
};

export default function SignIn({ error }: { error?: SignInError }) {
  return (
    <main className="soon">
      <h1>NickTV</h1>
      <p className="soon-app" role="status">
        {error ? MESSAGES[error] : "Members only."}
      </p>
      <a className="discord" href={signInUrl(error === "not-member")} target="_top">
        <svg viewBox="0 0 24 24" aria-hidden>
          <path
            fill="currentColor"
            d="M20.317 4.369A19.79 19.79 0 0 0 15.885 3c-.2.358-.43.84-.59 1.222a18.27 18.27 0 0 0-5.59 0A12.6 12.6 0 0 0 9.106 3a19.74 19.74 0 0 0-4.435 1.369C1.864 8.59 1.1 12.7 1.482 16.75a19.9 19.9 0 0 0 6.073 3.078c.49-.668.927-1.377 1.304-2.122-.717-.27-1.404-.603-2.053-.997.172-.126.34-.258.502-.394 3.96 1.853 8.24 1.853 12.152 0 .164.14.332.272.502.394-.65.394-1.34.728-2.057.998.377.744.813 1.453 1.304 2.12a19.86 19.86 0 0 0 6.075-3.077c.448-4.694-.766-8.766-3.21-12.382ZM8.02 14.331c-1.183 0-2.156-1.085-2.156-2.419 0-1.333.952-2.418 2.156-2.418 1.21 0 2.178 1.094 2.157 2.418 0 1.334-.953 2.419-2.157 2.419Zm7.962 0c-1.183 0-2.156-1.085-2.156-2.419 0-1.333.952-2.418 2.156-2.418 1.21 0 2.178 1.094 2.157 2.418 0 1.334-.946 2.419-2.157 2.419Z"
          />
        </svg>
        Sign in with Discord
      </a>
    </main>
  );
}
