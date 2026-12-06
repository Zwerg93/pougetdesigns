import { InputController, actionForKey, combineInput, type KeyLike } from './input';

function key(code: string, extra: Partial<KeyLike> = {}): KeyLike & { prevented: boolean } {
  const e = {
    code,
    repeat: false,
    target: null,
    prevented: false,
    preventDefault() {
      e.prevented = true;
    },
    ...extra,
  };
  return e;
}

describe('input mapping', () => {
  it('maps arrows, WASD and space', () => {
    expect(actionForKey('ArrowLeft')).toBe('left');
    expect(actionForKey('KeyA')).toBe('left');
    expect(actionForKey('ArrowRight')).toBe('right');
    expect(actionForKey('KeyD')).toBe('right');
    expect(actionForKey('Space')).toBe('jump');
    expect(actionForKey('KeyW')).toBe('jump');
    expect(actionForKey('ArrowUp')).toBe('jump');
    expect(actionForKey('ArrowDown')).toBe('down');
    expect(actionForKey('KeyS')).toBe('down');
    expect(actionForKey('Escape')).toBe('pause');
    expect(actionForKey('KeyP')).toBe('pause');
    expect(actionForKey('F3')).toBe('debug');
    expect(actionForKey('KeyQ')).toBeNull();
  });

  it('combines held actions', () => {
    expect(combineInput(['left', 'jump'], true)).toEqual({ left: true, right: false, jump: true, jumpPressed: true, down: false });
  });
});

describe('InputController', () => {
  it('latches jumpPressed for exactly one sample', () => {
    const c = new InputController();
    const e = key('Space');
    expect(c.handleKeyDown(e)).toBe(true);
    expect(e.prevented).toBe(true);
    const first = c.sample();
    expect(first.jump).toBe(true);
    expect(first.jumpPressed).toBe(true);
    expect(c.sample().jumpPressed).toBe(false);
    c.handleKeyUp(key('Space'));
    expect(c.sample().jump).toBe(false);
  });

  it('keeps a quick tap between two steps', () => {
    const c = new InputController();
    c.handleKeyDown(key('KeyW'));
    c.handleKeyUp(key('KeyW'));
    const s = c.sample();
    expect(s.jump).toBe(false);
    expect(s.jumpPressed).toBe(true);
  });

  it('ignores key repeat for the jump edge and triggers', () => {
    const c = new InputController();
    const triggers: string[] = [];
    c.onTrigger = (a) => triggers.push(a);
    c.handleKeyDown(key('Space'));
    c.sample();
    c.handleKeyDown(key('Space', { repeat: true }));
    expect(c.sample().jumpPressed).toBe(false);
    c.handleKeyDown(key('Escape'));
    c.handleKeyDown(key('Escape', { repeat: true }));
    c.handleKeyDown(key('F3'));
    expect(triggers).toEqual(['pause', 'debug']);
  });

  it('does nothing (and does not prevent scrolling) while inactive', () => {
    const c = new InputController(() => false);
    const e = key('ArrowDown');
    expect(c.handleKeyDown(e)).toBe(false);
    expect(e.prevented).toBe(false);
    expect(c.sample().down).toBe(false);
  });

  it('ignores keys typed into text fields', () => {
    const c = new InputController();
    const input = document.createElement('input');
    const e = key('KeyA', { target: input });
    expect(c.handleKeyDown(e)).toBe(false);
    expect(c.sample().left).toBe(false);
  });

  it('merges touch and keyboard and releases everything on blur', () => {
    const c = new InputController();
    c.setTouch('right', true);
    c.handleKeyDown(key('ArrowDown'));
    let s = c.sample();
    expect(s.right).toBe(true);
    expect(s.down).toBe(true);
    c.releaseAll();
    s = c.sample();
    expect(s.right).toBe(false);
    expect(s.down).toBe(false);
  });
});
