// WebSocket protocol between the Angular client and game-server/.
// Transport: JSON text frames on wss://<host>/game-ws (nginx proxies to 127.0.0.1:8090).
// All messages carry a "t" (type) discriminator.

import type { AnimationName, Difficulty } from './types';

export const PROTOCOL_VERSION = 1;
export const MAX_NAME_LENGTH = 16;
export const MAX_PLAYERS_PER_ROOM = 8;
/** Room codes: 4 chars from this alphabet (no 0/O/1/I to avoid confusion). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Server broadcasts snapshots at this rate. Clients send their state at most this often. */
export const NET_TICK_HZ = 15;

export interface NetPlayer {
  id: string;
  name: string;
  character: string;
  level: number;
  x: number;
  y: number;
  facing: 'left' | 'right';
  anim: AnimationName;
  coins: number;
}

// ---- client -> server -------------------------------------------------------

/** First message after connecting. room omitted = create a new room (with seed, or a random one). */
/** difficulty is only used when creating a room (default 'normal'); joiners get the room's difficulty in 'welcome'. */
export interface HelloMsg { t: 'hello'; v: number; name: string; character: string; room?: string; seed?: string; difficulty?: Difficulty }
export interface StateMsg { t: 'state'; level: number; x: number; y: number; facing: 'left' | 'right'; anim: AnimationName }
export interface CollectMsg { t: 'collect'; level: number; coinId: string }
export interface PingMsg { t: 'ping'; ts: number }

export type ClientMsg = HelloMsg | StateMsg | CollectMsg | PingMsg;

// ---- server -> client -------------------------------------------------------

export interface WelcomeMsg {
  t: 'welcome';
  you: string; // own player id
  room: string; // room code to share with friends
  seed: string; // world seed of the room
  difficulty: Difficulty; // world difficulty of the room
  players: NetPlayer[];
  /** Coins already collected in this room, per level index. */
  collected: Record<number, string[]>;
}
export interface JoinedMsg { t: 'joined'; player: NetPlayer }
export interface LeftMsg { t: 'left'; id: string }
export interface SnapshotMsg { t: 'snapshot'; players: NetPlayer[] }
/** Broadcast to everybody in the room, including the collector. */
export interface CoinMsg { t: 'coin'; level: number; coinId: string; by: string; coins: number }
/** The server rejected a collect request (already taken / too far away). */
export interface CoinRejectedMsg { t: 'coin-rejected'; level: number; coinId: string }
export interface ErrorMsg { t: 'error'; code: 'room-not-found' | 'room-full' | 'bad-request' | 'version'; message: string }
export interface PongMsg { t: 'pong'; ts: number }

export type ServerMsg = WelcomeMsg | JoinedMsg | LeftMsg | SnapshotMsg | CoinMsg | CoinRejectedMsg | ErrorMsg | PongMsg;
