# Architecture

## Vue d'ensemble

Un seul processus Node sert l'API, les deux canaux temps réel et les fichiers statiques du front.
Il s'appuie sur Postgres et un dossier de données. Tout est en TypeScript.

```
apps/web        React + Vite. Éditeur Tiptap, vues de bases, cache local.
apps/server     Hono. Comptes, API, synchro des données, collaboration texte, permissions,
                fichiers, recherche, commentaires, historique.
packages/shared Types, opérations, réducteur, registre des propriétés, moteur de vues,
                langage de formules, règle d'accès.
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
- `parent_id` porte l'arbre et l'héritage des permissions ; `access` (JSONB) porte le partage propre à une page.
- `props` (JSONB) contient les valeurs des propriétés d'une ligne, indexées par identifiant de propriété.
- `page_docs` contient l'état Yjs du corps de chaque page.
- `template` marque un modèle de ligne : une page de la base, montrée seulement dans le menu « Nouveau ».
  Les vues, relations, agrégations et numéros l'ignorent (`isLiveRow`) ; créer une ligne depuis un modèle
  le duplique côté serveur (`POST /api/pages/:id/duplicate` avec `{ as: "row" }`), corps de page compris.
  La recherche ne les trouve pas. Une propriété convertie en identifiant efface la valeur qu'ils portaient.

Les identifiants sont générés par le client (UUID), ce qui permet l'affichage optimiste.
L'ordre entre frères utilise des index fractionnaires (`position`). Le serveur refuse une position qui n'en est
pas une (`isPosition`) : rangée, elle ferait échouer toute insertion à côté d'elle, chez tout le monde.

## Opérations et réducteur partagé

Toute écriture est une opération (`page.create`, `page.setProps`, `property.update`, …)
définie et validée dans `packages/shared`. Le même réducteur pur `applyOp` tourne :

- dans le navigateur, pour appliquer l'opération immédiatement (affichage optimiste) ;
- sur le serveur, qui charge les enregistrements concernés, applique le réducteur,
  enregistre le résultat et l'écrit dans le journal.

Client et serveur ne peuvent donc pas diverger sur le sens d'une opération.

Dans une configuration (`property.update`, `view.update`), une clé mise à `null` est retirée, comme une
valeur de ligne : c'est ce qui permet de revenir à une configuration qui ne l'avait pas.

## Annuler et rétablir

⌘Z / Ctrl+Z annule la dernière modification faite dans l'onglet, ⌘⇧Z / Ctrl+Maj+Z ou Ctrl+Y la rétablit :
valeurs, lignes, pages, propriétés, options, vues. Là où l'on tape du texte (corps de page, titre, cellule en
cours d'édition), les touches restent à ce texte, qui a son propre historique.

- L'annulation n'est pas tirée des opérations mais de ce qu'elles ont changé (`inverseOf` dans
  `packages/shared/src/undo.ts`) : la différence entre l'état d'avant et celui d'après donne les opérations qui
  ramènent le premier. Elle couvre donc ce que le réducteur fait en cascade : lignes numérotées, valeurs
  converties avec un changement de type, valeurs vidées avec une option. Annuler l'annulation donne de quoi
  rétablir. Toutes ces opérations passent par la file d'envoi et la validation du serveur, comme les autres.
- Une page créée part à la corbeille, avec ce qui a été fait dedans (une base créée avec ses propriétés,
  ses vues et ses lignes : une seule opération). Une page supprimée définitivement ne revient pas : rien ne
  s'enregistre pour elle, et ce qui avait été annulé ne peut plus être rétabli.
- Une action est une modification, même envoyée en plusieurs transactions (import CSV) : ce qui est enregistré
  dans le même moment de travail s'annule ensemble, et repart en transactions de 500 opérations au plus. Les
  modifications successives d'une même valeur à moins d'une seconde d'écart (un titre tapé) n'en font qu'une.
- Une modification que le serveur refuse n'a pas eu lieu : elle sort de l'historique. Une annulation que ce
  qui a changé depuis rend impossible (propriété supprimée par quelqu'un d'autre) le dit et passe la main
  à la précédente. Si quelqu'un a modifié la même valeur entre-temps, annuler la remet comme elle était ici.
- Une copie ou une ligne faite d'un modèle par le serveur s'annule aussi : elle part à la corbeille.
- L'historique (100 modifications) vit dans l'onglet et disparaît avec la session.

## Synchronisation des données

1. Le client envoie une transaction (`POST /api/tx`) : une liste d'opérations et un identifiant.
2. Le serveur ouvre une transaction SQL, prend un verrou par espace de travail,
   vérifie les permissions, applique, puis écrit une ligne par enregistrement modifié
   dans `changes` avec un numéro de séquence croissant.
3. Après validation, les changements sont diffusés aux connexions abonnées au canal concerné
   (`tree:<espace>` pour l'arbre des pages, `db:<base>` pour les lignes d'une base).
4. Chaque client applique un changement seulement si sa séquence dépasse celle qu'il connaît
   pour cet enregistrement. L'application est donc idempotente et insensible à l'ordre.
5. À la reconnexion, le client redemande les changements depuis sa dernière séquence. S'il en a trop manqué
   (plus de 2 000), ou si le journal ne remonte plus jusque-là, le serveur lui dit de recharger.

Le journal garde 30 jours (`purgeJournal`, une minute après le démarrage puis toutes les six heures, par
paquets de 5 000). Chaque espace de travail retient la dernière séquence purgée (`journal_floor`) : un
onglet qui revient de plus loin recharge ses données au lieu de recevoir un historique troué, et un espace
dont tout le journal est parti donne cette séquence à ses instantanés, pour ne pas faire recharger en boucle.

Le verrou par espace de travail garantit que l'ordre des séquences est l'ordre de validation.
Le serveur traite les messages d'une connexion dans l'ordre où ils arrivent : un abonnement vérifie l'accès
avant de prendre effet, et ce qui le suit (s'en aller, dire ce qu'on modifie) ne peut pas le doubler.

Le même canal dit qui modifie quelle valeur d'une base. Une cellule ou un champ ouvert pour l'édition
l'annonce (`{ t: "focus", channel, cell }`) ; le serveur y appose l'identité de la connexion, ne l'accepte que
de qui peut écrire dans la base, et envoie à ceux qui la suivent la liste complète de ce qui est modifié,
regroupée par tranches de 50 ms. Rien n'est écrit en base : se désabonner, fermer l'onglet, perdre le droit
d'écrire retire l'annonce, et un nouvel abonné reçoit la liste du moment. Le client la garde à part des
données (`apps/web/src/lib/presence.ts`) et dessine un cadre à la couleur de la personne, avec son nom.
Le journal `changes` servira aussi aux webhooks et au futur mode hors-ligne, dans la limite de sa durée.

## Registres

Un type de propriété, un type de bloc ou un type de vue est un module qui se déclare :

- `packages/shared/src/properties.ts` : validation, valeur vide, comparaison, texte affichable.
- `packages/shared/src/views.ts` : filtres (groupes imbriqués, dates relatives), tris, groupement, calculs.
- `apps/web/src/database/meta.ts`, `cells.tsx` et `editors.tsx` : libellé, icône, affichage et édition d'une valeur.
- `apps/web/src/database/{TableView,BoardView,CalendarView}.tsx` : une vue reçoit les lignes déjà filtrées
  et triées (`ViewProps`) et ne s'occupe que de les montrer. `grouping.tsx` porte le groupement commun
  à la table et au tableau kanban.
- `apps/web/src/page/slash.tsx` et `page/editor/` : blocs proposés et extensions Tiptap.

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

## Valeurs calculées : relations, agrégations, formules

Une valeur calculée n'est jamais stockée : elle est lue à l'affichage par `readValue(page, propriété, contexte)`
(`packages/shared/src/properties.ts`), à partir des enregistrements que le client a déjà en mémoire.

- **Relation** : la propriété « aller » stocke la liste des lignes liées. La propriété miroir de l'autre base
  (`config.reverseOf`) ne stocke rien : elle se lit en cherchant les lignes qui pointent vers elle, et s'écrit
  en modifiant la propriété « aller ». Il n'y a donc qu'une seule source de vérité et rien à garder cohérent.
- **Agrégation (rollup)** : suit une relation et résume une propriété des lignes liées (somme, moyenne, etc.).
- **Formule** : petit langage typé maison (`packages/shared/src/formula.ts`) — analyse en arbre puis parcours,
  rien n'est exécuté. Budget de calcul et profondeur bornés, cycles détectés, messages d'erreur en français.
  Le résultat d'une formule lue par d'autres est gardé pour tout l'affichage, avec ce qu'il a coûté :
  relu depuis une autre ligne, il est compté une fois dans le budget du lecteur, si bien qu'une formule
  ne dépasse pas le budget selon l'ordre dans lequel les lignes ont été calculées.
- Le client charge les bases liées (deux sauts) dès qu'une vue en a besoin (`useRelatedDatabases`).
- Les valeurs lues sont gardées d'un affichage à l'autre avec ce qu'elles ont lu : une page, une valeur
  d'une autre ligne, l'index des lignes qui pointent vers une ligne, l'heure. `nextValueContext` compare
  les pages par identité, et n'oublie que les valeurs qui dépendaient de ce qui a changé, de proche en proche.
  Un changement de schéma ou de membres repart de zéro ; `now()` est relu à chaque nouvelle minute.
  Sur 20 000 lignes avec une formule et des agrégations, une modification coûte environ 11 ms au lieu de 45.

Conséquence assumée : filtrer ou trier sur une valeur calculée se fait dans le navigateur, pas en SQL.

## Opérations en cascade

Deux opérations touchent toutes les lignes d'une base : supprimer une option (les lignes qui l'utilisaient
sont nettoyées) et changer le type d'une propriété (les valeurs sont converties, `packages/shared/src/convert.ts`).
Le serveur charge alors les lignes concernées avant d'appliquer le réducteur ; le client applique la même
conversion sur les lignes qu'il a en mémoire. La conversion ne dépend que de ses arguments (ni langue, ni horloge).

## Grandes bases

- Une base arrive par pages de 2 000 lignes (`/api/databases/:id/snapshot` puis `/rows?after=`), dans
  l'ordre de leur position, avec un curseur sur (position, identifiant) qui ne saute ni ne répète aucune ligne
  même si la base change pendant le chargement : le client s'abonne aux changements dès la première page.
  Le curseur est une comparaison de lignes servie par l'index `pages_database_position_idx` (positions
  comparées octet par octet, `collate "C"`, comme les index fractionnaires). La première page dit aussi où
  finit la base (`last`, corbeille et modèles compris) : une ligne créée ou importée avant la fin du chargement
  va bien après toutes les autres. Les premières lignes s'affichent en environ 150 ms ; l'export CSV attend la
  fin du chargement de la base et des bases liées, dont il écrit les titres. Les réponses
  sont compressées (1,7 Mo au lieu de 25 Mo pour 20 000 lignes), sauf les fichiers téléversés.
- La table ne dessine que les lignes et les colonnes à l'écran (`apps/web/src/database/window.ts`) : hauteur
  de ligne fixe, fenêtre calculée par rapport à la fenêtre du navigateur, déplacée par paliers pour ne pas
  redessiner à chaque image. Les groupes repliés ou hors écran ne coûtent rien ; la colonne de la cellule
  sélectionnée reste dessinée pour garder le focus clavier.
- Le tableau kanban montre 50 cartes par colonne puis « Afficher 50 de plus » ; le calendrier, 6 entrées par jour.
- Un lot d'opérations (import CSV, conversion d'un type) est appliqué sans recopier les collections à chaque
  opération (`applyOps`, `applyChanges`) : le coût est proportionnel au lot, pas au lot × la base.
- Côté serveur, un lot est écrit par paquets de 1 000 lignes (journal compris) : quelques dizaines de requêtes
  pour 3 000 lignes, pas une par ligne.
- Une base ne peut pas dépasser 20 000 lignes, corbeille comprise : une transaction qui ferait dépasser ce
  plafond est refusée en entier, jamais appliquée à une partie des lignes.
- Le client indexe les lignes et les propriétés par base, et ne recalcule une vue que si sa base, ou une base
  que ses relations atteignent, a changé. Un tri lit chaque valeur une fois par ligne, pas à chaque comparaison.

## Vues liées et blocs synchronisés

Deux blocs montrent un contenu qui vit ailleurs. Aucun des deux ne copie ce contenu.

- **Vue liée** : un bloc « base de données » porte l'identifiant de la base et un `linkId`. Les vues créées
  dans ce bloc portent ce `linkId` (`views.link_id`) : la même base peut donc être affichée à plusieurs
  endroits avec des filtres, des tris et un groupement propres à chaque endroit. Les lignes et les propriétés
  restent celles de la base.
- **Bloc synchronisé** : son contenu est un fragment (`sync.<identifiant du bloc>`) du document Yjs de la page
  où il a été créé. Le bloc ne stocke que « quelle page, quel fragment ». Une copie collée ailleurs ouvre le
  document de la page d'origine (`borrowPageDoc`, une seule connexion par page d'origine, fermée quand le
  dernier bloc qui s'en sert disparaît). Lire ou écrire le contenu, c'est donc lire ou écrire la page d'origine :
  les permissions sont celles de cette page, sans règle supplémentaire. Qui ne peut pas la lire voit un message,
  jamais le contenu ; qui ne peut que la lire ne peut pas écrire dans le bloc.
- La recherche, l'historique et la duplication lisent le texte des blocs synchronisés à travers la même
  projection (`apps/server/src/features/text.ts`). Dupliquer une page copie aussi le contenu des blocs
  synchronisés qu'elle garde : la copie a les siens, qui ne suivent plus l'original.

## Limites connues du modèle

- Le client garde une base entière en mémoire une fois chargée (plafond de 20 000 lignes par base) : le
  chargement est paginé, pas la mémoire. Filtrer, trier et calculer se font sur toutes les lignes, dans le
  navigateur.
- Les valeurs calculées ne sont pas indexées côté serveur (voir ci-dessus).
- Un fichier téléversé est rattaché à l'espace de travail, pas à une page : tout membre ou invité de l'espace
  qui en connaît l'adresse (un identifiant aléatoire) peut le lire, même s'il n'a plus accès à la page qui
  le contenait. Le rattacher à une page demande de décider ce que devient un fichier cité par une page dupliquée.
- Retirer un bloc synchronisé de sa page d'origine laisse son contenu dans le document de cette page : les
  copies collées ailleurs continuent d'y écrire. Ce contenu n'est plus visible dans la page d'origine, mais il
  est envoyé à quiconque l'ouvre, y compris par un lien public. Le vider d'office détruirait le texte d'un bloc
  simplement déplacé (couper, coller). Le panneau Partager le montre donc avant de publier, et tant que la page
  est publiée (`GET /api/pages/:id/hidden-text`) ; on publie quand même ou on l'efface, ce qui vide aussi les
  blocs qui le montrent ailleurs (`POST …/hidden-text/clear`, réservé à qui peut modifier la page).
- Restaurer une ancienne version d'une page ne restaure pas le contenu de ses blocs synchronisés.
- L'ordre manuel des lignes est celui de la base : il est commun à toutes ses vues.

## Sécurité

- Les écritures et les connexions WebSocket venant d'une autre origine que celle de l'instance sont
  refusées (`isTrustedOrigin`), en plus du cookie `SameSite=Lax`.
- Une transaction n'écrit que dans son espace de travail ; un identifiant déjà pris ailleurs est refusé.
- Corps de requête limité à 2 Mo, configurations à 256 Ko, filtres à cinq niveaux.
- Une poignée de main ou une trame WebSocket malformée ferme la connexion, pas le processus.
- La présence (qui lit la page, curseurs nommés) est réécrite par le serveur avec l'identité de la
  connexion (`beforeHandleAwareness`) : personne ne peut apparaître sous le nom d'un autre.
- Quelqu'un qui n'est pas membre d'un espace est refusé avant de prendre le verrou de ses écritures.

## Permissions

Toutes les décisions de lecture et d'écriture sont prises dans `apps/server/src/permissions.ts`.
La règle elle-même (`resolveAccess`, `packages/shared/src/access.ts`) est partagée avec le navigateur,
qui s'en sert seulement pour adapter l'interface : le serveur a le dernier mot.

- Un rôle par espace : propriétaire, administrateur, membre, invité. Propriétaires et administrateurs
  ont toujours tous les droits.
- Chaque page peut restreindre ou élargir ce que donne le rôle (`pages.access`) : niveau pour les membres,
  personnes nommées, lien public en lecture. Une page sans réglage hérite de son parent.
- Un invité ne voit que les pages partagées avec lui, et ce qu'elles contiennent. Il ne peut pas changer
  un partage, ni directement ni en déplaçant dans une base une page qui a ses propres réglages (une ligne
  n'en a pas : elle est partagée par sa base).
- Rien n'est mis en cache : chaque décision relit la chaîne des parents dans la transaction en cours.
  Déplacer une page ou changer son partage prend donc effet immédiatement.
- L'instantané de l'espace, les canaux temps réel, la recherche, les commentaires, les notifications,
  l'historique et les fichiers filtrent tous par ce module. Quand un partage change, les connexions
  concernées sont réévaluées (`hub.accessChanged`) sans faire attendre la personne qui a fait le changement :
  les réévaluations d'un espace passent l'une après l'autre, celles qui attendent sont fusionnées, et seules
  les personnes que le changement peut toucher rechargent leur arbre (`AccessScope`). Une page mise à la
  corbeille ou supprimée coupe aussi les lecteurs de ses liens publics et de son corps ; une page déplacée
  (peut-être sous une page de la corbeille) fait revérifier ses liens publics.
- Lien public : jeton d'au moins 32 caractères, unique et indexé (`pages_public_token_idx`), lecture seule,
  sans compte ; la page est servie par `GET /api/public/:token`.
- Invitations : par rôle, ou limitées à une page (invité) ; révocables, à usage unique en option, valables 7 jours.

## Fonctions autour des pages

`apps/server/src/features/` regroupe ce qui n'est pas une opération du réducteur :

- `files.ts` : téléversement, service des fichiers avec contrôle d'accès. Le contenu va sur le disque
  (`DATA_DIR/files`) ou dans un bucket S3 (`storage.ts`, `S3_BUCKET`) : la signature AWS v4 y est écrite à la
  main (une centaine de lignes, vérifiée sur les valeurs de test publiées par AWS) plutôt que d'ajouter le SDK.
  Un PDF collé par son adresse est importé (`/files/import`) : un cadre vers un autre site ne peut pas être
  isolé, un fichier de l'instance si. Seul un vrai PDF (`%PDF-`) de 50 Mo au plus est gardé.
- `preview.ts` : aperçu d'un signet (titre, description, nom du site), mis en cache une heure, 30 par
  minute et par personne. Pas d'image : chaque lecteur appellerait sinon le site lié.
- `outbound.ts` : lecture d'une adresse saisie par quelqu'un, pour les deux précédents. Seul l'internet
  public est atteint : l'adresse est vérifiée au moment d'ouvrir la connexion (et à chaque redirection),
  ce qui ferme aussi la porte à un nom qui changerait d'adresse entre la vérification et la requête.
- `search.ts` : recherche dans les titres et le texte des pages (projection du texte des documents Yjs),
  insensible à la casse et aux accents, filtrée par les permissions. Les candidats sont lus par paquets dans
  un ordre fixe (titres d'abord) jusqu'à avoir assez de pages lisibles : un invité trouve ses pages même
  au milieu de centaines d'autres. Seul l'extrait autour du mot trouvé quitte la base, pas le texte des
  pages parcourues. La corbeille est lue de la même façon.
- `comments.ts`, `notifications.ts` : fils de discussion par page ou par passage de texte, réponses,
  résolution ; boîte de réception. Les événements temps réel ne transportent aucun contenu : le client recharge.
  Un commentaire peut mentionner une personne (`comments.mentions`) : elle reçoit une notification, à condition
  de pouvoir lire la page. Supprimer un commentaire retire les notifications qu'il avait envoyées.
- `history.ts` : versions d'une page (état Yjs), aperçu et restauration ; une sauvegarde est prise avant de restaurer.
  Chaque version garde la liste des personnes qui ont écrit depuis la précédente.
- `duplicate.ts` : copie d'une page avec ses sous-pages, ses bases, leurs lignes et les corps de page, en une
  transaction. Tout ce qui nomme un enregistrement copié (relations, liens, blocs) pointe vers sa copie ; ce qui
  nomme l'extérieur continue d'y mener. Seul ce que la personne peut lire est copié. Une page restreinte reste
  privée à qui la copie ; les autres héritent de l'endroit où la copie arrive ; un lien public n'est jamais copié.
  Avec `{ as: "row" }`, un modèle de ligne devient une ligne : même titre, placée en fin de base, numérotée.

## Base de données et déploiement

- Sans `DATABASE_URL` : Postgres embarqué (PGlite) dans `./data`. Pour le développement et les essais.
- Avec `DATABASE_URL` : Postgres réel. C'est le mode de production.
- Docker : une seule image, un processus, un port. `docker compose up -d` la lance à côté d'un Postgres réel,
  sans variable à renseigner ; lancée seule, elle utilise la base embarquée dans le volume `/data`.
  (Choix fait à la place d'une image contenant elle-même Postgres : pas de superviseur de processus maison à maintenir.)
- Une écriture rejouée avec le même identifiant de transaction n'est appliquée qu'une fois : le client peut
  renvoyer sans risque après une coupure réseau.
- Le front est découpé : l'éditeur (avec Yjs), les vues de base, KaTeX, la coloration du code et la lecture du
  Markdown collé sont chargés à la demande. Le code de l'éditeur est demandé dès le démarrage, en même temps que
  la session et les données, et non une fois la page dessinée. React et le routeur forment un fichier à part,
  qui reste dans le cache du navigateur d'une version de l'application à l'autre. Le premier écran pèse 675 Ko
  avant compression (215 Ko compressés, dont 94 pour React et le routeur), dictionnaire anglais compris : le
  charger à part ne ferait gagner que 15 Ko compressés en français, contre un aller-retour de plus en anglais.
- Interface en français et en anglais (`apps/web/src/i18n`). La phrase française sert de clé ; `en.ts` en donne
  la traduction. La langue est choisie au chargement (réglage de l'appareil, sinon langue du navigateur) et
  règle aussi les dates et les nombres. Les messages du serveur restent en français et sont traduits par le
  client, ceux qui portent une valeur grâce à des modèles (`remoteTemplates`). Un test vérifie que chaque texte
  de l'interface et chaque message du serveur a sa traduction, et qu'aucune traduction ne sert plus à rien.
- Dans l'éditeur, les extensions qui dérivent quelque chose des blocs (coloration du code, textes grisés) ne
  recalculent que les blocs touchés par une modification (`changedRanges`) : une frappe ne reparcourt pas la
  page. Chaque bloc est dessiné derrière une barrière d'erreur : un bloc qui ne peut pas s'afficher ne fait
  pas tomber la page.
- Chaque page ouverte a sa propre connexion de collaboration (une connexion partagée perdait des frappes
  quand une page était fermée puis rouverte aussitôt).
- Les migrations s'appliquent au démarrage. Le secret de session est généré au premier lancement.
- À l'arrêt, le serveur enregistre les pages en attente et attend la fin de l'écriture (dix secondes au plus).
- Passage à plusieurs serveurs : remplacer le diffuseur en mémoire (`hub.ts`) par Postgres `LISTEN/NOTIFY` ou Redis.
