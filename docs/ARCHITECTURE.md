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

## Galerie, liste, chronologie, graphique, formulaire

- Toutes les vues reçoivent les mêmes lignes, déjà filtrées et triées ; leurs réglages propres vivent dans
  `views.config` (`cardCover`, `timelineScale`, `chartType`…). La chronologie lit la date choisie
  (`dateBy`) du début à la fin ; le graphique groupe comme un tableau kanban (`groupBy`, `groupRows`) et
  compte les lignes ou additionne un nombre (`chartSeries`). Il est dessiné à la main, sans bibliothèque.
- Un formulaire pose les propriétés visibles que l'on peut remplir sans rien voir de l'espace (texte,
  nombre, sélection, date, case, lien, e-mail, téléphone : `formQuestions`) ; chaque réponse est une ligne.
- Son **lien public** (`formToken`, 256 bits) ouvre `/form/<jeton>` sans compte. L'ouvrir demande l'accès
  complet à la base, comme publier une page. Le réducteur note qui l'a ouvert (`formBy`, jamais pris de
  l'opération) : les réponses sont des transactions ordinaires en son nom, validées comme toute écriture,
  et le lien cesse de répondre dès que cette personne perd le droit d'écrire, que la base part à la
  corbeille, que la vue change de type ou que le lien est fermé. Seuls le titre, la description et les
  questions sortent ; dix réponses par adresse et par dix minutes. Une copie de la base ne reprend pas le lien.

## Sous-éléments et dépendances

- Ce sont deux relations ordinaires de la base vers elle-même, avec leur miroir, marquées d'un rôle
  (`config.role` : `parent` ou `blocked_by`, créées par `relationRoleOps`). Rien d'autre n'est stocké :
  les désactiver supprime les deux propriétés. Le réducteur n'accepte un rôle que sur une relation directe
  de la base vers elle-même et refuse qu'une ligne soit son propre parent ou se bloque elle-même.
- L'élément parent est limité à une ligne (`config.limit: 1`), y compris quand on l'écrit depuis le
  miroir « Sous-éléments ». La table imbrique les lignes (`nestRows`) : un parent filtré laisse ses
  enfants à la racine et une boucle de parents ne fait pas disparaître de ligne. Les lignes dépliées
  sont retenues par vue, sur l'appareil.
- La chronologie trace une flèche de chaque tâche vers celles qui l'attendent, en rouge quand elles se
  chevauchent. Déplacer une tâche repousse au lendemain de sa fin celles qui commençaient avant, en
  gardant leur durée, de proche en proche (`shiftDependents`), dans une seule transaction : une seule
  annulation revient en arrière. L'option se coupe par vue (`shiftDependents`).

## Automatisations

- Une base garde ses automatisations dans `pages.automations` : un déclencheur (une ligne ajoutée,
  créée, déplacée dans la base ou reçue d'un formulaire, ou une propriété qui change, éventuellement
  vers une valeur précise) et des actions (remplir une propriété de la ligne, `@today` et `@me` comme
  sur un bouton ; prévenir des membres ou les personnes d'une propriété de la ligne). `page.update`
  les change une par une (`automations: { [id]: automation | null }`, fusionné comme le format) :
  deux personnes qui modifient deux automatisations gardent chacune la sienne, et annuler ne reprend
  que celles que le changement a touchées.
- Elles s'exécutent sur le serveur, dans `commit`, juste après les opérations : `runAutomations(before,
  after, ops)` est une fonction pure du paquet partagé. Ce qu'elles écrivent part dans la même
  transaction et au nom de l'auteur du changement, qui pouvait déjà écrire ces lignes : l'application,
  un formulaire, l'API et un import se comportent pareil. Les notifications partent une fois la
  transaction validée ; plusieurs lignes d'un coup font une seule notification, sur la base.
- Seules les lignes que les opérations écrivent elles-mêmes déclenchent, pas celles changées par
  ricochet (l'autre côté d'une relation, une colonne convertie). Ce qu'écrit une automatisation n'en
  déclenche aucune autre, donc pas de boucle. Une automatisation devenue invalide (une option ou une
  propriété supprimée) est ignorée, sans jamais bloquer le changement. « Aujourd'hui » est compté dans
  le fuseau où l'automatisation a été réglée. Une copie de la base garde ses automatisations, pointées
  sur ses propres propriétés. Une ligne copiée ou faite d'un modèle dans une base qui existait déjà
  est une ligne ajoutée ; les lignes d'une base copiée entière n'en sont pas.
- Comme ses vues, ses propriétés et ses boutons, les automatisations font partie de la structure de
  la base : quiconque la lit les reçoit (noms, messages, personnes prévenues, qu'un invité voit déjà
  dans la liste des membres). Seuls ceux qui y écrivent les modifient. Une même notification, sur la
  même page, n'est pas répétée tant qu'elle n'est pas lue dans les dix minutes.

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
- Cinq niveaux, du plus faible au plus fort : aucun accès, lecture, commentaire, modification, accès complet
  (`AccessLevel`). L'accès complet ajoute à la modification le droit de décider qui voit la page. Le code
  passe par `canRead`, `canComment`, `canWrite`, `canShare` : il ne compare jamais des niveaux à la main.
- Chaque page peut restreindre ou élargir ce que donne le rôle (`pages.access`) : niveau pour les membres
  (`members`), personnes nommées (`grants`), lien public en lecture. Une page sans réglage hérite de son parent ;
  sans aucun réglage, un membre a l'accès complet et un invité rien. Un invité nommé avec l'accès complet
  est ramené à la modification.
- Changer le partage d'une page demande l'accès complet. Le déplacer aussi, quand le déplacement change
  la page qui décide de son partage (`sharingSource`) : sinon pouvoir modifier suffirait pour ouvrir une page
  à tous. Personne ne peut se retirer à lui-même l'accès complet ; l'interface s'ajoute d'office quand un
  réglage le lui retirerait. Mettre à la corbeille ou supprimer une page demande de pouvoir modifier chacune
  des pages partagées à part qu'elle contient. Un invité ne change jamais un partage, ni directement ni en
  déplaçant dans une base une page qui a ses propres réglages (une ligne n'en a pas : elle est partagée par
  sa base).
- Une invitation à usage unique est réservée au compte créé avec elle (`invites.claimed_by`). Promouvoir un
  invité retire les droits nommés qui ne lui donnent plus rien de plus que son nouveau rôle ; un administrateur
  rétrogradé perd les invitations qu'il avait créées.
- Rien n'est mis en cache : chaque décision relit la chaîne des parents dans la transaction en cours.
  Déplacer une page ou changer son partage prend donc effet immédiatement.
- L'instantané de l'espace, les canaux temps réel, la recherche, les commentaires, les notifications,
  l'historique et les fichiers filtrent tous par ce module. Quand un partage change, les connexions
  concernées sont réévaluées (`hub.accessChanged`) sans faire attendre la personne qui a fait le changement :
  les réévaluations d'un espace passent l'une après l'autre, celles qui attendent sont fusionnées, et seules
  les personnes que le changement peut toucher rechargent leur arbre (`AccessScope`). Une page mise à la
  corbeille ou supprimée coupe aussi les lecteurs de ses liens publics et de son corps ; une page déplacée
  fait revérifier ses liens publics.
- Chaque changement d'accès marque l'espace (`workspaces.access_seq`, pris dans la séquence du journal).
  Un client qui rattrape son retard depuis avant cette marque recharge tout, plutôt que de rejouer un journal
  filtré par des droits qui ont changé entre-temps ; de même pour un canal que le serveur lui refuse. Un
  abonnement ou une connexion d'édition qui s'ouvre pendant une réévaluation est revérifié (`hub.accessEpoch`),
  et un changement de rôle s'applique aux connexions ouvertes avant la réponse.
- Le lecteur anonyme d'un lien public ne reçoit pas la présence des autres (noms, curseurs) : le serveur
  retire ces messages de ce qu'il lui envoie.
- Lien public : jeton aléatoire de 43 caractères (256 bits), unique et indexé (`pages_public_token_idx`), lecture seule,
  sans compte ; la page est servie par `GET /api/public/:token`.
- Invitations : par rôle, ou limitées à une page (invité) ; révocables, à usage unique en option, valables 7 jours.

### Plusieurs espaces, espaces d'équipe

- Une instance porte autant d'espaces que l'on veut (`features/workspaces.ts`) : toute personne membre d'un
  espace (pas seulement invitée) en crée un, dont elle est propriétaire ; un administrateur le renomme ; un
  propriétaire le supprime en tapant son nom (tout part avec lui, fichiers compris, sans corbeille). Le
  navigateur ouvre un espace à la fois : celui de la page de l'adresse, sinon le dernier ouvert dans ce
  navigateur ; un lien vers une page d'un autre de ses espaces y bascule.
- Un espace d'équipe est une page de premier niveau marquée comme telle (`pages.teamspace`). Ses membres sont
  les personnes que nomme son partage ; un espace d'équipe fermé est une page restreinte. Le moteur
  d'accès, le temps réel, la corbeille et les déplacements s'y appliquent donc sans rien de particulier.
  Rejoindre ou quitter, c'est ajouter ou retirer son propre nom : quitter est permis même quand on y perd
  l'accès, seule exception à la règle qui empêche de se retirer l'accès complet. Il reste au premier niveau
  (le réducteur refuse de le placer ailleurs), n'a pas de lien public, n'est pas recopié comme espace
  d'équipe par une duplication, et le mettre à la corbeille ou le réordonner demande l'accès complet.

## Fonctions autour des pages

`apps/server/src/features/` regroupe ce qui n'est pas une opération du réducteur :

- Corbeille : une page mise à la corbeille y emporte tout ce qu'elle contient. Rien ne peut être créé ni déplacé
  sous une page de la corbeille, à quelque hauteur qu'elle soit, et une page ne peut pas revenir seule sous une
  page qui y est encore : elle n'apparaîtrait nulle part. Restaurée depuis la corbeille, elle revient donc à la
  racine ; une ligne revient avec sa base. La suppression définitive efface la page, son corps et ses versions ;
  ses fichiers téléversés partent ensuite avec la purge des fichiers (voir `files.ts`), s'ils ne servent nulle part ailleurs.
- `files.ts` : téléversement, service des fichiers avec contrôle d'accès. Le contenu va sur le disque
  (`DATA_DIR/files`) ou dans un bucket S3 (`storage.ts`, `S3_BUCKET`) : la signature AWS v4 y est écrite à la
  main (une centaine de lignes, vérifiée sur les valeurs de test publiées par AWS) plutôt que d'ajouter le SDK.
  Un PDF collé par son adresse est importé (`/files/import`) : un cadre vers un autre site ne peut pas être
  isolé, un fichier de l'instance si. Seul un vrai PDF (`%PDF-`) de 50 Mo au plus est gardé.
  Un fichier appartient à un espace, pas à une page : `purgeFiles`, lancée toutes les 20 heures avec celle du
  journal, retire (contenu puis ligne, par paquets de 200) ceux auxquels plus rien ne renvoie. Les corps sont
  lus par paquets de 16 Mo au plus (leurs tailles d'abord, que Postgres connaît sans les lire), et la purge
  rend la main entre deux paquets : la base embarquée répond dans le même processus. L'arrêt du serveur
  enregistre d'abord les pages en attente, puis interrompt la purge au paquet suivant. Un envoi est enregistré
  en base avant que son contenu soit écrit : un arrêt entre les deux laisse une ligne sans contenu, que la
  purge retire, jamais un contenu qu'aucune ligne ne nomme ; un envoi qui échoue retire son contenu, puis sa
  ligne, et garde la ligne si le contenu n'a pas pu partir. Sur disque, un contenu est écrit dans un fichier
  temporaire puis renommé : un fichier au nom d'un id est toujours entier. Un fichier est nommé par son
  id, dans son adresse ; tout id trouvé compte, où qu'il soit : couverture, icône et valeurs des pages et des
  lignes, corps et versions gardées des corps (une restauration ramène ses fichiers), pages de la corbeille
  comprises, et de tous les espaces (une page collée d'un espace dans un autre garde ses adresses), ainsi que
  les documents ouverts en ce moment, que le serveur n'a pas encore enregistrés. Un état
  Yjs garde chaque chaîne d'un seul tenant en UTF-8, attributs de bloc (`src`) comme de texte (`href`) : le
  corps est lu octet par octet, sans être décodé. Un fichier n'est candidat que 24 h après son envoi (il est
  envoyé avant que le corps qui le montre soit enregistré), puis la première purge qui ne le trouve nulle part le
  marque (`unused_since`) et il ne part qu'à une purge suivante, 20 h plus tard au moins, si rien ne l'a repris
  entre-temps : une référence peut passer d'une ligne pas encore lue à une ligne déjà lue pendant la purge
  (un bloc coupé d'une page et collé dans une autre). Le journal ne compte pas : annuler, dans un onglet
  resté ouvert plus d'un jour, la suppression d'une couverture peut ramener une image partie ; un bloc copié
  dans le presse-papiers et collé deux jours plus tard aussi.
- `preview.ts` : aperçu d'un signet (titre, description, nom du site), mis en cache une heure, 30 par
  minute et par personne. Pas d'image : chaque lecteur appellerait sinon le site lié.
- `outbound.ts` : lecture d'une adresse saisie par quelqu'un, pour les deux précédents. Seul l'internet
  public est atteint : l'adresse est vérifiée au moment d'ouvrir la connexion (et à chaque redirection),
  ce qui ferme aussi la porte à un nom qui changerait d'adresse entre la vérification et la requête.
- `search.ts` : recherche dans les titres et le texte des pages (projection du texte des documents Yjs),
  insensible à la casse et aux accents des alphabets latin, grec et cyrillique, filtrée par les permissions.
  La base replie le texte avec la fonction SQL `app_fold` (migration `0011`), générée depuis `foldText` du
  navigateur pour donner lettre pour lettre le même résultat ; des index trigrammes (`pg_trgm`) sur
  `app_fold(title)` et `app_fold(text)` évitent de relire toutes les pages à chaque frappe, et la boîte de
  recherche annule la requête précédente. Les candidats sont lus par paquets dans
  un ordre fixe (titres d'abord) jusqu'à avoir assez de pages lisibles : un invité trouve ses pages même
  au milieu de centaines d'autres. Seul l'extrait autour du mot trouvé quitte la base, pas le texte des
  pages parcourues. La corbeille est lue de la même façon.
- `navigation.ts` : favoris (100 au plus) et pages récentes de chaque personne, en base pour la suivre d'un
  appareil à l'autre ; personne d'autre ne les voit. Le client signale l'ouverture d'une page ; seules les 50
  dernières visites sont gardées par personne et par espace. Une page qu'on ne peut plus lire ou mise à la
  corbeille sort des listes sans y être oubliée : restaurée, elle y revient. Les rétroliens viennent des liens
  que garde chaque corps (`page_docs.links`, index GIN) : bloc de lien vers une page, mention d'une page, lien
  `/p/<id>` dans le texte, contenu des blocs synchronisés gardés dans la page. Ils sont relus à chaque
  enregistrement d'un corps, avec son texte (`bodyIndex`). Les corps enregistrés avant cette colonne
  (`links` à `NULL`) sont lus en arrière-plan au démarrage, par paquets de 20 ; l'arrêt du serveur l'interrompt.
- Export (`packages/shared/src/export.ts`, `apps/web/src/page/export.ts`) : le navigateur lit le corps vivant
  de la page (le même document que l'éditeur, emprunté le temps de l'export) et l'écrit en Markdown (CommonMark,
  avec tableaux, cases à cocher et barré de GitHub) ou en page HTML autonome, au style proche de l'éditeur. Les
  pages liées ou mentionnées ne sont nommées que si le lecteur les voit ; les adresses de l'instance deviennent
  absolues ; seules les adresses sûres (`safeHref`) sont gardées. Une ligne de base commence par ses valeurs.
  Le PDF passe par la fenêtre d'impression du navigateur (« Enregistrer au format PDF ») : une feuille
  d'impression ne garde que la page, en clair quel que soit le thème. Pas de PDF côté serveur : il faudrait
  un navigateur sans tête dans l'image. Une base s'exporte en CSV depuis ses vues.
- `comments.ts`, `notifications.ts` : fils de discussion par page ou par passage de texte, réponses,
  résolution ; boîte de réception. Les événements temps réel ne transportent aucun contenu : le client recharge.
  Commenter demande le niveau commentaire ; résoudre, de pouvoir modifier la page ou d'avoir écrit dans le fil.
  Un commentaire peut mentionner une personne (`comments.mentions`) : elle reçoit une notification, à condition
  de pouvoir lire la page. Modifier un commentaire met à jour les extraits, prévient les personnes ajoutées et
  retire la notification de celles qui ne sont plus nommées ; le supprimer retire celles qu'il avait envoyées.
  Réponses et notifications sont liées à leur commentaire par des clés étrangères (`ON DELETE CASCADE`). La boîte
  de réception est lue par paquets jusqu'à 100 notifications lisibles, et le compteur ne compte que celles-là.
  Les notifications lues sont effacées après 90 jours, les autres après un an (`purgeNotifications`).
- `history.ts` : versions d'une page (état Yjs), aperçu et restauration ; une sauvegarde est prise avant de restaurer.
  Une version garde l'état qu'une sauvegarde va remplacer, au plus toutes les 10 minutes : ce qui était écrit
  juste avant une erreur (une page vidée par mégarde) se retrouve toujours. Chaque version garde la liste des
  personnes qui ont écrit depuis la précédente. Les versions s'espacent avec l'âge : toutes celles du dernier
  jour, la dernière de chaque heure pendant une semaine, la dernière de chaque jour pendant trois mois.
- `duplicate.ts` : copie d'une page avec ses sous-pages, ses bases, leurs lignes et les corps de page, en une
  transaction. Tout ce qui nomme un enregistrement copié (relations, liens, blocs) pointe vers sa copie ; ce qui
  nomme l'extérieur continue d'y mener. Seul ce que la personne peut lire est copié. La copie est
  partagée comme l'original, dont les réglages sont copiés sauf le lien public ; qui n'avait pas l'accès complet
  à l'original le reçoit sur sa copie. Le reflet d'une relation restée hors de la copie devient une relation
  propre à la copie, qui garde les lignes qu'il montrait : la copie et ses agrégations montrent ce que montrait
  l'original.
  Avec `{ as: "row" }`, un modèle de ligne devient une ligne : même titre, placée en fin de base, numérotée.
- Réglages de page (`PageFormat` dans `packages/shared/src/types.ts`, `apps/web/src/page/format.ts`) : pleine
  largeur, petit texte, police (par défaut, serif, mono) et verrouillage, dans la colonne `pages.format`, qui ne
  garde que ce qui diffère du réglage par défaut. `page.update` les fusionne réglage par réglage : deux
  personnes qui en changent deux en même temps gardent chacune le sien. Le verrou protège des erreurs, pas des
  personnes : qui peut modifier la page peut la déverrouiller, et le serveur ne le vérifie pas. Une page
  verrouillée garde son titre, son icône, sa couverture et son corps ; une base verrouillée garde ses
  propriétés et ses vues, mais ses lignes restent modifiables. Une page faite à partir d'un modèle naît
  déverrouillée. Le lien public montre la mise en page, pas le verrou.
- `reminder-sync.ts`, `reminders.ts` : rappels sur les dates (`packages/shared/src/reminders.ts`). Un rappel
  tient dans la date qu'il concerne : la valeur d'une propriété date (`DateValue.reminder`) ou une mention de
  date dans le texte (attributs `remind`, `remindZone`, `remindBy`). Il vaut pour la personne qui l'a mis :
  pour une ligne, le réducteur l'inscrit d'après l'auteur de l'opération, jamais d'après ce qu'elle envoie, et
  la garde quand quelqu'un d'autre déplace seulement la date ; pour un corps, un rappel nouveau n'est retenu que
  s'il nomme quelqu'un qui a écrit dans cet enregistrement. Une date sans heure est rappelée à 9 h dans le
  fuseau de cette personne, heure d'été comprise. La table `reminders` suit ces sources : chaque transaction
  y écrit les rappels des lignes qu'elle change (`persistDiff`), chaque enregistrement d'un corps ceux de ses
  mentions. Toutes les 30 secondes, le serveur prend ce qui est dû (en le marquant envoyé avant d'envoyer :
  deux serveurs n'envoient pas deux fois), vérifie que la page est lisible et hors corbeille, et dépose une
  notification « reminder » ; l'e-mail suit par le récapitulatif des notifications non lues. Un rappel déjà
  passé quand on le pose n'est jamais envoyé ; un rappel dû depuis plus d'un jour (serveur arrêté) non plus.
  Une copie (duplication, modèle) rappelle celui qui l'a faite.
- `templates.ts` : modèles de pages. La galerie offre deux sortes de modèles. Les modèles proposés par
  l'application (`apps/web/src/shell/builtin-templates.ts`, écrits dans chaque langue) sont décrits par le client :
  un titre, une icône, un corps en Markdown et, s'il y a lieu, une base et ses propriétés ; le serveur les valide,
  crée la page, sa base et son corps en une transaction. Les modèles de l'espace sont des pages proposées par
  qui peut les modifier (`page_templates`, 200 au plus) : elles gardent leurs permissions, et chacun ne voit
  que celles qu'il peut lire. S'en servir copie la page (`createCopier`, placement `"top"`) avec ses sous-pages
  et ses bases, en fin de premier niveau, sans « (copie) » dans le titre ; elle est
  partagée comme une nouvelle page, pas comme le modèle. Une ligne de base a ses propres modèles et ne peut pas être proposée. Un invité ne crée pas de page,
  donc ne se sert pas des modèles.

## API et webhooks

- API REST sous `/api/v1` (`features/api.ts`), une sous-application Hono à part : elle n'accepte qu'une clé
  dans `Authorization: Bearer`, jamais le cookie de session, et n'a donc pas besoin de la protection contre
  les requêtes d'autres sites. Une clé (`udon_` + 32 octets aléatoires) n'est gardée que par son empreinte
  SHA-256. Elle agit au nom de son créateur, avec son rôle et ses accès du moment, relus à chaque requête.
  Seul un administrateur crée des clés et des webhooks : quand il cesse de l'être (rétrogradé ou retiré), ses
  clés de l'espace sont supprimées et ses webhooks coupés (`last_error = 'creator'`), dans la même
  transaction ; le promouvoir de nouveau ne les ranime pas. 600 requêtes par minute et par clé, comptées en mémoire.
- Les écritures passent par les mêmes opérations que l'interface (`executeTx`) : mêmes contrôles de droits,
  même journal, mêmes notifications aux onglets ouverts. Le contenu donné en Markdown est converti en blocs
  (`@app/shared/markdown`, avec le lexer de `marked`) puis en document Yjs selon la convention de
  y-prosemirror (`@app/shared/ydoc`) ; à la création, il est écrit dans la même transaction que la page.
  Remplacer le contenu d'une page passe par une connexion directe au document collaboratif, pour que ceux
  qui l'ont ouverte le voient, après avoir gardé l'ancien contenu comme version. Le Markdown est converti
  avant toute écriture : un texte refusé (422) ne change ni le titre ni le corps. Le lexer lit chaque niveau
  de liste ou de citation dans un appel de fonction : un texte imbriqué sur plus de 64 niveaux est refusé
  avant d'être lu, d'après ses marques en début de ligne (blocs de code exclus), et un texte qui donnerait
  plus de 50 000 nœuds (blocs et textes) aussi. Les nœuds sont écrits dans le document Yjs par paquets de 5 000.
- Webhooks (`webhooks.ts`) : chacun avance un curseur dans le journal des changements (`delivered_seq`),
  donc rien n'est perdu ni envoyé dans le désordre, même après un redémarrage. Une publication du hub
  réveille les webhooks de l'espace ; un balayage toutes les 30 s reprend ceux qui attendent un réessai.
  Un webhook n'a qu'un envoi en cours à la fois. Les changements envoyés sont filtrés comme ceux qu'un
  onglet de son créateur recevrait. Délai entre deux essais : 30 s doublées à chaque échec, 6 h au plus ;
  arrêt après 18 échecs (environ deux jours). Envoi par `postJson` (`features/outbound.ts`) : adresses
  privées refusées sauf `WEBHOOK_PRIVATE_NETWORKS`, adresse résolue une fois puis utilisée telle quelle
  (pas de changement d'adresse entre la vérification et l'envoi), redirections non suivies, 10 s au plus.
- Le texte tapé dans l'éditeur ne passe pas par le journal (il vit dans le document Yjs) : il ne produit pas
  d'événement de webhook.

## E-mails

- Optionnels (`SMTP_URL`, `SMTP_FROM`, et `APP_URL` obligatoire : un lien n'est jamais écrit d'après
  l'en-tête `Host` d'une requête, que n'importe qui choisit). Le client SMTP est écrit à la main
  (`mail/smtp.ts`, deux cents lignes) plutôt qu'avec une dépendance, comme la signature S3 : TLS d'emblée
  (`smtps://`) ou STARTTLS, identification PLAIN ou LOGIN, jamais d'identifiants sur une connexion
  restée en clair, rien de ce qui a été lu avant le chiffrement n'est gardé. Les adresses sont vérifiées
  avant d'entrer dans une commande ; le message (`mail/message.ts`) est en base64, en-têtes encodés
  selon la RFC 2047, en texte et en HTML.
- Une requête n'envoie rien elle-même : elle écrit l'e-mail dans `outbox`, que `mail/outbox.ts` vide
  en arrière-plan, un à la fois. Un refus temporaire (4xx, réseau) est retenté après 1, 2, 4… minutes,
  quatre heures au plus, douze fois ; un refus définitif (5xx) et un e-mail passé sa date (un lien de
  mot de passe vaut une heure) sont abandonnés. Un e-mail envoyé est effacé, avec le lien qu'il porte.
  `outbox` n'entre pas dans les sauvegardes : restaurés ailleurs, ces e-mails partiraient périmés.
- Mot de passe oublié : le jeton est celui de Better Auth (`/api/auth/request-password-reset`, une
  heure, un usage, sessions fermées ensuite) ; trois e-mails par heure et par compte au plus, en plus
  de la limite par adresse IP de Better Auth, et la même réponse qu'un compte existe ou non. Sans
  e-mails, `udon reset-password` crée le même jeton (par le serveur en marche, comme `udon backup`).
- Notifications : une notification encore non lue dix minutes après son arrivée part par e-mail,
  regroupée avec les autres de la même personne et du même espace, si elle n'a pas coupé ces e-mails
  et peut encore lire la page. Chaque notification n'est examinée qu'une fois (`emailed_at`, avec un
  index partiel sur celles qui ne le sont pas), envoyée ou non ; au-delà de trois jours, elle ne part
  plus. Les e-mails sont écrits dans la langue de l'interface de leur destinataire, que le client
  enregistre à chaque démarrage (`user_settings`) ; une invitation, dans celle de qui invite.

## Comptes : Google et double authentification

- Qui peut créer un compte est décidé à un seul endroit, `accountGate` (`invites.ts`), branché sur le
  hook `user.create.before` de Better Auth : n'importe qui tant que l'instance n'a pas d'espace (pour
  la créer), ensuite seulement avec une invitation valide, quelle que soit la voie (formulaire ou retour
  de Google). Le formulaire donne l'invitation dans `x-invite-token` ; pour Google, la page de
  l'invitation la pose d'abord dans un cookie `udon_invite` (HttpOnly, SameSite=Lax, chemin
  `/api/auth`, un quart d'heure), que le navigateur renvoie au retour de Google. Le hook `after`
  réserve une invitation à usage unique au compte créé ; elle ne tient pas l'adresse pour vérifiée
  (un lien d'invitation se transmet). Au retour de Google, le cookie est effacé, qu'il ait servi ou non.
- Google (`socialProviders.google`) : l'adresse de retour est construite depuis `APP_URL`. Un compte
  existant n'est jamais lié à Google sur la seule foi de l'adresse (`disableImplicitLinking`) : on le
  lie depuis « Mon compte » (`/api/auth/link-social`), connecté aux deux. Les erreurs reviennent
  dans `?error=` et sont dites en clair (`lib/google.tsx`).
- Double authentification : le plugin `twoFactor` de Better Auth (table `two_factor`, secret et codes
  chiffrés avec le secret de l'instance). Après le mot de passe, la connexion répond
  `twoFactorRedirect` sans ouvrir de session ; un cookie signé de dix minutes porte l'étape suivante,
  cinq essais au plus, et dix codes faux d'affilée bloquent le compte un quart d'heure. « Faire
  confiance à cet appareil » évite le code trente jours sur ce navigateur. Les vérifications des
  origines restent actives sous les tests (`disableOriginCheck: false`), que Better Auth sinon saute.
- Choix assumé : la connexion avec Google ne demande pas le code de double authentification d'Udon.
  Elle prouve la possession du compte Google, qui a sa propre validation en deux étapes ; le code
  protège le mot de passe d'Udon. Comme le lien à Google ne se fait que connecté, personne n'ajoute
  par là une porte à un compte qui n'est pas le sien.
- Le QR code est dessiné dans la page (`lib/qr.ts`, encodeur écrit à la main, versions 1 à 40, niveau
  M) : l'adresse `otpauth://` porte le secret, elle n'est envoyée à aucun service.
- `udon disable-2fa` passe par le serveur en marche, comme `udon reset-password`.

## Import depuis Notion

- L'export « Markdown & CSV » arrive comme corps de la requête, écrit sur disque au fil de l'eau (1 Go au
  plus), puis lu par un lecteur ZIP maison (`zip.ts`) : le répertoire central d'abord, puis chaque
  fichier à sa place, à la demande. ZIP64 compris ; un export découpé en parties (une archive
  d'archives) est déplié sur disque. Une entrée qui se décompresse au-delà de la taille qu'elle annonce,
  ou dont la somme de contrôle ne correspond pas, est refusée, comme une archive dont les entrées se
  chevauchent ou dont une entrée compressée est plus grosse que ce que sa taille permet : pas de bombe de
  décompression. Au plus 200 000 entrées (toutes parties comprises), 20 Mo par page, 64 Mo de texte et 8 Go
  de fichiers par import, et deux imports à la fois.
- La conversion (`notion.ts`) reconstruit l'arbre à partir des chemins : `Titre <id>.md` est une page,
  le dossier `Titre <id>/` son contenu ; `Titre <id>.csv` (ou `_all.csv`, toutes les lignes) une base,
  les `.md` de son dossier ses lignes, rapprochées des lignes du CSV par leur titre (deux lignes de même
  titre, par les propriétés que leur page affiche). Les liens relatifs
  et les adresses `notion.so` mènent aux pages importées (par le chemin, sinon par l'identifiant Notion) ;
  images et pièces jointes deviennent des fichiers de l'espace. Une ligne qui n'est qu'un lien vers une
  sous-page devient le bloc de cette sous-page, et une sous-page jamais citée est ajoutée à la fin.
  Chaque corps est converti en état Yjs dès qu'il est lu, et son texte relâché : la mémoire tenue est celle
  des états, plus petits que les arbres de blocs ; le serveur rend la main entre deux pages. Tout ce qui
  parcourt l'export est linéaire (en-têtes du CSV, rapprochement des lignes par un index de leurs valeurs,
  relations) : un export hostile ne peut pas faire durer l'import au carré de sa taille. Une page de plus
  de 250 000 blocs arrête l'import avec son nom (`too-complex`) ; un fichier dont l'adresse dépasse
  2 000 caractères est laissé de côté et compté (`skippedFiles`).
- Le CSV ne donne pas de types : chaque colonne reçoit celui que toutes ses valeurs permettent, du plus
  précis au plus général (relation, fichiers, case, nombre avec euro ou pourcentage, date en anglais,
  en français ou en chiffres, URL, e-mail, sélection multiple, sélection), et du texte sinon. Dans le
  doute, c'est du texte : un numéro de téléphone, un code postal ou une référence à zéro en tête, un
  nombre qui se lit autrement en anglais et en français (`1,200`), une date dont on ne sait pas si le
  jour vient avant le mois, une adresse avec des virgules ne deviennent ni nombre, ni date, ni sélection.
- Tout entre en une transaction, par les mêmes opérations que l'interface (droits vérifiés, journal,
  webhooks) : pages, propriétés et lignes d'abord, relations ensuite, puis les corps des pages et les
  fichiers. Un échec n'en laisse rien, fichiers déjà stockés compris ; chaque fichier est enregistré en base
  (marqué inutilisé) avant d'être stocké, et ceux d'un import arrêté net partent avec la purge, comme les
  archives restées sur disque.

## Tests

- Paquet partagé et client : Vitest, sans navigateur (le schéma réel de l'éditeur est construit avec
  `getSchema`). Serveur : Vitest contre un vrai serveur démarré sur un port libre, sur la base embarquée,
  ou sur Postgres avec `TEST_DATABASE_URL` (une base vide par fichier).
- De bout en bout (`e2e/`, Playwright) : l'application construite, servie comme en production sur une base
  vierge, et deux personnes dans deux contextes de navigateur (deux sessions) : texte écrit à deux,
  lignes de base, corbeille, import Notion. Les tests se suivent dans un même espace.
- Intégration continue (`.github/workflows/ci.yml`) : types, tests sur la base embarquée, tests du serveur
  sur Postgres 16, puis les tests de bout en bout avec Chromium.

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
- Les migrations s'appliquent au démarrage, toutes dans une transaction. Si la base contient des données, le
  serveur en écrit d'abord une copie dans `DATA_DIR/backups` (les cinq dernières sont gardées). Une version
  plus ancienne refuse de démarrer sur une base qu'une plus récente a migrée. Le secret de session est généré
  au premier lancement.
- Sauvegarde (`backup.ts`) : un fichier gzip de lignes JSON, lu et écrit en flux quelle que soit sa taille.
  Il commence par la version du format (2) et la date de la dernière migration de la base, puis contient
  chaque table, parents avant enfants, puis les fichiers envoyés (par morceaux de 1 Mo), et se termine par le
  compte de ce qu'il contient, la liste des fichiers absents du stockage et celle des fichiers abîmés (taille
  différente de celle enregistrée). Une sauvegarde sans cette dernière ligne est coupée. Les tables sont
  d'abord écrites dans un fichier temporaire, puis copiées vers la destination : la transaction de lecture
  ne reste pas ouverte au rythme d'un lecteur lent (un téléchargement), et la base peut avancer. Les tables sont celles de la base telle qu'elle est, lues dans son catalogue (clés primaires
  et étrangères), pas celles que le code connaît. Les lignes sont écrites et relues par Postgres lui-même
  (`row_to_json`, `json_populate_recordset`), donc chaque type passe tel quel, avec la base embarquée comme
  avec une vraie. La lecture des tables se fait dans une transaction `repeatable read` : une photo cohérente,
  même pendant que les gens travaillent ; les fichiers qu'elle nomme sont copiés après, hors transaction (ils
  ne changent jamais). Un stockage illisible (clés fausses, réseau coupé) fait échouer la sauvegarde ; seul
  un fichier absent est sauté, et signalé ; un accès refusé par S3 dit quelles permissions donner à la clé. Une destination qui se ferme ou se remplit arrête l'écriture au
  lieu de la bloquer. `udon backup` écrit dans `<fichier>.partial`, relit le tout, puis le renomme : un
  fichier au nom d'une sauvegarde est toujours entier. Le format 1 (fichiers avant les tables) se lit encore.
- Restauration : seulement dans une base vide. Le schéma est d'abord amené au niveau de la sauvegarde, les
  lignes entrent en une transaction (une sauvegarde coupée ou incohérente ne laisse rien, et les fichiers déjà
  copiés sont retirés), puis les migrations suivantes s'appliquent comme sur l'instance d'origine. Les compteurs
  reprennent après les valeurs restaurées, et chaque espace est marqué comme changé : les onglets ouverts avant
  rechargent leurs données au lieu de rattraper un journal qui n'est plus celui qu'ils ont vu (un onglet « en
  avance » sur le journal est aussi renvoyé au rechargement). Avec la base embarquée, `udon restore` remplit
  un nouveau dossier (`pg-restauration-<date>`) qui ne prend la place de `pg` qu'une fois la restauration
  réussie : un échec laisse tout comme avant, y compris quand les migrations suivantes échouent. Avec
  `--replace`, la base actuelle n'est même pas ouverte : elle peut être celle qu'on remplace parce qu'abîmée.
- La base embarquée n'appartient qu'à un processus. Le serveur l'annonce dans `DATA_DIR/udon.lock` (processus,
  machine, démarrage de la machine, jeton, lisible du seul propriétaire) avant même d'ouvrir la base, puis y
  ajoute son port quand il écoute. Le fichier est créé à côté puis lié à son nom (`link`), qui échoue s'il
  existe déjà : deux processus qui démarrent ensemble ne peuvent pas le prendre tous les deux. Le serveur le
  rafraîchit toutes les 30 s. Un second serveur refuse le dossier, `udon restore` aussi (il prend le verrou
  pendant qu'il travaille), et `udon backup` demande la sauvegarde au serveur en marche par
  `/api/local/backup` au lieu d'ouvrir la base dans son dos ; si ce serveur ne répond pas d'ici, la commande
  refuse plutôt que d'ouvrir la base. Un verrou est repris quand son processus est mort, quand il date
  d'avant le dernier démarrage de la machine, quand il vient d'une autre machine (un volume partagé) et n'a
  pas été rafraîchi depuis 3 minutes, ou quand il porte le numéro du processus lui-même sans que celui-ci
  le tienne (un conteneur précédent). Sans le jeton, ces adresses répondent qu'elles n'existent pas.
- Une requête dure au plus 2 heures (`requestTimeout` du serveur Node) : assez pour envoyer un export
  Notion ou télécharger une sauvegarde de plusieurs gigaoctets.
- À l'arrêt, le serveur enregistre les pages en attente et attend la fin de l'écriture (dix secondes au plus).
- Passage à plusieurs serveurs : remplacer le diffuseur en mémoire (`hub.ts`) par Postgres `LISTEN/NOTIFY` ou Redis.
