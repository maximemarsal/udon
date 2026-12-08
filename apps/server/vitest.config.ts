import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each file starts a server and a database, and some tests start more (a restore, an upgrade): on a busy
    // machine, with every file running at once, that takes more than the default ten and five seconds.
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
