import { useEffect, useState } from "react";
import { completeSignIn, getUser, signOut, type SignInError, type User } from "./auth";
import ComingSoon from "./ComingSoon";
import SignIn from "./SignIn";

type State =
  | { kind: "loading" }
  | { kind: "locked"; error?: SignInError }
  | { kind: "home"; user: User };

async function start(): Promise<State> {
  if (window.location.pathname === "/auth/callback") {
    const result = await completeSignIn(new URLSearchParams(window.location.search));
    if ("returnTo" in result) {
      window.location.replace(result.returnTo);
      return { kind: "loading" };
    }
    window.history.replaceState(null, "", "/"); // Drop the used code from the address bar.
    return { kind: "locked", error: result.error };
  }
  try {
    const user = await getUser();
    return user ? { kind: "home", user } : { kind: "locked" };
  } catch {
    return { kind: "locked", error: "offline" };
  }
}

// Once per page load, not per mount: Discord's code only works once, and StrictMode mounts twice.
const started = start();

export default function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    started.then(setState);
  }, []);

  // If it fails the cookie is still there, so stay signed in rather than pretend otherwise.
  const onSignOut = () => signOut().then(() => setState({ kind: "locked" }), console.error);

  if (state.kind === "loading") return <main className="soon" aria-busy />;
  if (state.kind === "locked") return <SignIn error={state.error} />;
  return <ComingSoon user={state.user} onSignOut={onSignOut} />;
}
