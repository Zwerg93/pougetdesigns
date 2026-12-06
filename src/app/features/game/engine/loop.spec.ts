import { MAX_STEPS_PER_FRAME, planSteps } from './loop';

const STEP = 1000 / 60;

describe('fixed-step planning', () => {
  it('runs one step per 60 Hz frame', () => {
    let acc = 0;
    let total = 0;
    for (let i = 0; i < 60; i++) {
      const p = planSteps(acc, STEP, STEP);
      acc = p.accumulator;
      total += p.steps;
    }
    expect(total).toBe(60);
  });

  it('runs every other frame at 120 Hz', () => {
    let acc = 0;
    let total = 0;
    for (let i = 0; i < 120; i++) {
      const p = planSteps(acc, STEP / 2, STEP);
      acc = p.accumulator;
      total += p.steps;
    }
    expect(total).toBeGreaterThanOrEqual(59);
    expect(total).toBeLessThanOrEqual(60);
  });

  it('limits catch-up after a long pause', () => {
    const p = planSteps(0, 5000, STEP);
    expect(p.steps).toBe(MAX_STEPS_PER_FRAME);
    expect(p.dropped).toBe(true);
    expect(p.accumulator).toBe(0);
  });

  it('ignores negative deltas', () => {
    expect(planSteps(0, -20, STEP).steps).toBe(0);
  });
});
