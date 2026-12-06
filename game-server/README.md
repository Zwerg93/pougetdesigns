# Catcrime – Game-Server

WebSocket-Multiplayer-Server für Catcrime (`/spiel` auf pougetdesigns.com). Node ≥ 22, eine
Abhängigkeit (`ws`). Der Build bündelt Server, `ws` und den gemeinsamen Spielkern (`game/shared`)
in **eine** Datei `dist/server.mjs`, die ohne `node_modules` läuft (z. B. in `node:24-alpine`).

## Lokal starten

```bash
cd game-server
npm install
npm run dev        # tsx watch, ws://localhost:8090/game-ws
npm test           # vitest (Integrationstests mit echtem ws-Client, Kern gemockt)
npm run typecheck
npm run build      # -> dist/server.mjs
npm start          # node dist/server.mjs
curl localhost:8090/health
```

Produktion: `node dist/server.mjs` (keine weiteren Dateien nötig). nginx leitet
`https://pougetdesigns.com/game-ws` 1:1 (inkl. Pfad) an `127.0.0.1:8090` weiter. Der Server nimmt
WebSocket-Upgrades auf `/game-ws` und – für direkte lokale Verbindungen – auch auf `/` an.

## Umgebungsvariablen

| Variable | Default | Bedeutung |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind-Adresse (im Container ggf. `0.0.0.0`) |
| `PORT` | `8090` | HTTP/WebSocket-Port |
| `ALLOWED_ORIGINS` | `https://pougetdesigns.com,https://www.pougetdesigns.com,http://localhost:4200` | Komma-Liste erlaubter `Origin`-Header, `*` = alle. Verbindungen ohne `Origin` (keine Browser) werden zugelassen. |
| `GAME_THEMES` | – | Theme-IDs in Reihenfolge, z. B. `meadow,cave,snow,night` |
| `GAME_MANIFEST` | – | Pfad zu `manifest.json`; Theme-IDs = `themes[].id` in Reihenfolge |
| `ROOM_IDLE_MS` | `300000` | Leere Räume werden nach dieser Zeit gelöscht |
| `MAX_ROOMS` | `500` | Max. gleichzeitige Räume |
| `MAX_CONNECTIONS` | `400` | Max. gleichzeitige WebSocket-Verbindungen |
| `MAX_PAYLOAD` | `4096` | Max. Größe einer Nachricht in Byte (größer ⇒ Verbindung wird mit 1009 geschlossen) |
| `LEVEL_CACHE_SIZE` | `32` | Generierte Level pro Raum (LRU) |
| `HEARTBEAT_MS` | `30000` | Ping-Intervall; wer bis zum nächsten Ping kein Pong schickt, fliegt raus |
| `HELLO_TIMEOUT_MS` | `10000` | Verbindungen ohne `hello` werden danach geschlossen |

### Theme-Liste (wichtig!)

Der Level-Generator bekommt `themeIds` als Parameter; **Client und Server müssen dieselbe Liste in
derselben Reihenfolge verwenden**, sonst entstehen unterschiedliche Level und Münz-Prüfungen
schlagen fehl. Der Client nimmt `manifest.themes.map(t => t.id)` aus `/game/manifest.json`.
Der Server ermittelt die Liste in dieser Reihenfolge:

1. `GAME_THEMES` (Komma-Liste)
2. `GAME_MANIFEST` bzw. – falls nicht gesetzt – `public/game/manifest.json` des Repos (relativ zu
   `dist/`/`src/` oder zum Arbeitsverzeichnis), falls vorhanden
3. Default `meadow,cave,snow,night`

Die verwendete Liste steht im Start-Log (`themes`, `themeSource`) und in `GET /health` (`themes`).
Ändert sich die Theme-Liste im Manifest, muss `GAME_THEMES` beim Deployment angepasst werden
(oder das Manifest per `GAME_MANIFEST` in den Container gemountet werden).

## HTTP

`GET /health` → `200 {"ok":true,"rooms":1,"roomsByDifficulty":{"easy":0,"normal":1,"hard":0},"players":2,"connections":2,"uptime":123,"version":"1.0.0","protocol":1,"themes":[...]}`

## Protokoll (Kurzfassung, verbindlich ist `game/shared/protocol.ts`)

JSON-Textframes, jede Nachricht hat `t`.

Client → Server
- `hello {v, name, character, room?, seed?, difficulty?}` – erste Nachricht. `difficulty`
  (`easy|normal|hard`) gilt nur beim Erstellen; ungültig/fehlend ⇒ `normal`. Joiner bekommen die
  Raum-Schwierigkeit in `welcome`. Ohne `room`: neuer Raum mit
  `normalizeSeed(seed)` bzw. `randomSeed()`. Mit `room`: beitreten (Groß-/Kleinschreibung egal).
  Bei `room-not-found`/`room-full` bleibt die Verbindung offen, es darf ein neues `hello` folgen.
  Falsche Version ⇒ `error version` und Verbindung wird geschlossen (4001).
- `state {level, x, y, facing, anim}` – max. `NET_TICK_HZ` (15)/s. Unplausible Werte werden
  verworfen (nicht endlich, außerhalb des Levels, Level-Sprung > +1, Level-Wechsel öfter als alle
  250 ms, unbekannte Animation).
- `collect {level, coinId}` – Münze einsammeln.
- `ping {ts}` → `pong {ts}`.

Server → Client
- `welcome {you, room, seed, difficulty, players, collected}`
- `joined {player}`, `left {id}`
- `snapshot {players}` – 15 Hz, aber nur bei Änderungen, sonst ca. 1×/s.
- `coin {level, coinId, by, coins}` an alle, oder `coin-rejected {level, coinId}` an den Sammler.
- `error {code: room-not-found | room-full | bad-request | version, message}`

### Münzen

Serverseitig autoritativ: Der Server erzeugt die Level des Raums mit
`generateLevel(seed, index, themeIds, difficulty)` (LRU-Cache pro Raum, Key `difficulty:index`). Eine Münze wird akzeptiert, wenn
sie im Level existiert, noch nicht eingesammelt ist, der Spieler laut letztem `state` im selben
Level ist und `canCollect` an der zuletzt gemeldeten Position gilt – wobei die Position um bis zu
1,5 Tiles (30 px) Richtung Münze verschoben werden darf (Latenz-Toleranz).

### Schutzmaßnahmen

`maxPayload` 4 KB, Token-Bucket pro Verbindung (30 Nachrichten/s, Burst 45; Dauer-Flut ⇒
Verbindung zu), zu viele fehlerhafte Nachrichten ⇒ Verbindung zu (1008), Origin-Prüfung,
Heartbeat, Hello-Timeout, Limits für Räume/Verbindungen, kein permessage-deflate. Logs sind
JSON-Zeilen auf stdout, ohne IP-Adressen. `SIGTERM`/`SIGINT` ⇒ alle Verbindungen mit 1001
schließen, HTTP-Server beenden, Exit 0.

## Aufbau

| Datei | Zweck |
|---|---|
| `src/main.ts` | Einstieg: Konfiguration, Start, Signal-Handling |
| `src/server.ts` | HTTP + WebSocket, Verbindungen, Rate-Limit, Heartbeat, Raum-Verwaltung |
| `src/room.ts` | Raum: Spieler, Plausibilitätsprüfung, Snapshots, Münzen |
| `src/levels.ts` | LRU-Cache generierter Level |
| `src/validate.ts` | Parsen/Prüfen der Client-Nachrichten, Namen säubern |
| `src/config.ts` | Env-Variablen, Theme-Liste |
| `src/core.ts`, `src/real-core.ts` | Schnittstelle zum Spielkern (`@game/shared`), in Tests ersetzbar |
| `build.mjs` | esbuild-Bundle → `dist/server.mjs` |
