/** A small picture of a program, straight from the Plex server: `pictures` is the start of the
 * address (from the API), `path` the picture's path there. It loads only when scrolled into view,
 * and hides itself if the server has none. */
export default function Picture({ pictures, path }: { pictures: string | null; path: string | undefined }) {
  if (!pictures || !path) return <span className="tv-picture-small" aria-hidden />;
  return (
    <img
      className="tv-picture-small"
      src={pictures + encodeURIComponent(path)}
      alt=""
      loading="lazy"
      decoding="async"
      onError={(e) => (e.currentTarget.style.visibility = "hidden")}
    />
  );
}
