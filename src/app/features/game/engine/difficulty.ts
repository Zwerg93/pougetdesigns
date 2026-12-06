import type { Difficulty } from '@game/shared';

export const DIFFICULTY_OPTIONS: readonly { id: Difficulty; label: string; param: string; hint: string }[] = [
  { id: 'easy', label: 'Leicht', param: 'leicht', hint: 'Kurze Level, kleine Lücken, keine Stacheln' },
  { id: 'normal', label: 'Normal', param: 'normal', hint: 'Wird mit jedem Level etwas schwerer' },
  { id: 'hard', label: 'Schwer', param: 'schwer', hint: 'Lange Level, knifflige Sprünge und Stacheln' },
];

export function difficultyLabel(d: Difficulty): string {
  return DIFFICULTY_OPTIONS.find((o) => o.id === d)?.label ?? 'Normal';
}

/** URL parameter value (German) for a difficulty. */
export function difficultyParam(d: Difficulty): string {
  return DIFFICULTY_OPTIONS.find((o) => o.id === d)?.param ?? 'normal';
}

/** Parse ?stufe=leicht|normal|schwer (also accepts the English ids). Unknown → null. */
export function parseDifficulty(value: string | null | undefined): Difficulty | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  return DIFFICULTY_OPTIONS.find((o) => o.param === v || o.id === v)?.id ?? null;
}
