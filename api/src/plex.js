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

/**
 * Up to `count` different random movies and episodes from the libraries this token can see, each
 * with a duration. Every item is equally likely, whichever library it is in.
 */
export async function pickRandomItems(server, clientId, token, count, fetch = globalThis.fetch, random = Math.random) {
  const get = (path) => call(fetch, `${server}${path}`, { clientId, token }).then((r) => r.MediaContainer);
  const page = (start, size) => `X-Plex-Container-Start=${start}&X-Plex-Container-Size=${size}`;

  const sections = ((await get("/library/sections")).Directory ?? []).filter((s) => PLAYABLE[s.type]);
  const counted = await Promise.all(
    sections.map(async (s) => {
      const path = `/library/sections/${s.key}/all?type=${PLAYABLE[s.type]}`;
      return { path, size: (await get(`${path}&${page(0, 0)}`)).totalSize ?? 0 };
    }),
  );
  const total = counted.reduce((sum, s) => sum + s.size, 0);

  // Distinct positions across all libraries (a repeat moves on to the next free one), then each
  // one's item, a few at a time.
  const picks = new Set();
  while (picks.size < Math.min(count, total)) {
    let n = Math.floor(random() * total);
    while (picks.has(n)) n = (n + 1) % total;
    picks.add(n);
  }
  const at = (n) => {
    for (const { path, size } of counted) {
      if (n < size) return `${path}&${page(n, 1)}`;
      n -= size;
    }
  };
  const items = [];
  const queue = [...picks];
  const worker = async () => {
    while (queue.length) items.push((await get(at(queue.shift()))).Metadata?.[0]);
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return items.filter((item) => item?.duration > 0);
}

const metadata = (fetch, server, clientId, token, path) =>
  call(fetch, `${server}${path}`, { clientId, token }).then((r) => r.MediaContainer ?? {});

/** All of an episode's show's episodes, in order (season by season), each with a duration. */
export async function showEpisodes(server, clientId, token, episode, fetch = globalThis.fetch) {
  const show = String(episode.grandparentRatingKey ?? "");
  if (!/^\d+$/.test(show)) return [episode];
  const found = await metadata(fetch, server, clientId, token, `/library/metadata/${show}/allLeaves`);
  return (found.Metadata ?? []).filter((e) => e.type === "episode" && e.duration > 0);
}

/**
 * The series a movie belongs to, as { title, movies } with its movies in the collection's own
 * order (release order, unless the server's owner set another), or null. A series is a Plex
 * collection of two or more movies that isn't a smart one (those are lists like "Recently added").
 * In several, one at random.
 */
export async function movieSeries(server, clientId, token, movie, fetch = globalThis.fetch, random = Math.random) {
  const get = (path) => metadata(fetch, server, clientId, token, path);
  const full = await get(`/library/metadata/${movie.ratingKey}`);
  const tags = new Set((full.Metadata?.[0]?.Collection ?? []).map((c) => c.tag));
  const section = full.librarySectionID ?? full.Metadata?.[0]?.librarySectionID;
  if (!tags.size || !section) return null;
  const collections = ((await get(`/library/sections/${section}/collections`)).Metadata ?? []).filter(
    (c) => tags.has(c.title) && !Number(c.smart) && Number(c.childCount ?? 2) >= 2,
  );
  if (!collections.length) return null;
  const chosen = collections[Math.floor(random() * collections.length)];
  const movies = ((await get(`/library/collections/${chosen.ratingKey}/children`)).Metadata ?? []).filter(
    (m) => m.type === "movie" && m.duration > 0,
  );
  return movies.length >= 2 ? { title: chosen.title, movies } : null;
}

// Pictures: the browser fetches them from the server itself (never through Azure), made small by
// Plex's photo resizer, at one size everywhere so each is fetched once and then cached. 128×72 is
// twice the size shown, for sharp screens; minSize fills the box, and the page crops what's over.
const PICTURE = { width: "128", height: "72", minSize: "1", upscale: "1" };

/** The start of a picture's address: add the picture's path, URL-encoded. */
export function picturesAt(server, token) {
  return `${server}/photo/:/transcode?${new URLSearchParams({ ...PICTURE, "X-Plex-Token": token })}&url=`;
}

// What the server converts to when it has to (it does for HEVC, which browsers' HLS can't play):
// 720p keeps the conversion light for the server and the stream light on its upload.
const STREAM_QUALITY = { videoResolution: "1280x720", maxVideoBitrate: "4000", videoQuality: "100" };

/**
 * Asks the server to prepare a stream of `item` from `offset` seconds, converted to what browsers
 * play (HLS, H.264), and returns its address. `session` names this stream to the server.
 *
 * The stream's timeline is the whole file: its playlist lists it from 0:00 (empty up to the offset)
 * and says to start at the offset, so a time in the stream is the same time in the program. Chrome
 * ignores that "start here", so the player sets its starting time itself.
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
    ...STREAM_QUALITY,
    session,
    "X-Plex-Session-Identifier": session,
    "X-Plex-Platform": "Chrome", // Picks the server's profile for what a browser can play.
    "X-Plex-Product": PRODUCT,
    "X-Plex-Client-Identifier": clientId,
  });
  const transcode = `${server}/video/:/transcode/universal`;
  await call(fetch, `${transcode}/decision?${params}`, { clientId, token });
  params.set("X-Plex-Token", token); // The player fetches the stream itself, so it has to carry it.
  const done = new URLSearchParams({ session, "X-Plex-Client-Identifier": clientId, "X-Plex-Token": token });
  // `stop` ends the server's conversion when the player moves on, so they don't pile up.
  return { url: `${transcode}/start.m3u8?${params}`, stop: `${transcode}/stop?${done}` };
}

// What admins can put on: movies and episodes, or a show for a random episode of it.
const SEARCHED = new Set(["movie", "show", "episode"]);

/** How an item is shown to admins choosing one: { key, type, title, subtitle, picture }. */
function choice(item) {
  const episode = item.type === "episode";
  return {
    key: String(item.ratingKey),
    type: item.type,
    title: episode ? item.grandparentTitle : item.title,
    subtitle: episode
      ? `S${item.parentIndex} · E${item.index} · ${item.title}`
      : item.type === "show"
        ? "A random episode"
        : item.year
          ? String(item.year)
          : "",
    picture: item.thumb || item.parentThumb || item.grandparentThumb || "",
  };
}

/** Movies, shows and episodes on the server matching `query`, best first, for admins. */
export async function searchItems(server, clientId, token, query, fetch = globalThis.fetch) {
  const params = new URLSearchParams({ query, limit: "10", includeCollections: "0" });
  const found = (await call(fetch, `${server}/hubs/search?${params}`, { clientId, token })).MediaContainer;
  return (found?.Hub ?? [])
    .filter((hub) => SEARCHED.has(hub.type))
    .flatMap((hub) => hub.Metadata ?? [])
    .filter((item) => SEARCHED.has(item.type))
    .map(choice);
}

/**
 * The movie or episode with this key, ready for the schedule (with a duration), or null. A show's
 * key gives one of its episodes at random.
 */
export async function getItem(server, clientId, token, key, fetch = globalThis.fetch, random = Math.random) {
  if (!/^\d+$/.test(key)) return null; // Plex keys are numbers; anything else isn't one of ours.
  const get = (path) => call(fetch, `${server}${path}`, { clientId, token }).then((r) => r.MediaContainer?.Metadata ?? []);
  let [item] = await get(`/library/metadata/${key}`);
  if (item?.type === "show") {
    const episodes = (await get(`/library/metadata/${key}/allLeaves`)).filter((e) => e.duration > 0);
    item = episodes[Math.floor(random() * episodes.length)];
  }
  return (item?.type === "movie" || item?.type === "episode") && item.duration > 0 ? item : null;
}
