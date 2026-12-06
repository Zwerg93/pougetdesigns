# Catcrime – Vertrag zwischen den Teilen

Das Spiel besteht aus vier Teilen, die parallel entwickelt werden. Dieses Dokument und
`game/shared/types.ts` + `game/shared/protocol.ts` sind der Vertrag. Wer davon abweichen muss,
meldet das im Abschlussbericht statt es still zu ändern.

| Teil | Ordner (nur diese Dateien anfassen) | Zweck |
|---|---|---|
| Core | `game/shared/**`, `game/vitest.config.ts` | Seed, Level-Generator (WFC), Physik – reines TS, kein DOM, kein Node |
| Grafik | `game/assets-src/**`, `public/game/**` | Pixel-Tilesets je Theme, Items, Charakter-Sheets, `manifest.json` |
| Server | `game-server/**` | Node-WebSocket-Server, Räume, Münz-Validierung |
| Client | `src/app/features/game/**` | Angular-Seite `/spiel`: Engine, Renderer, Input, HUD, Netzwerk |
| CI/CD | `.github/workflows/**`, `deploy/**` | Build, Tests, Deploy von Website + Game-Server |

Root-Dateien (`package.json`, `angular.json`, `tsconfig*.json`, `src/app/app.routes*.ts`) ändert
nur der Koordinator. Braucht ein Teil dort etwas, steht das im Bericht.

Import des Cores: `import { ... } from '@game/shared';` (Pfad-Alias in `tsconfig.json`).
Der Server bündelt den Core mit esbuild in eine Datei.

## Core-API (`game/shared`)

```ts
// seed.ts
export interface Rng { next(): number; int(min: number, maxInclusive: number): number; chance(p: number): boolean; pick<T>(items: readonly T[]): T; }
export function hashString(input: string): number;            // 32-bit, stabil
export function createRng(seed: number): Rng;                 // deterministisch (z. B. mulberry32)
export function normalizeSeed(input: string): string;         // trim, uppercase, [A-Z0-9-], max 16 Zeichen; leer -> randomSeed()
export function randomSeed(): string;                         // lesbar, z. B. "MIAU-7F3A"
export function levelSeed(worldSeed: string, index: number): number;

// level/generate.ts
export function levelColumns(index: number, difficulty?: Difficulty, floors = 1): number; // wächst mit dem Level; mehr Stockwerke = schmaler
export function coinCount(columns: number, difficulty?: Difficulty, floors = 1): number;
export function themeForLevel(index: number, themeIds: readonly string[]): string;
export function generateLevel(worldSeed: string, index: number, themeIds: readonly string[], difficulty?: Difficulty /* Default 'normal' */): LevelData;

// physics.ts
export function createPlayer(spawn: Point /* Tile-Koordinaten */): PlayerState;
export function stepPlayer(player: PlayerState, input: InputState, level: LevelData): void; // ein Schritt à STEP_MS, mutiert player
export function animationFor(player: PlayerState): AnimationName;
export function coinCenter(coin: CoinSpawn): Point;           // in px
export function canCollect(player: PlayerState | Point, coin: CoinSpawn): boolean; // Punkt = Hitbox oben links in px
export function touchingDoor(player: PlayerState, level: LevelData): DoorSpawn | null;
export function touchingHazard(player: PlayerState, level: LevelData): boolean; // Stacheln/Mausefalle berührt → Client setzt Spieler auf den Spawn, über den er das Level betreten hat
export function enterPlayer(spawn: Point, arriveFrom: 'left' | 'right', carried?: PlayerState | null): PlayerState;
// Spieler nach einem Türübergang: wie createPlayer, schaut ins Level und behält die Laufgeschwindigkeit von `carried`,
// wenn sie ins Level zeigt. Der Client gibt beim Türübergang KEINE gehaltenen Eingaben frei (keine releaseAll()),
// damit eine gehaltene Richtung (Tastatur/Touch/Gamepad) nach dem Übergang nahtlos weiterläuft.


// traps.ts (Laufzeit der Fallen, nur Client)
export class TrapRuntime {
  constructor(level: LevelData);
  readonly grid: CollisionGrid;            // Kollision mit aktuellem Fallen-Zustand → an stepPlayer übergeben
  step(player: PlayerState): TrapEvents;   // nach stepPlayer; ev.hit = wie Stacheln behandeln
  sprites(): TrapSpriteDraw[];             // was der Renderer aus dem Fallen-Sheet zeichnet
}

// enemies.ts (Gegner, rein clientseitig, nicht im Netzwerkprotokoll)
export type EnemyKind = 'dog' | 'robot' | 'mouse' | 'crow';
export function levelEnemies(level: LevelData): EnemySpawn[];  // deterministisch aus (seed, index, difficulty, collision)
export function enemyPose(e: EnemySpawn, t: number): EnemyPose; // geschlossene Form, t in Steps (beliebige Uhr)
export function enemyContact(player: PlayerState, prevY: number, pose: EnemyPose): 'stomp' | 'hit' | null;
export function stompBounce(player: PlayerState, jumpHeld: boolean): void;
export function enemyCount(index: number, columns: number, difficulty?: Difficulty): number;
```

Garantien von `generateLevel`:
- Gleiches `(worldSeed, index, themeIds, difficulty)` ⇒ byte-gleiches Ergebnis auf Client und Server
  (inkl. Fallen-Layout `traps`).
- Level 0 hat nur eine rechte Tür, alle anderen eine linke und eine rechte.
- Von `spawnLeft` ist die rechte Tür erreichbar, von `spawnRight` die linke (A*-Prüfung mit den
  echten Sprungwerten der Physik, inkl. Federn, Leitern und bröckelnden Plattformen). Jede Münze ist
  von `spawnLeft` aus erreichbar. Kein Soft-Lock: von jedem erreichbaren Feld bleiben beide Türen erreichbar.
- Spawns liegen mindestens 2 Tiles von der Tür entfernt, damit man nicht sofort zurückgeht.

## Weltgenerierung v2: Stockwerke, Raumraster, Fallen (seit Dezember 2026)

Achtung: v2 ändert **alle** Level aller Seeds (auch `normal`). Der Snapshot-Test in
`generate.spec.ts` sichert ab jetzt gegen ungewollte Änderungen; er wird nur absichtlich neu aufgenommen.

**Höhe.** Ein Level hat 1–3 Stockwerke (`MAX_FLOORS`) à `LEVEL_ROWS` = 12 Zeilen:
`LevelData.rows = 12 * floors` (12, 24 oder 36). Breite: `levelColumns(index, difficulty, floors)`
(2 Stockwerke ×0,75, 3 Stockwerke ×0,6 der Chunk-Spalten). Türen stehen immer in Zeile
`floor * 12 + DOOR_ROW` (DOOR_ROW = 9) am linken/rechten Rand, aber nicht unbedingt im selben Stockwerk.
Die Kamera folgt vertikal (Dead-Zone), der Parallax-Hintergrund ist am unteren Weltrand verankert.
Leicht: 1–2 Stockwerke (ab Level 2), Normal: Level 0 einstöckig, später 1–3, Schwer: meist 2–3.

**Raumraster** (`level/rooms.ts`, über der Chunk-WFC): Chunk-Spalten werden in Räume (3–5 Chunks) geteilt.
Ein Hauptpfad läuft von der linken zur rechten Tür und wechselt pro Raum höchstens ein Stockwerk.
Jeder Wechsel wird eine **Leiter**: Falltür (`=` im Boden, mit ↓ durchfallen) + Einweg-Plattformen
alle 3 Zeilen (in beide Richtungen begehbar). Raumgrenzen, die der Pfad auf einem Stockwerk nicht kreuzt,
bekommen oft eine **Wand** (2 Tiles breiter Pfeiler bis zur Decke). Abgeschnittene Segmente bekommen eine
Extra-Leiter (Nebenräume) und bevorzugt Belohnungs-Münzen. Normal/Schwer: optionale **Fallschächte**
(Einbahn nach unten). Die WFC füllt den Rest; neue Chunk-Familien: Felsmassen, Gänge (Decke im
Mittelband), Sackgassen mit `$`-Münzplätzen (Schatzgruben, Nischen).

**Fallen** (`LevelData.traps?: TrapSpawn[]`, deterministisch aus dem Seed, Ids `t0..`):

| Art | Kollision | Verhalten | Leicht / Normal / Schwer |
|---|---|---|---|
| `spring` (Sprungfeder, positiv) | `Collision.Spring` (Bodentile, fest) | Steht die Hitbox-Mitte darauf: Start mit `PHYSICS.springVelocity` (~6,5 Tiles), Loslassen von Sprung bremst nicht (`PlayerState.springing`) | 0–1 / 1–2 / 1–4 (≈ 1 je Stockwerk) |
| `crumble` (bröckelnde Plattform) | `Collision.Crumble` (wie Einweg-Plattform) | Nach Betreten 30 Schritte Wackeln, dann 150 Schritte weg, dann zurück | wenige / einige / viele |
| `pot` (Blumentopf / Wollknäuel) | – (nur `traps`) | Hängt unter einer Decke; Spieler darunter → 24 Schritte Wackeln, dann Fall; Treffer = wie Stacheln; zerbricht, kommt nach ~4 s wieder | – / ab Level 1 / viele |
| `mousetrap` (Mausefalle) | `Collision.Hazard` | Wie Stacheln (tödlich), schnappt sichtbar zu | – / ab Level 2 / viele |

Stacheln (`Hazard` ohne `traps`-Eintrag) gibt es weiterhin nur auf Schwer.
Die Erreichbarkeitsprüfung kennt Federn (eigene Flug-Templates), Bröckel-Plattformen (= Plattformen,
sie kommen immer zurück; Einbrechen = Durchfallen) und behandelt Mausefallen/Stacheln als tödlich.
Töpfe sind nicht Teil des Sprungmodells: sie hängen nur über flachem, erreichbarem Boden mit
Ausweichplatz links/rechts und blockieren nie einen Weg.

**Multiplayer:** Das Fallen-Layout ist überall gleich; der Fallen-*Zustand* (eingebrochen, gefallen,
zugeschnappt) ist lokal pro Client und reagiert nur auf den eigenen Spieler (`TrapRuntime`). Der Server
braucht davon nichts: Münzen prüft er wie bisher mit `canCollect` auf dem gleichen generierten Level.

**Rendering:** `tiles` enthält für Feder-Tiles normalen Boden, für Bröckel-Plattformen und Mausefallen `-1`;
diese und Töpfe zeichnet der Client aus `themes/<id>-traps.png` (`TrapSprite`, `ThemeManifest.traps`),
die Feder im Tile **über** dem Feder-Tile.

## Gegner (`game/shared/enemies.ts`)

Wachhund (`dog`), Staubsaugerroboter (`robot`), Maus (`mouse`) patrouillieren auf dem Boden hin und her
(mit Pause an den Enden), die Krähe (`crow`) fliegt wippend durch offene Luft.

- **Kein Teil von `LevelData`** und nicht im Protokoll: `levelEnemies(level)` berechnet die Gegner aus dem
  fertigen Level mit eigenem RNG-Strom (`difficultyLevelSeed(...) ^ 0x6e3b1d27`). `generateLevel` bleibt byte-gleich,
  der Server kennt keine Gegner.
- **Bewegung** ist eine reine Funktion der Zeit (`enemyPose(e, t)`). Der Client nutzt im Einzelspiel die Steps seit
  Levelbetritt, im Multiplayer eine gemeinsame Wanduhr (`Date.now() / STEP_MS`), damit alle im Raum die Gegner
  (fast) gleich sehen. Betäubte Gegner sind lokaler Client-Zustand.
- **Berührung** von der Seite/unten = wie Stacheln zurück zum Eintritts-Spawn (zählt als Sturz, danach kurz
  unverwundbar). **Draufspringen** (Füße im vorigen Step über der Gegner-Oberkante) = Stomp: Spieler federt ab
  (`STOMP_BOUNCE`, mit gehaltenem Sprung höher), Gegner ist `STUN_STEPS` (6 s) betäubt und harmlos.
- **Staffelung** (`enemyCount`, `enemySpeedFactor`): Leicht 0 in Level 0–1, danach max. 2, nur Roboter/Maus,
  langsam (×0,7). Normal 1 + 0,75·Index (max. Spalten/10), Hund ab Level 1, Krähe ab Level 3, ×1,0–1,24.
  Schwer 2 + Index (max. Spalten/7), alle Arten, ×1,3–1,62 und kürzere Pausen.
- **Erreichbarkeit**: Bodengegner nur auf ebenen Läufen mit festem Boden/Plattform darunter und 3 freien Tiles
  darüber (immer überspringbar; Landen auf einem Gegner ist ein Stomp, nie ein Treffer), nie auf Stacheln. Krähen
  nur in Luft mit einer freien Reihe darüber und zwei darunter. Mindestens `ENEMY_SPAWN_CLEARANCE` (5) Tiles Abstand
  zu beiden Spawns (und damit zu den Türen). Gegner bewegen sich und sind betäubbar – sie blockieren nie dauerhaft.

## Assets (`public/game`, ausgeliefert unter `/game/...`)

- `manifest.json` vom Typ `GameManifest`.
- `themes/<id>.png`: 160×160, 8×8 Tiles à 20px, Belegung laut `Tile` in `types.ts`.
- `themes/<id>-bg.png`: 480×240 Parallax-Hintergrund (darf transparent sein, Himmel-Verlauf kommt aus dem Manifest).
- `themes/<id>-traps.png`: 160×40 Fallen-Sheet, Belegung laut `TrapSprite` in `types.ts`
  (0–2 Feder idle/gedrückt/Start, 3–5 Bröckel-Plattform heil/rissig/Trümmer, 6–7 Topf/Scherben, 8–9 Mausefalle scharf/zu).
  Im Manifest als optionales `traps` je Theme.
- `items.png`: 160×40, Münze (Frames 0–5), Funkeln (8–11).
- `enemies.png`: 192×128, Frames 24×16, 8 Spalten, je Gegnerart zwei Zeilen (rechts, gespiegelt links) in der
  Reihenfolge `ENEMY_KINDS` (dog, robot, mouse, crow). Spalten 0–3 laufen, 4–5 Pause, 6–7 betäubt. Gezeichnet
  unten-mittig auf der Hitbox (Krähe: zentriert). Manifest-Feld `enemies` (optional; fehlt es, zeichnet der Client Kästen).
- `characters/<id>.png` + Eintrag in `manifest.json` (`CharacterManifest`).

## Netzwerk

- Client verbindet zu `wss://<host>/game-ws` (lokal: `ws://localhost:8090`).
- Server lauscht auf `127.0.0.1:${PORT:-8090}`, Health-Check `GET /health` → `200 {"ok":true,...}`.
- Nachrichten siehe `protocol.ts`. Der Server erzeugt Level mit demselben Core, um Münz-Positionen
  zu prüfen (`canCollect` mit der zuletzt gemeldeten Position, etwas Toleranz für Latenz).
- Einzelspieler funktioniert ohne Server: der Client erzeugt Level lokal aus dem Seed.

## Schwierigkeitsgrad

`Difficulty` = `'easy' | 'normal' | 'hard'` (UI: Leicht / Normal / Schwer). Teil der Welt-Identität:
Seed + Schwierigkeit bestimmen die Level. Im Multiplayer legt der Raum-Ersteller ihn fest (`hello.difficulty`),
alle bekommen ihn in `welcome.difficulty`.

- Leicht: kurze Level, viel flacher Boden, kleine Lücken, keine Stacheln.
- Normal: wie bisher (Schwierigkeit steigt mit dem Level-Index).
- Schwer: längere Level, mehr Gruben/Stufen/Plattform-Passagen, präzisere Sprünge,
  Münzen auch an riskanten Stellen, Stacheln (`Collision.Hazard`, Tiles `SPIKES_UP`/`SPIKES_DOWN`).
  Die Erreichbarkeits-Prüfung behandelt Stacheln als tödlich: der garantierte Weg berührt nie Stacheln.
- Fallen und Stockwerke sind ebenfalls nach Schwierigkeit gestaffelt (siehe Weltgenerierung v2).
