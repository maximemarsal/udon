type Handler = (payload: Record<string, unknown>) => void;

const handlers = new Map<string, Set<Handler>>();

/**
 * Server events that are not record changes ("comments", "notifications"…). They only say that
 * something changed; the listener fetches what it needs.
 */
export function onServerEvent(name: string, handler: Handler): () => void {
  let set = handlers.get(name);
  if (!set) handlers.set(name, (set = new Set()));
  set.add(handler);
  return () => void set.delete(handler);
}

export function dispatchServerEvent(name: string, payload: Record<string, unknown>): void {
  for (const handler of handlers.get(name) ?? []) handler(payload);
}
