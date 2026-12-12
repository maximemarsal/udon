# Contribuer à Udon

*(English version: [CONTRIBUTING.md](CONTRIBUTING.md).)*

Merci de votre intérêt. Udon est un espace de travail libre (AGPL-3.0) pour les très petites entreprises :
toute contribution doit rester utilisable par elles sans configuration ni service payant.

## Mettre en place

Il faut Node 22 ou plus récent et pnpm 9.

```bash
pnpm install
```

```bash
pnpm dev
```

L'interface est sur http://localhost:5173, le serveur sur le port 3000. Sans `DATABASE_URL`, une base
Postgres embarquée est créée dans `apps/server/data` : rien d'autre à installer.

## Avant d'ouvrir une demande de fusion

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm test:e2e
```

- Les tests du serveur tournent sur la base embarquée. Pour les jouer sur un vrai Postgres, définissez
  `TEST_DATABASE_URL` (une base vide par fichier de test).
- Les tests de bout en bout (`e2e/`) construisent l'application, la lancent sur une base vierge et y
  font travailler deux personnes dans deux fenêtres. La première fois,
  `pnpm --filter @app/e2e exec playwright install chromium` ; ou, sans rien télécharger, avec le Chrome
  de la machine : `E2E_CHANNEL=chrome pnpm test:e2e`.
- Une correction vient avec le test qui l'aurait détectée. Pour une règle de sécurité, vérifiez que le test
  échoue quand la règle est retirée.

## Comment le code est organisé

Voir [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). En résumé :

- `packages/shared` : le modèle et le réducteur. Une opération n'a qu'une définition, exécutée par le
  navigateur (affichage immédiat) et par le serveur (qui fait foi). Toute nouvelle opération passe par là.
- `apps/server` : API, synchronisation, permissions, fichiers, recherche. Les permissions se décident
  uniquement côté serveur, dans `permissions.ts` et `store.ts` ; le navigateur ne fait qu'adapter l'interface.
- `apps/web` : l'interface React.

## Conventions

- TypeScript strict, sans `any`. Suivez le style des fichiers voisins ; le projet n'utilise pas de formateur.
- Les commentaires disent pourquoi, pas quoi, en anglais dans le code.
- Les textes de l'interface sont écrits en français dans le code, entre `t("…")`, et traduits en anglais
  dans `apps/web/src/i18n/en.ts`. Un test vérifie que chaque texte a sa traduction et que chacune sert.
  Les messages d'erreur du serveur suivent la même règle.
- Un changement de schéma passe par une migration Drizzle (`pnpm --filter @app/server db:generate`),
  jamais par une modification d'une migration déjà publiée : les instances existantes doivent se mettre à jour
  sans perte.
- Pas de nouvelle dépendance pour ce que quelques dizaines de lignes font bien. Toute dépendance doit être
  sous une licence compatible avec l'AGPL-3.0.

## Signaler une faille

Ne l'ouvrez pas en ticket public : utilisez le [signalement privé](SECURITY.md). Décrivez comment la
reproduire ; nous répondons avant de publier quoi que ce soit.

## Licence

En contribuant, vous acceptez que votre contribution soit publiée sous la licence AGPL-3.0, comme le reste
du projet.
