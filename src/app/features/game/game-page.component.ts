import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Location } from '@angular/common';
import {
  DEFAULT_DIFFICULTY,
  MAX_NAME_LENGTH,
  ROOM_CODE_ALPHABET,
  normalizeSeed,
  randomSeed,
  type Difficulty,
  type WelcomeMsg,
} from '@game/shared';
import { RubyModeService } from '../../core/services/ruby-mode.service';
import { loadGameAssets, type CharacterAssets, type GameAssets } from './engine/assets';
import { GameAudio } from './engine/audio';
import { DIFFICULTY_OPTIONS, difficultyLabel, difficultyParam, parseDifficulty } from './engine/difficulty';
import { Game, type DebugInfo, type HudPlayer, type HudState } from './engine/game';
import { InputController, type HoldAction } from './engine/input';
import {
  ProgressStore,
  STORAGE_KEYS,
  browserStorage,
  readString,
  writeString,
  type SeedProgress,
} from './engine/storage';
import { NetClient, friendlyNetError, type ConnectionStatus } from './net/client';
import { gameServerUrl, normalizeRoomCode } from './net/ws-url';
import { CharacterPreviewComponent } from './ui/character-preview.component';

type Phase = 'menu' | 'connecting' | 'playing';
type AssetsState = 'idle' | 'loading' | 'ready' | 'error';

const DEFAULT_NAMES = ['Miez', 'Tiger', 'Mauzi', 'Krümel', 'Pfote', 'Schnurri'];

@Component({
  selector: 'app-game-page',
  standalone: true,
  imports: [CharacterPreviewComponent],
  templateUrl: './game-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      /* phones: picture (2:1) on top, touch bar of 76px below it */
      .stage.touch-bar {
        aspect-ratio: auto;
        height: 0;
        padding-bottom: calc(50% + 76px);
      }
      .stage.touch-bar canvas {
        inset: 0 0 76px 0;
        height: auto;
      }
      .stage:fullscreen {
        aspect-ratio: auto;
        width: 100vw;
        height: 100vh;
        border-radius: 0;
      }
      .pixel-title {
        text-shadow: 3px 3px 0 #7c3aed, 6px 6px 0 rgba(0, 0, 0, 0.35);
      }
    `,
  ],
})
export class GamePageComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly location = inject(Location);
  private readonly rubyMode = inject(RubyModeService);

  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

  // ---- UI state (signals) ----
  readonly phase = signal<Phase>('menu');
  readonly assetsState = signal<AssetsState>('idle');
  readonly assetsProgress = signal(0);
  readonly assetsError = signal('');
  readonly characters = signal<CharacterAssets[]>([]);

  readonly name = signal('');
  readonly characterId = signal('');
  readonly seedInput = signal('');
  readonly difficulty = signal<Difficulty>(DEFAULT_DIFFICULTY);
  readonly difficultyOptions = DIFFICULTY_OPTIONS;
  readonly difficultyLabel = difficultyLabel;
  readonly roomInput = signal('');
  readonly joinHighlighted = signal(false);
  readonly menuError = signal('');
  readonly busy = signal<'' | 'create' | 'join'>('');
  readonly best = signal<SeedProgress | null>(null);

  readonly hud = signal<HudState | null>(null);
  readonly players = signal<HudPlayer[]>([]);
  readonly connection = signal<ConnectionStatus>('idle');
  readonly rtt = signal<number | null>(null);
  readonly roomCode = signal<string | null>(null);
  readonly paused = signal(false);
  readonly debugInfo = signal<DebugInfo | null>(null);
  readonly soundOn = signal(true);
  readonly toast = signal('');
  readonly isTouch = signal(false);
  readonly stageFocused = signal(false);
  readonly isFullscreen = signal(false);
  /** Narrow portrait screens (phones): the touch buttons get their own bar below the picture. */
  readonly narrow = signal(false);
  readonly touchBar = computed(() => this.isTouch() && this.narrow() && !this.isFullscreen());

  readonly maxNameLength = MAX_NAME_LENGTH;
  readonly canStart = computed(() => this.assetsState() === 'ready' && this.busy() === '');
  readonly roomCodeValid = computed(() => this.roomInput().length === 4);
  readonly connectionLabel = computed(() => {
    switch (this.connection()) {
      case 'online':
        return 'Verbunden';
      case 'connecting':
        return 'Verbinde …';
      case 'reconnecting':
        return 'Verbindung wird wiederhergestellt …';
      case 'offline':
        return 'Getrennt';
      default:
        return 'Einzelspieler';
    }
  });

  // ---- browser-only objects ----
  private assets: GameAssets | null = null;
  private game: Game | null = null;
  private net: NetClient | null = null;
  private readonly audio = new GameAudio(true);
  private input: InputController | null = null;
  private progress: ProgressStore | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanup: (() => void)[] = [];

  constructor() {
    afterNextRender(() => this.initBrowser());
    this.destroyRef.onDestroy(() => {
      this.stopGame();
      this.input?.detach();
      this.audio.close();
      for (const fn of this.cleanup) fn();
      if (this.toastTimer) clearTimeout(this.toastTimer);
    });
  }

  // ------------------------------------------------------------------ init

  private initBrowser(): void {
    const store = browserStorage();
    this.progress = new ProgressStore(store);

    const savedName = readString(store, STORAGE_KEYS.name);
    this.name.set(
      savedName?.slice(0, MAX_NAME_LENGTH) || DEFAULT_NAMES[Math.floor(Math.random() * DEFAULT_NAMES.length)],
    );
    this.soundOn.set(readString(store, STORAGE_KEYS.sound) !== 'off');
    this.difficulty.set(parseDifficulty(readString(store, STORAGE_KEYS.difficulty)) ?? DEFAULT_DIFFICULTY);
    this.audio.enabled = this.soundOn();

    // Deep links: /spiel?seed=MIAU-7F3A or /spiel?raum=ABCD
    const params = new URLSearchParams(window.location.search);
    const stufe = parseDifficulty(params.get('stufe'));
    if (stufe) this.difficulty.set(stufe);
    const seed = params.get('seed');
    if (seed) this.setSeed(normalizeSeed(seed));
    const room = params.get('raum') ?? params.get('room');
    if (room) {
      this.roomInput.set(normalizeRoomCode(room, ROOM_CODE_ALPHABET));
      this.joinHighlighted.set(true);
    }

    const coarse = window.matchMedia?.('(pointer: coarse)');
    this.isTouch.set(!!coarse?.matches);
    const onFirstTouch = () => this.isTouch.set(true);
    window.addEventListener('touchstart', onFirstTouch, { once: true, passive: true });
    this.cleanup.push(() => window.removeEventListener('touchstart', onFirstTouch));

    const narrowQuery = window.matchMedia?.('(max-width: 639px)');
    this.narrow.set(!!narrowQuery?.matches);
    if (narrowQuery) {
      const onNarrow = (e: MediaQueryListEvent) => this.narrow.set(e.matches);
      narrowQuery.addEventListener('change', onNarrow);
      this.cleanup.push(() => narrowQuery.removeEventListener('change', onNarrow));
    }

    const onFs = () => this.isFullscreen.set(document.fullscreenElement === this.stage().nativeElement);
    document.addEventListener('fullscreenchange', onFs);
    this.cleanup.push(() => document.removeEventListener('fullscreenchange', onFs));

    this.input = new InputController(
      () => this.phase() === 'playing' && this.stage().nativeElement.contains(document.activeElement),
    );
    this.input.attach(window);

    void this.loadAssets(store);
  }

  private async loadAssets(store: ReturnType<typeof browserStorage>): Promise<void> {
    this.assetsState.set('loading');
    try {
      const assets = await loadGameAssets((f) => this.assetsProgress.set(f));
      this.assets = assets;
      this.characters.set([...assets.characters.values()]);
      const saved = readString(store, STORAGE_KEYS.character);
      this.characterId.set(saved && assets.characters.has(saved) ? saved : assets.manifest.characters[0].id);
      this.assetsState.set('ready');
    } catch (err) {
      console.error('[catcrime] Assets konnten nicht geladen werden', err);
      this.assetsError.set('Die Spielgrafiken konnten nicht geladen werden. Bitte lade die Seite neu.');
      this.assetsState.set('error');
    }
  }

  // ------------------------------------------------------------------ menu

  onNameInput(value: string): void {
    const v = value.slice(0, MAX_NAME_LENGTH);
    this.name.set(v);
    writeString(browserStorage(), STORAGE_KEYS.name, v);
  }

  selectCharacter(id: string): void {
    this.characterId.set(id);
    writeString(browserStorage(), STORAGE_KEYS.character, id);
  }

  onSeedInput(value: string): void {
    this.setSeed(value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16));
  }

  private setSeed(seed: string): void {
    this.seedInput.set(seed);
    this.refreshBest();
  }

  private refreshBest(): void {
    const seed = this.seedInput();
    this.best.set(seed && this.progress ? this.progress.get(seed, this.difficulty()) : null);
  }

  selectDifficulty(d: Difficulty): void {
    this.difficulty.set(d);
    writeString(browserStorage(), STORAGE_KEYS.difficulty, d);
    this.refreshBest();
  }

  rollSeed(): void {
    this.setSeed(randomSeed());
  }

  onRoomInput(value: string): void {
    this.roomInput.set(normalizeRoomCode(value, ROOM_CODE_ALPHABET));
    this.menuError.set('');
  }

  private playerName(): string {
    return this.name().trim().slice(0, MAX_NAME_LENGTH) || 'Miez';
  }

  startSolo(): void {
    if (!this.canStart()) return;
    this.audio.unlock();
    this.menuError.set('');
    const seed = this.seedInput() ? normalizeSeed(this.seedInput()) : randomSeed();
    this.setSeed(seed);
    this.location.replaceState('/spiel', `seed=${encodeURIComponent(seed)}&stufe=${difficultyParam(this.difficulty())}`);
    this.launch(seed, null, null);
  }

  createRoom(): void {
    void this.connect('create');
  }

  joinRoom(): void {
    if (!this.roomCodeValid()) {
      this.menuError.set('Bitte gib einen 4-stelligen Raumcode ein.');
      return;
    }
    void this.connect('join');
  }

  private async connect(kind: 'create' | 'join'): Promise<void> {
    if (!this.canStart()) return;
    this.audio.unlock();
    this.menuError.set('');
    this.busy.set(kind);
    this.phase.set('connecting');
    const room = kind === 'join' ? this.roomInput() : undefined;
    const seed = kind === 'create' && this.seedInput() ? normalizeSeed(this.seedInput()) : undefined;
    const net = new NetClient(gameServerUrl(window.location), {
      name: this.playerName(),
      character: this.characterId(),
      room,
      seed,
      difficulty: kind === 'create' ? this.difficulty() : undefined,
    });
    net.onStatus = (status, rtt) => {
      if (this.net !== net && this.phase() === 'playing') return;
      this.connection.set(status);
      this.rtt.set(rtt);
      if (net.room && net.room !== this.roomCode() && this.phase() === 'playing') {
        // reconnected into a new room (server restart): keep the invite link current
        this.location.replaceState('/spiel', `raum=${encodeURIComponent(net.room)}`);
      }
      if (net.room) this.roomCode.set(net.room);
    };
    try {
      const welcome = await net.connect();
      if (this.phase() !== 'connecting') {
        net.close();
        return;
      }
      this.roomCode.set(welcome.room);
      this.roomInput.set(welcome.room);
      this.setSeed(welcome.seed);
      this.location.replaceState('/spiel', `raum=${encodeURIComponent(welcome.room)}`);
      this.launch(welcome.seed, net, welcome);
    } catch (err) {
      net.close();
      if (this.phase() === 'connecting') {
        this.connection.set('idle');
        this.menuError.set(friendlyNetError(err, room));
        this.phase.set('menu');
      }
    } finally {
      this.busy.set('');
    }
  }

  cancelConnect(): void {
    this.phase.set('menu');
    this.busy.set('');
    this.connection.set('idle');
  }

  // ------------------------------------------------------------------ game

  private launch(seed: string, net: NetClient | null, welcome: WelcomeMsg | null): void {
    const assets = this.assets;
    const input = this.input;
    if (!assets || !input || !this.progress) return;
    this.stopGame();
    this.net = net;
    if (!net) {
      this.roomCode.set(null);
      this.connection.set('idle');
      this.players.set([]);
    } else {
      this.connection.set(net.status);
    }
    this.paused.set(false);
    this.phase.set('playing');
    try {
      this.game = new Game({
        canvas: this.canvas().nativeElement,
        assets,
        seed,
        difficulty: welcome?.difficulty ?? this.difficulty(),
        characterId: this.characterId(),
        name: this.playerName(),
        audio: this.audio,
        input,
        progress: this.progress,
        net,
        welcome,
        callbacks: {
          hud: (h) => this.hud.set(h),
          players: (p) => this.players.set(p),
          debug: (d) => this.debugInfo.set(d),
          paused: (p) => this.paused.set(p),
          levelComplete: () => this.rubyMode.triggerRubyMode(),
        },
      });
      this.game.start();
    } catch (err) {
      console.error('[catcrime] Spielstart fehlgeschlagen', err);
      this.stopGame();
      this.menuError.set('Das Spiel konnte nicht gestartet werden. Bitte lade die Seite neu.');
      this.phase.set('menu');
      return;
    }
    setTimeout(() => {
      this.focusStage();
      this.revealStage();
    });
  }

  /** On small screens the start button sits below the stage: scroll the picture into view. */
  private revealStage(): void {
    const el = this.stage().nativeElement;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) {
      const top = window.scrollY + r.top - Math.max(8, (window.innerHeight - r.height) / 3);
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  private stopGame(): void {
    this.game?.destroy();
    this.game = null;
    this.net?.close();
    this.net = null;
    this.input?.releaseAll();
    this.debugInfo.set(null);
    this.hud.set(null);
  }

  backToMenu(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    this.stopGame();
    this.connection.set('idle');
    this.roomCode.set(null);
    this.players.set([]);
    this.paused.set(false);
    this.phase.set('menu');
    if (this.seedInput()) this.setSeed(this.seedInput());
  }

  focusStage(): void {
    this.stage().nativeElement.focus({ preventScroll: true });
  }

  togglePause(): void {
    this.game?.togglePause();
    this.focusStage();
  }

  toggleSound(): void {
    const on = !this.soundOn();
    this.soundOn.set(on);
    this.audio.setEnabled(on);
    writeString(browserStorage(), STORAGE_KEYS.sound, on ? 'on' : 'off');
    this.focusStage();
  }

  toggleFullscreen(): void {
    const el = this.stage().nativeElement;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else if (el.requestFullscreen) void el.requestFullscreen().catch(() => this.showToast('Vollbild wird nicht unterstützt.'));
    else this.showToast('Vollbild wird nicht unterstützt.');
    this.focusStage();
  }

  onStageFocusChange(): void {
    // focusout fires before focus lands on the next element: check on the next tick
    setTimeout(() => {
      const inside = this.stage().nativeElement.contains(document.activeElement);
      this.stageFocused.set(inside);
      if (!inside) this.input?.releaseAll();
    });
  }

  onStagePointerDown(event: PointerEvent): void {
    this.audio.unlock();
    if (this.phase() !== 'playing') return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('button, a, input')) this.focusStage();
  }

  touch(action: HoldAction, pressed: boolean, event?: PointerEvent): void {
    if (event) {
      event.preventDefault();
      const target = event.currentTarget as HTMLElement | null;
      if (pressed && target?.setPointerCapture) {
        try {
          target.setPointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
      }
    }
    this.audio.unlock();
    this.input?.setTouch(action, pressed);
  }

  // ------------------------------------------------------------------ clipboard

  copySeed(): void {
    const seed = this.hud()?.seed;
    if (seed) void this.copy(seed, 'Seed kopiert!');
  }

  copyInvite(): void {
    const room = this.roomCode();
    if (room) void this.copy(`${window.location.origin}/spiel?raum=${room}`, 'Einladungslink kopiert!');
  }

  private async copy(text: string, message: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.showToast(message);
    } catch {
      this.showToast(`Kopieren nicht möglich: ${text}`);
    }
    if (this.phase() === 'playing') this.focusStage();
  }

  private showToast(message: string): void {
    this.toast.set(message);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.set(''), 2200);
  }
}
