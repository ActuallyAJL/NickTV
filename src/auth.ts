// Sign-in lives in the API (api/src/auth.js), which keeps the session in an HttpOnly cookie.
// The browser only asks who is signed in and passes Discord's one-time code along.

export type User = {
  id: string;
  name: string;
};

/** Why a sign-in didn't work. The first three come from the API. */
export type SignInError = "not-member" | "expired" | "failed" | "cancelled" | "offline";

/** True when running inside the Leisure Labs home screen's app view. */
const framed = window.parent !== window;

/**
 * Discord refuses to be framed, so sign-in always runs in the top window (target="_top").
 * `launcher` makes it return to the home screen afterwards; `switch` makes Discord ask
 * first instead of reusing the last account without a word.
 */
export function signInUrl(switchAccount: boolean): string {
  const params = new URLSearchParams();
  if (framed) params.set("launcher", "1");
  if (switchAccount) params.set("switch", "1");
  return `/api/auth/login?${params}`;
}

/** The signed-in user, or null. Throws when the API can't be reached. */
export async function getUser(): Promise<User | null> {
  const res = await fetch("/api/me", { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/me: ${res.status}`);
  return ((await res.json()) as { user: User | null }).user;
}

/** Finishes a sign-in on /auth/callback, where Discord sends people back to. */
export async function completeSignIn(query: URLSearchParams): Promise<{ returnTo: string } | { error: SignInError }> {
  const code = query.get("code");
  if (!code) return { error: query.get("error") === "access_denied" ? "cancelled" : "failed" };
  try {
    const res = await fetch("/api/auth/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, state: query.get("state") }),
    });
    const body = (await res.json()) as { returnTo?: string; error?: SignInError };
    return body.returnTo ? { returnTo: body.returnTo } : { error: body.error ?? "failed" };
  } catch {
    return { error: "offline" };
  }
}

export async function signOut(): Promise<void> {
  const res = await fetch("/api/auth/logout", { method: "POST" });
  if (!res.ok) throw new Error(`/api/auth/logout: ${res.status}`);
}
