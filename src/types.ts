export type CardColor = 'red' | 'yellow' | 'green' | 'blue' | 'wild';
export type NormalColor = Exclude<CardColor, 'wild'>;
export type CardFace =
  | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'
  | 'skip' | 'reverse' | 'draw2' | 'wild' | 'wild4';

export interface Card {
  id: string;
  color: CardColor;
  face: CardFace;
}

export type StackingRule = 'same-number-or-color' | 'none' | 'unrestricted';
export type LastCardRule = 'number' | 'utility' | 'any';
export type DrawMode = 'draw-1' | 'match-color' | 'until-playable';

export interface GameSettings {
  stacking: StackingRule;
  lastCard: LastCardRule;
  drawMode: DrawMode;
  wiaSeconds: 2 | 3 | 4 | 5;
  startingHand: number;
}

export interface RoomBackground {
  type: 'gradient' | 'color' | 'image';
  value: string;
}

export interface PublicPlayer {
  id: string;
  name: string;
  cardCount: number;
  connected: boolean;
  isHost: boolean;
  joinedAt: number;
}

export interface WiaChallenge {
  playerId: string;
  deadline: number;
}

export interface WiaOutcome {
  kind: 'saved' | 'caught' | 'missed';
  targetName: string;
  catcherName?: string;
  at: number;
}

export interface PublicGameState {
  roomId: string;
  hostId: string;
  status: 'lobby' | 'playing' | 'finished';
  players: PublicPlayer[];
  settings: GameSettings;
  background: RoomBackground;
  currentPlayerId: string | null;
  direction: 1 | -1;
  topCard: Card | null;
  previousCard: Card | null;
  lastPlayedBy: string | null;
  previousPlayedBy: string | null;
  activeColor: NormalColor | null;
  pendingDraw: number;
  drawPileCount: number;
  discardPileCount: number;
  phase: 'turn' | 'wia';
  wia: WiaChallenge | null;
  wiaOutcome: WiaOutcome | null;
  winnerId: string | null;
  hasDrawnThisTurn: boolean;
  lastEvent: string;
  version: number;
}

export type PlayerIntent =
  | { type: 'START_GAME' }
  | { type: 'PLAY_CARD'; cardId: string; chosenColor?: NormalColor }
  | { type: 'DRAW_CARDS' }
  | { type: 'END_TURN' }
  | { type: 'WIA_PRESS' }
  | { type: 'WIA_CATCH' }
  | { type: 'SET_RULES'; settings: GameSettings }
  | { type: 'SET_BACKGROUND'; background: RoomBackground }
  | { type: 'RESET_ROUND' };

export interface PlayerProfile {
  name: string;
  joinedAt: number;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  hand?: Card[];
}

export interface SnapshotResponse {
  game: PublicGameState;
  hand: Card[];
}
