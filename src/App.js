import { jsx as _jsx } from "react/jsx-runtime";
import { lazy, Suspense, useEffect, useState } from "react";
import { completeSignIn, getUser, signOut } from "./auth";
// Loaded after sign-in, so the sign-in page stays small.
const Player = lazy(() => import("./Player"));
import SignIn from "./SignIn";
async function start() {
    if (window.location.pathname === "/auth/callback") {
        const result = await completeSignIn();
        if ("returnTo" in result) {
            window.location.replace(result.returnTo);
            return { kind: "loading" };
        }
        window.history.replaceState(null, "", "/");
        return { kind: "locked", error: result.error };
    }
    if (window.location.search === "?error=failed") {
        window.history.replaceState(null, "", "/"); // The API couldn't reach Plex to start a sign-in.
        return { kind: "locked", error: "failed" };
    }
    try {
        const user = await getUser();
        return user ? { kind: "home", user } : { kind: "locked" };
    }
    catch {
        return { kind: "locked", error: "offline" };
    }
}
// Once per page load, not per mount: a sign-in can only be finished once, and StrictMode mounts twice.
const started = start();
export default function App() {
    const [state, setState] = useState({ kind: "loading" });
    useEffect(() => {
        started.then(setState);
    }, []);
    // If it fails the cookie is still there, so stay signed in rather than pretend otherwise.
    const onSignOut = () => signOut().then(() => setState({ kind: "locked" }), console.error);
    const loading = _jsx("main", { className: "soon", "aria-busy": true });
    if (state.kind === "loading")
        return loading;
    if (state.kind === "locked")
        return _jsx(SignIn, { error: state.error });
    return (_jsx(Suspense, { fallback: loading, children: _jsx(Player, { user: state.user, onSignOut: onSignOut }) }));
}
