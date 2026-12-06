import {
  NET_TICK_HZ,
  PROTOCOL_VERSION,
  type AnimationName,
  type Difficulty,
  type ClientMsg,
  type ErrorMsg,
  type HelloMsg,
  type ServerMsg,
  type WelcomeMsg,
} from '@game/shared';

export type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'offline';

export interface NetState {
  level: number;
  x: number;
  y: number;
  facing: 'left' | 'right';
  anim: AnimationName;
}

export class NetError extends Error {
  constructor(
    public readonly code: ErrorMsg['code'] | 'unreachable' | 'closed',
    message: string,
  ) {
    super(message);
  }
}

const CONNECT_TIMEOUT_MS = 5000;
const PING_INTERVAL_MS = 2000;
const MAX_BACKOFF_MS = 10000;
const MAX_RECONNECT_ATTEMPTS = 12;

/** Friendly German error text for a failed connect. */
export function friendlyNetError(err: unknown, room?: string): string {
  const code = err instanceof NetError ? err.code : 'unreachable';
  switch (code) {
    case 'room-not-found':
      return room ? `Den Raum „${room}“ gibt es nicht (mehr). Prüfe den Code oder erstelle einen neuen Raum.` : 'Diesen Raum gibt es nicht.';
    case 'room-full':
      return 'Dieser Raum ist leider voll.';
    case 'version':
      return 'Dein Spiel ist nicht mehr aktuell – bitte lade die Seite neu.';
    case 'bad-request':
      return 'Der Server hat die Anfrage abgelehnt. Bitte versuche es noch einmal.';
    default:
      return 'Der Mehrspieler-Server ist gerade nicht erreichbar. Allein spielen geht natürlich trotzdem!';
  }
}

/**
 * WebSocket client for protocol.ts.
 * connect() resolves with the welcome message; afterwards the client reconnects automatically
 * (with exponential backoff) and re-joins the same room.
 */
export class NetClient {
  status: ConnectionStatus = 'idle';
  rtt: number | null = null;
  room: string | null = null;
  myId: string | null = null;

  onMessage: ((msg: ServerMsg) => void) | null = null;
  /** Called on every (re)welcome. */
  onWelcome: ((msg: WelcomeMsg) => void) | null = null;
  onStatus: ((status: ConnectionStatus, rtt: number | null) => void) | null = null;

  private ws: WebSocket | null = null;
  private closedByUser = false;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastStateSent = 0;
  private lastStateKey = '';
  private seed: string | undefined;
  private difficulty: Difficulty | undefined;

  constructor(
    private readonly url: string,
    private readonly hello: { name: string; character: string; room?: string; seed?: string; difficulty?: Difficulty },
  ) {
    this.seed = hello.seed;
    this.difficulty = hello.difficulty;
  }

  private setStatus(s: ConnectionStatus): void {
    this.status = s;
    this.onStatus?.(s, this.rtt);
  }

  connect(): Promise<WelcomeMsg> {
    this.closedByUser = false;
    this.setStatus('connecting');
    return this.open(this.hello.room);
  }

  private open(room: string | undefined): Promise<WelcomeMsg> {
    return new Promise<WelcomeMsg>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch {
        reject(new NetError('unreachable', 'WebSocket konnte nicht geöffnet werden.'));
        return;
      }
      this.ws = ws;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close();
        reject(new NetError('unreachable', 'Zeitüberschreitung beim Verbinden.'));
      }, CONNECT_TIMEOUT_MS);

      ws.onopen = () => {
        const hello: HelloMsg = {
          t: 'hello',
          v: PROTOCOL_VERSION,
          name: this.hello.name,
          character: this.hello.character,
          ...(room ? { room } : {}),
          ...(!room && this.seed ? { seed: this.seed } : {}),
          ...(!room && this.difficulty ? { difficulty: this.difficulty } : {}),
        };
        this.sendRaw(hello);
      };

      ws.onmessage = (ev) => {
        let msg: ServerMsg;
        try {
          msg = JSON.parse(String(ev.data)) as ServerMsg;
        } catch {
          return;
        }
        if (!settled) {
          if (msg.t === 'welcome') {
            settled = true;
            clearTimeout(timeout);
            this.attempts = 0;
            this.room = msg.room;
            this.myId = msg.you;
            this.seed = msg.seed;
            if (msg.difficulty) this.difficulty = msg.difficulty;
            this.lastStateKey = ''; // make sure the next state goes out right away
            this.startPing();
            this.setStatus('online');
            this.onWelcome?.(msg);
            resolve(msg);
          } else if (msg.t === 'error') {
            settled = true;
            clearTimeout(timeout);
            ws.close();
            reject(new NetError(msg.code, msg.message));
          }
          return;
        }
        if (msg.t === 'pong') {
          this.rtt = Math.max(0, Math.round(performance.now() - msg.ts));
          this.onStatus?.(this.status, this.rtt);
          return;
        }
        this.onMessage?.(msg);
      };

      ws.onerror = () => {
        /* onclose follows */
      };

      ws.onclose = () => {
        clearTimeout(timeout);
        this.stopPing();
        if (this.ws === ws) this.ws = null;
        if (!settled) {
          settled = true;
          reject(new NetError('unreachable', 'Verbindung fehlgeschlagen.'));
          return;
        }
        // Was connected before → reconnect.
        if (!this.closedByUser) this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer) return;
    if (this.attempts >= MAX_RECONNECT_ATTEMPTS) {
      this.setStatus('offline');
      return;
    }
    this.setStatus('reconnecting');
    const base = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts);
    const delay = base * (0.75 + Math.random() * 0.5);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open(this.room ?? undefined).catch((err: unknown) => {
        if (this.closedByUser) return;
        if (err instanceof NetError && err.code === 'room-not-found') {
          // Server restarted and forgot the room: open a new one with the same seed.
          this.room = null;
        }
        this.scheduleReconnect();
      });
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    const ping = () => this.sendRaw({ t: 'ping', ts: performance.now() });
    ping();
    this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private sendRaw(msg: ClientMsg): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  /** Send own state, throttled to NET_TICK_HZ (force = immediately, e.g. before a collect). */
  sendState(s: NetState, force = false): void {
    if (this.status !== 'online') return;
    const now = performance.now();
    const key = `${s.level}|${Math.round(s.x)}|${Math.round(s.y)}|${s.facing}|${s.anim}`;
    if (!force && (now - this.lastStateSent < 1000 / NET_TICK_HZ || key === this.lastStateKey)) return;
    if (this.sendRaw({ t: 'state', level: s.level, x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, facing: s.facing, anim: s.anim })) {
      this.lastStateSent = now;
      this.lastStateKey = key;
    }
  }

  sendCollect(level: number, coinId: string): boolean {
    return this.sendRaw({ t: 'collect', level, coinId });
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.setStatus('offline');
  }
}
