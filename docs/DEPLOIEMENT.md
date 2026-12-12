# Déployer Udon

*(English version: [DEPLOYMENT.md](DEPLOYMENT.md).)*

Udon est un seul programme, sur un seul port (3000), qui sert l'interface, l'API et les
WebSockets. Il range ce qu'il doit garder dans un dossier de données (`/data` dans l'image Docker) :
la base embarquée quand il n'y a pas de Postgres, les fichiers envoyés (sauf avec un bucket S3), le
secret de session et les sauvegardes faites avant chaque mise à jour.

**Quelle base ?**

- **Postgres** (`DATABASE_URL`) : le choix pour une équipe. C'est ce que lancent `docker compose`,
  Coolify et Railway ci-dessous.
- **Base embarquée** (pas de `DATABASE_URL`) : rien d'autre à installer. Elle suffit pour un essai
  ou une très petite équipe. Un seul serveur à la fois peut l'ouvrir.

Toutes les variables sont décrites dans le [README](../README.fr.md#réglages) et dans `.env.example`.

## Sur un VPS (Docker Compose)

N'importe quel serveur Linux avec 1 Go de mémoire suffit pour commencer. Installez Docker (voir
[docs.docker.com/engine/install](https://docs.docker.com/engine/install/)), puis :

```bash
git clone https://github.com/maximemarsal/udon.git udon && cd udon
```

Créez un fichier `.env` à côté de `docker-compose.yml` :

```bash
APP_URL=https://docs.example.com
TRUST_PROXY=true
# Écoute seulement sur la machine : le proxy HTTPS est le seul à y accéder.
PORT=127.0.0.1:3000
```

```bash
docker compose up -d
```

Il reste à servir l'application en HTTPS. Avec [Caddy](https://caddyserver.com/docs/install),
qui obtient et renouvelle le certificat tout seul, le fichier `/etc/caddy/Caddyfile` tient en
trois lignes (les WebSockets passent sans réglage) :

```
docs.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl reload caddy
```

Avec Nginx, laissez passer les WebSockets sur `/api/sync` et `/api/collab`
(`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`) et relevez
`client_max_body_size` à `51m` (les fichiers envoyés vont jusqu'à 50 Mo). Pour importer un
export Notion, qui peut atteindre 1 Go, ajoutez un bloc pour cette seule adresse :

```nginx
location ~ ^/api/workspaces/[^/]+/import/notion$ {
	client_max_body_size 1025m;
	proxy_request_buffering off;
	proxy_read_timeout 600s;
	proxy_pass http://127.0.0.1:3000;
}
```

Caddy n'impose pas de limite. Derrière Cloudflare (offre gratuite), une requête ne dépasse pas
100 Mo : importez un export plus gros en le découpant (une exportation par page principale).

Ouvrez l'adresse : la première personne qui s'inscrit crée l'espace de travail et en devient
administratrice.

## Coolify

1. **Nouvelle ressource** → dépôt Git (public ou privé) → type de construction **Docker Compose**,
   fichier `docker-compose.yml`. Coolify lance l'application et son Postgres ensemble.
2. Sur le service `app`, renseignez le domaine (par exemple `https://docs.example.com`) : Coolify
   s'occupe du certificat et du proxy.
3. Dans les variables d'environnement : `APP_URL` avec la même adresse, et `TRUST_PROXY=true`.
4. Déployez.

Sauvegardes : dans **Scheduled Tasks**, ajoutez une tâche sur le conteneur `app` avec la commande
`udon backup` (par exemple tous les jours, `0 3 * * *`). Les fichiers arrivent dans le volume de
l'application, sous `/data/backups` : copiez-les ailleurs régulièrement (voir plus bas).

## Railway

Le dépôt contient un `railway.json` : Railway construit l'image avec le `Dockerfile` et attend que
`/api/health` réponde avant de basculer.

1. **New Project** → **Deploy from GitHub repo** → ce dépôt.
2. **+ New** → **Database** → **PostgreSQL**.
3. Sur le service Udon, **Variables** :
   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   APP_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
   TRUST_PROXY=true
   RAILWAY_RUN_UID=0
   ```
   `RAILWAY_RUN_UID=0` est nécessaire : Railway monte les volumes au nom de root, et l'image
   tourne sous un utilisateur sans droits.
4. Clic droit sur le service → **Attach Volume**, monté sur `/data`.
5. **Settings** → **Networking** → **Generate Domain** (ou votre propre domaine, et `APP_URL` en
   conséquence).

Railway sait sauvegarder les volumes et la base (onglet **Backups** de chaque service). Pour une
copie qui sort de Railway, mettez les fichiers dans un bucket S3 (`S3_*`, voir le README) et lancez
`udon backup` depuis votre machine avec l'adresse publique de la base (`DATABASE_PUBLIC_URL` du
service Postgres) :

```bash
pnpm install && pnpm build
```

```bash
DATABASE_URL='postgres://…' S3_BUCKET=… S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… pnpm udon backup "$PWD/udon.udon"
```

Le chemin est absolu : `pnpm udon` tourne dans `apps/server`, où un chemin relatif mènerait.

## Sans Docker

Node 22 et pnpm 9 :

```bash
pnpm install && pnpm build && pnpm start
```

Faites tourner `pnpm start` par systemd (ou un équivalent) et placez Caddy devant, comme sur un VPS.

## Envoyer des e-mails

Udon n'envoie aucun e-mail tant que `SMTP_URL` n'est pas défini : les invitations se font par lien,
et un mot de passe oublié se remplace avec `udon reset-password` (plus bas). Pour envoyer les liens
de mot de passe oublié, les invitations à une adresse et les notifications restées non lues
(regroupées, au plus une fois chacune, dix minutes après leur arrivée), donnez-lui le serveur SMTP
de votre messagerie ou d'un service d'envoi, dans le `.env` :

```bash
APP_URL=https://docs.monentreprise.fr
SMTP_URL=smtps://identifiant:motdepasse@smtp.exemple.fr:465
SMTP_FROM=Udon <udon@monentreprise.fr>
```

`smtps://` chiffre la connexion d'emblée (port 465) ; `smtp://` la chiffre par STARTTLS (port 587),
et refuse d'envoyer les identifiants à un serveur qui ne le propose pas. Dans l'identifiant et le mot
de passe, encodez les caractères spéciaux comme dans une URL : `@` devient `%40`, `:` devient `%3A`.
`APP_URL` est obligatoire : les liens des e-mails ne sont jamais déduits d'une requête, dont
n'importe qui peut écrire l'en-tête `Host`.

| Service | `SMTP_URL` | Remarques |
| --- | --- | --- |
| Brevo | `smtp://identifiant:cle-smtp@smtp-relay.brevo.com:587` | Gratuit jusqu'à 300 e-mails par jour ; clé SMTP dans « SMTP & API ». |
| Google Workspace, Gmail | `smtps://vous%40domaine.fr:mot-de-passe-application@smtp.gmail.com:465` | Mot de passe d'application (validation en deux étapes activée). |
| Microsoft 365 | `smtp://vous%40domaine.fr:motdepasse@smtp.office365.com:587` | L'envoi SMTP authentifié doit être autorisé pour la boîte. |
| OVH (e-mail Pro, MX Plan) | `smtps://vous%40domaine.fr:motdepasse@ssl0.ovh.net:465` | |

Les autres services (Scaleway, Mailjet, Amazon SES, Postmark…) donnent leur adresse SMTP dans leur
console. `SMTP_FROM` doit être une adresse que le service vous autorise à utiliser ; déclarez aussi
les enregistrements SPF et DKIM qu'il indique pour votre domaine, sans quoi les e-mails finissent
dans les indésirables. Après un redémarrage, le menu de l'espace propose à un administrateur
« Envoyer un e-mail d'essai » : il part aussitôt, et la réponse du serveur SMTP s'affiche telle
quelle en cas d'échec.

Les e-mails partent en arrière-plan : un serveur SMTP lent ou indisponible ne ralentit rien, et un
e-mail refusé temporairement est renvoyé (pendant environ une journée). Chaque personne peut
couper les notifications par e-mail dans le menu de l'espace ; elles sont écrites dans la langue
où elle utilise Udon.

### Mot de passe oublié, sans e-mail

```bash
docker compose exec app udon reset-password lea@monentreprise.fr
```

affiche un lien, valable une heure et une seule fois, à transmettre à la personne (sans Docker :
`pnpm udon reset-password …`). Les sessions ouvertes avec l'ancien mot de passe sont fermées.

## Connexion avec Google

Pour proposer « Continuer avec Google » à côté du mot de passe, créez un client OAuth dans la
[console Google Cloud](https://console.cloud.google.com/apis/credentials) :

1. Un projet (n'importe lequel), puis « Écran de consentement OAuth » : type « Interne » pour une
   organisation Google Workspace (seules ses adresses peuvent se connecter), « Externe » sinon.
   Les informations de base suffisent : Udon ne demande que l'adresse e-mail, le nom et la photo.
2. « Identifiants » > « Créer des identifiants » > « ID client OAuth », type « Application Web »,
   avec l'URI de redirection autorisée `https://docs.monentreprise.fr/api/auth/callback/google`
   (votre `APP_URL` suivie de `/api/auth/callback/google`).
3. Dans le `.env`, puis redémarrez :

```bash
APP_URL=https://docs.monentreprise.fr
GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
```

Google ne donne pas accès à l'espace : créer un compte demande toujours une invitation. Une personne
invitée clique « Continuer avec Google » sur la page de l'invitation ; une personne qui a déjà un compte
avec la même adresse lie Google depuis « Mon compte » (menu de l'espace), une fois connectée avec son
mot de passe (et son code de double authentification). Udon ne lie jamais Google de lui-même à un
compte existant sur la seule foi de l'adresse : personne ne prépare ainsi un compte au nom d'un autre
en attendant qu'il se connecte avec Google, et personne n'entre dans un compte protégé par la double
authentification en passant par une adresse Google à son nom.

## Double authentification

Chacun l'active dans « Mon compte » : un QR code à scanner avec une application d'authentification
(Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden…), puis dix codes de secours à
garder ailleurs. Elle protège la connexion par mot de passe ; avec Google, c'est la sécurité du compte
Google qui s'applique. Les secrets sont chiffrés avec `APP_SECRET` (ou `DATA_DIR/secret`) : une
sauvegarde restaurée sur un serveur dont le secret diffère ne les lit plus, et chacun doit la
désactiver puis la réactiver.

Pour une personne qui a perdu son téléphone et ses codes de secours :

```bash
docker compose exec app udon disable-2fa lea@monentreprise.fr
```

Son mot de passe suffit ensuite pour se connecter ; elle réactive la double authentification
dans « Mon compte ».

## Sauvegarder

```bash
udon backup
```

écrit **tout** dans un seul fichier : comptes, espaces, pages, bases et leurs lignes, historique,
commentaires, et les fichiers envoyés (lus sur le disque ou dans le bucket). Par défaut le fichier va
dans `DATA_DIR/backups/udon-<date>.udon` ; on peut donner un chemin, ou `-` pour l'écrire sur la
sortie standard. La commande marche serveur en marche : la sauvegarde est une photo cohérente, même
si des gens travaillent. Elle est écrite à côté (`.partial`), relue jusqu'à sa dernière ligne, puis
renommée : un fichier `.udon` est toujours une sauvegarde entière. Un fichier envoyé qui manque au
stockage est signalé ; un stockage qu'on ne peut pas lire fait échouer la sauvegarde.

| Installation            | Commande                                                              |
| ----------------------- | --------------------------------------------------------------------- |
| Docker Compose          | `docker compose exec app udon backup`                                 |
| … vers votre machine    | `docker compose exec -T app udon backup - > udon-$(date +%F).udon`    |
| Un seul conteneur       | `docker exec udon udon backup`                                        |
| Sans Docker             | `pnpm udon backup`                                                    |

Une sauvegarde restée sur le même serveur ne protège pas d'une panne de ce serveur : copiez-les
ailleurs. Par exemple, chaque nuit par `cron` sur le VPS :

```
0 3 * * * cd /home/udon/udon && f=/srv/sauvegardes/udon-$(date +\%F).udon && docker compose exec -T app udon backup - > "$f.partial" && mv "$f.partial" "$f"
```

(écrite à côté puis renommée : une sauvegarde interrompue ne porte jamais le nom d'une sauvegarde)

puis `rclone`, `restic` ou `rsync` vers un autre endroit.

Le fichier contient tout le contenu de l'espace en clair : gardez-le comme vous garderiez les
données elles-mêmes.

## Restaurer

Une sauvegarde se restaure **dans une base vide**, **serveur arrêté**. Elle peut venir d'une version
plus ancienne d'Udon : elle est remise au niveau pendant la restauration. Les données entrent
entières ou pas du tout : une sauvegarde coupée ou abîmée est refusée sans qu'aucune ligne n'entre.
Avec Postgres, la base peut toutefois garder le schéma préparé pour la sauvegarde : recréez-la vide
avant de réessayer. Avec la base embarquée, une restauration qui échoue ne change rien.

**Avec Postgres** (Docker Compose) :

```bash
docker compose stop app
```

```bash
docker compose exec db dropdb -U app app && docker compose exec db createdb -U app app
```

```bash
docker compose run --rm -T app udon restore - < udon-2026-12-08.udon
```

```bash
docker compose start app
```

Plutôt que d'effacer la base, on peut aussi en créer une nouvelle et y faire pointer `DATABASE_URL`.

**Avec la base embarquée** (un seul conteneur) :

```bash
docker stop udon
```

```bash
docker run --rm -i -v udon-data:/data udon udon restore - --replace < udon-2026-12-08.udon
```

```bash
docker start udon
```

La sauvegarde est restaurée dans un nouveau dossier, qui ne remplace la base actuelle qu'une fois la
restauration réussie : en cas d'échec, rien ne change. `--replace` est demandé quand la base actuelle
contient des données ; elle est alors mise de côté (`/data/pg-avant-restauration-<date>`) au lieu
d'être effacée ; supprimez ce dossier une fois la restauration vérifiée.

Les personnes connectées doivent se reconnecter si le secret de session a changé (nouvelle machine
sans le même `APP_SECRET` ni le même fichier `DATA_DIR/secret`). Les onglets restés ouverts pendant
la restauration rechargent leurs données d'eux-mêmes.

## Mettre à jour

```bash
git pull && docker compose up -d --build
```

Au démarrage, une nouvelle version met la base au niveau. Juste avant, si la base contient des
données, elle en écrit une copie dans `DATA_DIR/backups/avant-mise-a-jour-<date>.udon` (les cinq
dernières sont gardées ; les fichiers envoyés n'y sont pas, aucune mise à jour n'y touche). La mise
au niveau se fait en une transaction : si elle échoue, la base reste telle qu'elle était.

Revenir à une version plus ancienne n'est pas possible sur une base déjà mise à jour : le serveur
refuse de démarrer plutôt que de risquer de perdre ce que la nouvelle version enregistre. Pour
revenir en arrière, restaurez la sauvegarde faite avant la mise à jour dans une base vide, avec
l'ancienne version.
