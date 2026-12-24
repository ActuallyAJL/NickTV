// Sign-in lives in the API (api/src/auth.js), which keeps the session in an HttpOnly cookie.
// The browser only asks who is signed in, and says when Plex has sent someone back.

export type User = {
  id: string;
  name: string;
};

/** Why a sign-in didn't work. All but the last come from the API. */
export type SignInError = "no-access" | "expired" | "failed" | "cancelled" | "offline" | "unreachable";

/** True when running inside the Leisure Labs home screen's app view. */
const framed = window.parent !== window;

/**
 * Plex signs people in on its own page, so this always opens in the top window (target="_top").
 * `launcher` makes it return to the home screen afterwards.
 */
export const signInUrl = framed ? "/api/auth/login?launcher=1" : "/api/auth/login";

/** The signed-in user, or null. Throws when the API can't be reached. */
export async function getUser(): Promise<User | null> {
  const res = await fetch("/api/me", { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/me: ${res.status}`);
  return ((await res.json()) as { user: User | null }).user;
}

/** Finishes a sign-in on /auth/callback, where Plex sends people back to. */
export async function completeSignIn(): Promise<{ returnTo: string } | { error: SignInError }> {
  try {
    const res = await fetch("/api/auth/complete", { method: "POST" });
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
