import type { LinkPreview } from "@app/shared";
import type { Hono } from "hono";
import type { Deps } from "../app";
import { ApiError } from "../errors";
import { requireUser } from "./http";
import { fetchPublic } from "./outbound";

const TIMEOUT_MS = 5_000;
/** The head of a page is enough: titles and descriptions come first. */
const MAX_BYTES = 512 * 1024;
const CACHE_SIZE = 500;
const CACHE_MS = 60 * 60 * 1000;
/** Previews asked per person and per minute: a page pasted full of links stays below. */
const PER_MINUTE = 30;
const MAX_TEXT = 300;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const clean = (text: string | undefined): string | null => {
  if (!text) return null;
  const plain = decodeEntities(text).replace(/\s+/g, " ").trim();
  if (plain === "") return null;
  return plain.length > MAX_TEXT ? `${plain.slice(0, MAX_TEXT - 1)}…` : plain;
};

/** The title, description and site name a page gives of itself, from its meta tags or its title. */
export function readPreview(html: string): LinkPreview {
  const bodyAt = html.search(/<body[\s>]/i);
  const head = bodyAt > 0 ? html.slice(0, bodyAt) : html;
  const meta = new Map<string, string>();
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const attribute = (name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    const key = attribute("property") ?? attribute("name");
    const content = attribute("content");
    if (!key || !content) continue;
    const name = (key[2] ?? key[3] ?? key[4] ?? "").toLowerCase();
    if (!meta.has(name)) meta.set(name, content[2] ?? content[3] ?? content[4] ?? "");
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  return {
    title: clean(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag),
    description: clean(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description")),
    site: clean(meta.get("og:site_name")),
  };
}

export function registerPreviewRoutes(app: Hono, deps: Deps): void {
  const cache = new Map<string, { at: number; preview: LinkPreview }>();
  const asked = new Map<string, number[]>();

  /**
   * What a link shows as a card: only text, read by the server. Images would make every reader's
   * browser call the linked site, and tell it who reads the page.
   */
  app.get("/api/link-preview", async (c) => {
    const user = await requireUser(deps, c);
    const address = (c.req.query("url") ?? "").trim();
    if (address === "" || address.length > 2_000) throw new ApiError(400, "Lien invalide.");

    const known = cache.get(address);
    if (known && Date.now() - known.at < CACHE_MS) return c.json(known.preview);

    const now = Date.now();
    const recent = (asked.get(user.id) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= PER_MINUTE) throw new ApiError(429, "Trop d'aperçus demandés : réessayez dans une minute.");
    asked.set(user.id, [...recent, now]);

    const fetched = await fetchPublic(address, {
      accept: "text/html,application/xhtml+xml",
      types: /text\/html|application\/xhtml\+xml/i,
      maxBytes: MAX_BYTES,
      tooLarge: "cut",
      timeoutMs: TIMEOUT_MS,
    });
    const preview = fetched ? readPreview(fetched.body.toString("utf8")) : { title: null, description: null, site: null };
    // The oldest goes first once the cache is full: a Map keeps the order things were put in.
    cache.delete(address);
    cache.set(address, { at: now, preview });
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return c.json(preview);
  });
}
