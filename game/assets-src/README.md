# Catcrime – Asset-Generator

`generate_assets.py` zeichnet alle Tiles, Hintergründe und Items per Code (keine fremden Grafiken)
und baut die Charakter-Sheets aus dem gekauften Katzen-Pack. Ausgabe ist deterministisch.

```bash
# aus dem Repo-Root
python3 -I game/assets-src/generate_assets.py
# Katzen-Pack woanders?  --catset <ordner>  oder  CATCRIME_CATSET=<ordner>
```

Benötigt: Python 3 + Pillow.

## Ausgabe (`public/game/`, ausgeliefert unter `/game/...`)

| Datei | Inhalt |
|---|---|
| `themes/<id>.png` | 160×160 Tile-Atlas, Belegung exakt nach `Tile` in `game/shared/types.ts` |
| `themes/<id>-bg.png` | 480×240 Parallax-Hintergrund, horizontal nahtlos, teiltransparent (Himmel-Verlauf aus dem Manifest) |
| `themes/<id>-traps.png` | 160×40 Fallen-Sheet nach `TrapSprite` (Feder, Bröckel-Plattform, Blumentopf/Wollknäuel, Mausefalle) |
| `items.png` | 160×40: Münze 0–5 (Drehung), Funkeln 8–11 |
| `enemies.png` | 192×128: Gegner (Hund, Roboter, Maus, Krähe), Frames 24×16, Layout `ENEMY_SHEET` in `game/shared/enemies.ts` |
| `characters/cat01..cat05.png` | 320×200, Frames 40×40, 8 Spalten (s. u.) |
| `manifest.json` | `GameManifest` |

Themes: `meadow` (Wiese), `cave` (Kristallhöhle), `snow` (Schneegipfel), `night` (Nachtstadt).
Row 7 des Atlas: 56 = Wegweiser →, 57 = Wegweiser ←, 58 = Stacheln oben (`SPIKES_UP`, unten bündig), 59 = Stacheln unten (`SPIKES_DOWN`, oben bündig), 60–63 leer.

## Katzen (gekauftes Pack – NICHT im Repo)

Die Roh-Strips des gekauften „catset“-Packs liegen **nicht** im (öffentlichen) Repo. Erwartet werden sie
unter `game/assets-src/vendor/catset/` (per `.gitignore` ausgeschlossen):

```
vendor/catset/cat01_spritesheets/cat01_idle_strip8.png
vendor/catset/cat01_spritesheets/cat01_run_strip4.png
vendor/catset/cat01_spritesheets/cat01_jump_strip4.png
vendor/catset/cat01_spritesheets/cat01_fall_strip3.png
... dito cat02..cat05
```

Ins Repo kommen nur die kombinierten Sheets in `public/game/characters/` (die werden ohnehin ausgeliefert).
Pixel werden nicht verändert: nur ausgeschnitten, angeordnet und gespiegelt.

Sheet-Layout (Index = Zeile × 8 + Spalte):

| Zeile | Inhalt |
|---|---|
| 0 | idle-right 0–7 |
| 1 | idle-left 8–15 |
| 2 | run-right 16–19, run-left 20–23 |
| 3 | jump-right 24–27, jump-left 28–31 |
| 4 | fall-right 32–34, fall-left 36–38 |

Die Quelle schaut immer nach rechts. Linke Frames = horizontal gespiegelt und um `2·c − 40` px verschoben
(c = Körpermitte), damit ein `offsetX` für beide Richtungen passt. Offsets werden gemessen:
Pfoten (unterste deckende Zeile) auf der Hitbox-Unterkante (14×14), Körper (unterste 6 Zeilen) horizontal zentriert.

## Vorschau (`preview/`, wird nicht ausgeliefert)

- `<theme>-atlas.png` – Atlas 4× mit Indizes
- `<theme>-scene.png` – Testszene 3× (Boden, Hügel, Höhlendecke mit Innenecken, Plattformen, Deko, Türen, Münzen, alle 5 Katzen)
- `<theme>-autotile.png` – zufällige Höhlenkarte 2× zum Prüfen der Auto-Tiles
- `characters.png` – alle Sheets 3× mit eingezeichneter Hitbox
- `items.png` – Münze/Funkeln 6×

## Auto-Tiling

Solid-Tiles 0–15: Maske N=1, E=2, S=4, W=8 (Bit = Nachbar ist solid). Freie Oberseite bekommt die
Theme-Kante (Gras/Moos/Schnee/Sims), freie Seiten eine 1px-Kontur, Außenecken sind abgerundet.
16–19 (INNER_NE/NW/SE/SW) = Maske 15 mit einem Kontur-Eckpixel, wo der diagonale Nachbar Luft ist.
Alle Texturen sind mit Periode 20 px gezeichnet, dadurch fügen sich alle Kacheln nahtlos aneinander.
