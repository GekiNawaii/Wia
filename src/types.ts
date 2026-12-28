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
export type HandSwapRule = 'off' | 'only-7' | 'only-0' | 'both';

export interface GameSettings {
  stacking: StackingRule;
  lastCard: LastCardRule;
  drawMode: DrawMode;
  handSwap: HandSwapRule;
  jumpIn: boolean;
  varRule: boolean;
  restockDraw: boolean;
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
  avatar?: string;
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

export interface VarChallenge {
  challengerId: string;
  challengerName: string;
  targetId: string;
  targetName: string;
  againstLabel?: string;
  hasPlayable: boolean;
  penalty: number;
  startedAt: number;
  resolveAt: number;
}

export interface NoUEffect {
  actorId: string;
  actorName: string;
  targetId: string;
  targetName: string;
  card: Card;
  penalty: number;
  startedAt: number;
  resolveAt: number;
}

export interface JumpInChallenge {
  playedBy: string;
  card: Card;
  eligiblePlayerIds: string[];
  startedAt: number;
  deadline: number;
  advanceSteps: number;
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
  pendingDrawStackCount?: number;
  drawPileCount: number;
  discardPileCount: number;
  phase: 'turn' | 'wia' | 'var' | 'nou' | 'jumpin';
  wia: WiaChallenge | null;
  wiaOutcome: WiaOutcome | null;
  varChallenge: VarChallenge | null;
  noUEffect: NoUEffect | null;
  jumpIn: JumpInChallenge | null;
  winnerId: string | null;
  hasDrawnThisTurn: boolean;
  lastEvent: string;
  version: number;
}

export type PlayerIntent =
  | { type: 'START_GAME' }
  | { type: 'PLAY_CARD'; cardId: string; chosenColor?: NormalColor; swapTargetId?: string }
  | { type: 'DRAW_CARDS' }
  | { type: 'END_TURN' }
  | { type: 'WIA_PRESS' }
  | { type: 'WIA_CATCH' }
  | { type: 'VAR_CHALLENGE' }
  | { type: 'JUMP_IN'; cardId: string }
  | { type: 'SET_RULES'; settings: GameSettings }
  | { type: 'SET_BACKGROUND'; background: RoomBackground }
  | { type: 'SET_AVATAR'; avatar: string }
  | { type: 'TRANSFER_HOST'; targetId: string }
  | { type: 'RESET_ROUND' };

export interface PlayerProfile {
  name: string;
  avatar?: string;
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
