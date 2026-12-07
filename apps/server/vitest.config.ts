import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each file starts a server and a database: on a busy machine that takes more than the default ten seconds.
    hookTimeout: 30_000,
  },
});
