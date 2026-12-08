import { BackupError } from "./backup";
import { backupCommand, CommandError, disableTwoFactorCommand, resetPasswordCommand, restoreCommand } from "./cli";
import { loadConfig } from "./config";
import { NewerDatabaseError } from "./db";
import { DataDirInUseError } from "./local";
import { startServer } from "./server";

const USAGE = `Udon

  udon                              démarre le serveur
  udon backup [fichier | -]         sauvegarde tout (base et fichiers), même serveur en marche
  udon restore <fichier | -> [--replace]
                                    restaure une sauvegarde dans une base vide, serveur arrêté
  udon reset-password <e-mail>      affiche un lien pour choisir un nouveau mot de passe
  udon disable-2fa <e-mail>         désactive la double authentification d'un compte

Réglages : variables d'environnement (voir .env.example).`;

const [command, ...rest] = process.argv.slice(2).filter((argument, index, all) => argument !== "--port" && all[index - 1] !== "--port");
const config = loadConfig();

if (command === "backup" || command === "restore" || command === "reset-password" || command === "disable-2fa") {
  try {
    if (command === "backup") await backupCommand(config, rest[0]);
    else if (command === "reset-password") await resetPasswordCommand(config, rest[0]);
    else if (command === "disable-2fa") await disableTwoFactorCommand(config, rest[0]);
    else await restoreCommand(config, rest.find((argument) => argument !== "--replace"), rest.includes("--replace"));
    process.exit(0);
  } catch (error) {
    const known = error instanceof BackupError || error instanceof CommandError || error instanceof NewerDatabaseError || error instanceof DataDirInUseError;
    process.stderr.write(`${known ? error.message : String(error instanceof Error ? (error.stack ?? error) : error)}\n`);
    process.exit(1);
  }
}
if (command !== undefined) {
  process.stderr.write(`${command === "help" || command === "--help" ? "" : `Commande inconnue : ${command}\n\n`}${USAGE}\n`);
  process.exit(command === "help" || command === "--help" ? 0 : 1);
}

const server = await startServer(config).catch((error: unknown) => {
  if (!(error instanceof NewerDatabaseError) && !(error instanceof DataDirInUseError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});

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
