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
```

Garantien von `generateLevel`:
- Gleiches `(worldSeed, index, themeIds)` ⇒ byte-gleiches Ergebnis auf Client und Server.
- Level 0 hat nur eine rechte Tür, alle anderen eine linke und eine rechte.
- Von `spawnLeft` ist die rechte Tür erreichbar, von `spawnRight` die linke (A*-Prüfung mit den
  echten Sprungwerten der Physik). Jede Münze ist von `spawnLeft` aus erreichbar.
- Spawns liegen mindestens 2 Tiles von der Tür entfernt, damit man nicht sofort zurückgeht.

## Assets (`public/game`, ausgeliefert unter `/game/...`)

- `manifest.json` vom Typ `GameManifest`.
- `themes/<id>.png`: 160×160, 8×8 Tiles à 20px, Belegung laut `Tile` in `types.ts`.
- `themes/<id>-bg.png`: 480×240 Parallax-Hintergrund (darf transparent sein, Himmel-Verlauf kommt aus dem Manifest).
- `items.png`: 160×40, Münze (Frames 0–5), Funkeln (8–11).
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
