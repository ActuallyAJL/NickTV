// Signed, expiring tokens kept in cookies, so sign-in needs no database.
import { createHmac, timingSafeEqual } from "node:crypto";

// `kind` is part of what is signed, so one kind of token can't be passed off as another.
const signature = (kind, body, secret) => createHmac("sha256", secret).update(`${kind}.${body}`).digest("base64url");

export function createToken(kind, data, maxAge, secret) {
  const exp = Math.floor(Date.now() / 1000) + maxAge;
  const body = Buffer.from(JSON.stringify({ ...data, exp })).toString("base64url");
  return `${body}.${signature(kind, body, secret)}`;
}

/** The token's data, or null if it is missing, altered, expired or of another kind. */
export function readToken(kind, token, secret) {
  const [body, given] = (token ?? "").split(".");
  if (!body || !given) return null;
  const a = Buffer.from(given);
  const b = Buffer.from(signature(kind, body, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  return data.exp > Date.now() / 1000 ? data : null;
}

export function readCookie(request, name) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name) return value;
  }
  return null;
}

/** A cookie page scripts can't read. A maxAge of 0 deletes it. */
export const cookie = (name, value, maxAge) => ({
  name,
  value,
  maxAge,
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
});
