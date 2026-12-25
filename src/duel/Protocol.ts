import { Vector3 } from 'three';
import type { SimEvent } from '../sim/Simulation';
import type { IntentFrame } from '../sim/fighter/Intent';
import type { Hand, Pair, Seat, Winner } from './Round';
import type { Snapshot } from './Snapshot';

export const VERSION = 2;
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const validCode = (s: string) => s.length === 6 && [...s].every((c) => ALPHABET.includes(c));
export type Phase = 'lobby' | 'loading' | 'countdown' | 'fight' | 'break' | 'drawOffer' | 'final' | 'lost' | 'closed';
export interface State {
  phase: Phase;
  match: number;
  round: number;
  epoch: number;
  reverse: boolean;
  hands: Pair<Hand>;
  online: Pair<boolean>;
  votes: Pair<boolean>;
  scores: Pair<number>;
  winner: Winner | null;
  seconds: number;
  reason: 'disconnect' | 'leave' | 'expiry' | 'surrender' | 'time' | 'draw' | '';
}
export interface NumberedEvent {
  id: number;
  tick: number;
  data: SimEvent;
  ack: Pair<number>;
}
export type ServerMessage =
  | { t: 'error'; message: string }
  | { t: 'seat'; code: string; seat: Seat; key: string }
  | { t: 'state'; state: State }
  | { t: 'pong'; timestamp: number }
  | Snapshot;
export type ClientMessage =
  | { t: 'enter'; version: number; code?: string; key?: string }
  | { t: 'ping'; timestamp: number }
  | { t: 'leave' }
  | ({ round: number; epoch: number } & (
      | { t: 'input'; seq: number; frame: IntentFrame }
      | { t: 'ready'; hand: Hand }
      | { t: 'loaded' | 'surrender' | 'rematch' | 'draw' | 'continue' }
    ));

// Encode Three vectors as their public components. Never revive arbitrary objects on the server.
export const revive = (_: string, v: any) =>
  v && typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number' ? new Vector3(v.x, v.y, v.z) : v;
// Text control messages. Snapshots are binary, see Wire.ts.
export function readMessage(json: string): ServerMessage {
  return JSON.parse(json, revive);
}
