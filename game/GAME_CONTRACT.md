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
export function levelColumns(index: number): number;          // wächst mit dem Level, z. B. 32..64
export function themeForLevel(index: number, themeIds: readonly string[]): string;
export function generateLevel(worldSeed: string, index: number, themeIds: readonly string[], difficulty?: Difficulty /* Default 'normal' */): LevelData;

// physics.ts
export function createPlayer(spawn: Point /* Tile-Koordinaten */): PlayerState;
export function stepPlayer(player: PlayerState, input: InputState, level: LevelData): void; // ein Schritt à STEP_MS, mutiert player
export function animationFor(player: PlayerState): AnimationName;
export function coinCenter(coin: CoinSpawn): Point;           // in px
export function canCollect(player: PlayerState | Point, coin: CoinSpawn): boolean; // Punkt = Hitbox oben links in px
export function touchingDoor(player: PlayerState, level: LevelData): DoorSpawn | null;
export function touchingHazard(player: PlayerState, level: LevelData): boolean; // Stacheln berührt → Client setzt Spieler auf den Spawn, über den er das Level betreten hat
export function enterPlayer(spawn: Point, arriveFrom: 'left' | 'right', carried?: PlayerState | null): PlayerState;
// Spieler nach einem Türübergang: wie createPlayer, schaut ins Level und behält die Laufgeschwindigkeit von `carried`,
// wenn sie ins Level zeigt. Der Client gibt beim Türübergang KEINE gehaltenen Eingaben frei (keine releaseAll()),
// damit eine gehaltene Richtung (Tastatur/Touch/Gamepad) nach dem Übergang nahtlos weiterläuft.

// enemies.ts (Gegner, rein clientseitig, nicht im Netzwerkprotokoll)
export type EnemyKind = 'dog' | 'robot' | 'mouse' | 'crow';
export function levelEnemies(level: LevelData): EnemySpawn[];  // deterministisch aus (seed, index, difficulty, collision)
export function enemyPose(e: EnemySpawn, t: number): EnemyPose; // geschlossene Form, t in Steps (beliebige Uhr)
export function enemyContact(player: PlayerState, prevY: number, pose: EnemyPose): 'stomp' | 'hit' | null;
export function stompBounce(player: PlayerState, jumpHeld: boolean): void;
export function enemyCount(index: number, columns: number, difficulty?: Difficulty): number;
```

Garantien von `generateLevel`:
- Gleiches `(worldSeed, index, themeIds)` ⇒ byte-gleiches Ergebnis auf Client und Server.
- Level 0 hat nur eine rechte Tür, alle anderen eine linke und eine rechte.
- Von `spawnLeft` ist die rechte Tür erreichbar, von `spawnRight` die linke (A*-Prüfung mit den
  echten Sprungwerten der Physik). Jede Münze ist von `spawnLeft` aus erreichbar.
- Spawns liegen mindestens 2 Tiles von der Tür entfernt, damit man nicht sofort zurückgeht.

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
