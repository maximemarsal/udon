import { loadConfig } from "./config";
import { startServer } from "./server";

const config = loadConfig();
const server = await startServer(config);

console.log(`Serveur prêt sur http://localhost:${server.port}`);
console.log(
  server.databaseKind === "embedded"
    ? `Base embarquée dans ${config.dataDir} (définissez DATABASE_URL pour utiliser Postgres).`
    : "Connecté à Postgres.",
);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    server
      .close()
      .catch((error) => console.error(error))
      .finally(() => process.exit(0));
  });
}
