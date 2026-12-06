/** Longest frame delta that is fed into the simulation (tab switches, debugger pauses …). */
export const MAX_FRAME_MS = 250;
/** Maximum number of simulation steps per rendered frame; the rest is dropped (no spiral of death). */
export const MAX_STEPS_PER_FRAME = 5;

export interface StepPlan {
  /** Number of fixed steps to run this frame. */
  steps: number;
  /** Remaining accumulator after these steps (always < stepMs). */
  accumulator: number;
  /** True if simulation time was dropped because the catch-up limit was hit. */
  dropped: boolean;
}

/** Pure accumulator maths for a fixed-step loop. */
export function planSteps(
  accumulator: number,
  frameMs: number,
  stepMs: number,
  maxSteps = MAX_STEPS_PER_FRAME,
): StepPlan {
  const delta = Math.min(Math.max(frameMs, 0), MAX_FRAME_MS);
  let acc = accumulator + delta;
  // Small epsilon so that e.g. 3 × 16.666… does not end up as 2 steps because of float rounding.
  let steps = Math.floor((acc + 1e-6) / stepMs);
  let dropped = false;
  if (steps > maxSteps) {
    steps = maxSteps;
    dropped = true;
    acc = 0;
  } else {
    acc = Math.max(0, acc - steps * stepMs);
  }
  return { steps, accumulator: acc, dropped };
}

export interface LoopCallbacks {
  /** One fixed simulation step. */
  update(): void;
  /** Render with interpolation factor alpha in [0, 1) between the previous and current step. */
  render(alpha: number, frameMs: number): void;
  /** Frames per second, reported about twice per second. */
  fps?(fps: number): void;
}

/** requestAnimationFrame driven fixed-step loop. */
export class FixedStepLoop {
  private rafId: number | null = null;
  private last = 0;
  private accumulator = 0;
  private fpsFrames = 0;
  private fpsSince = 0;

  constructor(
    private readonly stepMs: number,
    private readonly callbacks: LoopCallbacks,
  ) {}

  get running(): boolean {
    return this.rafId !== null;
  }

  start(): void {
    if (this.rafId !== null) return;
    this.last = performance.now();
    this.fpsSince = this.last;
    this.fpsFrames = 0;
    this.accumulator = 0;
    this.rafId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  private readonly tick = (now: number): void => {
    this.rafId = requestAnimationFrame(this.tick);
    const frameMs = now - this.last;
    this.last = now;
    const plan = planSteps(this.accumulator, frameMs, this.stepMs);
    this.accumulator = plan.accumulator;
    for (let i = 0; i < plan.steps; i++) this.callbacks.update();
    this.callbacks.render(this.accumulator / this.stepMs, frameMs);

    this.fpsFrames++;
    if (now - this.fpsSince >= 500) {
      this.callbacks.fps?.((this.fpsFrames * 1000) / (now - this.fpsSince));
      this.fpsFrames = 0;
      this.fpsSince = now;
    }
  };
}
