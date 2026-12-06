import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  // The shared package ships as TypeScript source, so it is bundled into the server.
  noExternal: ["@app/shared", "fractional-indexing"],
});
