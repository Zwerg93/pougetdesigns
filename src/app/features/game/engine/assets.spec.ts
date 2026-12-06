import type { CharacterManifest } from '@game/shared';
import { animationFrame } from './assets';

const anim = (frames: number[], fps = 10) => ({ frames, fps });
const character = {
  id: 'c',
  name: 'C',
  sheet: '',
  frameWidth: 40,
  frameHeight: 40,
  columns: 8,
  offsetX: 0,
  offsetY: 0,
  animations: {
    'idle-left': anim([0, 1]),
    'idle-right': anim([2, 3]),
    'run-left': anim([4, 5, 6]),
    'run-right': anim([7, 8, 9]),
    'jump-left': anim([10, 11, 12]),
    'jump-right': anim([13, 14, 15]),
    'fall-left': anim([16, 17]),
    'fall-right': anim([18, 19]),
  },
} as CharacterManifest;

describe('animationFrame', () => {
  it('loops normal animations', () => {
    expect(animationFrame(character, 'run-right', 0)).toBe(7);
    expect(animationFrame(character, 'run-right', 0.25)).toBe(9);
    expect(animationFrame(character, 'run-right', 0.35)).toBe(7);
    expect(animationFrame(character, 'fall-left', 0.25)).toBe(16);
  });

  it('plays jumps once and holds the last frame', () => {
    expect(animationFrame(character, 'jump-right', 0)).toBe(13);
    expect(animationFrame(character, 'jump-right', 0.15)).toBe(14);
    expect(animationFrame(character, 'jump-right', 5)).toBe(15);
  });
});
