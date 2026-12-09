# Feuille de route

Objectif : un espace de travail documents + bases de données, collaboratif en temps réel,
100 % libre, déployable en une commande, pensé pour les TPE.

Périmètre retenu : tout le cœur (blocs, propriétés, relations, formules, temps réel, permissions),
trois vues (table, board, calendrier), en ligne uniquement.
Hors périmètre pour l'instant : SSO, hors-ligne, mobile natif, agenda, mail, agents IA.

Légende : `[x]` fait et vérifié, `[~]` en cours ou partiel, `[ ]` à faire.

## Phase 0 — Socle

Le but de cette phase est de figer ce qui coûte cher à changer : le modèle de données,
le protocole de synchronisation et la structure du dépôt.

- [x] Monorepo TypeScript (`apps/server`, `apps/web`, `packages/shared`)
- [x] Modèle « une ligne de base est une page », opérations et réducteur partagés client/serveur
- [x] Journal de changements versionné et synchronisation temps réel des données
      (écritures optimistes, rattrapage à la reconnexion, rejeu sans doublon)
- [x] Collaboration texte (Yjs + Hocuspocus embarqué), stockage des documents dans Postgres
- [x] Comptes e-mail + mot de passe, premier démarrage, invitations par lien
- [x] Coquille de l'application : barre latérale, arbre de pages, corbeille avec restauration
- [x] Éditeur de blocs de base : titres, listes, cases à cocher, citation, code, séparateur, menu « / »
- [x] Base de données : vue table, premiers types de propriétés, tri, édition en temps réel
- [x] Base Postgres embarquée pour le développement (zéro configuration), Postgres externe par variable
- [~] Docker : `Dockerfile` et `docker-compose.yml` écrits ; la disposition de l'image a été reproduite
      et lancée à la main, mais aucune image n'a encore été construite (pas de Docker sur le poste)

Vérifié par : les tests du modèle partagé et du serveur, un essai à deux comptes dans le navigateur
(texte et cellules en direct), et une revue de code indépendante dont les constats bloquants ont été corrigés.

## Phase 1 — Éditeur complet

- [x] Blocs : encadré (callout), bloc dépliant, colonnes (2 et 3), tableau simple, image, fichier, vidéo, audio, PDF
- [x] Blocs : signet, intégration (YouTube, etc.), équation (bloc et en ligne), code avec coloration, table des matières
- [x] Blocs : sous-page, lien vers une page, **base de données dans la page** (nouvelle ou existante, depuis « / »)
- [x] Texte riche : couleurs, surlignage, liens avec fenêtre d'édition, mentions (personne, page, date)
- [x] Interactions : poignée de bloc (glisser, menu, couleur, dupliquer), « transformer en », raccourcis Markdown,
      menu « / » groupé avec recherche sans accents, coller ou déposer des fichiers
- [x] Téléversement de fichiers sur le disque du serveur, servis avec contrôle d'accès
- [x] Icône et image de couverture
- [x] Bloc synchronisé : le même contenu à plusieurs endroits, modifiable de partout (« Copier et synchroniser »)
- [x] Sélection de plusieurs blocs (Échap, Maj + flèches, glisser à la souris, tout sélectionner) pour les
      supprimer, les copier, les dupliquer, les déplacer ou les transformer ensemble
- [x] Coller du Markdown
- [x] Largeur des colonnes réglable à la souris (enregistrée et partagée), aperçu automatique des signets
      (titre et description lus par le serveur, sans image), PDF externe importé puis affiché dans la page
- [x] Stockage S3 en option pour les fichiers (AWS et services compatibles, bucket privé)

## Phase 2 — Bases de données complètes

- [x] 22 types de propriétés : texte, nombre, sélection, sélection multiple, statut, date, personne, fichiers,
      case, URL, e-mail, téléphone, relation, agrégation, formule, bouton, numéro, créé/modifié le, créé/modifié par
- [x] Relations à double sens et agrégations (rollups)
- [x] Formules : langage typé maison, listes, dates, accès à travers les relations, éditeur avec aperçu du résultat
- [x] Filtres imbriqués avec dates relatives, tris multiples, recherche dans la vue, calculs de pied de colonne
- [x] Vue tableau kanban (glisser-déposer, colonnes masquables) et vue calendrier (déplacer, créer sur un jour)
- [x] Colonnes : masquer, réordonner, redimensionner ; lignes réordonnables à la main
- [x] Changer le type d'une propriété convertit les valeurs ; supprimer une option nettoie les lignes
- [x] Sélecteur de date maison (saisie au clavier, plage, heure)
- [x] Ligne ouverte en panneau latéral, ou en pleine page
- [x] Import et export CSV
- [x] Groupement dans la vue table (sous-totaux par groupe, groupes repliables, glisser d'un groupe à l'autre)
- [x] Vues liées : une même base affichée ailleurs avec ses propres vues, filtres et tris
- [x] Table virtualisée : seules les lignes à l'écran sont dessinées (5 000 lignes s'ouvrent en un quart de seconde)
- [x] Modèles de lignes : modèle par défaut par vue, corps de page et valeurs copiés, menu « Nouveau »
- [x] Chargement paginé (premières lignes en 150 ms, réponses compressées), colonnes virtualisées
- [x] Recalcul incrémental des formules et agrégations (seules les valeurs atteintes par un changement)

## Phase 3 — Collaboration et permissions

- [x] Présence : qui est sur la page, curseurs nommés
- [x] Commentaires sur la page et sur un passage de texte, réponses, résolution ; boîte de réception
- [x] Historique des pages : versions, aperçu, restauration
- [x] Permissions par page avec héritage, à cinq niveaux (aucun accès, lecture, commentaire, modification,
      accès complet) ; invités limités aux pages partagées, lien public en lecture seule
- [x] Membres : rôles, retrait, invitations révocables et à usage unique
- [x] Mode lecture seule complet (invité, lecteur, visiteur d'un lien public)
- [x] Corbeille : restauration et suppression définitive
- [x] Recherche plein texte (titres et contenu), sans accents ni casse, respectant les permissions
- [x] Déplacer et réordonner les pages dans la barre latérale (glisser, ou « Déplacer vers… »)
- [x] Mentions dans les commentaires, avec notification
- [x] Auteurs de chaque version de l'historique, y compris quand plusieurs personnes écrivent en même temps
- [x] Dupliquer une page, avec ses sous-pages, ses bases et leurs lignes
- [x] Cellule en cours d'édition visible par les autres (table et page de la ligne)

Vérifié par : 77 tests du modèle partagé (formules, relations, agrégations, recalcul incrémental, conversions,
filtres, tris, niveaux d'accès, corbeille, CSV, annulation), 147 tests d'intégration du serveur (synchronisation,
permissions et partage, commentaires, notifications, historique, recherche et ses index, fichiers, duplication,
modèles, blocs synchronisés, montée en charge, pagination, présence, purge du journal, positions), 6 tests de
traduction et 19 du client, joués sur la base embarquée et sur Postgres 14 ; essais dans le navigateur à deux
comptes plus un invité et un visiteur sans compte, en français et en anglais. Les nouveaux tests de sécurité
(partage en déplaçant, suppression d'une page qui en contient d'autres partagées, présence des visiteurs, chaîne
de la corbeille) ont été vérifiés en retirant la règle qu'ils protègent : ils échouent alors.

Pas vérifié à la main : le glisser-déposer des blocs à la souris et au doigt (l'outil d'essai ne sait pas
glisser), le réglage `TRUST_PROXY` derrière un vrai proxy (couvert par un test).

## Reste à faire sur le socle

- [x] Interface traduisible : français et anglais, dates et nombres compris
- [x] Avertir avant de publier une page qui garde le contenu de blocs synchronisés retirés de la page, avec
      le choix de publier quand même ou d'effacer ce contenu
- [x] Tests du client : canal temps réel (reconnexion, annonces d'édition), présence, file d'envoi
      (ordre, réseau coupé, refus, session expirée), annuler et rétablir
- [x] Purge du journal `changes` après 30 jours ; un onglet absent plus longtemps recharge ses données
- [x] Annuler / rétablir sur les données structurées (⌘Z, ⌘⇧Z), effets en cascade compris
- [x] Bundle du front découpé : l'éditeur, les bases, KaTeX, la coloration du code et le Markdown sont chargés à
      la demande, l'éditeur dès le démarrage ; React et le routeur à part, gardés en cache d'une version à l'autre

## Phase 4 — Déploiement et ouverture

- [ ] Image Docker testée, modèle Railway, guide Coolify et VPS — guides VPS (Caddy, Nginx), Coolify et
      Railway écrits, `railway.json` prêt ; reste à construire l'image sur une machine qui a Docker et à
      publier le modèle depuis un compte Railway
- [x] Sauvegarde et restauration en une commande (`udon backup`, `udon restore`), copie automatique avant
      chaque mise à jour du schéma, refus de démarrer sur une base plus récente
- [x] Import de l'export Notion (ZIP Markdown + CSV) : pages, bases avec types déduits, relations, images
      et pièces jointes, liens entre pages, archives en plusieurs parties
- [x] API REST, clés d'API, webhooks signés et retentés sans perte ([docs/API.md](API.md))
- [x] Nom définitif (Udon), licence AGPL-3.0 (`LICENSE`), guide de contribution
- [x] Tests de bout en bout à deux navigateurs dans l'intégration continue (`e2e/`, `.github/workflows/ci.yml`)
- [ ] Webhooks : un événement quand le texte d'une page change (il vit dans le document Yjs, hors du journal)

## Phase 5 — Ce qui manque encore face à Notion

- [x] E-mails par le serveur SMTP de l'opérateur : mot de passe oublié, invitations à une adresse,
      notifications non lues regroupées, e-mail d'essai ; `udon reset-password` sans e-mails
- [x] Connexion avec Google (sur invitation), double authentification (application, codes de
      secours, appareil de confiance) ; `udon disable-2fa`
- [x] Favoris, pages récentes (suivies sur tous les appareils), rétroliens
- [x] Export d'une page (Markdown, HTML ; PDF par la fenêtre d'impression) et impression
- [x] Modèles de pages : six modèles proposés (avec leurs bases) et pages de l'espace proposées comme modèles
- [x] Réglages de page : pleine largeur, petit texte, police (par défaut, serif, mono), verrouillage
      (une base verrouillée garde ses lignes modifiables)
- [x] Rappels sur les dates : propriétés date des lignes et dates mentionnées dans le texte, dans la boîte
      de réception (et par e-mail s'ils restent non lus)
- [x] Plusieurs espaces par instance (créer, renommer, supprimer, passer de l'un à l'autre), espaces d'équipe
      ouverts ou fermés
- [x] Vues galerie, liste, chronologie (barres à déplacer et étirer), graphiques (colonnes, barres, courbe,
      anneau ; nombre, somme ou moyenne) et formulaires (réponses des membres, ou de tous par un lien public)
- [x] Sous-éléments et dépendances entre lignes
- [ ] Automatisations de base

## Plus tard

Hors-ligne, SSO, applications mobiles et bureau, pages publiées avec domaine personnalisé.
