/**
 * Wraps a read of the server so that everything asking for the same thing at the same moment
 * shares one request. `fresh` is for when something changed after the request under way was
 * sent: its answer may predate the change, so exactly one more follows it.
 */
export function sharedRead<K>(read: (key: K) => Promise<void>): (key: K, fresh?: boolean) => Promise<void> {
  const underWay = new Map<K, { done: Promise<void>; again: boolean }>();
  return (key, fresh = false) => {
    const current = underWay.get(key);
    if (current) {
      current.again ||= fresh;
      return current.done;
    }
    const entry = { done: Promise.resolve(), again: false };
    underWay.set(key, entry);
    entry.done = (async () => {
      try {
        do {
          entry.again = false;
          await read(key);
        } while (entry.again);
      } finally {
        underWay.delete(key);
      }
    })();
    return entry.done;
  };
}

/** Counts what is on screen, by key, so that only what someone is looking at is read again. */
export function createWatchers<K>() {
  const counts = new Map<K, number>();
  return {
    has: (key: K) => counts.has(key),
    keys: () => [...counts.keys()],
    /** To call when something starts showing `key`; returns what to call when it stops. */
    add(key: K): () => void {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return () => {
        const left = (counts.get(key) ?? 1) - 1;
        if (left > 0) counts.set(key, left);
        else counts.delete(key);
      };
    },
  };
}
