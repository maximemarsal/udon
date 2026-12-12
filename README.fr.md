# Udon

*(English version: [README.md](README.md).)*

**L'alternative à Notion entièrement open source, à héberger soi-même.** Pas d'édition payante, pas de limite
d'utilisateurs, pas de clé de licence.

<img src="docs/images/page.png" alt="Une page Udon avec une base de données et le curseur d'une autre personne" width="900">

Un espace de travail documents + bases de données, collaboratif en temps réel, 100 % libre
et déployable en une commande. Pensé pour les très petites entreprises : pas de version payante,
pas de fonctions verrouillées.

> État : l'éditeur, les bases de données, la collaboration et les permissions sont en place.
> Voir [docs/ROADMAP.md](docs/ROADMAP.md) pour ce qui est fait, vérifié, et ce qui reste, et
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) pour les choix techniques.

## Ce qui marche aujourd'hui

- **Pages** : imbriquées, icône et couverture, déplaçables dans la barre latérale, duplication, corbeille,
  historique des versions, recherche plein texte, favoris, pages récentes, rétroliens, export en Markdown,
  HTML ou PDF et impression, galerie de modèles (modèles proposés et pages de l'espace), pleine largeur,
  petit texte, police et verrouillage, rappels sur les dates
- **Éditeur de blocs** : titres, listes, tâches, encadrés, blocs dépliants, colonnes, tableaux, code coloré,
  équations, images et fichiers, signets, intégrations, sous-pages, table des matières, mentions,
  blocs synchronisés entre pages ; menu « / », poignée de bloc, sélection de plusieurs blocs,
  raccourcis Markdown et collage de Markdown
- **Bases de données** : dans une page ou en pleine page ; vues table, tableau kanban, calendrier,
  galerie, liste, chronologie, graphique et formulaire (avec un lien public pour répondre sans compte) ;
  22 types de propriétés dont relations, agrégations, formules, statut, personnes, fichiers, boutons ;
  sous-éléments (lignes imbriquées dans la table) et dépendances (flèches sur la chronologie, tâches
  décalées quand celle qu'elles attendent bouge) ; automatisations (quand une ligne arrive ou qu'une
  valeur change : remplir une propriété, prévenir des personnes) ;
  filtres, tris, groupement, calculs, import et export CSV ; vues liées (la même base affichée ailleurs
  avec d'autres réglages) ; table fluide sur plusieurs milliers de lignes ; chaque ligne est aussi une page
- **À plusieurs, en direct** : texte et cellules synchronisés, curseurs nommés, commentaires avec mentions,
  notifications
- **Espaces** : plusieurs espaces de travail par instance (une entreprise, une association, un projet),
  chacun avec ses membres et ses pages ; espaces d'équipe ouverts ou fermés dans la barre latérale
- **Partage** : rôles, permissions par page, invités limités à certaines pages, lien public en lecture seule
- **Comptes** : e-mail + mot de passe ou compte Google, double authentification (application
  d'authentification et codes de secours), mot de passe oublié, création de l'espace au premier
  lancement, invitations par lien ou par e-mail
- **E-mails** (optionnels, par le serveur SMTP de votre choix) : mot de passe oublié, invitations,
  notifications restées non lues regroupées en un message
- **Import depuis Notion** : l'export « Markdown & CSV » d'un espace ou d'une page, en une fois ; pages,
  bases avec le type de chaque colonne (sélections, dates, nombres, cases, relations, fichiers…), images,
  pièces jointes et liens entre pages
- **API et webhooks** : API REST avec clés, valeurs des bases lues et écrites par nom, contenu en Markdown ;
  webhooks signés, dans l'ordre, retentés sans perte (voir [docs/API.md](docs/API.md))
- **Langues** : interface en français et en anglais, dates et nombres au format de la langue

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
git clone https://github.com/maximemarsal/udon.git && cd udon && docker compose up -d
```

L'application écoute sur le port 3000. Un seul conteneur suffit aussi, avec la base embarquée,
pour un essai ou une très petite équipe :

```bash
docker build -t udon . && docker run -d --name udon -p 3000:3000 -v udon-data:/data udon
```

Sans Docker :

```bash
pnpm install && pnpm build && pnpm start
```

Le guide [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) détaille un VPS avec HTTPS, Coolify et Railway.

### Sauvegarder, restaurer, mettre à jour

```bash
udon backup
```

écrit tout (base et fichiers envoyés) dans un seul fichier, serveur en marche ; `udon restore` le
remet dans une base vide. Dans Docker : `docker compose exec app udon backup`, sans Docker :
`pnpm udon backup`. Chaque mise à jour sauvegarde la base avant de la modifier, et une ancienne
version refuse une base qu'une plus récente a mise à jour. Le détail est dans
[docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md#sauvegarder).

### Réglages

Tous sont optionnels.

| Variable       | Rôle                                                              | Par défaut            |
| -------------- | ----------------------------------------------------------------- | --------------------- |
| `DATABASE_URL` | Postgres à utiliser. Sans elle, une base embarquée est créée.     | base embarquée        |
| `PORT`         | Port HTTP.                                                        | `3000`                |
| `APP_URL`      | Adresse publique, derrière un nom de domaine.                     | déduite de la requête |
| `DATA_DIR`     | Dossier des données (base embarquée, fichiers, secret de session). | `./data`              |
| `APP_SECRET`   | Secret de session. Sans lui, il est généré dans `DATA_DIR/secret`. | généré                |
| `TRUST_PROXY`  | `true` derrière un proxy qui renseigne `X-Forwarded-For`.         | désactivé             |
| `S3_BUCKET`    | Bucket S3 (AWS, Scaleway, OVH, MinIO, R2…) pour les fichiers envoyés. | disque (`DATA_DIR`)   |
| `WEBHOOK_PRIVATE_NETWORKS` | `true` pour autoriser les webhooks vers le réseau local (n8n sur la même machine…). | refusé |
| `SMTP_URL`     | Serveur d'envoi des e-mails, par exemple `smtps://identifiant:motdepasse@smtp.exemple.fr:465`. | aucun e-mail |
| `SMTP_FROM`    | Expéditeur des e-mails, par exemple `Udon <udon@monentreprise.fr>`. | — |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Client OAuth Google, pour « Continuer avec Google ». | désactivé |

Avec `S3_BUCKET`, renseignez aussi `S3_ACCESS_KEY_ID` et `S3_SECRET_ACCESS_KEY`, et selon le service
`S3_REGION` (`us-east-1` par défaut), `S3_ENDPOINT` (hors AWS, par exemple `https://s3.fr-par.scw.cloud`),
`S3_FORCE_PATH_STYLE` et `S3_PREFIX` (`files` par défaut). Le bucket reste privé : les fichiers passent
par le serveur, qui vérifie les droits. La clé a besoin de `s3:GetObject`, `s3:PutObject`,
`s3:DeleteObject` et `s3:ListBucket` (sans ce dernier, S3 répond « refusé » au lieu de « absent » pour un
fichier qui manque). Les fichiers déjà envoyés sur le disque ne sont pas déplacés :
copiez le dossier `DATA_DIR/files` dans le bucket, sous le préfixe, avant de basculer.

Avec `SMTP_URL`, Udon envoie les liens de mot de passe oublié, les invitations à une adresse et
les notifications restées non lues ; `APP_URL` est alors nécessaire. Sans lui, rien ne change : les
invitations se font par lien, et `udon reset-password <e-mail>` donne un lien pour choisir un
nouveau mot de passe. Les réglages des services courants sont dans
[docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md#envoyer-des-e-mails).

Avec `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`, la connexion propose « Continuer avec Google »
([créer le client](docs/DEPLOIEMENT.md#connexion-avec-google)). Créer un compte demande toujours
une invitation, quelle que soit la façon de se connecter.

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
| `packages/shared` | Modèle de données, opérations, réducteur, vues, formules, règle d'accès    |
| `apps/server`     | API, comptes, synchronisation, permissions, fichiers, recherche, historique |
| `apps/web`        | Interface : éditeur, bases de données, partage, barre latérale             |

## Licence

[AGPL-3.0](LICENSE). Tout le code est sous cette licence, sans exception ni édition « entreprise ». Si vous
proposez Udon modifié à d'autres personnes sur un réseau, vous leur devez aussi le code de vos modifications.

Udon est un projet indépendant, sans lien avec Notion Labs, Inc. ni avec les autres entreprises citées. Leurs
noms sont des marques de leurs propriétaires, employés seulement pour désigner et comparer leurs produits.
Voir le [comparatif](docs/COMPARISON.md) (en anglais).
