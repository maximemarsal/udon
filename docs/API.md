# API et webhooks

Udon s'ouvre à d'autres programmes (scripts, n8n, Make, Zapier…) de deux façons :

- **l'API REST** lit et modifie les pages et les bases d'un espace ;
- **les webhooks** préviennent une adresse de chaque changement, dans l'ordre et sans en perdre.

Les deux se gèrent dans le menu de l'espace, **API et webhooks**, réservé aux administrateurs.

## Clés d'API

Une clé ressemble à `udon_3kQ…` (5 caractères de préfixe, puis 43). Elle n'est affichée qu'une
fois, à sa création : Udon n'en garde que l'empreinte SHA-256 et les premiers caractères, pour la
reconnaître dans la liste.

Une clé **agit au nom de la personne qui l'a créée**, dans son espace, avec ce que cette personne
peut faire _maintenant_ (une page qu'on ne lui partage plus, la clé ne la voit plus). Seul un
administrateur crée des clés : quand son créateur cesse d'être administrateur ou quitte l'espace, la
clé est supprimée (`401` ensuite, même s'il revient), et ses webhooks sont arrêtés.

Elle s'envoie dans l'en-tête `Authorization` :

```bash
curl https://udon.example.com/api/v1/me -H "Authorization: Bearer udon_3kQ…"
```

L'API n'accepte que cet en-tête, jamais le cookie de session du navigateur : une page d'un autre
site ne peut pas s'en servir avec les cookies de quelqu'un.

## Réponses et erreurs

Les réponses sont en JSON. Une erreur a un statut HTTP et un message en français :

```json
{ "error": "Cette option n'existe pas dans la propriété.", "field": "properties.Statut" }
```

| Statut | Signification                                                                 |
| ------ | ----------------------------------------------------------------------------- |
| 400    | Requête mal formée (JSON invalide, champ inconnu, type incorrect) ; `field`.  |
| 401    | Clé absente, invalide, supprimée, ou dont le créateur a quitté l'espace.      |
| 403    | La clé voit la page mais n'a pas le droit de la modifier.                     |
| 404    | Page introuvable, d'un autre espace, ou que la clé ne peut pas lire.          |
| 409    | Page dans la corbeille, ou qui ne peut pas être modifiée pour le moment.      |
| 422    | Une valeur ne convient pas ; `field` nomme le champ en cause.                 |
| 429    | Trop de requêtes (600 par minute et par clé) : attendre `Retry-After` secondes. |

## Objets

Une page, une base ou une ligne de base :

```json
{
  "id": "1a1a3a26-c88a-4e2f-83f8-67ba52c330ac",
  "object": "page",
  "parentId": null,
  "databaseId": null,
  "title": "Compte rendu",
  "icon": "📝",
  "url": "https://udon.example.com/p/1a1a3a26-c88a-4e2f-83f8-67ba52c330ac",
  "createdAt": "2026-12-08T17:34:48.965Z",
  "createdBy": "nPpyF4CeNEP1qfQKSy5tzZEL5pvCxK3k",
  "updatedAt": "2026-12-08T17:34:48.965Z",
  "updatedBy": "nPpyF4CeNEP1qfQKSy5tzZEL5pvCxK3k",
  "trashed": false
}
```

- `object` vaut `page`, `database` ou `row` (une ligne de base, dont `databaseId` est la base).
- Une ligne a en plus `properties`, ses valeurs **par nom de propriété**.
- Lue seule (`GET /pages/:id`, création, modification), une page a aussi `text` : son contenu en
  texte brut. Le contenu ne se relit pas en Markdown : réécrire une page avec `markdown` à partir de
  `text` lui fait perdre sa mise en forme, ses fichiers et ses blocs synchronisés.
- `url` se fonde sur `APP_URL` quand elle est définie.

### Valeurs des propriétés

On lit et on écrit les valeurs par le **nom** de la propriété, sans tenir compte des majuscules.

| Type                                  | Lu comme                                     | Écrit avec                                 |
| ------------------------------------- | -------------------------------------------- | ------------------------------------------ |
| Titre                                 | le titre de la ligne                         | une chaîne                                 |
| Texte, URL, e-mail, téléphone         | une chaîne                                   | une chaîne                                 |
| Nombre                                | un nombre                                    | un nombre                                  |
| Case à cocher                         | `true` / `false`                             | `true` / `false`                           |
| Sélection, statut                     | le nom de l'option                           | le nom d'une option existante              |
| Sélection multiple                    | une liste de noms d'options                  | une liste de noms (ou un seul nom)         |
| Date                                  | `{ "start": "2026-12-08", "end": null, … }`  | `"2026-12-08"` ou `{ "start", "end" }`     |
| Personne                              | une liste d'identifiants de membres          | une liste d'identifiants de membres        |
| Relation                              | une liste d'identifiants de lignes           | une liste d'identifiants de lignes         |
| ID unique                             | `"TÂCHE-12"`                                 | lecture seule                              |
| Dates et auteurs de création/modification | la valeur                                | lecture seule                              |
| Fichiers                              | la liste des fichiers                        | lecture seule                              |
| Formule, agrégation, bouton           | absents                                      | lecture seule                              |

`null` vide une valeur. Une option qui n'existe pas est refusée (`422`) plutôt que créée : les
options d'une base restent celles que l'équipe a choisies.

## Routes

Toutes sous `/api/v1`.

### `GET /me`

L'espace et la personne au nom de qui la clé agit : `{ "userId", "workspaceId", "role" }`.

### `GET /pages?parentId=`

Les pages et bases que la clé peut lire, hors corbeille. Les lignes de base n'y sont pas : elles se
lisent avec leur base. `parentId=` (vide) ne garde que les pages à la racine ; `parentId=<id>`, les
pages contenues dans une autre.

### `GET /pages/:id`

Une page, une base ou une ligne, avec `text`.

### `POST /pages`

Crée une page :

```json
{
  "parentId": null,
  "title": "Compte rendu",
  "icon": "📝",
  "markdown": "# Réunion\n\n- [x] Devis envoyé\n- [ ] Relancer **Durand**"
}
```

- `parentId` : la page qui la contient, ou `null` pour la racine. Une base comme parent crée une
  ligne (voir plus bas).
- `markdown` : le contenu, en Markdown (GFM). Titres, listes, cases à cocher, citations, code,
  tableaux, séparateurs, liens et images (adresses `http(s)`) sont repris ; un bloc
  `<aside>…</aside>` devient un encadré. Limites : 500 000 caractères, 50 000 blocs (une cellule de
  tableau et son paragraphe en font deux) et 64 niveaux de listes ou de citations imbriquées ; au-delà,
  `422` avec `"field": "markdown"`, et rien n'est écrit.

Réponse `201` avec la page créée.

### `PATCH /pages/:id`

Modifie `title`, `icon`, `properties` (lignes de base) et `markdown`. Chaque champ est facultatif.

`markdown` **remplace tout le contenu**. Ceux qui ont la page ouverte voient le changement aussitôt,
et le contenu remplacé reste dans l'historique des versions de la page. Un `markdown` refusé ne
change rien, titre et propriétés compris.

### `DELETE /pages/:id`

Met la page (et ce qu'elle contient) à la corbeille, d'où elle se restaure pendant 30 jours.

### `GET /databases/:id`

La base et ses propriétés :

```json
{
  "database": {
    "id": "…",
    "object": "database",
    "title": "Tâches",
    "properties": [
      { "id": "…", "name": "Nom", "type": "title", "readOnly": false },
      { "id": "…", "name": "Statut", "type": "status", "readOnly": false, "options": ["À faire", "En cours", "Fait"] }
    ]
  }
}
```

### `GET /databases/:id/rows?cursor=`

Les lignes, jusqu'à 2 000 à la fois, dans l'ordre de la base : `{ "rows": [...], "nextCursor": "…" }`.
Tant que `nextCursor` n'est pas `null`, la suite s'obtient avec `?cursor=<nextCursor>`.

### `POST /databases/:id/rows`

Crée une ligne :

```json
{
  "properties": { "Nom": "Relancer Durand", "Statut": "À faire", "Échéance": "2026-12-15" },
  "markdown": "Appeler avant midi."
}
```

## Webhooks

Un webhook envoie à une adresse chaque changement de l'espace **que la personne qui l'a créé peut
voir**, par requêtes `POST` en JSON :

```json
{
  "deliveryId": "6c0f…",
  "webhookId": "b2e1…",
  "workspaceId": "af21…",
  "sentAt": "2026-12-08T17:34:49.120Z",
  "events": [
    { "seq": 42, "type": "page.upsert", "id": "1a1a…", "actorId": "nPpy…", "record": { "id": "1a1a…", "title": "Compte rendu", "…": "…" } }
  ]
}
```

- `type` vaut `page.upsert`, `property.upsert`, `view.upsert` (création ou modification : `record`
  est l'objet tel qu'il était juste après ce changement ; un envoi retardé ou repris peut donc être
  dépassé par un changement suivant, qui arrive après lui), ou `page.delete`, `property.delete`, `view.delete`
  (`record` vaut `null`). Une page mise à la corbeille est un `page.upsert` dont `deletedAt` est
  rempli.
- `record` est l'objet tel qu'Udon le stocke : les valeurs d'une ligne y sont rangées par
  identifiant de propriété et d'option. Pour les lire par nom, demander la ligne à l'API.
- `seq` croît strictement : un récepteur peut ignorer un événement déjà vu (un réessai renvoie les
  mêmes événements sous un nouveau `deliveryId`). Après la restauration d'une sauvegarde, la
  numérotation reprend à celle de la sauvegarde : des numéros déjà reçus reviennent pour d'autres
  changements, et un récepteur qui garde les numéros vus les oublie.
- Un envoi regroupe jusqu'à 100 événements.
- Les modifications du **contenu** d'une page (le texte tapé dans l'éditeur) ne produisent pas
  d'événement ; titres, icônes, propriétés, déplacements, partage et corbeille, si.

### Vérifier la signature

Chaque envoi porte l'en-tête `udon-signature: t=<secondes>,v1=<hex>`, où `v1` est le HMAC-SHA256,
avec le secret du webhook (`whsec_…`, affiché une seule fois), de `<t>.<corps brut>`. Vérifier le
corps **tel que reçu**, avant de le décoder, et refuser un `t` trop ancien :

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=")));
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) <= toleranceSeconds;
  return fresh && expected.length === parts.v1?.length && timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}
```

### Réessais

Le récepteur doit répondre un statut `2xx` en moins de 10 secondes ; les redirections ne sont pas
suivies. Sinon l'envoi est retenté, avec les mêmes événements, après 30 s, 1 min, 2 min… jusqu'à
6 h d'écart. Après 18 échecs d'affilée (environ deux jours), le webhook s'arrête ; il reprend où il
en était quand un administrateur le réactive. Il s'arrête aussi quand la personne qui l'a créé
quitte l'espace.

Udon garde les changements 30 jours. Un webhook arrêté plus longtemps ne peut plus envoyer ceux qui
ont été effacés entre-temps : il le dit par un envoi sans événements, `"missed": { "after": 120,
"upTo": 480 }` (les changements de 121 à 480 sont perdus), puis continue avec les suivants. Le
récepteur relit alors par l'API ce qu'il tient à jour.

Les envois d'un webhook partent un par un, dans l'ordre : le suivant attend que le précédent soit
reçu.

Le bouton **Envoyer un essai** poste un envoi `"test": true` sans événements, pour vérifier que
l'adresse répond.

### Adresses privées

Par défaut, Udon refuse d'envoyer vers une adresse de réseau privé ou local (`127.0.0.1`,
`10.x`, `192.168.x`…), pour qu'un webhook ne serve pas à sonder le réseau du serveur. Pour un
récepteur sur la même machine ou le même réseau (n8n auto-hébergé, par exemple), définir
`WEBHOOK_PRIVATE_NETWORKS=true`.
