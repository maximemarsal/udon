// Builds the application and serves it as in production, on an embedded database created afresh
// for each run in `e2e/.data`. Playwright starts it and stops it.
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const data = path.join(here, ".data");

if (!process.env.E2E_SKIP_BUILD) {
  const build = spawnSync("pnpm", ["build"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
rmSync(data, { recursive: true, force: true });

const server = spawn(process.execPath, [path.join(root, "apps/server/dist/index.js")], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, DATA_DIR: data, PORT: process.env.PORT ?? "4173", APP_URL: "" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
