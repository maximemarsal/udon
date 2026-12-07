/** A file stored by this server: its id, then its name. Nothing else of the site is taken for a file. */
const STORED = /^\/api\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/[^/?#]*)?$/i;

export function isStoredFile(url: string): boolean {
  return STORED.test(url);
}

/** Decodes what an address escaped, or keeps it as it is when it was not escaped properly. */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Accepts what a person pastes as a link and returns an address that is safe to open, or null. */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  // Files stored by this server are addressed relative to the site.
  if (text.startsWith("/api/files/")) return isStoredFile(text) ? text : null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url, window.location.origin).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Whether the address points at this very site, which must never be framed with scripts allowed. */
export function isSameSite(url: string): boolean {
  try {
    return new URL(url, window.location.origin).host === window.location.host;
  } catch {
    return true;
  }
}

interface Embed {
  src: string;
  /** Height over width, for players; null for pages that want a fixed height. */
  ratio: number | null;
}

/**
 * Turns the address of a page on a known service into the address of its embeddable player.
 * Anything else is framed as it is.
 */
export function toEmbed(url: string): Embed {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { src: url, ratio: null };
  }
  const host = parsed.hostname.replace(/^www\./, "");
  const path = parsed.pathname;

  if (host === "youtu.be" && path.length > 1) return { src: `https://www.youtube-nocookie.com/embed/${path.slice(1)}`, ratio: 9 / 16 };
  if (host === "youtube.com" || host === "m.youtube.com") {
    const id = parsed.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(path)?.[1];
    if (id) return { src: `https://www.youtube-nocookie.com/embed/${id}`, ratio: 9 / 16 };
  }
  if (host === "vimeo.com") {
    const id = /^\/(\d+)/.exec(path)?.[1];
    if (id) return { src: `https://player.vimeo.com/video/${id}`, ratio: 9 / 16 };
  }
  if (host === "loom.com") {
    const id = /^\/(?:share|embed)\/([\w-]+)/.exec(path)?.[1];
    if (id) return { src: `https://www.loom.com/embed/${id}`, ratio: 9 / 16 };
  }
  if (host === "figma.com" && /^\/(file|design|proto|board)\//.test(path)) {
    return { src: `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(url)}`, ratio: null };
  }
  if ((host === "google.com" || host.endsWith(".google.com")) && path.startsWith("/maps")) {
    if (path.startsWith("/maps/embed")) return { src: url, ratio: null };
    // The path is still escaped; the query is already read.
    const named = /^\/maps\/place\/([^/]+)/.exec(path)?.[1];
    const place = named ? safeDecode(named) : parsed.searchParams.get("q");
    if (place) return { src: `https://www.google.com/maps?q=${encodeURIComponent(place)}&output=embed`, ratio: null };
  }
  return { src: url, ratio: null };
}
