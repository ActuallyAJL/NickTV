// The plex.tv calls sign-in needs (https://forums.plex.tv/t/authenticating-with-plex/609370), and
// the few Plex Media Server calls the channel needs.
const PLEX_TV = "https://plex.tv/api/v2";
const PRODUCT = "NickTV"; // Shown to people on Plex's sign-in page and in their device list.

/** `clientId` says which browser is asking, `token` which account. */
const plexHeaders = (clientId, token) => ({
  accept: "application/json",
  "x-plex-product": PRODUCT,
  "x-plex-client-identifier": clientId,
  ...(token && { "x-plex-token": token }),
});

async function call(fetch, url, { clientId, token, method = "GET" }) {
  const failed = (why) => new Error(`Plex ${method} ${url.split("?")[0]}: ${why}`);
  const send = () => fetch(url, { method, headers: plexHeaders(clientId, token) });
  // A connection that fails before any answer is tried once more: on some networks the first one
  // after a quiet spell times out. Safe here, as none of these calls do anything twice that matters.
  const res = await send()
    .catch(send)
    .catch((err) => {
      throw failed(err.cause?.code ?? err.message);
    });
  if (!res.ok) throw failed(res.status);
  return res.json();
}

/**
 * Starts a sign-in: the person approves it at `url`, then claimToken() picks up the result.
 *
 * Plex gives the token to anyone who knows the PIN's ID and the client ID, and PIN IDs can be
 * guessed. So the client ID must be random and known only to the browser signing in.
 */
export async function createPin(clientId, forwardUrl, fetch = globalThis.fetch) {
  const pin = await call(fetch, `${PLEX_TV}/pins?strong=true`, { clientId, method: "POST" });
  const params = new URLSearchParams({ clientID: clientId, code: pin.code, "context[device][product]": PRODUCT });
  if (forwardUrl) params.set("forwardUrl", forwardUrl);
  return { id: pin.id, url: `https://app.plex.tv/auth#?${params}` };
}

/** The account token, or null while the sign-in hasn't been approved. */
export async function claimToken(clientId, pinId, fetch = globalThis.fetch) {
  return (await call(fetch, `${PLEX_TV}/pins/${pinId}`, { clientId })).authToken;
}

export async function getAccount(clientId, token, fetch = globalThis.fetch) {
  const { id, friendlyName, username, title } = await call(fetch, `${PLEX_TV}/user`, { clientId, token });
  return { id: String(id), name: friendlyName || username || title };
}

/**
 * The Plex servers an account can use, its own and those shared with it:
 * [{ id, name, ownerId, token, url }], where `token` lets this account use that one server and
 * `url` is its address on the internet, or null when it has none (Remote Access is off).
 */
export async function getServers(clientId, token, account, fetch = globalThis.fetch) {
  // Without includeHttps, Plex lists only plain HTTP addresses, which an HTTPS page can't play from.
  const resources = await call(fetch, `${PLEX_TV}/resources?includeHttps=1`, { clientId, token });
  return resources
    .filter((r) => r.provides?.split(",").includes("server"))
    .map((r) => ({
      id: r.clientIdentifier,
      name: r.name,
      ownerId: r.owned ? account.id : String(r.ownerId),
      token: r.accessToken,
      url: internetUrl(r.connections),
      // What kinds of address it has (no addresses), to log when none is usable.
      kinds: (r.connections ?? []).map((c) => [c.protocol, c.local && "local", c.relay && "relay", c.IPv6 && "IPv6"].filter(Boolean).join(" ")),
    }));
}

// A server lists its addresses: on its own network, on the internet, and through Plex's relay. Azure
// and viewers need the internet one, over HTTPS (a *.plex.direct name). The relay is too slow for
// video, and Azure has no IPv6.
function internetUrl(connections = []) {
  const c = connections.find((c) => !c.local && !c.relay && !c.IPv6 && c.protocol === "https");
  return c?.uri ?? null;
}

// Library section types the channel plays, and the item type to pick from each: movies, and
// episodes (not whole shows).
const PLAYABLE = { movie: 1, show: 4 };

/** One random movie or episode from the libraries this token can see, or null if there are none. */
export async function pickRandomItem(server, clientId, token, fetch = globalThis.fetch, random = Math.random) {
  const get = (path) => call(fetch, `${server}${path}`, { clientId, token }).then((r) => r.MediaContainer);
  const page = (start, size) => `X-Plex-Container-Start=${start}&X-Plex-Container-Size=${size}`;

  const sections = ((await get("/library/sections")).Directory ?? []).filter((s) => PLAYABLE[s.type]);
  const counted = await Promise.all(
    sections.map(async (s) => {
      const path = `/library/sections/${s.key}/all?type=${PLAYABLE[s.type]}`;
      return { path, size: (await get(`${path}&${page(0, 0)}`)).totalSize ?? 0 };
    }),
  );

  // Every item is equally likely, whichever library it is in.
  let n = Math.floor(random() * counted.reduce((sum, s) => sum + s.size, 0));
  for (const { path, size } of counted) {
    if (n < size) return (await get(`${path}&${page(n, 1)}`)).Metadata?.[0] ?? null;
    n -= size;
  }
  return null;
}

/**
 * Asks the server to prepare a stream of `item` from `offset` seconds, converted to what browsers
 * play (HLS, H.264), and returns its address. `session` names this stream to the server.
 */
export async function startStream(server, clientId, token, { item, offset, session }, fetch = globalThis.fetch) {
  const params = new URLSearchParams({
    path: `/library/metadata/${item}`,
    mediaIndex: "0",
    partIndex: "0",
    protocol: "hls",
    fastSeek: "1",
    directPlay: "0",
    directStream: "1",
    directStreamAudio: "1",
    offset: String(offset),
    session,
    "X-Plex-Session-Identifier": session,
    "X-Plex-Platform": "Chrome", // Picks the server's profile for what a browser can play.
    "X-Plex-Product": PRODUCT,
    "X-Plex-Client-Identifier": clientId,
  });
  const transcode = `${server}/video/:/transcode/universal`;
  await call(fetch, `${transcode}/decision?${params}`, { clientId, token });
  params.set("X-Plex-Token", token); // The player fetches the stream itself, so it has to carry it.
  return `${transcode}/start.m3u8?${params}`;
}
