# Atelier (nom provisoire)

Un espace de travail documents + bases de données, collaboratif en temps réel, 100 % libre
et déployable en une commande. Pensé pour les très petites entreprises : pas de version payante,
pas de fonctions verrouillées.

> État : socle fonctionnel (phase 0). Voir [docs/ROADMAP.md](docs/ROADMAP.md) pour ce qui est
> fait et ce qui reste, et [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) pour les choix techniques.

## Ce qui marche aujourd'hui

- Comptes e-mail + mot de passe, création de l'espace au premier lancement, invitations par lien
- Pages imbriquées, icônes, corbeille avec restauration
- Éditeur de blocs : titres, listes, tâches, citation, code, séparateur, liens, menu « / »,
  raccourcis Markdown
- Écriture à plusieurs en direct, avec curseurs nommés et présence
- Bases de données en vue table : 14 types de propriétés, tri, colonnes redimensionnables,
  navigation au clavier, chaque ligne est aussi une page
- Modifications des tables diffusées en direct à tous les membres

## Lancer en local

Il faut Node 22 ou plus récent et pnpm 9.

```bash
pnpm install
```

```bash
pnpm dev
```

Ouvrez http://localhost:5173. Rien d'autre à installer : sans configuration, la base de données
est embarquée et stockée dans `apps/server/data`.

## Déployer

Avec Docker, base Postgres incluse :

```bash
docker compose up -d
```

L'application écoute sur le port 3000. Un seul conteneur suffit aussi, avec la base embarquée,
pour un essai ou une très petite équipe :

```bash
docker build -t atelier . && docker run -d -p 3000:3000 -v atelier-data:/data atelier
```

Sans Docker :

```bash
pnpm install && pnpm build && pnpm start
```

### Réglages

Tous sont optionnels.

| Variable       | Rôle                                                              | Par défaut            |
| -------------- | ----------------------------------------------------------------- | --------------------- |
| `DATABASE_URL` | Postgres à utiliser. Sans elle, une base embarquée est créée.     | base embarquée        |
| `PORT`         | Port HTTP.                                                        | `3000`                |
| `APP_URL`      | Adresse publique, derrière un nom de domaine.                     | déduite de la requête |
| `DATA_DIR`     | Dossier des données (base embarquée, secret de session).          | `./data`              |
| `APP_SECRET`   | Secret de session. Sans lui, il est généré dans `DATA_DIR/secret`. | généré                |

Derrière un proxy (Caddy, Nginx, Traefik), laissez passer les WebSockets sur `/api/sync`
et `/api/collab`.

## Développer

```bash
pnpm typecheck
```

```bash
pnpm test
```

Les tests du serveur démarrent un vrai serveur avec une base en mémoire et font dialoguer
deux utilisateurs. Pour les jouer sur un Postgres réel, définissez `TEST_DATABASE_URL`.

| Dossier           | Contenu                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| `packages/shared` | Modèle de données, opérations, réducteur, moteur de vues (client + serveur) |
| `apps/server`     | API, comptes, journal de changements, synchronisation, collaboration texte |
| `apps/web`        | Interface : éditeur, bases de données, barre latérale                      |

## Licence

AGPL-3.0. Tout le code est sous cette licence, sans exception ni édition « entreprise ».
