# Architecture

## Vue d'ensemble

Un seul processus Node sert l'API, les deux canaux temps réel et les fichiers statiques du front.
Il s'appuie sur Postgres et un dossier de données. Tout est en TypeScript.

```
apps/web        React + Vite. Éditeur Tiptap, vues de bases, cache local.
apps/server     Hono. Comptes, API, synchro des données, collaboration texte.
packages/shared Types, opérations, réducteur, registre des propriétés, moteur de vues.
```

## Deux canaux temps réel

| Canal | Contenu | Technique | Résolution des conflits |
|---|---|---|---|
| `/api/collab` | Corps des pages (texte riche) | Yjs + Hocuspocus | Fusion CRDT caractère par caractère |
| `/api/sync` | Pages, lignes, propriétés, vues | WebSocket maison | Le serveur fait autorité, fusion par champ |

Le texte a besoin d'une fusion fine. Les données structurées ont besoin de validation,
de permissions et de requêtes : elles passent donc par le serveur.

## Modèle de données

Une ligne de base de données est une page. Tout vit dans la table `pages` :

- `kind = 'page'` : une page ordinaire, ou une ligne si `database_id` est renseigné.
- `kind = 'database'` : une base. Son schéma est dans `properties`, ses vues dans `views`.
- `parent_id` porte l'arbre (et portera l'héritage des permissions).
- `props` (JSONB) contient les valeurs des propriétés d'une ligne, indexées par identifiant de propriété.
- `page_docs` contient l'état Yjs du corps de chaque page.

Les identifiants sont générés par le client (UUID), ce qui permet l'affichage optimiste.
L'ordre entre frères utilise des index fractionnaires (`position`).

## Opérations et réducteur partagé

Toute écriture est une opération (`page.create`, `page.setProps`, `property.update`, …)
définie et validée dans `packages/shared`. Le même réducteur pur `applyOp` tourne :

- dans le navigateur, pour appliquer l'opération immédiatement (affichage optimiste) ;
- sur le serveur, qui charge les enregistrements concernés, applique le réducteur,
  enregistre le résultat et l'écrit dans le journal.

Client et serveur ne peuvent donc pas diverger sur le sens d'une opération.

## Synchronisation des données

1. Le client envoie une transaction (`POST /api/tx`) : une liste d'opérations et un identifiant.
2. Le serveur ouvre une transaction SQL, prend un verrou par espace de travail,
   vérifie les permissions, applique, puis écrit une ligne par enregistrement modifié
   dans `changes` avec un numéro de séquence croissant.
3. Après validation, les changements sont diffusés aux connexions abonnées au canal concerné
   (`tree:<espace>` pour l'arbre des pages, `db:<base>` pour les lignes d'une base).
4. Chaque client applique un changement seulement si sa séquence dépasse celle qu'il connaît
   pour cet enregistrement. L'application est donc idempotente et insensible à l'ordre.
5. À la reconnexion, le client redemande les changements depuis sa dernière séquence.

Le verrou par espace de travail garantit que l'ordre des séquences est l'ordre de validation.
Le journal `changes` servira aussi à l'historique, aux webhooks et au futur mode hors-ligne.

## Registres

Un type de propriété, un type de bloc ou un type de vue est un module qui se déclare :

- `packages/shared/src/properties.ts` : validation, valeur vide, comparaison, texte affichable.
- `apps/web/src/database/meta.ts` et `cells.tsx` : libellé, icône, affichage et édition d'une cellule.
- `apps/web/src/page/slash.tsx` et `Editor.tsx` : blocs proposés et extensions Tiptap.

Ajouter un type dont la valeur est un texte, un nombre, un booléen, une liste ou une date ne touche
ni le protocole ni le schéma SQL. Un type à valeur nouvelle (relation, fichier) étend l'union
`propValue` de `packages/shared/src/ops.ts`.

## Écritures concurrentes

- Valeurs d'une ligne : fusion par propriété (`page.setProps`), la dernière écriture d'une même
  cellule l'emporte.
- Options d'une sélection : une opération par option (`option.create`, `option.update`,
  `option.delete`), jamais la liste entière.
- Réglages d'une vue ou d'une propriété : le client n'envoie que les clés modifiées, le serveur
  fusionne. À l'intérieur d'une clé (la liste des colonnes d'une vue), la dernière écriture l'emporte.
- Corps de page : CRDT, aucune perte.

## Limites connues du modèle

- Le réducteur ne voit que les enregistrements chargés pour la transaction. Les opérations à effet
  en cascade (nettoyer les valeurs d'une option supprimée, convertir les valeurs au changement de
  type, relations à double sens, formules) demanderont un chargement élargi ou un traitement côté
  serveur ; elles ne sont pas faites.
- Le client garde une base entière en mémoire et la table n'est pas virtualisée : confortable jusqu'à
  quelques milliers de lignes, pas au-delà.
- Le journal `changes` garde chaque version de chaque enregistrement, sans purge.

## Sécurité

- Les écritures et les connexions WebSocket venant d'une autre origine que celle de l'instance sont
  refusées (`isTrustedOrigin`), en plus du cookie `SameSite=Lax`.
- Une transaction n'écrit que dans son espace de travail ; un identifiant déjà pris ailleurs est refusé.
- Corps de requête limité à 2 Mo, configurations à 256 Ko, filtres à cinq niveaux.
- Une poignée de main ou une trame WebSocket malformée ferme la connexion, pas le processus.

## Permissions

Toutes les décisions de lecture et d'écriture sont prises dans `apps/server/src/permissions.ts`.
Aujourd'hui : rôle dans l'espace de travail (propriétaire, administrateur, membre, invité), vérifié
une fois par transaction. Les permissions par page demanderont plus que ce module : le canal
`tree:<espace>` et l'instantané de l'espace diffusent aujourd'hui toutes les pages à tous les membres,
et devront être découpés.

## Base de données et déploiement

- Sans `DATABASE_URL` : Postgres embarqué (PGlite) dans `./data`. Pour le développement et les essais.
- Avec `DATABASE_URL` : Postgres réel. C'est le mode de production.
- Docker : une seule image, un processus, un port. `docker compose up -d` la lance à côté d'un Postgres réel,
  sans variable à renseigner ; lancée seule, elle utilise la base embarquée dans le volume `/data`.
  (Choix fait à la place d'une image contenant elle-même Postgres : pas de superviseur de processus maison à maintenir.)
- Une écriture rejouée avec le même identifiant de transaction n'est appliquée qu'une fois : le client peut
  renvoyer sans risque après une coupure réseau.
- Chaque page ouverte a sa propre connexion de collaboration (une connexion partagée perdait des frappes
  quand une page était fermée puis rouverte aussitôt).
- Les migrations s'appliquent au démarrage. Le secret de session est généré au premier lancement.
- Passage à plusieurs serveurs : remplacer le diffuseur en mémoire (`hub.ts`) par Postgres `LISTEN/NOTIFY` ou Redis.
