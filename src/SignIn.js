import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { signInUrl } from "./auth";
const MESSAGES = {
    "no-access": "That Plex account can't use the NickTV server. Ask for it to be shared with you, or use another account.",
    expired: "That sign-in has expired. Please try again.",
    failed: "Plex sign-in didn't work. Please try again.",
    cancelled: "Sign-in was cancelled.",
    offline: "Can't reach NickTV right now. Please try again in a moment.",
    unreachable: "The NickTV server can't be reached from the internet right now. Please try again later.",
};
export default function SignIn({ error }) {
    return (_jsxs("main", { className: "soon", children: [_jsx("h1", { children: "NickTV" }), _jsx("p", { className: "soon-app", role: "status", children: error ? MESSAGES[error] : "Members only." }), _jsxs("a", { className: "plex", href: signInUrl, target: "_top", children: [_jsx("svg", { viewBox: "0 0 24 24", "aria-hidden": true, children: _jsx("path", { fill: "currentColor", d: "M5 2h6.5L19 12l-7.5 10H5l7.5-10z" }) }), "Sign in with Plex"] })] }));
}
