import type { CharacterManifest, GameManifest, ThemeManifest } from '@game/shared';

export interface ThemeAssets {
  theme: ThemeManifest;
  tileset: HTMLImageElement | null;
  background: HTMLImageElement | null;
  /** Trap sheet (TrapSprite layout), null if the manifest has none or it failed to load. */
  traps: HTMLImageElement | null;
}

export interface CharacterAssets {
  character: CharacterManifest;
  sheet: HTMLImageElement | null;
}

export interface GameAssets {
  manifest: GameManifest;
  /** Theme ids in manifest order (input for generateLevel). */
  themeIds: string[];
  themes: Map<string, ThemeAssets>;
  characters: Map<string, CharacterAssets>;
  items: HTMLImageElement | null;
  /** Enemy sheet (ENEMY_SHEET layout) or null. */
  enemies: HTMLImageElement | null;
}

export const MANIFEST_URL = '/game/manifest.json';

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => {
      console.warn(`[catcrime] Bild konnte nicht geladen werden: ${url}`);
      resolve(null);
    };
    img.src = url;
  });
}

function validateManifest(m: unknown): GameManifest {
  const manifest = m as Partial<GameManifest> | null;
  if (!manifest || !Array.isArray(manifest.themes) || !Array.isArray(manifest.characters)) {
    throw new Error('Ungültiges Spiel-Manifest.');
  }
  if (manifest.themes.length === 0 || manifest.characters.length === 0) {
    throw new Error('Das Spiel-Manifest enthält keine Welten oder Figuren.');
  }
  return manifest as GameManifest;
}

/** Load manifest + all images. Missing images do not fail the load (fallback drawing is used). */
export async function loadGameAssets(
  onProgress: (fraction: number) => void = () => {},
  manifestUrl = MANIFEST_URL,
): Promise<GameAssets> {
  onProgress(0);
  const res = await fetch(manifestUrl, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Manifest nicht gefunden (${res.status}).`);
  const manifest = validateManifest(await res.json());

  const jobs: Promise<unknown>[] = [];
  let done = 0;
  const track = <T>(p: Promise<T>): Promise<T> => {
    const tracked = p.then((v) => {
      done++;
      onProgress(done / jobs.length);
      return v;
    });
    jobs.push(tracked);
    return tracked;
  };

  const themes = new Map<string, ThemeAssets>();
  const characters = new Map<string, CharacterAssets>();
  const itemsP = track(loadImage(manifest.items));
  const enemiesP = manifest.enemies ? track(loadImage(manifest.enemies)) : Promise.resolve(null);
  for (const theme of manifest.themes) {
    const entry: ThemeAssets = { theme, tileset: null, background: null, traps: null };
    themes.set(theme.id, entry);
    track(loadImage(theme.tileset)).then((img) => (entry.tileset = img));
    if (theme.background) track(loadImage(theme.background)).then((img) => (entry.background = img));
    if (theme.traps) track(loadImage(theme.traps)).then((img) => (entry.traps = img));
  }
  for (const character of manifest.characters) {
    const entry: CharacterAssets = { character, sheet: null };
    characters.set(character.id, entry);
    track(loadImage(character.sheet)).then((img) => (entry.sheet = img));
  }
  const items = await itemsP;
  const enemies = await enemiesP;
  await Promise.all(jobs);
  onProgress(1);
  return { manifest, themeIds: manifest.themes.map((t) => t.id), themes, characters, items, enemies };
}

/** Frame index of an animation at a given time (seconds since the animation started). */
export function animationFrame(character: CharacterManifest, anim: string, time: number): number {
  const a =
    character.animations[anim as keyof CharacterManifest['animations']] ?? character.animations['idle-right'];
  if (!a || a.frames.length === 0) return 0;
  const raw = Math.floor(Math.max(0, time) * (a.fps || 1));
  // Jumps play once and hold the last frame (frames 0–1 are the crouch); everything else loops.
  const i = anim.startsWith('jump-') ? Math.min(raw, a.frames.length - 1) : raw % a.frames.length;
  return a.frames[i];
}

/** Draw a character frame; x/y = hitbox top-left in the target context's coordinates. */
export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  assets: CharacterAssets | undefined,
  anim: string,
  time: number,
  x: number,
  y: number,
  scale = 1,
): void {
  if (!assets) return;
  const c = assets.character;
  if (!assets.sheet) {
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(x, y, 14 * scale, 14 * scale);
    return;
  }
  const frame = animationFrame(c, anim, time);
  const sx = (frame % c.columns) * c.frameWidth;
  const sy = Math.floor(frame / c.columns) * c.frameHeight;
  ctx.drawImage(
    assets.sheet,
    sx,
    sy,
    c.frameWidth,
    c.frameHeight,
    Math.round(x + c.offsetX * scale),
    Math.round(y + c.offsetY * scale),
    c.frameWidth * scale,
    c.frameHeight * scale,
  );
}
