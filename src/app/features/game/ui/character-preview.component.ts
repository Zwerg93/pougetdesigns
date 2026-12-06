import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, input, viewChild } from '@angular/core';
import { PLAYER_HEIGHT, PLAYER_WIDTH } from '@game/shared';
import type { CharacterAssets } from '../engine/assets';
import { drawCharacter } from '../engine/assets';

const CANVAS_SIZE = 96;

/** Small animated preview of a character sheet (browser only). */
@Component({
  selector: 'app-character-preview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #canvas [width]="size" [height]="size" class="block w-[64px] h-[64px] [image-rendering:pixelated]" aria-hidden="true"></canvas>`,
})
export class CharacterPreviewComponent {
  readonly character = input.required<CharacterAssets>();
  /** Selected characters run, the others idle. */
  readonly active = input(false);

  protected readonly size = CANVAS_SIZE;
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const ctx = this.canvas().nativeElement.getContext('2d');
      if (!ctx) return;
      let raf = 0;
      const start = performance.now();
      const draw = (now: number) => {
        raf = requestAnimationFrame(draw);
        const assets = this.character();
        const scale = 3;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        // zoom onto the 14×14 hitbox: centred horizontally, feet near the bottom
        const x = CANVAS_SIZE / 2 - (PLAYER_WIDTH / 2) * scale;
        const y = CANVAS_SIZE - 10 - PLAYER_HEIGHT * scale;
        const anim = this.active() ? 'run-right' : 'idle-right';
        drawCharacter(ctx, assets, anim, (now - start) / 1000, x, y, scale);
      };
      raf = requestAnimationFrame(draw);
      destroyRef.onDestroy(() => cancelAnimationFrame(raf));
    });
  }
}
