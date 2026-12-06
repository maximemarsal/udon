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
- [x] Base de données : vue table, 14 types de propriétés, tri, édition en temps réel
- [x] Base Postgres embarquée pour le développement (zéro configuration), Postgres externe par variable
- [~] Docker : `Dockerfile` et `docker-compose.yml` écrits ; la disposition de l'image a été reproduite
      et lancée à la main, mais aucune image n'a encore été construite (pas de Docker sur le poste)

Vérifié par : 10 tests du modèle partagé, 18 tests d'intégration du serveur (joués sur la base embarquée
et sur Postgres 14), un essai à deux comptes dans le navigateur (texte et cellules en direct), et une
revue de code indépendante dont les constats bloquants ont été corrigés (plantage sur requête
malformée, écritures cloisonnées par espace, origine des requêtes, taille des entrées, modifications
conservées hors ligne, options et réglages de vue modifiés à plusieurs).

Reste à faire sur ce socle, repéré pendant l'essai :

- [ ] Déplacer et réordonner les pages dans la barre latérale (l'opération existe, pas l'interface)
- [ ] Interface des filtres (le moteur existe), masquage et réordonnancement des colonnes
- [ ] Supprimer une option de sélection ne nettoie pas encore les lignes qui l'utilisaient
- [ ] Changer le type d'une propriété ne convertit pas encore les valeurs existantes
- [ ] Sélecteur de date maison (aujourd'hui : champ natif du navigateur)
- [ ] Mode lecture seule complet pour le rôle invité (les écritures sont refusées, l'interface reste éditable)
- [ ] Interface traduisible (les textes sont en français, en dur)
- [ ] Découper le bundle du front (1,2 Mo aujourd'hui)
- [ ] Tests du client (file d'envoi, annulation, reconnexion) : aujourd'hui seul le serveur est testé
- [ ] Virtualiser la table et paginer les lignes (une base est chargée entière, plafond de 20 000 lignes)
- [ ] Purge du journal `changes`
- [ ] Invitations : révocation et usage unique (aujourd'hui valables 7 jours, réutilisables)
- [ ] Limitation des tentatives de connexion par adresse IP derrière un proxy (en-tête à déclarer)
- [ ] Annuler / rétablir sur les données structurées (l'éditeur de texte l'a déjà)

## Phase 1 — Éditeur complet

- [ ] Blocs : callout, toggle, colonnes, tableau simple, image, fichier, vidéo, audio, PDF
- [ ] Blocs : bookmark, embed, équation (bloc et en ligne), code avec coloration, table des matières
- [ ] Blocs : sous-page, lien vers une page, base de données intégrée, bloc synchronisé
- [ ] Texte riche : couleurs, surlignage, mentions (personne, page, date), liens
- [ ] Interactions : poignée de glisser-déposer, sélection multi-blocs, « transformer en », raccourcis Markdown
- [ ] Téléversement de fichiers (disque local, S3 en option)
- [~] Icône de page faite ; reste l'image de couverture

## Phase 2 — Bases de données complètes

- [ ] Propriétés : statut, personne, fichiers, identifiant unique, créé par, modifié par, bouton
- [ ] Relations (bidirectionnelles) et rollups
- [ ] Formules : langage typé, listes, fonctions, accès à travers les relations, recalcul incrémental
- [ ] Filtres imbriqués, tris multiples, groupement, calculs de pied de colonne
- [ ] Vue board (kanban) et vue calendrier
- [~] Vues liées, modèles de lignes ; la page de ligne avec propriétés est faite
- [ ] Virtualisation de la table, chargement paginé, plafond de lignes testé
- [ ] Import et export CSV

## Phase 3 — Collaboration et permissions

- [~] Présence : qui est sur la page et curseurs sont faits ; reste la cellule en cours d'édition
- [ ] Commentaires (page et texte), mentions, boîte de notifications
- [ ] Historique des pages et restauration
- [ ] Permissions par page avec héritage, invités, lien public en lecture
- [~] Corbeille avec restauration faite ; reste la suppression définitive
- [ ] Recherche plein texte respectant les permissions (projection des blocs)

## Phase 4 — Déploiement et ouverture

- [ ] Image Docker testée, modèle Railway, guide Coolify et VPS
- [ ] Sauvegarde et restauration en une commande, mises à jour sans perte
- [ ] Import de l'export Notion (ZIP Markdown + CSV)
- [ ] API REST, clés d'API, webhooks
- [ ] Nom définitif, licence AGPL-3.0, guide de contribution
- [ ] Tests de bout en bout à deux navigateurs dans l'intégration continue

## Plus tard

Hors-ligne, SSO, applications mobiles et bureau, automatisations, vues supplémentaires
(timeline, galerie, liste, graphiques, formulaires), pages publiées avec domaine personnalisé.
