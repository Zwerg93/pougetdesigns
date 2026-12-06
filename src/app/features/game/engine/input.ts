import type { InputState } from '@game/shared';

export type HoldAction = 'left' | 'right' | 'jump' | 'down';
export type TriggerAction = 'pause' | 'debug';
export type GameAction = HoldAction | TriggerAction;

/** Keyboard bindings by KeyboardEvent.code (layout independent, WASD works on QWERTZ too). */
export const KEY_BINDINGS: Readonly<Record<string, GameAction>> = {
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  ArrowUp: 'jump',
  KeyW: 'jump',
  Space: 'jump',
  ArrowDown: 'down',
  KeyS: 'down',
  Escape: 'pause',
  KeyP: 'pause',
  F3: 'debug',
};

export function actionForKey(code: string): GameAction | null {
  return KEY_BINDINGS[code] ?? null;
}

export function isHoldAction(action: GameAction): action is HoldAction {
  return action === 'left' || action === 'right' || action === 'jump' || action === 'down';
}

/** Merge held actions from all sources into the physics input. */
export function combineInput(held: Iterable<HoldAction>, jumpPressed: boolean): InputState {
  const s: InputState = { left: false, right: false, jump: false, jumpPressed: false, down: false };
  for (const a of held) s[a] = true;
  s.jumpPressed = jumpPressed;
  return s;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

export interface KeyLike {
  code: string;
  repeat?: boolean;
  target?: EventTarget | null;
  preventDefault(): void;
}

type Source = 'key' | 'touch' | 'pad';

/**
 * Collects input from keyboard, on-screen touch buttons and gamepads.
 * sample() is called once per simulation step.
 */
export class InputController {
  private readonly held: Record<Source, Set<HoldAction>> = {
    key: new Set(),
    touch: new Set(),
    pad: new Set(),
  };
  private jumpLatch = false;
  private padJumpWasDown = false;
  private padStartWasDown = false;
  private detachFns: (() => void)[] = [];

  /** Called for pause/debug triggers. */
  onTrigger: ((action: TriggerAction) => void) | null = null;

  /** @param isActive returns true while the game has focus and should consume keys. */
  constructor(private readonly isActive: () => boolean = () => true) {}

  attach(win: Window): void {
    const down = (e: KeyboardEvent) => this.handleKeyDown(e);
    const up = (e: KeyboardEvent) => this.handleKeyUp(e);
    const release = () => this.releaseAll();
    const vis = () => {
      if (win.document.visibilityState !== 'visible') this.releaseAll();
    };
    win.addEventListener('keydown', down);
    win.addEventListener('keyup', up);
    win.addEventListener('blur', release);
    win.document.addEventListener('visibilitychange', vis);
    this.detachFns.push(() => {
      win.removeEventListener('keydown', down);
      win.removeEventListener('keyup', up);
      win.removeEventListener('blur', release);
      win.document.removeEventListener('visibilitychange', vis);
    });
  }

  detach(): void {
    for (const fn of this.detachFns) fn();
    this.detachFns = [];
    this.releaseAll();
  }

  /** Returns true if the event was consumed by the game. */
  handleKeyDown(e: KeyLike): boolean {
    if (isEditableTarget(e.target ?? null)) return false;
    const action = actionForKey(e.code);
    if (!action || !this.isActive()) return false;
    e.preventDefault();
    if (isHoldAction(action)) {
      if (action === 'jump' && !e.repeat && !this.held.key.has('jump')) this.jumpLatch = true;
      this.held.key.add(action);
    } else if (!e.repeat) {
      this.onTrigger?.(action);
    }
    return true;
  }

  handleKeyUp(e: KeyLike): void {
    const action = actionForKey(e.code);
    // Always release (even when inactive) so that keys never get stuck.
    if (action && isHoldAction(action)) this.held.key.delete(action);
  }

  /** On-screen buttons. */
  setTouch(action: HoldAction, pressed: boolean): void {
    if (pressed) {
      if (action === 'jump' && !this.held.touch.has('jump')) this.jumpLatch = true;
      this.held.touch.add(action);
    } else {
      this.held.touch.delete(action);
    }
  }

  releaseAll(): void {
    this.held.key.clear();
    this.held.touch.clear();
    this.held.pad.clear();
    this.jumpLatch = false;
  }

  /** Read the gamepad (if any). Called from sample(). */
  private pollGamepad(): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads ?? []).find((p) => !!p && p.connected) ?? null;
    const set = this.held.pad;
    set.clear();
    if (!pad) {
      this.padJumpWasDown = false;
      this.padStartWasDown = false;
      return;
    }
    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    if (ax < -0.4 || btn(14)) set.add('left');
    if (ax > 0.4 || btn(15)) set.add('right');
    if (ay > 0.6 || btn(13)) set.add('down');
    const jump = btn(0) || btn(1) || btn(12);
    if (jump) set.add('jump');
    if (jump && !this.padJumpWasDown) this.jumpLatch = true;
    this.padJumpWasDown = jump;
    const start = btn(9);
    if (start && !this.padStartWasDown) this.onTrigger?.('pause');
    this.padStartWasDown = start;
  }

  /** Input for one simulation step; consumes the jump-pressed edge. */
  sample(): InputState {
    this.pollGamepad();
    const all = new Set<HoldAction>([...this.held.key, ...this.held.touch, ...this.held.pad]);
    const state = combineInput(all, this.jumpLatch);
    this.jumpLatch = false;
    return state;
  }
}
