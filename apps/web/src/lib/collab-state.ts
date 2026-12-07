/**
 * What the whole application knows about page bodies. It is kept apart from `collab.ts`, which
 * brings the editing library with it and is loaded only with the editor.
 */

/** Set while a page is read through its public link: it stands in for the session. */
let publicToken: string | null = null;

/** Makes page bodies open with a public link instead of the session cookie, or back with `null`. */
export function setPublicToken(token: string | null): void {
  publicToken = token;
}

/** What a connection to a page body presents to the server. */
export function collabToken(): string {
  return publicToken ? `public:${publicToken}` : "session";
}

const closers = new Set<() => void>();

/** Registers something to close when the session ends. Returns how to withdraw it once closed otherwise. */
export function onCollabClose(close: () => void): () => void {
  closers.add(close);
  return () => closers.delete(close);
}

/** Closes every page body that is open: the person signed out, or changed workspace. */
export function closeCollab(): void {
  for (const close of [...closers]) close();
}

const CARET_COLORS = ["#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];

export function colorOf(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index++) hash = (hash * 31 + id.charCodeAt(index)) | 0;
  return CARET_COLORS[Math.abs(hash) % CARET_COLORS.length]!;
}
