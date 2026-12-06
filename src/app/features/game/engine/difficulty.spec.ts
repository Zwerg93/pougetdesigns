import { difficultyLabel, difficultyParam, parseDifficulty } from './difficulty';

describe('difficulty helpers', () => {
  it('parses German and English URL values', () => {
    expect(parseDifficulty('leicht')).toBe('easy');
    expect(parseDifficulty('Schwer')).toBe('hard');
    expect(parseDifficulty('normal')).toBe('normal');
    expect(parseDifficulty('hard')).toBe('hard');
    expect(parseDifficulty('extrem')).toBeNull();
    expect(parseDifficulty(null)).toBeNull();
  });

  it('round-trips params and has German labels', () => {
    expect(parseDifficulty(difficultyParam('hard'))).toBe('hard');
    expect(difficultyLabel('easy')).toBe('Leicht');
  });
});
