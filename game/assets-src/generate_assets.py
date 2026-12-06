#!/usr/bin/env python3
"""
Catcrime asset generator.

Draws every game graphic in code (no external artwork) and writes:
  public/game/themes/<id>.png       160x160 tile atlas (layout = `Tile` in game/shared/types.ts)
  public/game/themes/<id>-bg.png    480x240 parallax background (horizontally seamless)
  public/game/themes/<id>-traps.png 160x40  trap sheet (layout = `TrapSprite` in game/shared/types.ts)
  public/game/items.png             160x40  coin spin + sparkle
  public/game/enemies.png           192x128 enemies (dog, robot, mouse, crow), see ENEMY_SHEET
  public/game/characters/<id>.png   320x200 cat sheets (40px frames) cut from the purchased catset pack
  public/game/manifest.json         GameManifest
  game/assets-src/preview/*         enlarged atlas views and rendered test scenes (not shipped)

Run from anywhere:   python3 -I game/assets-src/generate_assets.py
Output is deterministic (fixed seeds), so re-running gives byte-identical PNGs.
"""
import json
import math
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(REPO, 'public', 'game')
PREVIEW = os.path.join(HERE, 'preview')
DEFAULT_CATSET = os.path.join(HERE, 'vendor', 'catset')  # gitignored, see README

T = 20  # TILE_SIZE

# ---- mirror of `Tile` / `ItemSprite` in game/shared/types.ts -------------------------------
SOLID_BASE = 0
INNER_NE, INNER_NW, INNER_SE, INNER_SW = 16, 17, 18, 19
PLATFORM_LEFT, PLATFORM_MID, PLATFORM_RIGHT, PLATFORM_SINGLE = 20, 21, 22, 23
DECO_GROUND_BASE, DECO_GROUND_COUNT = 24, 8
DECO_CEILING_BASE, DECO_CEILING_COUNT = 32, 4
DECO_WALL_BASE, DECO_WALL_COUNT = 36, 4
DOOR_CLOSED, DOOR_OPEN = 40, 41
EXTRA_BASE = 56
SPIKES_UP, SPIKES_DOWN = 58, 59
# TrapSprite (themes/<id>-traps.png)
TRAP_SPRING, TRAP_SPRING_PRESSED, TRAP_SPRING_LAUNCH = 0, 1, 2
TRAP_CRUMBLE, TRAP_CRUMBLE_CRACKED, TRAP_CRUMBLE_DEBRIS = 3, 4, 5
TRAP_POT, TRAP_POT_SHARDS = 6, 7
TRAP_MOUSETRAP, TRAP_MOUSETRAP_SNAPPED = 8, 9
COIN_FRAMES = [0, 1, 2, 3, 4, 5]
SPARKLE_FRAMES = [8, 9, 10, 11]
N, E, S, W = 1, 2, 4, 8
PLAYER_WIDTH = PLAYER_HEIGHT = 14

CLEAR = (0, 0, 0, 0)


def C(h, a=255):
    h = h.lstrip('#')
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def pal_from(d):
    return {k: ([C(c) for c in v] if isinstance(v, (list, tuple)) else C(v)) for k, v in d.items()}


def mix(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3)) + (a[3],)


# =============================================================================================
# Sprite: a grid of material names, rendered with automatic top-left lighting + 1px outline.
#   'wood'   -> shaded with ramp pal['wood'] = [shadow, base, light]
#   'wood.1' -> flat colour pal['wood'][1]
# =============================================================================================
class Sprite:
    def __init__(self, w=T, h=T):
        self.w, self.h = w, h
        self.m = [[None] * w for _ in range(h)]

    def inside(self, x, y):
        return 0 <= x < self.w and 0 <= y < self.h

    def get(self, x, y):
        return self.m[y][x] if self.inside(x, y) else None

    def px(self, x, y, mat):
        if self.inside(x, y):
            self.m[y][x] = mat

    def rect(self, x0, y0, x1, y1, mat):
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.px(x, y, mat)

    def ellipse(self, cx, cy, rx, ry, mat, ymin=-99, ymax=99):
        for y in range(int(cy - ry) - 1, int(cy + ry) + 2):
            for x in range(int(cx - rx) - 1, int(cx + rx) + 2):
                if ymin <= y <= ymax and ((x - cx) / (rx + 0.35)) ** 2 + ((y - cy) / (ry + 0.35)) ** 2 <= 1.0:
                    self.px(x, y, mat)

    def line(self, x0, y0, x1, y1, mat):
        dx, dy = abs(x1 - x0), -abs(y1 - y0)
        sx, sy = (1 if x0 < x1 else -1), (1 if y0 < y1 else -1)
        err = dx + dy
        while True:
            self.px(x0, y0, mat)
            if x0 == x1 and y0 == y1:
                break
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                x0 += sx
            if e2 <= dx:
                err += dx
                y0 += sy

    def poly(self, pts, mat):
        mask = Image.new('L', (self.w, self.h), 0)
        ImageDraw.Draw(mask).polygon(pts, fill=255)
        for y in range(self.h):
            for x in range(self.w):
                if mask.getpixel((x, y)):
                    self.m[y][x] = mat

    def render(self, pal, outline=True, noout=(), outline_col=None):
        img = Image.new('RGBA', (self.w, self.h), CLEAR)
        oc = outline_col or pal['o']
        empty = lambda x, y: self.get(x, y) is None
        for y in range(self.h):
            for x in range(self.w):
                m = self.m[y][x]
                if m is None:
                    continue
                if '.' in m:
                    name, i = m.split('.')
                    col = pal[name][int(i)]
                else:
                    r = pal[m]
                    if empty(x, y - 1):
                        col = r[2]
                    elif empty(x, y + 1) or empty(x + 1, y):
                        col = r[0]
                    elif empty(x - 1, y):
                        col = r[2]
                    else:
                        col = r[1]
                img.putpixel((x, y), col)
        if outline:
            for y in range(self.h):
                for x in range(self.w):
                    if self.m[y][x] is not None:
                        continue
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nm = self.get(x + dx, y + dy)
                        if nm is not None and nm.split('.')[0] not in noout:
                            img.putpixel((x, y), oc)
                            break
        return img


def put(img, x, y, col):
    if 0 <= x < img.width and 0 <= y < img.height:
        img.putpixel((x, y), col)


def wallify(img, tint, amount=0.45, alpha=200):
    """Background-wall decoration: pushed towards the theme's backdrop colour and slightly transparent."""
    out = Image.new('RGBA', img.size, CLEAR)
    for y in range(img.height):
        for x in range(img.width):
            p = img.getpixel((x, y))
            if p[3]:
                q = mix(p, tint, amount)
                out.putpixel((x, y), q[:3] + (min(p[3], alpha),))
    return out


# =============================================================================================
# Theme base: terrain auto-tiling engine shared by all themes
# =============================================================================================
class Theme:
    id = ''
    name = ''
    sky = ('#000000', '#000000')
    PAL = {}
    CAP = [4] * 20  # depth of the top cap per column (periodic over 20px -> seamless)

    def __init__(self):
        self.pal = pal_from(self.PAL)
        self.rng = random.Random('catcrime-' + self.id)
        self.tex = [[2] * T for _ in range(T)]
        self.make_texture()

    # -- texture helpers (all coordinates wrap -> tile is seamless with itself) --
    def tset(self, x, y, v):
        self.tex[y % T][x % T] = v

    def make_texture(self):
        pass

    def fill_col(self, x, y, delta=0):
        v = self.tex[y][x]
        if isinstance(v, tuple):
            return v if delta >= 0 else mix(v, self.pal['fill'][1], 0.5)
        return self.pal['fill'][max(0, min(4, v + delta))]

    def cap_pixel(self, x, y, d, freeW, freeE):
        cap = self.pal['cap']  # [outline, dark, mid, light]
        if y == 0:
            return cap[0]
        if y == d:
            return cap[1]
        if y == 1 or (freeW and x == 1):
            return cap[3]
        if freeE and x == 18:
            return cap[1]
        return self.cap_tex(x, y, d)

    def cap_tex(self, x, y, d):
        return self.pal['cap'][2]

    # -- solid tiles --
    def solid(self, mask, inner=None):
        img = Image.new('RGBA', (T, T), CLEAR)
        fN, fE, fS, fW = not (mask & N), not (mask & E), not (mask & S), not (mask & W)
        o = self.pal['o']
        capo = self.pal['cap'][0]
        for y in range(T):
            for x in range(T):
                delta = 0
                if fW and x == 1:
                    delta += 1
                if fE and x == 18:
                    delta -= 1
                if fS and y == 18:
                    delta -= 1
                if fS and y == 17 and (x % 2 == 0):
                    delta -= 1
                img.putpixel((x, y), self.fill_col(x, y, delta))
        if fN:
            for x in range(T):
                d = self.CAP[x]
                for y in range(d + 1):
                    img.putpixel((x, y), self.cap_pixel(x, y, d, fW, fE))
                if d + 1 < T:
                    img.putpixel((x, d + 1), self.fill_col(x, d + 1, -1))
        # outline on free sides
        for i in range(T):
            if fW:
                img.putpixel((0, i), capo if (fN and i <= self.CAP[0]) else o)
            if fE:
                img.putpixel((19, i), capo if (fN and i <= self.CAP[19]) else o)
            if fS:
                img.putpixel((i, 19), o)
        # rounded outer corners
        def corner(cx, cy, sx, sy, col):
            for (a, b) in ((0, 0), (1, 0), (0, 1)):
                img.putpixel((cx + a * sx, cy + b * sy), CLEAR)
            img.putpixel((cx + sx, cy + sy), col)
        if fN and fW:
            corner(0, 0, 1, 1, capo)
        if fN and fE:
            corner(19, 0, -1, 1, capo)
        if fS and fW:
            corner(0, 19, 1, -1, o)
        if fS and fE:
            corner(19, 19, -1, -1, o)
        # inner corners (only used on mask 15)
        if inner is not None:
            cx, sx = (19, -1) if inner in (INNER_NE, INNER_SE) else (0, 1)
            cy, sy = (0, 1) if inner in (INNER_NE, INNER_NW) else (19, -1)
            top = inner in (INNER_NE, INNER_NW)
            img.putpixel((cx, cy), capo if top else o)
            img.putpixel((cx + sx, cy), self.fill_col(cx + sx, cy, -1))
            img.putpixel((cx, cy + sy), self.fill_col(cx, cy + sy, -1))
            if top:
                # the cap of the neighbour beside us continues one pixel into the corner
                img.putpixel((cx, cy + sy), self.pal['cap'][1])
        return img

    # -- overridables --
    def platform(self, kind):
        raise NotImplementedError

    def ground_deco(self):
        return []

    def ceiling_deco(self):
        return []

    def wall_deco(self):
        return []

    def door(self, open_):
        raise NotImplementedError

    def extras(self):
        return []

    def background(self):
        raise NotImplementedError

    # -- hazards: 58 spikes up (stand on the floor), 59 spikes down (hang from the ceiling) --
    SPIKE = ('stone', 'stone')  # (spike material, base-strip material); tips use pal['tip']

    def spikes(self, up=True):
        body, base = self.SPIKE
        s = Sprite()
        s.rect(0, 17, 19, 18, base)
        for c in (4.5, 14.5):
            # two triangular spikes per tile (2px point -> 9px foot), lit left half, shaded right half
            for y in range(4, 17):
                hw = 1 + (y - 4) * 3.5 / 12
                for x in range(T):
                    dx = x + 0.5 - (c + 0.5)
                    if abs(dx) > hw:
                        continue
                    if y < 7:
                        m = 'tip.2' if dx < 0 else 'tip.1'
                    elif y < 9:
                        m = 'tip.1' if dx < 0 else body + '.1'
                    elif dx < -hw + 1.2:
                        m = body + '.2'
                    elif dx < 0:
                        m = body + '.1'
                    else:
                        m = body + '.0'
                    s.px(x, y, m)
        if not up:
            s.m = s.m[::-1]
        return s.render(self.pal)

    # -- traps: sheet of 10 frames, see TrapSprite in game/shared/types.ts --
    TRAPS = {'falling': 'pot', 'crumble': 'wood', 'cushion': ['#b8406a', '#ec6f9a', '#ffb3cc'],
             'pot': ['#8a3a1c', '#c4602e', '#e89060'], 'flower': 'red'}

    def trap_pal(self):
        cfg = self.TRAPS
        pal = dict(self.pal)
        pal['cushion'] = [C(c) for c in cfg['cushion']]
        pal['pot'] = [C(c) for c in cfg.get('pot', ['#8a3a1c', '#c4602e', '#e89060'])]
        pal['yarn'] = [C(c) for c in cfg.get('yarn', cfg['cushion'])]
        pal['cheese'] = [C('#c08a1c'), C('#f2c230'), C('#fff08a')]
        pal['leaf'] = [C('#1f5a28'), C('#3c8a3a'), C('#7cc860')]
        pal['steel'] = [C('#5c5a66'), C('#9a98a6'), C('#e4e2ec')]
        pal['board'] = [C('#7a4a22'), C('#b07a3c'), C('#dcaa68')]
        if 'red' not in pal:
            pal['red'] = [C('#a02a34'), C('#d8404a'), C('#ff8a8a')]
        if 'lamp' not in pal:
            pal['lamp'] = [C('#c08a1c'), C('#ffd25a'), C('#fff4b0')]
        if 'ice' not in pal:
            pal['ice'] = [C('#4a90c0'), C('#8cd0f0'), C('#e0f8ff')]
        return pal

    def spring_sprite(self, phase):
        """Spring pad standing on the ground (drawn in the tile above the spring tile).
        phase 0 idle, 1 pressed, 2 launched (coil stretched)."""
        s = Sprite()
        pad_y = {0: 10, 1: 14, 2: 4}[phase]
        coil_top, coil_bot = pad_y + 3, 17
        # base plate
        s.rect(4, 18, 15, 19, 'steel')
        # zig-zag coil between pad and base
        n = max(2, (coil_bot - coil_top + 1))
        for i in range(n):
            y = coil_top + i
            if y > coil_bot:
                break
            off = (i % 4)
            xa = 6 + (off if off < 2 else 4 - off)
            s.rect(xa, y, xa + 7, y, 'steel.1' if i % 2 else 'steel.2')
            s.px(xa, y, 'steel.0')
        # cushion with a paw print on top
        s.rect(3, pad_y, 16, pad_y + 2, 'cushion')
        s.px(2, pad_y + 1, 'cushion.0'); s.px(17, pad_y + 1, 'cushion.0')
        img = s.render(self.trap_pal())
        light = self.trap_pal()['cushion'][2]
        for (x, dy) in ((8, 1), (10, 1), (12, 1), (9, 2), (11, 2)):
            put(img, x, pad_y + dy - 1 if phase != 1 else pad_y + dy - 1, light) if dy == 1 else None
        if phase == 2:
            # motion lines
            for x in (2, 17):
                for y in (8, 11, 14):
                    put(img, x, y, C('#ffffff', 160))
        return img

    def crumble_sprite(self, stage):
        """Crumbling platform (occupies the top like a one-way platform). stage 0 intact, 1 cracked, 2 debris."""
        mat = self.TRAPS['crumble']
        pal = self.trap_pal()
        if mat not in pal:
            mat = 'stone'
        s = Sprite()
        if stage < 2:
            # three slabs with gaps, rough underside
            for x0, x1 in ((0, 6), (7, 13), (14, 19)):
                s.rect(x0, 1, x1, 4, mat)
                for x in range(x0, x1 + 1):
                    if (x * 7 + x0) % 5 < 2:
                        s.px(x, 5, mat + '.0')
            if stage == 1:
                # wider gaps and sagging slabs
                for x in (6, 7, 13, 14):
                    for y in range(1, 6):
                        s.px(x, y, None)
                for x in range(8, 13):
                    s.px(x, 5, mat + '.0')
        else:
            for (x, y, w) in ((2, 3, 3), (9, 6, 2), (14, 4, 3), (5, 10, 2), (12, 11, 2), (8, 14, 1)):
                s.rect(x, y, x + w - 1, y + 1, mat)
        img = s.render(pal)
        if stage < 2:
            o = pal['o']
            cracks = [(3, 2), (4, 3), (10, 2), (10, 3), (11, 4), (16, 3), (17, 2)]
            if stage == 1:
                cracks += [(2, 4), (3, 4), (9, 2), (12, 2), (15, 4), (18, 3), (17, 4)]
            for (x, y) in cracks:
                put(img, x, y, o)
        return img

    def pot_sprite(self, broken):
        pal = self.trap_pal()
        s = Sprite()
        if self.TRAPS['falling'] == 'yarn':
            if not broken:
                # ball of wool with a loose thread to the ceiling
                s.ellipse(10, 11, 6, 6, 'yarn')
                s.line(14, 5, 14, 0, 'yarn.0')
                img = s.render(pal)
                dark, mid, light = pal['yarn']
                for (x0, y0, x1, y1) in ((5, 9, 13, 6), (5, 13, 15, 8), (7, 16, 15, 12)):
                    for k in range(6):
                        t = k / 5
                        put(img, int(round(x0 + (x1 - x0) * t)), int(round(y0 + (y1 - y0) * t)), dark)
                put(img, 8, 8, light); put(img, 9, 7, light)
                return img
            # unravelled heap of wool
            s.ellipse(10, 17, 7, 2.5, 'yarn', ymax=19)
            s.line(2, 18, 6, 15, 'yarn.0'); s.line(14, 15, 18, 18, 'yarn.0')
            return s.render(pal)
        if not broken:
            # hanging planter: three cords from the ceiling hook, terracotta pot with a plant
            s.line(10, 0, 4, 9, 'wood.1'); s.line(10, 0, 15, 9, 'wood.1'); s.px(10, 0, 'steel.1')
            s.poly([(5, 10), (14, 10), (13, 18), (6, 18)], 'pot')
            s.rect(4, 9, 15, 11, 'pot')
            s.line(9, 9, 9, 4, 'leaf.0'); s.line(11, 9, 12, 5, 'leaf.0')
            s.ellipse(7, 6, 2, 1.2, 'leaf'); s.ellipse(13, 7, 2, 1.2, 'leaf')
            fl = self.TRAPS.get('flower', 'red')
            s.ellipse(10, 3, 1.6, 1.6, fl)
            img = s.render(pal)
            put(img, 10, 3, pal['lamp'][2] if fl != 'lamp' else pal['red'][1])
            # rim highlight
            for x in range(5, 15):
                put(img, x, 9, pal['pot'][2])
            return img
        # shards and soil on the floor
        s.ellipse(10, 18, 6, 1.6, 'wood.0', ymax=19)
        s.poly([(3, 19), (5, 15), (7, 19)], 'pot')
        s.poly([(12, 19), (14, 14), (17, 19)], 'pot')
        s.rect(8, 16, 10, 17, 'pot')
        s.line(9, 15, 7, 12, 'leaf.1'); s.px(6, 12, 'leaf.2')
        return s.render(pal)

    def mousetrap_sprite(self, snapped):
        pal = self.trap_pal()
        s = Sprite()
        s.rect(2, 16, 17, 18, 'board')
        s.px(5, 17, 'board.0'); s.px(13, 17, 'board.0')
        s.rect(9, 14, 10, 15, 'steel')  # spring
        if not snapped:
            # bar laid back to the left, cheese on the trigger
            s.line(2, 15, 9, 15, 'steel.2')
            s.line(2, 15, 2, 13, 'steel.1')
            s.line(2, 13, 8, 13, 'steel.1')
            s.poly([(12, 15), (16, 15), (16, 11)], 'cheese')
        else:
            # bar snapped over to the right, cheese gone
            s.line(10, 15, 17, 15, 'steel.2')
            s.line(17, 15, 17, 12, 'steel.1')
            s.line(10, 12, 17, 12, 'steel.1')
            s.px(14, 15, 'cheese.1')
        img = s.render(pal)
        if not snapped:
            put(img, 14, 14, pal['cheese'][0]); put(img, 15, 13, pal['cheese'][0])
        else:
            for (x, y) in ((8, 9), (12, 8), (16, 9), (19, 11)):
                put(img, x, y, C('#ffffff', 200))
        return img

    def trap_sheet(self):
        sheet = Image.new('RGBA', (8 * T, 2 * T), CLEAR)
        frames = {
            TRAP_SPRING: self.spring_sprite(0),
            TRAP_SPRING_PRESSED: self.spring_sprite(1),
            TRAP_SPRING_LAUNCH: self.spring_sprite(2),
            TRAP_CRUMBLE: self.crumble_sprite(0),
            TRAP_CRUMBLE_CRACKED: self.crumble_sprite(1),
            TRAP_CRUMBLE_DEBRIS: self.crumble_sprite(2),
            TRAP_POT: self.pot_sprite(False),
            TRAP_POT_SHARDS: self.pot_sprite(True),
            TRAP_MOUSETRAP: self.mousetrap_sprite(False),
            TRAP_MOUSETRAP_SNAPPED: self.mousetrap_sprite(True),
        }
        for idx, img in frames.items():
            sheet.alpha_composite(img, ((idx % 8) * T, (idx // 8) * T))
        return sheet

    # -- shared building blocks --
    def plank_platform(self, kind, mat='wood', snow=False, moss=False):
        s = Sprite()
        left = kind in ('left', 'single')
        right = kind in ('right', 'single')
        x0 = 1 if left else 0
        x1 = 18 if right else 19
        s.rect(x0, 1, x1, 4, mat)
        # seams
        for x in (9, 19):
            if x0 < x < x1 or (x == 19 and not right):
                for y in (2, 3):
                    s.px(x, y, mat + '.0')
        # nails
        for x in (2, 12) if left else (12,):
            if x0 <= x <= x1:
                s.px(x, 2, mat + '.2')
        if not left:
            s.px(2, 2, mat + '.2')
        # support brackets under the ends
        if left:
            s.line(3, 5, 3, 8, mat + '.0')
            s.line(4, 5, 6, 5, mat + '.0')
        if right:
            s.line(16, 5, 16, 8, mat + '.0')
            s.line(13, 5, 15, 5, mat + '.0')
        img = s.render(self.pal)
        if left:
            put(img, 1, 1, CLEAR); put(img, 0, 1, CLEAR); put(img, 1, 0, CLEAR); put(img, 0, 0, CLEAR)
            put(img, 1, 1, self.pal['o'])
            put(img, 1, 4, CLEAR); put(img, 0, 4, CLEAR); put(img, 1, 5, CLEAR)
            put(img, 1, 4, self.pal['o'])
        if right:
            put(img, 18, 1, CLEAR); put(img, 19, 1, CLEAR); put(img, 18, 0, CLEAR); put(img, 19, 0, CLEAR)
            put(img, 18, 1, self.pal['o'])
            put(img, 18, 4, CLEAR); put(img, 19, 4, CLEAR); put(img, 18, 5, CLEAR)
            put(img, 18, 4, self.pal['o'])
        if snow:
            sn = self.pal['snow']
            prof = [1, 1, 2, 2, 1, 1, 1, 2, 2, 2, 1, 1, 1, 2, 2, 1, 1, 2, 2, 1]
            for x in range(x0 + (1 if left else 0), x1 + 1 - (1 if right else 0)):
                put(img, x, 0, self.pal['o'])
                put(img, x, 1, sn[2])
                if prof[x] == 2:
                    put(img, x, 2, sn[1])
            for x in (6, 14):
                if x0 < x < x1:
                    put(img, x, 5, self.pal['ice'][1]); put(img, x, 6, self.pal['ice'][2])
        if moss:
            g = self.pal['cap']
            for x in range(x0 + 1, x1):
                if (x * 7) % 5 < 2:
                    put(img, x, 1, g[3])
                    if (x * 3) % 4 == 0:
                        put(img, x, 2, g[2])
        return img

    def arch_door(self, open_, frame, leaf, knob, arch=True, interior=None):
        s = Sprite(T, 2 * T)
        if arch:
            s.rect(2, 13, 17, 39, frame)
            s.ellipse(9.5, 13, 7.5, 8.5, frame, ymax=13)
        else:
            s.rect(2, 5, 17, 39, frame)
        hole = Sprite(T, 2 * T)
        if arch:
            hole.rect(4, 13, 15, 39, 'x')
            hole.ellipse(9.5, 13, 5.5, 6.5, 'x', ymax=13)
        else:
            hole.rect(4, 8, 15, 39, 'x')
        for y in range(2 * T):
            for x in range(T):
                if hole.m[y][x]:
                    s.m[y][x] = None if open_ else leaf
        if not open_:
            for y in range(2 * T):
                for x in (7, 12):
                    if hole.m[y][x] and hole.get(x, y - 1):
                        s.px(x, y, leaf + '.0')
            for y in (19, 33):
                for x in range(4, 9):
                    s.px(x, y, 'metal.0')
            s.px(13, 27, knob + '.2')
            s.px(13, 28, knob + '.1')
        img = s.render(self.pal)
        if open_:
            light = [C('#5a3a2a'), C('#b0703a'), C('#f0b050'), C('#ffe090')]
            if interior:
                light = [C(c) for c in interior]
            ys = [y for y in range(2 * T) for x in range(T) if hole.m[y][x]]
            top = min(ys)
            for y in range(2 * T):
                for x in range(T):
                    if hole.m[y][x]:
                        t = (y - top) / (39 - top)
                        k = 3 if t > 0.75 else 2 if t > 0.4 else 1 if t > 0.15 else 0
                        if x in (4, 15) and k > 0:
                            k -= 1
                        img.putpixel((x, y), light[k])
            # the door leaf, swung inwards: a narrow strip on the hinge side
            lr = self.pal[leaf]
            for y in range(2 * T):
                if hole.m[y][4]:
                    img.putpixel((4, y), lr[0])
                    img.putpixel((5, y), lr[1] if y % 7 else lr[0])
        return img


# =============================================================================================
# Theme 1: Wiese (meadow)
# =============================================================================================
class Meadow(Theme):
    id = 'meadow'
    name = 'Wiese'
    sky = ('#7ec8f0', '#dff3fb')
    PAL = {
        'o': '#24160f',
        'fill': ['#3b2418', '#5c3925', '#7a4e30', '#94653f', '#ad7d50'],
        'cap': ['#1d3a1c', '#2f6b2a', '#4c9a35', '#86c94a'],
        'grass': ['#2f6b2a', '#4c9a35', '#86c94a'],
        'wood': ['#6b3f22', '#9a6234', '#c58a4c'],
        'red': ['#a8283a', '#e0484f', '#ff9a86'],
        'yellow': ['#c08a1c', '#f2c230', '#fff08a'],
        'white': ['#c4c0c8', '#ece8ec', '#ffffff'],
        'stone': ['#5c5a66', '#86848f', '#b0aeb8'],
        'metal': ['#3a3a44', '#5c5a66', '#86848f'],
        'blue': ['#3a5ab0', '#5a8ae0', '#a0c8ff'],
        'tip': ['#c4c0c8', '#e8dcc8', '#ffffff'],
    }
    CAP = [4, 4, 5, 5, 4, 3, 4, 5, 6, 5, 4, 4, 3, 4, 5, 5, 4, 4, 5, 4]
    SPIKE = ('wood', 'wood')  # sharpened wooden stakes
    # traps: falling object, crumbling material, spring cushion, (pot, flower) colours / yarn colour
    TRAPS = {'falling': 'pot', 'crumble': 'wood', 'cushion': ['#b8406a', '#ec6f9a', '#ffb3cc'],
             'pot': ['#8a3a1c', '#c4602e', '#e89060'], 'flower': 'red'}

    def make_texture(self):
        r = self.rng
        for _ in range(16):
            self.tset(r.randrange(T), r.randrange(T), 1)
        for _ in range(10):
            self.tset(r.randrange(T), r.randrange(T), 3)
        # pebbles
        for (px, py) in ((3, 9), (13, 13), (8, 17), (16, 6)):
            self.tset(px, py, 4); self.tset(px + 1, py, 3)
            self.tset(px, py + 1, 3); self.tset(px + 1, py + 1, 3)
            self.tset(px, py + 2, 1); self.tset(px + 1, py + 2, 1); self.tset(px + 2, py + 1, 1)
        # small roots
        for (rx, ry) in ((10, 8), (2, 15)):
            for k in range(4):
                self.tset(rx + k, ry + (k // 2), 1)

    def cap_tex(self, x, y, d):
        g = self.pal['cap']
        if (x * 5 + y * 3) % 7 == 0 and y < d - 1:
            return g[3]
        if y == d - 1 and x % 3 == 1:
            return g[1]
        return g[2]

    def platform(self, kind):
        return self.plank_platform(kind, moss=True)

    def ground_deco(self):
        out = []
        # 24 grass tuft
        s = Sprite()
        for x, h in ((6, 4), (7, 6), (8, 3), (9, 7), (10, 5), (11, 8), (12, 4), (13, 6), (14, 3)):
            s.line(x, 18, x, 18 - h, 'grass.1' if h % 2 else 'grass.2')
            s.px(x, 18, 'grass.0')
        out.append(s.render(self.pal))
        # 25 tall grass with seed heads
        s = Sprite()
        for x, h in ((4, 6), (6, 10), (8, 7), (10, 13), (12, 8), (14, 11), (15, 5)):
            s.line(x, 18, x + (1 if h > 9 else 0), 18 - h, 'grass.1' if h % 2 else 'grass.2')
        s.rect(10, 3, 11, 5, 'yellow.0'); s.rect(15, 6, 15, 7, 'yellow.0')
        out.append(s.render(self.pal))
        # 26 red flower
        s = Sprite()
        s.line(10, 18, 10, 9, 'grass.0')
        s.rect(11, 14, 12, 14, 'grass.2'); s.px(12, 13, 'grass.2')
        s.rect(7, 15, 8, 15, 'grass.1'); s.px(7, 14, 'grass.1')
        for (dx, dy) in ((0, -2), (2, 0), (0, 2), (-2, 0)):
            s.ellipse(10 + dx, 7 + dy, 1.2, 1.2, 'red')
        s.px(10, 7, 'yellow.1')
        out.append(s.render(self.pal))
        # 27 two yellow flowers
        s = Sprite()
        for cx, top in ((6, 11), (13, 8)):
            s.line(cx, 18, cx, top + 2, 'grass.0')
            s.ellipse(cx, top, 2, 1.6, 'yellow')
            s.px(cx, top, 'wood.0')
        s.px(7, 15, 'grass.2'); s.px(12, 14, 'grass.2'); s.px(14, 13, 'grass.2')
        out.append(s.render(self.pal))
        # 28 red mushroom
        s = Sprite()
        s.rect(8, 12, 11, 18, 'white')
        s.ellipse(9.5, 11, 6, 4.5, 'red', ymax=12)
        img = s.render(self.pal)
        for (x, y) in ((6, 10), (10, 8), (12, 10), (8, 8)):
            put(img, x, y, self.pal['white'][2])
        put(img, 13, 9, self.pal['white'][2])
        out.append(img)
        # 29 rock with moss
        s = Sprite()
        s.ellipse(10, 15, 6, 3.6, 'stone', ymax=18)
        s.ellipse(14, 16, 2.5, 2, 'stone', ymax=18)
        s.rect(7, 11, 10, 11, 'grass.2'); s.px(6, 12, 'grass.1'); s.px(11, 12, 'grass.1')
        out.append(s.render(self.pal))
        # 30 bush with berries
        s = Sprite()
        s.ellipse(10, 13, 7, 5.5, 'grass', ymax=18)
        s.ellipse(6, 15, 3.5, 3.4, 'grass', ymax=18)
        s.ellipse(14, 15, 3.5, 3.4, 'grass', ymax=18)
        img = s.render(self.pal)
        for (x, y) in ((8, 11), (12, 13), (6, 15), (14, 10), (10, 15)):
            put(img, x, y, self.pal['red'][1]); put(img, x, y - 1, self.pal['red'][2])
        out.append(img)
        # 31 two small brown mushrooms
        s = Sprite()
        s.rect(6, 15, 7, 18, 'white'); s.ellipse(6.5, 14, 3, 2, 'wood', ymax=15)
        s.rect(12, 13, 13, 18, 'white'); s.ellipse(12.5, 12, 4, 2.6, 'wood', ymax=13)
        out.append(s.render(self.pal))
        return out

    def ceiling_deco(self):
        out = []
        # 32 short vine
        s = Sprite()
        s.line(9, 0, 9, 6, 'grass.0'); s.line(10, 6, 10, 8, 'grass.0')
        s.rect(7, 3, 8, 3, 'grass.2'); s.rect(11, 5, 12, 5, 'grass.2'); s.px(8, 8, 'grass.1'); s.px(9, 9, 'grass.1')
        out.append(s.render(self.pal))
        # 33 long vine
        s = Sprite()
        for y in range(0, 17):
            s.px(10 + (1 if (y // 4) % 2 else 0), y, 'grass.0')
        for y in range(2, 17, 3):
            sx = 8 if (y // 3) % 2 else 12
            s.rect(sx, y, sx + 1, y, 'grass.2'); s.px(sx + (1 if sx == 8 else 0), y + 1, 'grass.1')
        out.append(s.render(self.pal))
        # 34 roots
        s = Sprite()
        s.line(5, 0, 6, 5, 'wood.0'); s.line(6, 5, 5, 8, 'wood.0')
        s.line(11, 0, 12, 3, 'wood.0'); s.line(12, 3, 11, 10, 'wood.0'); s.px(10, 11, 'wood.0')
        s.line(15, 0, 15, 4, 'wood.0'); s.px(16, 5, 'wood.0')
        out.append(s.render(self.pal))
        # 35 vine with hanging flower
        s = Sprite()
        s.line(10, 0, 10, 9, 'grass.0'); s.rect(8, 4, 9, 4, 'grass.2'); s.rect(11, 7, 12, 7, 'grass.2')
        s.ellipse(10, 12, 2, 2.2, 'blue')
        s.px(9, 14, 'blue.1'); s.px(11, 14, 'blue.1')
        out.append(s.render(self.pal))
        return out

    def wall_deco(self):
        tint = C('#a9d6e8')
        out = []
        # 36 drifting leaves
        s = Sprite()
        for (x, y, d) in ((5, 5, 1), (13, 9, -1), (8, 15, 1)):
            s.rect(x, y, x + 1, y, 'grass.2'); s.rect(x + d, y + 1, x + 1 + d, y + 1, 'grass.1')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.3, 210))
        # 37 dandelion seeds
        s = Sprite()
        for (x, y) in ((6, 6), (12, 4), (15, 11), (9, 13)):
            s.px(x, y, 'white.2'); s.px(x - 1, y - 1, 'white.1'); s.px(x + 1, y - 1, 'white.1'); s.px(x, y - 1, 'white.1')
            s.px(x, y + 1, 'wood.1')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.2, 220))
        # 38 butterfly
        s = Sprite()
        s.ellipse(8, 8, 1.5, 2, 'yellow'); s.ellipse(12, 8, 1.5, 2, 'yellow')
        s.ellipse(8.5, 11, 1, 1, 'yellow'); s.ellipse(11.5, 11, 1, 1, 'yellow')
        s.line(10, 7, 10, 12, 'wood.0')
        out.append(wallify(s.render(self.pal), tint, 0.25, 230))
        # 39 distant birds
        s = Sprite()
        for (x, y) in ((5, 7), (12, 4), (14, 10)):
            s.px(x - 2, y - 1, 'wood.0'); s.px(x - 1, y, 'wood.0'); s.px(x, y, 'wood.0'); s.px(x + 1, y, 'wood.0'); s.px(x + 2, y - 1, 'wood.0')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.45, 200))
        return out

    def door(self, open_):
        img = self.arch_door(open_, 'stone', 'wood', 'yellow')
        # ivy on the frame
        for (x, y) in ((3, 9), (2, 14), (4, 11), (16, 12), (17, 16)):
            put(img, x, y, self.pal['grass'][1]); put(img, x, y + 1, self.pal['grass'][0])
        return img

    def extras(self):
        return sign_extras(self, 'wood', 'stone')

    def background(self):
        img = Image.new('RGBA', (480, 240), CLEAR)
        d = ImageDraw.Draw(img)
        # clouds
        for (cx, cy, w) in ((40, 40, 34), (190, 26, 26), (300, 56, 40), (420, 34, 22)):
            for k in (-480, 0, 480):
                cloud(d, cx + k, cy, w, C('#ffffff', 220), C('#d4ecf6', 220))
        far = lambda x: 150 + 14 * math.sin(2 * math.pi * (2 * x / 480)) + 8 * math.sin(2 * math.pi * (5 * x / 480) + 1.3)
        near = lambda x: 182 + 12 * math.sin(2 * math.pi * (3 * x / 480) + 0.6) + 6 * math.sin(2 * math.pi * (7 * x / 480))
        fill_below(img, far, C('#a8d4a0'), top_col=C('#c2e2b4'))
        # far trees
        rng = random.Random('meadow-bg')
        for i in range(22):
            x = rng.randrange(480)
            tree_round(img, x, int(far(x)) + 2, rng.randint(7, 11), C('#8cc488'), C('#7aa86c'))
        fill_below(img, near, C('#6fb05e'), top_col=C('#88c470'))
        for i in range(14):
            x = rng.randrange(480)
            tree_round(img, x, int(near(x)) + 2, rng.randint(10, 15), C('#4f9a4c'), C('#5a4030'))
        return img


# =============================================================================================
# Theme 2: Kristallhöhle (cave)
# =============================================================================================
class Cave(Theme):
    id = 'cave'
    name = 'Kristallhöhle'
    sky = ('#0e0a1a', '#2a1f44')
    PAL = {
        'o': '#0d0a14',
        'fill': ['#1b1528', '#2d2440', '#41365a', '#584c74', '#73668f'],
        'cap': ['#0f2a2c', '#1f5a56', '#2f8a74', '#5cc89a'],
        'stone': ['#41365a', '#584c74', '#73668f'],
        'purple': ['#6a2c9a', '#a54fd6', '#e6a8ff'],
        'cyan': ['#1f6f9a', '#3fb6e6', '#b0f0ff'],
        'fire': ['#d0501c', '#ff9a2a', '#ffe27a'],
        'wood': ['#3e2618', '#6a4024', '#94623a'],
        'metal': ['#2d2440', '#584c74', '#8a80a8'],
        'bone': ['#a8a090', '#d8d0c0', '#f4eee0'],
        'glow': ['#2f8a74', '#5cc89a', '#a8f0c8'],
        'tip': ['#a54fd6', '#e6a8ff', '#ffffff'],
    }
    CAP = [2, 2, 3, 3, 2, 2, 3, 4, 3, 2, 2, 2, 3, 3, 2, 2, 2, 3, 3, 2]
    SPIKE = ('purple', 'stone')  # sharp crystals
    TRAPS = {'falling': 'yarn', 'crumble': 'stone', 'cushion': ['#1f6f9a', '#3fb6e6', '#b0f0ff'],
             'yarn': ['#6a2c9a', '#a54fd6', '#e6a8ff']}

    def make_texture(self):
        r = self.rng
        # irregular stone blocks: three bands, horizontal cracks with gaps, staggered joints
        bands = [(0, 6), (7, 13), (14, 19)]
        joints = [(4, 15), (9,), (1, 13)]
        for (y0, y1), js in zip(bands, joints):
            for x in range(T):
                if (x * 7 + y1) % 9 != 0:
                    self.tset(x, y1, 1)
            for jx in js:
                for y in range(y0, y1):
                    self.tset(jx, y, 1)
                    self.tset(jx + 1, y0, 3)
            for x in range(T):
                if self.tex[y0][x] == 2 and (x + y0) % 3:
                    self.tset(x, y0, 3)
        for _ in range(12):
            x, y = r.randrange(T), r.randrange(T)
            if self.tex[y][x] == 2:
                self.tset(x, y, 1)
        self.tex[3][7] = self.pal['purple'][0]
        self.tex[3][8] = self.pal['purple'][1]
        self.tex[16][15] = self.pal['purple'][0]

    def cap_tex(self, x, y, d):
        g = self.pal['cap']
        return g[3] if (x * 3) % 5 == 0 else g[2]

    def platform(self, kind):
        img = self.plank_platform(kind)
        # chains to the ceiling are implied; add metal bolts
        for x in (5, 14):
            if img.getpixel((x, 2))[3]:
                put(img, x, 2, self.pal['metal'][2])
        return img

    def ground_deco(self):
        out = []
        # 24 purple crystal cluster
        s = Sprite()
        s.poly([(8, 18), (8, 6), (10, 3), (12, 6), (12, 18)], 'purple')
        s.poly([(4, 18), (4, 12), (6, 10), (8, 13), (8, 18)], 'purple')
        s.poly([(12, 18), (13, 11), (15, 9), (16, 12), (15, 18)], 'purple')
        img = s.render(self.pal)
        for y in range(6, 15):
            put(img, 9, y, self.pal['purple'][2])
        out.append(img)
        # 25 cyan crystals
        s = Sprite()
        s.poly([(6, 18), (5, 10), (7, 7), (9, 10), (9, 18)], 'cyan')
        s.poly([(10, 18), (11, 12), (13, 10), (15, 13), (14, 18)], 'cyan')
        img = s.render(self.pal)
        for y in range(9, 16):
            put(img, 6, y, self.pal['cyan'][2])
        out.append(img)
        # 26 glow mushrooms cluster
        s = Sprite()
        for (cx, top, r) in ((6, 12, 3), (12, 9, 4), (16, 14, 2)):
            s.rect(cx - (0 if r < 3 else 1), top + 1, cx, 18, 'bone')
            s.ellipse(cx - 0.5 if r >= 3 else cx, top, r, r * 0.65, 'glow', ymax=top + 1)
        out.append(s.render(self.pal))
        # 27 tall glow mushroom
        s = Sprite()
        s.rect(9, 9, 10, 18, 'bone')
        s.ellipse(9.5, 7, 6, 3.6, 'cyan', ymax=8)
        img = s.render(self.pal)
        for (x, y) in ((6, 6), (9, 4), (12, 6)):
            put(img, x, y, self.pal['cyan'][2])
        out.append(img)
        # 28 rock pile
        s = Sprite()
        s.ellipse(8, 15, 5, 3.6, 'stone', ymax=18); s.ellipse(14, 16, 3.5, 2.6, 'stone', ymax=18)
        s.ellipse(11, 12, 2.8, 2.2, 'stone')
        out.append(s.render(self.pal))
        # 29 stalagmite
        s = Sprite()
        s.poly([(5, 18), (9, 4), (10, 4), (14, 18)], 'stone')
        s.poly([(13, 18), (15, 11), (17, 18)], 'stone')
        out.append(s.render(self.pal))
        # 30 standing torch
        s = Sprite()
        s.rect(9, 9, 10, 18, 'wood'); s.rect(7, 8, 12, 9, 'metal')
        s.ellipse(9.5, 5, 2.6, 3.2, 'fire', ymax=7)
        img = s.render(self.pal, noout=('fire',))
        put(img, 9, 5, self.pal['fire'][2]); put(img, 10, 6, self.pal['fire'][2])
        put(img, 9, 1, self.pal['fire'][1])
        out.append(img)
        # 31 bones + crystal shard
        s = Sprite()
        s.rect(4, 16, 11, 17, 'bone'); s.rect(3, 15, 4, 18, 'bone'); s.rect(11, 15, 12, 18, 'bone')
        s.poly([(14, 18), (15, 11), (17, 13), (17, 18)], 'purple')
        out.append(s.render(self.pal))
        return out

    def ceiling_deco(self):
        out = []
        s = Sprite(); s.poly([(6, 0), (13, 0), (10, 9), (9, 9)], 'stone')
        out.append(s.render(self.pal))
        s = Sprite(); s.poly([(3, 0), (16, 0), (10, 17), (9, 17)], 'stone'); s.poly([(14, 0), (19, 0), (16, 7)], 'stone')
        out.append(s.render(self.pal))
        s = Sprite(); s.rect(6, 0, 13, 1, 'stone'); s.poly([(7, 2), (12, 2), (10, 12), (9, 12)], 'cyan')
        img = s.render(self.pal)
        for y in range(3, 9):
            put(img, 9, y, self.pal['cyan'][2])
        out.append(img)
        s = Sprite()
        for (x, l) in ((5, 6), (8, 11), (12, 8), (15, 4)):
            s.line(x, 0, x, l, 'glow.0'); s.px(x, l + 1, 'glow.2')
        out.append(s.render(self.pal, noout=('glow',)))
        return out

    def wall_deco(self):
        tint = C('#2a1f44')
        out = []
        s = Sprite()
        s.line(2, 15, 8, 9, 'stone.0'); s.line(8, 9, 16, 6, 'stone.0')
        for (x, y) in ((6, 10), (10, 7), (14, 7)):
            s.poly([(x, y + 1), (x + 1, y - 3), (x + 2, y + 1)], 'purple')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.3, 230))
        # wall torch
        s = Sprite()
        s.rect(9, 10, 10, 15, 'wood'); s.rect(8, 9, 11, 9, 'metal'); s.rect(9, 16, 10, 16, 'metal')
        s.ellipse(9.5, 6, 2.2, 2.6, 'fire', ymax=8)
        img = s.render(self.pal, noout=('fire',))
        put(img, 9, 6, self.pal['fire'][2]); put(img, 9, 2, self.pal['fire'][1])
        out.append(img)
        s = Sprite()
        s.line(4, 3, 8, 8, 'stone.0'); s.line(8, 8, 7, 13, 'stone.0'); s.line(8, 8, 13, 10, 'stone.0'); s.line(13, 10, 16, 16, 'stone.0')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.2, 220))
        s = Sprite()
        for (x, y) in ((4, 5), (7, 12), (12, 4), (15, 10), (10, 16)):
            s.px(x, y, 'glow.2'); s.px(x + 1, y, 'glow.1'); s.px(x, y + 1, 'glow.1')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.15, 230))
        return out

    def door(self, open_):
        img = self.arch_door(open_, 'wood', 'wood', 'fire', arch=False,
                             interior=['#1a1020', '#3a2a50', '#6a4a90', '#a880d0'])
        # beam on top + lantern
        for x in range(1, 19):
            put(img, x, 4, self.pal['o']); put(img, x, 5, self.pal['wood'][2])
            put(img, x, 6, self.pal['wood'][1]); put(img, x, 7, self.pal['wood'][0])
        for x in (1, 18):
            for y in range(4, 8):
                put(img, x, y, self.pal['o'])
        put(img, 0, 5, CLEAR)
        return img

    def extras(self):
        return sign_extras(self, 'wood', 'metal')

    def background(self):
        img = Image.new('RGBA', (480, 240), CLEAR)
        rng = random.Random('cave-bg')
        far = C('#2c2244')
        near = C('#1f1832')
        # far glowing crystals
        for i in range(40):
            x, y = rng.randrange(480), rng.randrange(60, 200)
            c = rng.choice([C('#5a3a8a'), C('#2f5a7a'), C('#3a6a5a')])
            for (dx, dy) in ((0, 0), (1, 0), (0, 1), (0, -1), (-1, 0)):
                put(img, (x + dx) % 480, y + dy, c)
        top_far = lambda x: 36 + 14 * math.sin(2 * math.pi * 3 * x / 480) + 8 * math.sin(2 * math.pi * 11 * x / 480 + 2)
        bot_far = lambda x: 196 + 10 * math.sin(2 * math.pi * 2 * x / 480 + 1) + 6 * math.sin(2 * math.pi * 9 * x / 480)
        fill_above(img, top_far, far)
        fill_below(img, bot_far, far)
        # stalactites (far)
        for i in range(26):
            x = rng.randrange(480); L = rng.randint(14, 40); w = rng.randint(3, 7)
            spike(img, x, int(top_far(x)) - 2, w, L, far, down=True)
        for i in range(16):
            x = rng.randrange(480); L = rng.randint(10, 30); w = rng.randint(3, 6)
            spike(img, x, int(bot_far(x)) + 2, w, L, far, down=False)
        # pillars
        for x0 in (90, 330):
            for x in range(x0, x0 + 18):
                for y in range(240):
                    put(img, x, y, far)
        top_near = lambda x: 14 + 8 * math.sin(2 * math.pi * 4 * x / 480 + 0.5)
        bot_near = lambda x: 222 + 6 * math.sin(2 * math.pi * 5 * x / 480)
        fill_above(img, top_near, near)
        fill_below(img, bot_near, near)
        for i in range(18):
            x = rng.randrange(480); L = rng.randint(10, 30)
            spike(img, x, int(top_near(x)) - 2, rng.randint(3, 6), L, near, down=True)
        return img


# =============================================================================================
# Theme 3: Schneegipfel (snow)
# =============================================================================================
class Snow(Theme):
    id = 'snow'
    name = 'Schneegipfel'
    sky = ('#8fb4dc', '#eaf3fb')
    PAL = {
        'o': '#1a2436',
        'fill': ['#1f2c40', '#30445e', '#45607e', '#5d7c9c', '#7f9ebc'],
        'cap': ['#3a5070', '#a8c4e0', '#dceaf8', '#ffffff'],
        'snow': ['#a8c4e0', '#dceaf8', '#ffffff'],
        'ice': ['#4a90c0', '#8cd0f0', '#e0f8ff'],
        'fir': ['#1c4a3a', '#2f6e4e', '#4a9a68'],
        'wood': ['#5a3420', '#8a5430', '#b47a48'],
        'red': ['#a02a34', '#d8404a', '#ff8a8a'],
        'orange': ['#c05a1a', '#f08a2a', '#ffc070'],
        'stone': ['#45607e', '#5d7c9c', '#7f9ebc'],
        'metal': ['#30445e', '#45607e', '#7f9ebc'],
        'yellow': ['#c08a1c', '#f2c230', '#fff08a'],
        'tip': ['#8cd0f0', '#e0f8ff', '#ffffff'],
    }
    CAP = [5, 5, 6, 6, 5, 4, 4, 5, 6, 7, 6, 5, 5, 4, 4, 5, 6, 6, 5, 5]
    SPIKE = ('ice', 'stone')  # ice spikes
    TRAPS = {'falling': 'yarn', 'crumble': 'ice', 'cushion': ['#a02a34', '#d8404a', '#ff8a8a'],
             'yarn': ['#a02a34', '#d8404a', '#ff8a8a']}

    def make_texture(self):
        r = self.rng
        # diagonal strata of frozen rock
        for k, ph in ((4, 0.0), (14, 2.0)):
            for x in range(T):
                y = k + int(round(1.6 * math.sin(2 * math.pi * x / T + ph)))
                if (x + k) % 7:
                    self.tset(x, y, 1)
                if (x + k) % 5:
                    self.tset(x, y - 1, 3)
        for _ in range(8):
            self.tset(r.randrange(T), r.randrange(T), 1)
        self.tex[9][6] = self.pal['ice'][1]
        self.tex[9][7] = self.pal['ice'][2]

    def cap_tex(self, x, y, d):
        s = self.pal['cap']
        if y == d - 1 and x % 4 == 2:
            return s[1]
        return s[2] if (x + y) % 6 else s[3]

    def platform(self, kind):
        return self.plank_platform(kind, snow=True)

    def ground_deco(self):
        out = []
        # 24 small fir
        out.append(fir_sprite(self, 10, 18, 5, 3))
        # 25 tall fir
        out.append(fir_sprite(self, 10, 18, 7, 5, tall=True))
        # 26 snow pile
        s = Sprite(); s.ellipse(9, 16, 7, 3, 'snow', ymax=18); s.ellipse(13, 15, 4, 3, 'snow', ymax=18)
        out.append(s.render(self.pal))
        # 27 ice crystal
        s = Sprite()
        s.poly([(7, 18), (7, 9), (9, 5), (11, 9), (11, 18)], 'ice')
        s.poly([(11, 18), (12, 13), (14, 11), (15, 14), (15, 18)], 'ice')
        img = s.render(self.pal)
        for y in range(8, 16):
            put(img, 8, y, self.pal['ice'][2])
        out.append(img)
        # 28 rock with snow cap
        s = Sprite(); s.ellipse(10, 15, 6, 3.8, 'stone', ymax=18)
        s.ellipse(10, 12, 5, 1.6, 'snow')
        out.append(s.render(self.pal))
        # 29 frozen grass
        s = Sprite()
        for x, h in ((5, 5), (7, 8), (9, 4), (10, 9), (12, 6), (14, 7)):
            s.line(x, 18, x, 18 - h, 'ice.1' if h % 2 else 'ice.2')
            s.px(x, 18, 'ice.0')
        out.append(s.render(self.pal))
        # 30 mini snowman
        s = Sprite()
        s.ellipse(10, 15, 4, 3.4, 'snow', ymax=18); s.ellipse(10, 9, 3, 2.8, 'snow')
        s.rect(7, 5, 13, 5, 'wood'); s.rect(8, 2, 12, 4, 'wood')
        img = s.render(self.pal)
        put(img, 9, 8, self.pal['o']); put(img, 11, 8, self.pal['o'])
        put(img, 10, 10, self.pal['orange'][1]); put(img, 11, 10, self.pal['orange'][0])
        put(img, 10, 14, self.pal['o']); put(img, 10, 16, self.pal['o'])
        out.append(img)
        # 31 berry bush with snow
        s = Sprite()
        s.ellipse(10, 14, 6, 4.5, 'fir', ymax=18)
        s.ellipse(10, 10.5, 5, 1.5, 'snow')
        img = s.render(self.pal)
        for (x, y) in ((7, 14), (12, 15), (10, 13), (14, 13)):
            put(img, x, y, self.pal['red'][1])
        out.append(img)
        return out

    def ceiling_deco(self):
        out = []
        s = Sprite(); s.poly([(8, 0), (12, 0), (10, 9)], 'ice'); out.append(s.render(self.pal))
        s = Sprite()
        s.poly([(3, 0), (8, 0), (5, 9)], 'ice'); s.poly([(7, 0), (13, 0), (10, 16)], 'ice'); s.poly([(12, 0), (17, 0), (15, 7)], 'ice')
        out.append(s.render(self.pal))
        s = Sprite()
        s.poly([(4, 0), (8, 0), (6, 6)], 'ice'); s.poly([(9, 0), (13, 0), (11, 11)], 'ice'); s.poly([(14, 0), (17, 0), (15, 4)], 'ice')
        out.append(s.render(self.pal))
        s = Sprite()
        s.ellipse(10, 0, 8, 3, 'snow'); s.poly([(5, 2), (8, 2), (6, 7)], 'ice'); s.poly([(12, 2), (15, 2), (13, 9)], 'ice')
        out.append(s.render(self.pal))
        return out

    def wall_deco(self):
        tint = C('#c8dcf0')
        out = []
        # 36 snowflake
        s = Sprite()
        for (dx, dy) in ((1, 0), (0, 1), (1, 1), (1, -1)):
            s.line(10 - 5 * dx, 9 - 5 * dy, 10 + 5 * dx, 9 + 5 * dy, 'ice.2')
        s.px(10, 9, 'ice.1')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.35, 200))
        # 37 six-armed snow crystal
        s = Sprite()
        for ang in range(6):
            a_ = math.pi / 3 * ang
            s.line(10, 9, 10 + int(round(5 * math.cos(a_))), 9 + int(round(5 * math.sin(a_))), 'ice.2')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.3, 190))
        # 38 small snowflakes
        s = Sprite()
        for (x, y) in ((4, 4), (14, 6), (8, 12), (16, 15), (3, 16)):
            s.px(x, y, 'snow.2'); s.px(x - 1, y, 'snow.0'); s.px(x + 1, y, 'snow.0'); s.px(x, y - 1, 'snow.0'); s.px(x, y + 1, 'snow.0')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.1, 220))
        # 39 distant birds
        s = Sprite()
        for (x, y) in ((6, 6), (13, 9)):
            s.px(x - 2, y - 1, 'stone.0'); s.px(x - 1, y, 'stone.0'); s.px(x, y, 'stone.0'); s.px(x + 1, y, 'stone.0'); s.px(x + 2, y - 1, 'stone.0')
        out.append(wallify(s.render(self.pal, outline=False), tint, 0.35, 200))
        return out

    def door(self, open_):
        img = self.arch_door(open_, 'wood', 'wood', 'yellow', arch=False,
                             interior=['#5a3a2a', '#b0703a', '#f0b050', '#ffe090'])
        sn = self.pal['snow']
        prof = [3, 3, 4, 4, 3, 3, 4, 5, 4, 3, 3, 4, 4, 3, 3, 4, 5, 4, 3, 3]
        for x in range(1, 19):
            top = 5 - prof[x] + 2
            put(img, x, top - 1, self.pal['cap'][0])
            for y in range(top, 6):
                put(img, x, y, sn[2] if y == top else sn[1])
        put(img, 1, 3, CLEAR)
        if not open_:
            # small lit window in the door
            for y in range(12, 17):
                for x in range(8, 12):
                    put(img, x, y, self.pal['o'] if y in (12, 16) or x in (8, 11) else self.pal['yellow'][1 if y < 14 else 0])
        return img

    def extras(self):
        return sign_extras(self, 'wood', 'metal', snow=True)

    def background(self):
        img = Image.new('RGBA', (480, 240), CLEAR)
        rng = random.Random('snow-bg')
        far = lambda x: 120 + 34 * abs(math.sin(2 * math.pi * 2.5 * x / 480)) * -1 + 20 * math.sin(2 * math.pi * 4 * x / 480 + 1)
        # sharp mountain ridge: use triangle peaks
        peaks = [(30, 70), (120, 95), (200, 60), (290, 88), (370, 66), (450, 100)]
        def ridge(x, pk, base):
            h = base
            for (px, py) in pk:
                for k in (-480, 0, 480):
                    h = min(h, py + abs(x - (px + k)) * 1.05)
            return h
        far = lambda x: ridge(x, peaks, 200)
        fill_below(img, far, C('#b6cbe4'))
        # snow caps
        for x in range(480):
            y0 = int(far(x))
            snow_line = 112 + int(round(5 * math.sin(2 * math.pi * 9 * x / 480)))
            for y in range(y0, min(240, snow_line)):
                put(img, x, y, C('#f4f8fc'))
        peaks2 = [(70, 130), (170, 120), (250, 140), (340, 115), (420, 135)]
        near = lambda x: ridge(x, peaks2, 210) + 0
        fill_below(img, near, C('#8eaacb'))
        for x in range(480):
            y0 = int(near(x))
            snow_line = 146 + int(round(3 * math.sin(2 * math.pi * 13 * x / 480)))
            for y in range(y0, min(240, snow_line)):
                put(img, x, y, C('#dfe9f5'))
        # fir silhouettes
        ground = lambda x: 205 + 5 * math.sin(2 * math.pi * 3 * x / 480)
        fill_below(img, ground, C('#6f8db1'))
        for i in range(34):
            x = rng.randrange(480)
            h = rng.randint(16, 30)
            for k in (-480, 0, 480):
                tri_tree(img, x + k, int(ground(x)) + 2, h, C('#5a7aa0'), C('#e8f0f8'))
        # snowflakes
        for i in range(60):
            put(img, rng.randrange(480), rng.randrange(0, 200), C('#ffffff', 200))
        return img


# =============================================================================================
# Theme 4: Nachtstadt (night city) - fits "Catcrime": rooftops, alleys, a cat on the prowl
# =============================================================================================
class Night(Theme):
    id = 'night'
    name = 'Nachtstadt'
    sky = ('#090c26', '#3a2c62')
    PAL = {
        'o': '#0c0a14',
        'fill': ['#1a1020', '#33202e', '#4e2e3c', '#663a46', '#7e4c50'],
        'cap': ['#16141f', '#3c3a52', '#5e5c78', '#8e8cab'],
        'stone': ['#3c3a52', '#5e5c78', '#8e8cab'],
        'metal': ['#2a3040', '#465066', '#7a86a0'],
        'lamp': ['#c08a1c', '#ffd25a', '#fff4b0'],
        'neon': ['#a02a6a', '#ff4fa0', '#ffb8dc'],
        'green': ['#1f4436', '#2f6a50', '#4c9070'],
        'card': ['#7a5a30', '#a8803c', '#d4ac64'],
        'red': ['#7a1a22', '#c0303a', '#ff6a6a'],
        'white': ['#a8a8c0', '#d8d8e8', '#ffffff'],
        'wood': ['#3a2a2a', '#5a4038', '#806050'],
        'tip': ['#7a86a0', '#d8dce8', '#ffffff'],
    }
    CAP = [4] * 20
    SPIKE = ('stone', 'metal')  # steel spikes (lighter grey so they read on the night sky)
    TRAPS = {'falling': 'pot', 'crumble': 'stone', 'cushion': ['#a02a6a', '#ff4fa0', '#ffb8dc'],
             'pot': ['#2a3a6a', '#3e5a9a', '#6a8ad0'], 'flower': 'lamp'}

    def make_texture(self):
        # bricks 10x5, every other row offset by 5 -> period 20x10, seamless
        r = self.rng
        for y in range(T):
            row = y // 5
            for x in range(T):
                xo = (x + (5 if row % 2 else 0)) % T
                if y % 5 == 4 or xo % 10 == 9:
                    self.tex[y][x] = 0 if (x + y) % 3 else 1
                else:
                    brick = (row * 2 + xo // 10)
                    base = 2 if brick % 3 else 3
                    if y % 5 == 0 and xo % 10 < 8:
                        base += 1
                    self.tex[y][x] = base
        for _ in range(6):
            x, y = r.randrange(T), r.randrange(T)
            if self.tex[y][x] >= 2:
                self.tex[y][x] -= 1

    def cap_pixel(self, x, y, d, freeW, freeE):
        c = self.pal['cap']
        if y == 0:
            return c[0]
        if y == 1:
            return c[3]
        if y == 2:
            return c[1] if x % 10 == 9 else c[2]
        if y == 3:
            return c[1]
        return c[0]

    def platform(self, kind):
        # fire-escape grating
        s = Sprite()
        left = kind in ('left', 'single')
        right = kind in ('right', 'single')
        x0 = 1 if left else 0
        x1 = 18 if right else 19
        s.rect(x0, 1, x1, 3, 'metal')
        for x in range(x0, x1 + 1):
            if x % 3 == 1:
                s.px(x, 2, None)
        if left:
            s.line(2, 4, 6, 8, 'metal.0'); s.line(2, 4, 2, 9, 'metal.0')
        if right:
            s.line(17, 4, 13, 8, 'metal.0'); s.line(17, 4, 17, 9, 'metal.0')
        img = s.render(self.pal)
        for x in range(x0, x1 + 1):
            if x % 3 == 1:
                put(img, x, 2, self.pal['o'])
        return img

    def ground_deco(self):
        out = []
        # 24 trash can
        s = Sprite(); s.rect(5, 8, 14, 18, 'metal'); s.rect(4, 6, 15, 7, 'metal'); s.rect(8, 5, 11, 5, 'metal')
        for x in (7, 10, 13):
            s.line(x, 9, x, 17, 'metal.0')
        out.append(s.render(self.pal))
        # 25 cardboard box
        s = Sprite(); s.rect(4, 9, 15, 18, 'card'); s.line(4, 9, 1, 7, 'card'); s.line(15, 9, 18, 7, 'card')
        s.rect(9, 9, 10, 13, 'card.0')
        out.append(s.render(self.pal))
        # 26 fire hydrant
        s = Sprite(); s.rect(7, 7, 12, 17, 'red'); s.ellipse(9.5, 6, 3, 2, 'red'); s.rect(5, 10, 14, 11, 'red')
        s.rect(6, 18, 13, 18, 'red.0'); s.rect(9, 3, 10, 4, 'red')
        out.append(s.render(self.pal))
        # 27 fish bone
        s = Sprite()
        s.line(4, 16, 13, 16, 'white.2')
        for x in (6, 8, 10):
            s.line(x, 14, x, 18, 'white.1')
        s.poly([(13, 16), (17, 13), (17, 19)], 'white'); s.poly([(1, 13), (4, 16), (1, 18)], 'white')
        img = s.render(self.pal)
        put(img, 15, 15, self.pal['o'])
        out.append(img)
        # 28 potted plant
        s = Sprite(); s.poly([(6, 12), (13, 12), (12, 18), (7, 18)], 'card')
        s.ellipse(7, 8, 2.4, 3, 'green'); s.ellipse(12, 7, 2.4, 3.4, 'green'); s.ellipse(9.5, 5, 2, 3, 'green')
        out.append(s.render(self.pal))
        # 29 traffic cone
        s = Sprite(); s.poly([(6, 17), (9, 4), (10, 4), (13, 17)], 'red'); s.rect(4, 17, 15, 18, 'red.0')
        img = s.render(self.pal)
        for y in (8, 13):
            for x in range(20):
                if img.getpixel((x, y))[3] and img.getpixel((x, y)) != self.pal['o']:
                    put(img, x, y, self.pal['white'][2] if x < 10 else self.pal['white'][1])
        out.append(img)
        # 30 bollard light
        s = Sprite(); s.rect(8, 6, 11, 18, 'metal'); s.rect(7, 3, 12, 5, 'metal'); s.rect(8, 6, 11, 8, 'lamp')
        img = s.render(self.pal)
        out.append(img)
        # 31 bowl of milk
        s = Sprite(); s.ellipse(10, 15, 6, 3, 'neon', ymin=15, ymax=18); s.rect(4, 14, 16, 15, 'neon')
        img = s.render(self.pal)
        for x in range(5, 16):
            put(img, x, 14, self.pal['white'][2])
        put(img, 10, 17, self.pal['white'][2]); put(img, 9, 17, self.pal['white'][1])
        out.append(img)
        return out

    def ceiling_deco(self):
        out = []
        s = Sprite(); s.line(10, 0, 10, 6, 'metal.0'); s.poly([(6, 11), (8, 7), (12, 7), (14, 11)], 'metal')
        s.rect(8, 12, 12, 12, 'lamp')
        img = s.render(self.pal)
        for x in range(8, 13):
            put(img, x, 12, self.pal['lamp'][2])
        for x in range(7, 14):
            put(img, x, 13, self.pal['lamp'][1][:3] + (120,))
        out.append(img)
        s = Sprite(); s.rect(0, 0, 19, 3, 'metal'); s.rect(13, 4, 15, 5, 'metal')
        img = s.render(self.pal)
        put(img, 14, 8, self.pal['white'][1]); put(img, 14, 11, self.pal['white'][0])
        out.append(img)
        s = Sprite(); s.line(6, 0, 6, 4, 'metal.0'); s.line(13, 0, 13, 4, 'metal.0')
        s.ellipse(7.5, 8, 2.6, 2.6, 'neon'); s.ellipse(11.5, 8, 2.6, 2.6, 'neon'); s.poly([(5, 9), (14, 9), (9.5, 14)], 'neon')
        out.append(s.render(self.pal))
        s = Sprite(); s.line(5, 0, 5, 5, 'metal.0'); s.line(14, 0, 14, 5, 'metal.0')
        s.rect(3, 6, 16, 13, 'card')
        img = s.render(self.pal)
        n = self.pal['neon']
        for x in range(6, 12):
            put(img, x, 9, n[1]); put(img, x, 10, n[1])
        for (x, y) in ((7, 8), (8, 8), (9, 8), (7, 11), (8, 11), (9, 11), (12, 8), (12, 11), (13, 9), (13, 10), (12, 9), (12, 10)):
            put(img, x, y, n[1])
        put(img, 7, 9, self.pal['o'])
        out.append(img)
        return out

    def wall_deco(self):
        tint = C('#2a2244')
        out = []
        # 36 lit window
        s = Sprite(); s.rect(4, 3, 15, 16, 'lamp'); s.rect(9, 3, 10, 16, 'wood'); s.rect(4, 9, 15, 10, 'wood')
        s.rect(3, 17, 16, 18, 'stone')
        img = s.render(self.pal)
        for y in range(3, 9):
            put(img, 5, y, self.pal['lamp'][2])
        out.append(img)
        # 37 dark window
        s = Sprite(); s.rect(4, 3, 15, 16, 'metal.0'); s.rect(9, 3, 10, 16, 'wood'); s.rect(4, 9, 15, 10, 'wood')
        s.rect(3, 17, 16, 18, 'stone')
        img = s.render(self.pal)
        put(img, 6, 5, self.pal['metal'][2]); put(img, 7, 4, self.pal['metal'][2])
        out.append(wallify(img, tint, 0.25, 230))
        # 38 "gesucht" poster with a cat face
        s = Sprite(); s.rect(5, 3, 14, 16, 'card.2')
        img = s.render(self.pal)
        o = self.pal['o']
        for (x, y) in ((7, 7), (8, 6), (11, 6), (12, 7), (7, 8), (12, 8), (7, 9), (12, 9), (8, 10), (11, 10), (9, 10), (10, 10)):
            put(img, x, y, o)
        for x in range(7, 13):
            put(img, x, 13, self.pal['card'][0])
        put(img, 9, 8, o); put(img, 10, 8, o)
        out.append(wallify(img, tint, 0.3, 230))
        # 39 pipe + vent
        s = Sprite(); s.rect(3, 0, 5, 19, 'metal'); s.rect(9, 6, 16, 12, 'metal')
        for y in (7, 9, 11):
            s.line(10, y, 15, y, 'metal.0')
        out.append(wallify(s.render(self.pal), tint, 0.35, 220))
        return out

    def door(self, open_):
        img = self.arch_door(open_, 'stone', 'metal', 'lamp', arch=False,
                             interior=['#3a2a1a', '#8a5a2a', '#e0a040', '#ffe08a'])
        # lamp above the door
        for x in range(7, 13):
            put(img, x, 2, self.pal['o'])
        for x in range(8, 12):
            put(img, x, 3, self.pal['lamp'][2 if open_ else 1])
        put(img, 7, 3, self.pal['o']); put(img, 12, 3, self.pal['o'])
        if not open_:
            for y in range(11, 15):
                for x in range(7, 13):
                    put(img, x, y, self.pal['o'] if y in (11, 14) or x in (7, 12) else self.pal['metal'][0])
        return img

    def extras(self):
        return sign_extras(self, 'metal', 'metal')

    def background(self):
        img = Image.new('RGBA', (480, 240), CLEAR)
        rng = random.Random('night-bg')
        for i in range(90):
            x, y = rng.randrange(480), rng.randrange(0, 150)
            c = rng.choice([C('#ffffff', 220), C('#fff2b0', 200), C('#a8b8ff', 180)])
            put(img, x, y, c)
            if rng.random() < 0.12:
                for (dx, dy) in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    put(img, (x + dx) % 480, y + dy, c[:3] + (110,))
        # moon
        mx, my = 380, 46
        for y in range(my - 14, my + 15):
            for x in range(mx - 14, mx + 15):
                dd = (x - mx) ** 2 + (y - my) ** 2
                if dd <= 13.5 ** 2:
                    put(img, x, y, C('#fff4c8'))
                    if (x - mx + 4) ** 2 + (y - my + 3) ** 2 <= 9 or (x - mx - 5) ** 2 + (y - my - 4) ** 2 <= 4:
                        put(img, x, y, C('#e8dca8'))
                elif dd <= 16 ** 2:
                    put(img, x, y, C('#fff4c8', 50))
        skyline(img, rng, 120, 170, C('#272150'), C('#7a6a3a'), 0.25, wmin=18, wmax=40)
        skyline(img, rng, 150, 200, C('#1a1636'), C('#ffd25a'), 0.18, wmin=24, wmax=52, antennas=True)
        return img


# =============================================================================================
# shared drawing helpers
# =============================================================================================
def sign_extras(th, post, plate, snow=False):
    """Row 7 extras: 56 = arrow sign right, 57 = arrow sign left (58/59 = spikes, 60..63 empty)."""
    res = []
    for direction in (1, -1):
        s = Sprite()
        s.rect(9, 9, 10, 18, 'wood')
        if direction == 1:
            s.poly([(3, 4), (14, 4), (17, 7), (14, 10), (3, 10)], 'wood')
        else:
            s.poly([(16, 4), (5, 4), (2, 7), (5, 10), (16, 10)], 'wood')
        img = s.render(th.pal)
        # arrow glyph
        cx = 9
        for x in range(6, 14):
            put(img, x, 7, th.pal['o'])
        tip = 13 if direction == 1 else 6
        put(img, tip - direction, 6, th.pal['o']); put(img, tip - direction, 8, th.pal['o'])
        if snow:
            for x in range(4, 16):
                put(img, x, 3, th.pal['snow'][2])
        res.append(img)
    return res


def cloud(d, cx, cy, w, col, shade):
    h = w // 3
    d.ellipse([cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2], fill=col)
    d.ellipse([cx - w // 4, cy - h, cx + w // 6, cy + h // 3], fill=col)
    d.ellipse([cx, cy - h + 3, cx + w // 3, cy + h // 3], fill=col)
    d.rectangle([cx - w // 2 + 3, cy + h // 2 - 2, cx + w // 2 - 3, cy + h // 2], fill=shade)


def fill_below(img, f, col, top_col=None):
    for x in range(img.width):
        y0 = max(0, int(f(x)))
        for y in range(y0, img.height):
            img.putpixel((x, y), top_col if (top_col and y < y0 + 2) else col)


def fill_above(img, f, col):
    for x in range(img.width):
        y1 = min(img.height, int(f(x)))
        for y in range(0, y1):
            img.putpixel((x, y), col)


def spike(img, x, y0, w, L, col, down=True):
    for i in range(L):
        half = w * (1 - i / L)
        y = y0 + i if down else y0 - i
        for dx in range(-int(half), int(half) + 1):
            put(img, (x + dx) % img.width, y, col)


def tree_round(img, x, base, r, leaf, trunk):
    for k in (-img.width, 0, img.width):
        for y in range(base - 4, base + 1):
            put(img, x + k, y, trunk)
            put(img, x + k + 1, y, trunk)
        cy = base - 4 - r + 2
        for yy in range(cy - r, cy + r + 1):
            for xx in range(x + k - r, x + k + r + 1):
                if (xx - x - k) ** 2 + (yy - cy) ** 2 <= r * r:
                    put(img, xx, yy, leaf)


def tri_tree(img, x, base, h, col, snowcol):
    for i in range(h):
        y = base - i
        half = int((h - i) * 0.32) + (1 if (i % 6) < 2 and i > 3 else 0)
        for dx in range(-half, half + 1):
            put(img, x + dx, y, col)
        if i % 6 == 5 or i == h - 1:
            for dx in range(-half, half + 1):
                put(img, x + dx, y, snowcol)


def skyline(img, rng, ymin, ymax, col, wincol, winp, wmin, wmax, antennas=False):
    x = 0
    blocks = []
    while x < 480:
        w = rng.randint(wmin, wmax)
        w = min(w, 480 - x) if 480 - x >= wmin else 480 - x
        blocks.append((x, w, rng.randint(ymin, ymax)))
        x += w
    for (bx, w, top) in blocks:
        for xx in range(bx, bx + w):
            for y in range(top, 240):
                put(img, xx, y, col)
        if antennas and rng.random() < 0.4:
            ax = bx + w // 2
            for y in range(top - 10, top):
                put(img, ax, y, col)
            put(img, ax, top - 11, C('#ff4050'))
        for wy in range(top + 5, 236, 7):
            for wx in range(bx + 3, bx + w - 4, 6):
                if rng.random() < winp:
                    for (dx, dy) in ((0, 0), (1, 0), (0, 1), (1, 1), (0, 2), (1, 2)):
                        put(img, wx + dx, wy + dy, wincol)


def fir_sprite(th, cx, base, w, layers, tall=False):
    s = Sprite()
    s.rect(cx - 1, base - 2, cx, base, 'wood')
    top = 1 if tall else 6
    layer_h = (base - 2 - top) / layers
    for i in range(layers):
        y1 = int(base - 2 - i * layer_h)
        y0 = int(y1 - layer_h * 1.5)
        half = w - i * (w - 1) / layers
        s.poly([(cx - 0.5 - half, y1), (cx - 0.5, max(top, y0)), (cx - 0.5 + half, y1)], 'fir')
    img = s.render(th.pal)
    sn = th.pal['snow']
    for i in range(layers):
        y1 = int(base - 2 - i * layer_h)
        for x in range(T):
            if img.getpixel((x, y1 - 1))[3] and img.getpixel((x, y1 - 1)) != th.pal['o'] and (x + i) % 3:
                put(img, x, y1 - 2, sn[2])
    return img


# =============================================================================================
# atlas / items / characters / manifest
# =============================================================================================
def build_atlas(th):
    atlas = Image.new('RGBA', (8 * T, 8 * T), CLEAR)

    def place(idx, img):
        atlas.alpha_composite(img, ((idx % 8) * T, (idx // 8) * T))

    for mask in range(16):
        place(SOLID_BASE + mask, th.solid(mask))
    for idx in (INNER_NE, INNER_NW, INNER_SE, INNER_SW):
        place(idx, th.solid(15, inner=idx))
    for i, kind in enumerate(('left', 'mid', 'right', 'single')):
        place(PLATFORM_LEFT + i, th.platform(kind))
    for base, count, lst in ((DECO_GROUND_BASE, DECO_GROUND_COUNT, th.ground_deco()),
                             (DECO_CEILING_BASE, DECO_CEILING_COUNT, th.ceiling_deco()),
                             (DECO_WALL_BASE, DECO_WALL_COUNT, th.wall_deco())):
        assert len(lst) == count, (th.id, base, len(lst))
        for i, img in enumerate(lst):
            place(base + i, img)
    for idx, open_ in ((DOOR_CLOSED, False), (DOOR_OPEN, True)):
        d = th.door(open_)
        place(idx, d.crop((0, 0, T, T)))
        place(idx + 8, d.crop((0, T, T, 2 * T)))
    for i, img in enumerate(th.extras()):
        place(EXTRA_BASE + i, img)
    place(SPIKES_UP, th.spikes(True))
    place(SPIKES_DOWN, th.spikes(False))
    return atlas


def build_items():
    img = Image.new('RGBA', (8 * T, 2 * T), CLEAR)
    o = C('#3a2408')
    dark, mid, light, shine = C('#b87818'), C('#f0b828'), C('#ffe070'), C('#fffbe0')
    widths = [6, 5, 3, 1, 3, 5]  # half-widths of the 12px coin
    for f, hw in enumerate(widths):
        ox = f * T
        cy, ry = 9.5, 6
        for y in range(T):
            for x in range(T):
                dx = x - 9.5
                dy = y - cy
                if hw >= 1:
                    inside = (dx / (hw + 0.01)) ** 2 + (dy / ry) ** 2 <= 1.0
                    inner = (dx / (hw - 0.99 + 0.01)) ** 2 + (dy / (ry - 1)) ** 2 <= 1.0 if hw > 1 else abs(dx) < 1 and abs(dy) < ry - 1
                else:
                    inside = False
                    inner = False
                if inside and not inner:
                    img.putpixel((ox + x, y), o)
                elif inner:
                    back = f >= 4
                    col = mid
                    lft, rgt = dx < -hw + 2.2, dx > hw - 2.2
                    if back:
                        lft, rgt = rgt, lft
                    if lft and hw > 1:
                        col = light
                    if rgt and hw > 1:
                        col = dark
                    if dy > ry - 2.5:
                        col = dark
                    img.putpixel((ox + x, y), col)
        if hw == 1:
            for y in range(5, 15):
                img.putpixel((ox + 9, y), o); img.putpixel((ox + 10, y), o)
            for y in range(6, 14):
                img.putpixel((ox + 9, y), light); img.putpixel((ox + 10, y), dark)
        # embossed paw print on the front faces (frames 0 and 1)
        if f in (0, 1):
            pad = [(9, 10), (10, 10), (8, 11), (9, 11), (10, 11), (11, 11)]
            toes = [(7, 8), (9, 7), (10, 7), (12, 8)] if f == 0 else [(8, 8), (9, 7), (10, 7), (11, 8)]
            for (x, y) in pad + toes:
                img.putpixel((ox + x, y), dark)
            if f == 0:
                img.putpixel((ox + 6, 5), shine); img.putpixel((ox + 5, 6), shine)
    # sparkles 8..11
    spark = C('#fffbe0'); s2 = C('#ffe070'); s3 = C('#f0b828', 180)
    shapes = [
        [((0, 0), spark), ((1, 0), s2), ((-1, 0), s2), ((0, 1), s2), ((0, -1), s2)],
        [((0, 0), spark)] + [((d * k, 0), s2 if k < 3 else s3) for d in (1, -1) for k in (1, 2, 3)]
        + [((0, d * k), s2 if k < 3 else s3) for d in (1, -1) for k in (1, 2, 3)]
        + [((d, e), s3) for d in (1, -1) for e in (1, -1)],
        [((0, 0), spark)] + [((d * k, 0), s2 if k < 4 else s3) for d in (1, -1) for k in (1, 2, 3, 4, 5)]
        + [((0, d * k), s2 if k < 4 else s3) for d in (1, -1) for k in (1, 2, 3, 4, 5)]
        + [((d * k, e * k), s3) for d in (1, -1) for e in (1, -1) for k in (1, 2)],
        [((d * k, 0), s3) for d in (1, -1) for k in (3, 5)] + [((0, d * k), s3) for d in (1, -1) for k in (3, 5)]
        + [((d * 3, e * 3), s3) for d in (1, -1) for e in (1, -1)],
    ]
    for i, shape in enumerate(shapes):
        idx = SPARKLE_FRAMES[i]
        ox, oy = (idx % 8) * T + 10, (idx // 8) * T + 10
        for (dx, dy), c in shape:
            img.putpixel((ox + dx, oy + dy), c)
    return img


# ---- enemies: public/game/enemies.png (layout: ENEMY_SHEET in game/shared/enemies.ts) ---------
# 24x16 frames, 8 columns, two rows per kind (dog, robot, mouse, crow): facing right, mirrored left.
# Columns 0-3 move cycle, 4-5 idle, 6-7 stunned. Ground kinds stand on the bottom row (hitbox
# bottom-centred), the crow is centred. Hitboxes: dog 16x12, robot 16x8, mouse 10x6, crow 14x10.

EF_W, EF_H = 24, 16
ENEMY_ORDER = ['dog', 'robot', 'mouse', 'crow']
ENEMY_PAL = pal_from({
    'o': '#1c1410',
    'fur': ['#8a5426', '#b87a3c', '#dca468'],
    'furd': ['#5a3416', '#734420', '#8a5426'],
    'collar': ['#9a1c1c', '#d42c2c', '#f06060'],
    'metal': ['#5c6470', '#8d97a5', '#c8d0da'],
    'dark': ['#26292e', '#3a3f46', '#50565e'],
    'mouse': ['#6e6a72', '#9b97a0', '#c9c5cc'],
    'pink': ['#c46a80', '#e893a8', '#ffc4d2'],
    'crow': ['#141824', '#262c3e', '#434c66'],
    'beak': ['#b77a12', '#e8a820', '#ffd860'],
})
E_WHITE, E_BLACK = C('#ffffff'), C('#101010')
E_STAR, E_STAR2 = C('#ffe070'), C('#fffbe0')
E_LED_R, E_LED_G = C('#ff3b3b'), C('#5dff7a')


def enemy_stars(img, f, cx, top):
    """Two little stars circling above a stunned enemy (f = 0/1)."""
    pts = [(-5, 0), (4, -1)] if f == 0 else [(-3, -1), (5, 0)]
    for dx, dy in pts:
        x, y = cx + dx, top + dy
        put(img, x, y, E_STAR2)
        for ddx, ddy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            put(img, x + ddx, y + ddy, E_STAR)


def enemy_dog(f):
    """Guard dog, hitbox x 4..19, y 4..15."""
    move, idle, stun = f < 4, 4 <= f < 6, f >= 6
    s = Sprite(EF_W, EF_H)
    bob = 1 if move and f % 2 == 1 else 0
    sniff = 2 if idle and f == 5 else 0
    # legs (4 phases): x of back-back, back-front, front-back, front-front
    legs = [(5, 8, 13, 16), (6, 7, 14, 15), (7, 6, 15, 14), (6, 7, 14, 15)][f] if move else (5, 8, 13, 16)
    for lx in legs:
        s.rect(lx, 12, lx, 15, 'furd')
    # body, tail (up, wagging)
    s.ellipse(10.5, 10 + bob, 6, 2.6, 'fur')
    tail = [(3, 5), (2, 6), (3, 5), (4, 5)][f % 4] if not stun else (2, 11)
    s.line(5, 9 + bob, tail[0], tail[1] + bob, 'fur')
    # neck + head raised above the body
    hy = 6 + bob + sniff
    s.rect(15, hy + 1, 17, 10 + bob, 'fur')
    s.ellipse(17.5, hy, 2.6, 2.4, 'fur')
    s.rect(19, hy + 1, 21, hy + 2, 'fur.2')  # muzzle
    img = s.render(ENEMY_PAL)
    # floppy ear, collar with tag, nose, eye
    for (x, y) in ((15, hy - 2), (16, hy - 2), (15, hy - 1), (15, hy), (15, hy + 1)):
        put(img, x, y, ENEMY_PAL['furd'][0])
    for y in (hy + 3, hy + 4):
        if y <= 10 + bob:
            put(img, 16, y, ENEMY_PAL['collar'][1]); put(img, 17, y, ENEMY_PAL['collar'][1])
    put(img, 17, min(hy + 5, 11 + bob), E_STAR)
    put(img, 21, hy + 1, E_BLACK)
    if stun:
        put(img, 18, hy - 1, E_BLACK); put(img, 19, hy - 2, E_BLACK); put(img, 19, hy, E_BLACK)
        enemy_stars(img, f - 6, 15, 1)
    else:
        put(img, 18, hy - 1, E_WHITE)
        put(img, 19, hy - 1, E_BLACK)
    return img


def enemy_robot(f):
    """Vacuum robot, hitbox x 4..19, y 8..15."""
    s = Sprite(EF_W, EF_H)
    s.ellipse(11.5, 12, 7.5, 3, 'metal')
    s.rect(5, 14, 18, 15, 'dark')
    s.ellipse(11.5, 11, 3, 1.2, 'dark')  # lid
    s.rect(18, 11, 19, 13, 'dark')  # bumper front
    img = s.render(ENEMY_PAL)
    # brushes / wheels: spinning dots
    for i in range(3):
        x = 6 + ((i * 5 + f * 2) % 13)
        put(img, x, 15, C('#9aa3ae'))
    led = E_LED_R if f in (0, 2, 4, 6) else E_LED_G
    if f >= 6:
        led = E_STAR
        enemy_stars(img, f - 6, 11, 5)
    put(img, 15, 10, led)
    put(img, 16, 10, C('#ffffff', 160) if f < 6 else led)
    return img


def enemy_mouse(f):
    """Mouse, hitbox x 7..16, y 10..15."""
    s = Sprite(EF_W, EF_H)
    bob = 1 if f < 4 and f % 2 == 0 else 0
    s.ellipse(11.5, 13 - bob * 0, 4.5, 2.2, 'mouse')
    s.ellipse(15.5, 12, 2, 1.6, 'mouse')  # head
    s.rect(14, 9, 15, 10, 'pink')  # ear
    feet = [(9, 13), (10, 14), (11, 12), (10, 14)][f % 4] if f < 4 else (9, 13)
    for lx in feet:
        s.px(lx, 15, 'pink.1')
    img = s.render(ENEMY_PAL)
    # tail
    wag = [0, 1, 0, -1][f % 4] if f < 6 else 1
    for i, (x, y) in enumerate([(6, 13), (5, 12), (4, 12 + wag), (3, 11 + wag), (2, 11 + wag)]):
        put(img, x, y, ENEMY_PAL['pink'][0])
    put(img, 18, 12, ENEMY_PAL['pink'][1])  # nose
    if f >= 6:
        put(img, 16, 11, E_BLACK); put(img, 15, 10, E_BLACK)
        enemy_stars(img, f - 6, 12, 6)
    else:
        put(img, 16, 11, E_BLACK)
    return img


def enemy_crow(f):
    """Crow, hitbox x 5..18, y 3..12 (centred)."""
    s = Sprite(EF_W, EF_H)
    s.ellipse(11, 8, 5, 3, 'crow')  # body
    s.ellipse(16, 6, 2.5, 2.2, 'crow')  # head
    s.poly([(5, 7), (2, 6), (2, 10), (6, 9)], 'crow')  # tail
    if f >= 6:
        wing = [(8, 8), (13, 8), (11, 11)]
    else:
        wing = [
            [(8, 7), (13, 7), (9, 1)],
            [(8, 7), (13, 7), (6, 4)],
            [(8, 7), (13, 7), (7, 10)],
            [(8, 7), (13, 7), (6, 4)],
            [(8, 7), (13, 7), (10, 3)],
            [(8, 7), (13, 7), (9, 11)],
        ][f]
    s.poly(wing, 'crow.2')
    img = s.render(ENEMY_PAL)
    for x, y in ((19, 6), (20, 6), (19, 7), (21, 7)):
        put(img, x, y, ENEMY_PAL['beak'][1])
    put(img, 20, 7, ENEMY_PAL['beak'][0])
    if f >= 6:
        put(img, 16, 5, E_STAR); put(img, 17, 6, E_STAR)
        enemy_stars(img, f - 6, 12, 2)
    else:
        put(img, 17, 5, E_WHITE); put(img, 17, 6, C('#ffd860'))
    return img


def build_enemies():
    makers = {'dog': enemy_dog, 'robot': enemy_robot, 'mouse': enemy_mouse, 'crow': enemy_crow}
    img = Image.new('RGBA', (8 * EF_W, 2 * len(ENEMY_ORDER) * EF_H), CLEAR)
    for k, kind in enumerate(ENEMY_ORDER):
        for f in range(8):
            fr = makers[kind](f)
            assert fr.size == (EF_W, EF_H)
            img.alpha_composite(fr, (f * EF_W, 2 * k * EF_H))
            img.alpha_composite(fr.transpose(Image.FLIP_LEFT_RIGHT), (f * EF_W, (2 * k + 1) * EF_H))
    return img


# ---- characters: bought "catset" pack (NOT in the repo, see README) --------------------------
CF = 40  # frame size of the catset strips
# (id, German name, file prefix in the pack)
CATS = [
    ('cat01', 'Mokka', 'cat01'),
    ('cat02', 'Pfeffer', 'cat02'),
    ('cat03', 'Tiger', 'cat03'),
    ('cat04', 'Wolke', 'cat04'),
    ('cat05', 'Schatten', 'cat05'),
]
# combined sheet layout (8 columns x 5 rows of 40px):
#   row 0: idle right (8)          row 1: idle left (8)
#   row 2: run right 0-3, run left 4-7
#   row 3: jump right 0-3, jump left 4-7
#   row 4: fall right 0-2, fall left 4-6
SHEET_LAYOUT = [
    # (strip name, frame count, row, first column)
    ('idle_strip8', 8, 0, 0),
    ('run_strip4', 4, 2, 0),
    ('jump_strip4', 4, 3, 0),
    ('fall_strip3', 3, 4, 0),
]
LEFT_POS = {'idle_strip8': (1, 0), 'run_strip4': (2, 4), 'jump_strip4': (3, 4), 'fall_strip3': (4, 4)}


def load_strip(catset, prefix, strip):
    path = os.path.join(catset, f'{prefix}_spritesheets', f'{prefix}_{strip}.png')
    if not os.path.exists(path):
        raise SystemExit(f'catset strip missing: {path}\n'
                         'Copy the purchased pack to game/assets-src/vendor/catset/ or pass --catset <dir> '
                         '(see game/assets-src/README.md).')
    return Image.open(path).convert('RGBA')


def body_centre(frames):
    """Horizontal centre of the legs/belly (lowest 6 opaque rows) averaged over the idle frames."""
    cs = []
    for fr in frames:
        bb = fr.getbbox()
        low = fr.crop((0, bb[3] - 6, CF, bb[3])).getbbox()
        cs.append((low[0] + low[2]) / 2)
    return sum(cs) / len(cs)


def build_cat_sheet(catset, prefix):
    """Cuts the strips into one 320x200 sheet. Left frames = mirrored right frames, shifted so the body
    centre stays at the same x (one offsetX works for both directions). Pixels are never altered."""
    strips = {name: load_strip(catset, prefix, name) for name, *_ in SHEET_LAYOUT}
    idle = [strips['idle_strip8'].crop((i * CF, 0, (i + 1) * CF, CF)) for i in range(8)]
    c = body_centre(idle)
    shift = int(round(2 * c - CF))  # mirrored centre is CF - c; move it back to c
    sheet = Image.new('RGBA', (8 * CF, 5 * CF), CLEAR)
    foot = 0
    for name, count, row, col in SHEET_LAYOUT:
        lrow, lcol = LEFT_POS[name]
        for i in range(count):
            fr = strips[name].crop((i * CF, 0, (i + 1) * CF, CF))
            bb = fr.getbbox()
            foot = max(foot, bb[3])
            sheet.alpha_composite(fr, ((col + i) * CF, row * CF))
            mir = fr.transpose(Image.FLIP_LEFT_RIGHT)
            mbb = mir.getbbox()
            assert 0 <= mbb[0] + shift and mbb[2] + shift <= CF, (prefix, name, i, mbb, shift)
            moved = Image.new('RGBA', (CF, CF), CLEAR)
            moved.paste(mir, (shift, 0))  # pure translation, no resampling
            sheet.alpha_composite(moved, ((lcol + i) * CF, lrow * CF))
    off_x = int(round(PLAYER_WIDTH / 2 - c))
    off_y = PLAYER_HEIGHT - foot
    return sheet, off_x, off_y, c, foot, shift


def character_entry(cid, name, off_x, off_y):
    rng = lambda a, b: list(range(a, b))
    return {
        'id': cid,
        'name': name,
        'sheet': f'/game/characters/{cid}.png',
        'frameWidth': CF,
        'frameHeight': CF,
        'columns': 8,
        'offsetX': off_x,
        'offsetY': off_y,
        'animations': {
            'idle-right': {'frames': rng(0, 8), 'fps': 8},
            'idle-left': {'frames': rng(8, 16), 'fps': 8},
            'run-right': {'frames': rng(16, 20), 'fps': 12},
            'run-left': {'frames': rng(20, 24), 'fps': 12},
            'jump-right': {'frames': rng(24, 28), 'fps': 12},
            'jump-left': {'frames': rng(28, 32), 'fps': 12},
            'fall-right': {'frames': rng(32, 35), 'fps': 10},
            'fall-left': {'frames': rng(36, 39), 'fps': 10},
        },
    }


THEMES = [Meadow(), Cave(), Snow(), Night()]


# =============================================================================================
# preview rendering
# =============================================================================================
SCENE = [
    "########################",
    "####..YY..####.YY..#####",
    "##...........#.......###",
    "#.....................##",
    "#..c.c.......==....c...#",
    "#......##.........###..#",
    "#..===.##..c.c.....#...#",
    "#.........####.........#",
    "#D.K.K.K..####..K.K...O#",
    "########.#####..####.###",
    "########^#####^^####.###",
    "########################",
]


def autotile(grid, x, y):
    h, w = len(grid), len(grid[0])

    def sol(xx, yy):
        if xx < 0 or xx >= w or yy < 0 or yy >= h:
            return True
        return grid[yy][xx] == '#'

    m = (N if sol(x, y - 1) else 0) | (E if sol(x + 1, y) else 0) | (S if sol(x, y + 1) else 0) | (W if sol(x - 1, y) else 0)
    if m == 15:
        if not sol(x + 1, y - 1):
            return INNER_NE
        if not sol(x - 1, y - 1):
            return INNER_NW
        if not sol(x + 1, y + 1):
            return INNER_SE
        if not sol(x - 1, y + 1):
            return INNER_SW
    return m


def tile_img(atlas, idx):
    return atlas.crop(((idx % 8) * T, (idx // 8) * T, (idx % 8 + 1) * T, (idx // 8 + 1) * T))


def sky_gradient(th, w, h):
    top, bot = C(th.sky[0]), C(th.sky[1])
    img = Image.new('RGBA', (w, h))
    for y in range(h):
        c = mix(top, bot, y / (h - 1))
        for x in range(w):
            img.putpixel((x, y), c)
    return img


def render_scene(th, atlas, bg, items, cats, grid, seed='scene', with_cat=True):
    """cats: list of (sheet, offX, offY); 'K' cells get them in turn, alternating facing."""
    h, w = len(grid), len(grid[0])
    img = sky_gradient(th, w * T, h * T)
    for k in range(0, w * T, 480):
        img.alpha_composite(bg, (k, 0))
    rng = random.Random(seed + th.id)
    sol = lambda x, y: 0 <= x < w and 0 <= y < h and grid[y][x] == '#'
    plat = lambda x, y: 0 <= x < w and 0 <= y < h and grid[y][x] == '='
    door_cells = set()
    for y in range(h):
        for x in range(w):
            if grid[y][x] in 'DO':
                door_cells |= {(x, y), (x, y - 1)}
    # wall decoration
    for y in range(h):
        for x in range(w):
            if not sol(x, y) and (x, y) not in door_cells and rng.random() < 0.07:
                img.alpha_composite(tile_img(atlas, DECO_WALL_BASE + rng.randrange(4)), (x * T, y * T))
    # terrain + platforms
    for y in range(h):
        for x in range(w):
            c = grid[y][x]
            if c == '#':
                img.alpha_composite(tile_img(atlas, autotile(grid, x, y)), (x * T, y * T))
            elif c in '^Y':
                img.alpha_composite(tile_img(atlas, SPIKES_UP if c == '^' else SPIKES_DOWN), (x * T, y * T))
            elif c == '=':
                l, r = plat(x - 1, y), plat(x + 1, y)
                idx = PLATFORM_MID if (l and r) else PLATFORM_RIGHT if l else PLATFORM_LEFT if r else PLATFORM_SINGLE
                img.alpha_composite(tile_img(atlas, idx), (x * T, y * T))
    # doors
    for y in range(h):
        for x in range(w):
            if grid[y][x] in 'DO':
                base = DOOR_CLOSED if grid[y][x] == 'D' else DOOR_OPEN
                img.alpha_composite(tile_img(atlas, base), (x * T, (y - 1) * T))
                img.alpha_composite(tile_img(atlas, base + 8), (x * T, y * T))
    # ground / ceiling decoration
    for y in range(h):
        for x in range(w):
            if sol(x, y) or plat(x, y) or (x, y) in door_cells or grid[y][x] in 'cK^Y':
                continue
            if sol(x, y + 1) and rng.random() < 0.45:
                img.alpha_composite(tile_img(atlas, DECO_GROUND_BASE + rng.randrange(8)), (x * T, y * T))
            elif sol(x, y - 1) and rng.random() < 0.4:
                img.alpha_composite(tile_img(atlas, DECO_CEILING_BASE + rng.randrange(4)), (x * T, y * T))
    # coins (different frames to show the spin) + a sparkle
    n = 0
    for y in range(h):
        for x in range(w):
            if grid[y][x] == 'c':
                f = COIN_FRAMES[n % 6]
                img.alpha_composite(items.crop((f * T, 0, f * T + T, T)), (x * T, y * T))
                if n == 0:
                    s = SPARKLE_FRAMES[2]
                    img.alpha_composite(items.crop(((s % 8) * T, T, (s % 8) * T + T, 2 * T)), (x * T + 7, y * T - 7))
                n += 1
    # cats: hitbox bottom = tile bottom, hitbox centred in the tile (the way the engine places them)
    if with_cat:
        k = 0
        for y in range(h):
            for x in range(w):
                if grid[y][x] == 'K':
                    sheet, ox, oy = cats[k % len(cats)]
                    frame = 0 if k % 2 == 0 else 8  # idle-right / idle-left
                    fr = sheet.crop(((frame % 8) * CF, (frame // 8) * CF, (frame % 8 + 1) * CF, (frame // 8 + 1) * CF))
                    hx, hy = x * T + (T - PLAYER_WIDTH) // 2, y * T + T - PLAYER_HEIGHT
                    img.alpha_composite(fr, (hx + ox, hy + oy))
                    k += 1
    return img


def random_grid(seed, w=24, h=12):
    rng = random.Random(seed)
    g = [[(rng.random() < 0.48) for _ in range(w)] for _ in range(h)]
    for _ in range(3):
        ng = [[False] * w for _ in range(h)]
        for y in range(h):
            for x in range(w):
                c = sum(1 for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dx or dy) and (
                    not (0 <= x + dx < w and 0 <= y + dy < h) or g[y + dy][x + dx]))
                ng[y][x] = c >= 5 or (g[y][x] and c >= 4)
        g = ng
    # sprinkle single blocks and 1-wide bars to exercise every mask
    for (x, y) in ((3, 3), (20, 4), (12, 2)):
        g[y][x] = True
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            if 0 <= x + dx < w and 0 <= y + dy < h:
                g[y + dy][x + dx] = False
    return [''.join('#' if c else '.' for c in row) for row in g]


def atlas_preview(th, atlas):
    scale = 4
    big = Image.new('RGBA', (atlas.width * scale, atlas.height * scale))
    for y in range(big.height):
        for x in range(big.width):
            big.putpixel((x, y), (200, 200, 200, 255) if ((x // 8 + y // 8) % 2) else (170, 170, 170, 255))
    big.alpha_composite(atlas.resize(big.size, Image.NEAREST))
    d = ImageDraw.Draw(big)
    font = ImageFont.load_default()
    for i in range(64):
        x, y = (i % 8) * T * scale, (i // 8) * T * scale
        d.rectangle([x, y, x + T * scale - 1, y + T * scale - 1], outline=(255, 0, 255, 120))
        d.rectangle([x + 1, y + 1, x + 15, y + 11], fill=(0, 0, 0, 170))
        d.text((x + 2, y + 1), str(i), fill=(255, 255, 255, 255), font=font)
    return big


def trap_preview(th, atlas, bg, traps):
    """Trap sheet at 6x plus a small scene with every trap in place (spring on grass, pot under a ceiling ...)."""
    grid = [
        "############",
        "#....##....#",
        "#..........#",
        "#...~~~....#",
        "#..........#",
        "#.....M.S..#",
        "############",
    ]
    h, w = len(grid), len(grid[0])
    scene = sky_gradient(th, w * T, h * T)
    scene.alpha_composite(bg.crop((0, 240 - h * T, w * T, 240)), (0, 0))
    for y in range(h):
        for x in range(w):
            if grid[y][x] == '#':
                scene.alpha_composite(tile_img(atlas, autotile(grid, x, y)), (x * T, y * T))
    def frame(i):
        return traps.crop(((i % 8) * T, (i // 8) * T, (i % 8 + 1) * T, (i // 8 + 1) * T))
    for x in (4, 5, 6):
        scene.alpha_composite(frame(TRAP_CRUMBLE if x != 6 else TRAP_CRUMBLE_CRACKED), (x * T, 3 * T))
    scene.alpha_composite(frame(TRAP_POT), (5 * T, 2 * T))
    scene.alpha_composite(frame(TRAP_POT), (5 * T, 2 * T))
    scene.alpha_composite(frame(TRAP_MOUSETRAP), (6 * T, 5 * T))
    scene.alpha_composite(frame(TRAP_SPRING), (8 * T, 5 * T))
    scene.alpha_composite(frame(TRAP_POT_SHARDS), (2 * T, 5 * T))
    scene.alpha_composite(frame(TRAP_MOUSETRAP_SNAPPED), (10 * T, 5 * T))
    sc = 4
    out = Image.new('RGBA', (max(traps.width * 6, scene.width * sc), traps.height * 6 + scene.height * sc + 8), (120, 120, 130, 255))
    out.alpha_composite(traps.resize((traps.width * 6, traps.height * 6), Image.NEAREST), (0, 0))
    out.alpha_composite(scene.resize((scene.width * sc, scene.height * sc), Image.NEAREST), (0, traps.height * 6 + 8))
    return out


def character_preview(cats):
    """Every sheet at 3x with the 14x14 hitbox drawn where the engine would put it."""
    sc = 3
    w, h = 8 * CF, 5 * CF
    img = Image.new('RGBA', ((w + 8) * len(cats) * sc, h * sc), (190, 220, 190, 255))
    d = ImageDraw.Draw(img)
    for i, (sheet, ox, oy) in enumerate(cats):
        x0 = i * (w + 8) * sc
        img.alpha_composite(sheet.resize((w * sc, h * sc), Image.NEAREST), (x0, 0))
        for f in range(40):
            if sheet.crop(((f % 8) * CF, (f // 8) * CF, (f % 8 + 1) * CF, (f // 8 + 1) * CF)).getbbox() is None:
                continue
            hx = x0 + ((f % 8) * CF - ox) * sc
            hy = ((f // 8) * CF - oy) * sc
            d.rectangle([hx, hy, hx + PLAYER_WIDTH * sc - 1, hy + PLAYER_HEIGHT * sc - 1], outline=(255, 0, 0, 255))
    return img


def main():
    os.makedirs(os.path.join(OUT, 'themes'), exist_ok=True)
    os.makedirs(os.path.join(OUT, 'characters'), exist_ok=True)
    os.makedirs(PREVIEW, exist_ok=True)

    items = build_items()
    items.save(os.path.join(OUT, 'items.png'))
    enemies = build_enemies()
    enemies.save(os.path.join(OUT, 'enemies.png'))

    catset = DEFAULT_CATSET
    if '--catset' in sys.argv:
        catset = sys.argv[sys.argv.index('--catset') + 1]
    catset = os.environ.get('CATCRIME_CATSET', catset) if '--catset' not in sys.argv else catset
    characters = []
    cats = []
    for cid, name, prefix in CATS:
        sheet, off_x, off_y, c, foot, shift = build_cat_sheet(catset, prefix)
        print(f'{cid}: body centre x={c:.2f}, paws bottom={foot} (last row {foot - 1}), mirror shift={shift}'
              f' -> offsetX={off_x}, offsetY={off_y}')
        sheet.save(os.path.join(OUT, 'characters', f'{cid}.png'))
        cats.append((sheet, off_x, off_y))
        characters.append(character_entry(cid, name, off_x, off_y))

    themes = []
    for th in THEMES:
        atlas = build_atlas(th)
        atlas.save(os.path.join(OUT, 'themes', f'{th.id}.png'))
        bg = th.background()
        assert bg.size == (480, 240)
        bg.save(os.path.join(OUT, 'themes', f'{th.id}-bg.png'))
        traps = th.trap_sheet()
        assert traps.size == (160, 40)
        traps.save(os.path.join(OUT, 'themes', f'{th.id}-traps.png'))
        themes.append({
            'id': th.id, 'name': th.name,
            'tileset': f'/game/themes/{th.id}.png',
            'background': f'/game/themes/{th.id}-bg.png',
            'traps': f'/game/themes/{th.id}-traps.png',
            'skyTop': th.sky[0], 'skyBottom': th.sky[1],
        })
        colours = {p[:3] for p in atlas.get_flattened_data() if p[3] == 255}
        print(f'{th.id}: {len(colours)} opaque colours in atlas')
        # previews
        atlas_preview(th, atlas).save(os.path.join(PREVIEW, f'{th.id}-atlas.png'))
        trap_preview(th, atlas, bg, traps).save(os.path.join(PREVIEW, f'{th.id}-traps.png'))
        scene = render_scene(th, atlas, bg, items, cats, SCENE)
        scene.resize((scene.width * 3, scene.height * 3), Image.NEAREST).save(os.path.join(PREVIEW, f'{th.id}-scene.png'))
        auto = render_scene(th, atlas, bg, items, cats, random_grid('auto-' + th.id), with_cat=False)
        auto.resize((auto.width * 2, auto.height * 2), Image.NEAREST).save(os.path.join(PREVIEW, f'{th.id}-autotile.png'))

    character_preview(cats).save(os.path.join(PREVIEW, 'characters.png'))
    items.resize((items.width * 6, items.height * 6), Image.NEAREST).save(os.path.join(PREVIEW, 'items.png'))
    enemies.resize((enemies.width * 4, enemies.height * 4), Image.NEAREST).save(os.path.join(PREVIEW, 'enemies.png'))

    manifest = {
        'version': 1,
        'items': '/game/items.png',
        'enemies': '/game/enemies.png',
        'themes': themes,
        'characters': characters,
    }
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('done')


if __name__ == '__main__':
    main()
