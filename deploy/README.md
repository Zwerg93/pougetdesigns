# Deployment – pougetdesigns.com + Catcrime-Game-Server

Alles, was auf die VM `timeweave` (Ubuntu 24.04, 1 GB RAM, kein Swap) ausgeliefert wird, läuft
über `.github/workflows/deploy.yml`. Dieser Ordner enthält die Server-Seite davon.

```
deploy/
├── game-server/compose.yml              Docker-Compose für den Container catcrime-game
├── nginx/pougetdesigns-game.conf.snippet location /game-ws (WebSocket-Proxy)
├── nginx/apply-game-location.sh          fügt das Snippet idempotent in die nginx-Config ein
└── remote/
    ├── deploy-game-server.sh             läuft auf der VM: Swap, Recreate, Health-Check, Rollback
    └── deploy-website.sh                 läuft auf der VM: Releases, Symlink-Umschaltung, Rollback
```

## Architektur

```mermaid
flowchart LR
  B[Browser] -- "https://pougetdesigns.com/*" --> N[nginx :443]
  B -- "wss://pougetdesigns.com/game-ws" --> N
  N -- "statisch (root /var/www/pougetdesigns)" --> W[(Website-Dateien)]
  N -- "proxy_pass 127.0.0.1:8090" --> G[Docker: catcrime-game<br/>node:24-alpine<br/>~/catcrime/server.mjs:ro]
```

```mermaid
flowchart LR
  P[push / PR / manuell] --> T[Job test<br/>npm ci, test:game, build<br/>game-server: typecheck, test, bundle, Smoke-Test]
  T -- "nur main (push/dispatch)" --> A[Artefakte website + game-server]
  A --> D1[Job deploy · Environment production]
  D1 --> G1[1. Game-Server<br/>rsync → ~/catcrime/incoming<br/>compose up, /health, sonst Rollback]
  G1 -- gesund --> W1[2. Website<br/>rsync → Release-Ordner bzw. in place]
  W1 --> S1[3. Smoke-Test https://pougetdesigns.com/ + /health]
```

**Reihenfolge Game-Server → Website:** Schlägt der Game-Server fehl, wird er automatisch auf die
vorherige `server.mjs` zurückgesetzt und der Job bricht ab, *bevor* die Website angefasst wird. Live
bleibt dann das alte, zueinander passende Paar aus Client und Server. Umgekehrt (Website zuerst)
könnte ein neuer Client mit neuem Protokoll auf einen alten oder kaputten Server treffen. Ein
neuer Server muss deshalb kurzzeitig mit dem alten Client klarkommen (Protokoll additiv ändern);
der Einzelspieler-Modus funktioniert ohne Server.

**Website-Layouts.** `deploy-website.sh mode` erkennt automatisch:

| Layout | Zustand auf der VM | Deploy |
|---|---|---|
| `legacy` (heute) | `/var/www/pougetdesigns` ist ein normales Verzeichnis | `rsync --delete --delay-updates` direkt hinein (alle Umbenennungen am Ende, fast atomar) |
| `release` (optional, siehe unten) | `/var/www/pougetdesigns` → `/var/www/pougetdesigns-releases/current` → `<sha>` | rsync in einen neuen Release-Ordner (`--link-dest` auf das aktive Release → unveränderte Dateien werden hart verlinkt statt übertragen), dann `current` per `rename(2)` atomar umschalten; die letzten 3 Releases bleiben |

Beide verwenden `--checksum` ohne Zeitstempel-Übernahme: unveränderte Dateien werden nicht
angefasst (stabile ETags/Last-Modified), Rechte werden auf 755/644 gesetzt.

## Einmalige Einrichtung

### 1. GitHub

1. **Environment** anlegen: *Settings → Environments → New environment* → `production`.
   Empfohlen: *Deployment branches and tags* → *Selected branches* → `main`.
   Optional: *Required reviewers*, wenn jeder Deploy freigegeben werden soll.
2. **Secrets** (Repository- oder Environment-Secrets, Namen wie bisher):

   | Secret | Inhalt |
   |---|---|
   | `HOST` | Hostname/IP der VM (unverändert) |
   | `USERNAME` | `ubuntu` (unverändert) |
   | `SSH_PRIVATE_KEY` | Deploy-Key (unverändert) |
   | `KNOWN_HOSTS` | **optional, empfohlen.** Gepinnte Host-Keys. Ohne dieses Secret wird `ssh-keyscan` verwendet (Trust-on-first-use, Warnung im Log). |

   `KNOWN_HOSTS` erzeugen und **die Fingerprints gegen die VM prüfen**:

   ```bash
   ssh-keyscan -t ed25519,ecdsa,rsa <HOST> > known_hosts.txt
   ssh-keygen -lf known_hosts.txt                      # lokal
   ssh timeweave 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $f; done'   # VM
   # Fingerprints müssen übereinstimmen, dann:
   gh secret set KNOWN_HOSTS --repo Zwerg93/pougetdesigns --env production < known_hosts.txt
   ```

   Stand 2026-12-06 auf der VM: ED25519 `SHA256:cLui3FLDSzm4Supu+zOKgoeLxUc4AoKoByAJBC7mIdY`,
   ECDSA `SHA256:cmMxllWx0eNqKF36rke7lizZGrWboTJpyXEIBawxYFs`,
   RSA `SHA256:EyalnSkSC/JH5H74LO7L+kEUscCfV9zUdojfT0NMyaM`.

### 2. Game-Server-Ordner

Nichts zu tun: `/opt` gehört root, deshalb liegt alles in `~/catcrime` (der Workflow legt
`~/catcrime/incoming` selbst an, ohne sudo). `ubuntu` ist in der Gruppe `docker`. Beim ersten
Deploy wird `node:24-alpine` gezogen (~50 MB).

### 3. nginx: `/game-ws` einhängen (sudo, einmalig)

```bash
scp deploy/nginx/apply-game-location.sh deploy/nginx/pougetdesigns-game.conf.snippet timeweave:/tmp/
ssh timeweave 'sudo bash /tmp/apply-game-location.sh && rm /tmp/apply-game-location.sh /tmp/pougetdesigns-game.conf.snippet'
```

Das Skript legt `pougetdesigns.conf.bak-<zeit>` neben der Config ab (nur `sites-enabled/*` wird
geladen), fügt den Block vor `location / {` ein (nur wenn der Marker `# BEGIN catcrime-game-ws`
fehlt), prüft `nginx -t` und lädt nur dann neu – sonst wird das Backup zurückgespielt.
Reihenfolge egal: ohne laufenden Container liefert `/game-ws` nur 502.

Hinweise:
- `location = /404.html { internal; }` ist sinnvoll (sonst liefert `/404.html` direkt Status 200);
  steht im Snippet nur als Kommentar, separat entscheiden.
- CSP `connect-src 'self'` deckt `wss://pougetdesigns.com` in aktuellen Browsern ab (CSP Level 3).
  Für ältere Safari-Versionen kann man `wss://pougetdesigns.com` explizit ergänzen.
- `www` wird per 301 auf `pougetdesigns.com` umgeleitet, der Origin ist also praktisch immer
  `https://pougetdesigns.com`.

### 4. Optional: atomare Website-Releases (sudo, einmalig)

Ohne diesen Schritt deployt der Workflow weiter wie bisher in place. nginx bleibt unverändert
(`root /var/www/pougetdesigns`, Symlinks folgt nginx standardmäßig). Weil `/var/www` root gehört,
wird `/var/www/pougetdesigns` einmalig zu einem Symlink auf `pougetdesigns-releases/current`;
danach schaltet der Workflow nur noch den `current`-Symlink im ubuntu-eigenen Ordner um.

```bash
ssh timeweave
sudo install -d -o ubuntu -g ubuntu -m 755 /var/www/pougetdesigns-releases
cp -a /var/www/pougetdesigns /var/www/pougetdesigns-releases/initial
ln -sfn initial /var/www/pougetdesigns-releases/current
# Verzeichnis durch Symlink ersetzen (Lücke von Millisekunden zwischen den beiden Befehlen):
sudo mv -T /var/www/pougetdesigns /var/www/pougetdesigns.legacy \
  && sudo ln -s /var/www/pougetdesigns-releases/current /var/www/pougetdesigns
curl -sI https://pougetdesigns.com/ | head -1          # HTTP/2 200
# nach ein paar erfolgreichen Deploys:
sudo rm -rf /var/www/pougetdesigns.legacy
```

Zurück zum alten Layout: `sudo rm /var/www/pougetdesigns && sudo cp -a /var/www/pougetdesigns-releases/current/ /var/www/pougetdesigns && sudo chown -R ubuntu:ubuntu /var/www/pougetdesigns`.

## Rollback

**Game-Server** – automatisch, wenn `/health` nach dem Deploy nicht innerhalb von ~60 s antwortet
(die kaputte Datei bleibt als `~/catcrime/server.mjs.failed` liegen). Manuell auf die Version vor
dem letzten erfolgreichen Deploy:

```bash
ssh timeweave 'cd ~/catcrime && cp server.mjs server.mjs.failed && cp server.mjs.prev server.mjs \
  && docker compose up -d --force-recreate && sleep 3 && curl -fsS http://127.0.0.1:8090/health'
```

Notfalls abschalten (Website/Einzelspieler laufen weiter): `ssh timeweave 'cd ~/catcrime && docker compose down'`.

**Website, Layout `release`:**

```bash
ssh timeweave 'bash -s -- list'               < deploy/remote/deploy-website.sh   # * = aktiv
ssh timeweave 'bash -s -- rollback'           < deploy/remote/deploy-website.sh   # vorheriges Release
ssh timeweave 'bash -s -- rollback <sha>'     < deploy/remote/deploy-website.sh   # bestimmtes Release
```

**Website, Layout `legacy`:** Commit auf `main` reverten (→ normaler Deploy), oder in GitHub
einen älteren erfolgreichen Lauf öffnen → *Re-run jobs* → nur `deploy` (nutzt die Artefakte dieses
Laufs, solange sie noch existieren: 7 Tage).

Der nächste Push auf `main` überschreibt jeden manuellen Rollback.

## Lokal testen

```bash
# Dasselbe wie der test-Job
npm ci && npm run test:game && npm run build
(cd game-server && npm ci && npm run typecheck && npm test && npm run build)

# Workflow & Skripte prüfen
brew install actionlint shellcheck
actionlint .github/workflows/deploy.yml
shellcheck deploy/remote/*.sh deploy/nginx/*.sh

# Container wie in Produktion (Docker/OrbStack lokal)
mkdir -p /tmp/catcrime && cp game-server/dist/server.mjs deploy/game-server/compose.yml /tmp/catcrime/
docker compose -f /tmp/catcrime/compose.yml up -d && curl -fsS http://127.0.0.1:8090/health
docker compose -f /tmp/catcrime/compose.yml down
```

Die Remote-Skripte lassen sich ohne VM gegen Mocks testen (Variablen überschreiben):

```bash
# Game-Server-Deploy mit gefälschtem docker/curl
APP_DIR=/tmp/cc DOCKER=/pfad/mock-docker CURL=/pfad/mock-curl HEALTH_INTERVAL=0 \
  bash deploy/remote/deploy-game-server.sh
# Website-Releases in einem Testordner (braucht GNU find/mv: brew install coreutils findutils)
WEB_ROOT=/tmp/www/pougetdesigns RELEASES_DIR=/tmp/www/pougetdesigns-releases \
  bash deploy/remote/deploy-website.sh mode
# nginx-Skript gegen eine Kopie der Config
CONF=/tmp/pougetdesigns.conf BACKUP_DIR=/tmp NGINX=/pfad/mock-nginx SYSTEMCTL=/pfad/mock-systemctl \
  bash deploy/nginx/apply-game-location.sh
```

## Manifest / Theme-Liste

Der Server braucht die Theme-IDs für `generateLevel`. Empfohlen: esbuild bündelt
`public/game/manifest.json` (bzw. die Theme-Liste) direkt in `server.mjs` – dann ist nichts weiter
nötig. Liest der Server die Datei zur Laufzeit, in `compose.yml` den auskommentierten Mount
`./manifest.json:/app/manifest.json:ro` aktivieren und im Workflow-Schritt *Deploy game server*
`artifacts/website/game/manifest.json` mit nach `~/catcrime/incoming/` kopieren (und in
`deploy-game-server.sh` mit aktivieren). Fehlt die Datei beim Mount, legt Docker stattdessen ein
Verzeichnis an.
