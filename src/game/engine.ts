import type {
  ActionResult,
  Card,
  CardColor,
  CardFace,
  GameSettings,
  NormalColor,
  PlayerIntent,
  PublicGameState,
  PublicPlayer,
  RoomBackground,
  WiaOutcome,
} from '../types';

const COLORS: NormalColor[] = ['red', 'yellow', 'green', 'blue'];
const NUMBER_FACES: CardFace[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const DRAW_FACES: CardFace[] = ['draw2', 'wild4'];

export const DEFAULT_SETTINGS: GameSettings = {
  stacking: 'same-number-or-color',
  lastCard: 'number',
  drawMode: 'draw-1',
  wiaSeconds: 3,
  startingHand: 7,
};

export const DEFAULT_BACKGROUND: RoomBackground = {
  type: 'gradient',
  value: 'linear-gradient(135deg, #10182c 0%, #172c45 52%, #244d50 100%)',
};

interface InternalPlayer {
  id: string;
  name: string;
  connected: boolean;
  joinedAt: number;
}

interface WiaState {
  playerId: string;
  deadline: number;
  advanceSteps: number;
}

export interface EngineMutation {
  result: ActionResult;
  changedHands: string[];
  wiaStarted: boolean;
}

export interface PersistedEngineState {
  versionTag: 1;
  savedAt: number;
  roomId: string;
  hostId: string;
  players: InternalPlayer[];
  turnOrder: string[];
  hands: Record<string, Card[]>;
  deck: Card[];
  discard: Card[];
  settings: GameSettings;
  background: RoomBackground;
  status: PublicGameState['status'];
  direction: 1 | -1;
  turnIndex: number;
  pendingDraw: number;
  activeColor: NormalColor | null;
  phase: PublicGameState['phase'];
  wia: WiaState | null;
  pendingAdvanceSteps: number;
  hasDrawnThisTurn: boolean;
  winnerId: string | null;
  lastPlayedBy?: string | null;
  previousPlayedBy?: string | null;
  wiaOutcome?: WiaOutcome | null;
  lastEvent: string;
  version: number;
  deckPackCount: number;
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function isNumber(card: Card): boolean {
  return NUMBER_FACES.includes(card.face);
}

function isDrawCard(card: Card): boolean {
  return DRAW_FACES.includes(card.face);
}

function isNormalColor(value: unknown): value is NormalColor {
  return COLORS.includes(value as NormalColor);
}

function createDeck(pack: number): Card[] {
  const cards: Card[] = [];
  let index = 0;
  const add = (color: CardColor, face: CardFace, amount = 1) => {
    for (let i = 0; i < amount; i += 1) {
      cards.push({ id: `${pack}-${index++}`, color, face });
    }
  };

  for (const color of COLORS) {
    add(color, '0');
    for (const face of ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as CardFace[]) add(color, face, 2);
    add(color, 'skip', 2);
    add(color, 'reverse', 2);
    add(color, 'draw2', 2);
  }
  add('wild', 'wild', 4);
  add('wild', 'wild4', 4);
  return cards;
}

function describeCard(card: Card): string {
  const face: Record<CardFace, string> = {
    '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5',
    '6': '6', '7': '7', '8': '8', '9': '9',
    skip: 'Skip', reverse: 'Reverse', draw2: '+2', wild: 'Wild', wild4: '+4',
  };
  return `${face[card.face]}${card.color === 'wild' ? '' : ` ${card.color}`}`;
}

function cleanSettings(settings: Partial<GameSettings>): GameSettings {
  const stacking: GameSettings['stacking'] =
    settings.stacking === 'none' || settings.stacking === 'unrestricted'
      ? settings.stacking
      : 'same-number-or-color';
  const lastCard: GameSettings['lastCard'] =
    settings.lastCard === 'utility' || settings.lastCard === 'any' ? settings.lastCard : 'number';
  const drawMode: GameSettings['drawMode'] =
    settings.drawMode === 'match-color' || settings.drawMode === 'until-playable'
      ? settings.drawMode
      : 'draw-1';
  const rawSeconds = Number(settings.wiaSeconds ?? 3);
  const wiaSeconds = ([2, 3, 4, 5].includes(rawSeconds) ? rawSeconds : 3) as GameSettings['wiaSeconds'];
  return {
    stacking,
    lastCard,
    drawMode,
    wiaSeconds,
    startingHand: Math.min(12, Math.max(3, Number(settings.startingHand ?? 7))),
  };
}

const MAX_BG_DATA_URL_LENGTH = 350_000;

function cleanBackground(background: RoomBackground): RoomBackground {
  if (background.type === 'color') {
    const value = /^#[0-9a-fA-F]{6}$/.test(background.value) ? background.value : '#172c45';
    return { type: 'color', value };
  }
  if (background.type === 'image') {
    const raw = String(background.value ?? '').trim();
    if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(raw) && raw.length <= MAX_BG_DATA_URL_LENGTH) {
      return { type: 'image', value: raw };
    }
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') return { type: 'image', value: url.href };
    } catch {
      // Fall through to the default gradient.
    }
  }
  return { ...DEFAULT_BACKGROUND };
}

export class GameEngine {
  readonly roomId: string;
  readonly hostId: string;
  private players = new Map<string, InternalPlayer>();
  private turnOrder: string[] = [];
  private hands: Record<string, Card[]> = {};
  private deck: Card[] = [];
  private discard: Card[] = [];
  private settings: GameSettings;
  private background: RoomBackground = { ...DEFAULT_BACKGROUND };
  private status: PublicGameState['status'] = 'lobby';
  private direction: 1 | -1 = 1;
  private turnIndex = 0;
  private pendingDraw = 0;
  private activeColor: NormalColor | null = null;
  private phase: PublicGameState['phase'] = 'turn';
  private wia: WiaState | null = null;
  private pendingAdvanceSteps = 1;
  private hasDrawnThisTurn = false;
  private winnerId: string | null = null;
  private lastPlayedBy: string | null = null;
  private previousPlayedBy: string | null = null;
  private wiaOutcome: WiaOutcome | null = null;
  private lastEvent: string;
  private version = 1;
  private deckPackCount = 0;

  constructor(roomId: string, hostId: string, hostName: string, settings: Partial<GameSettings>, background = DEFAULT_BACKGROUND) {
    this.roomId = roomId;
    this.hostId = hostId;
    this.settings = cleanSettings(settings);
    this.background = cleanBackground(background);
    this.lastEvent = `${hostName} opened the room.`;
    this.addPlayer(hostId, hostName, true);
  }

  getHand(playerId: string): Card[] {
    return [...(this.hands[playerId] ?? [])];
  }

  hasPlayer(playerId: string): boolean {
    return this.players.has(playerId);
  }

  exportState(): PersistedEngineState {
    return {
      versionTag: 1,
      savedAt: Date.now(),
      roomId: this.roomId,
      hostId: this.hostId,
      players: [...this.players.values()].map(player => ({ ...player })),
      turnOrder: [...this.turnOrder],
      hands: Object.fromEntries(
        Object.entries(this.hands).map(([id, cards]) => [id, cards.map(card => ({ ...card }))]),
      ),
      deck: this.deck.map(card => ({ ...card })),
      discard: this.discard.map(card => ({ ...card })),
      settings: { ...this.settings },
      background: { ...this.background },
      status: this.status,
      direction: this.direction,
      turnIndex: this.turnIndex,
      pendingDraw: this.pendingDraw,
      activeColor: this.activeColor,
      phase: this.phase,
      wia: this.wia ? { ...this.wia } : null,
      pendingAdvanceSteps: this.pendingAdvanceSteps,
      hasDrawnThisTurn: this.hasDrawnThisTurn,
      winnerId: this.winnerId,
      lastPlayedBy: this.lastPlayedBy,
      previousPlayedBy: this.previousPlayedBy,
      wiaOutcome: this.wiaOutcome ? { ...this.wiaOutcome } : null,
      lastEvent: this.lastEvent,
      version: this.version,
      deckPackCount: this.deckPackCount,
    };
  }

  static restore(saved: PersistedEngineState): GameEngine {
    if (!saved || saved.versionTag !== 1 || !saved.roomId || !saved.hostId || !Array.isArray(saved.players)) {
      throw new Error('Saved room data is invalid.');
    }
    const hostPlayer = saved.players.find(player => player.id === saved.hostId);
    const engine = new GameEngine(
      saved.roomId,
      saved.hostId,
      hostPlayer?.name ?? 'Host',
      saved.settings,
      saved.background,
    );
    engine.players = new Map(
      saved.players.map(player => [
        player.id,
        {
          id: player.id,
          name: String(player.name ?? 'Player').slice(0, 18) || 'Player',
          connected: player.id === saved.hostId,
          joinedAt: Number(player.joinedAt) || Date.now(),
        },
      ]),
    );
    engine.turnOrder = Array.isArray(saved.turnOrder) ? [...saved.turnOrder] : [];
    engine.hands = {};
    for (const [id, cards] of Object.entries(saved.hands ?? {})) {
      engine.hands[id] = Array.isArray(cards) ? cards.map(card => ({ ...card })) : [];
    }
    engine.deck = Array.isArray(saved.deck) ? saved.deck.map(card => ({ ...card })) : [];
    engine.discard = Array.isArray(saved.discard) ? saved.discard.map(card => ({ ...card })) : [];
    engine.settings = cleanSettings(saved.settings);
    engine.background = cleanBackground(saved.background);
    engine.status = saved.status === 'playing' || saved.status === 'finished' ? saved.status : 'lobby';
    engine.direction = saved.direction === -1 ? -1 : 1;
    engine.turnIndex = Math.max(0, Math.min(Math.max(0, engine.turnOrder.length - 1), Number(saved.turnIndex) || 0));
    engine.pendingDraw = Math.max(0, Number(saved.pendingDraw) || 0);
    engine.activeColor = isNormalColor(saved.activeColor) ? saved.activeColor : null;
    engine.phase = saved.phase === 'wia' && saved.wia ? 'wia' : 'turn';
    engine.wia = engine.phase === 'wia' && saved.wia ? { ...saved.wia } : null;
    engine.pendingAdvanceSteps = Math.max(1, Number(saved.pendingAdvanceSteps) || 1);
    engine.hasDrawnThisTurn = Boolean(saved.hasDrawnThisTurn);
    engine.winnerId = saved.winnerId ?? null;
    engine.lastPlayedBy = saved.lastPlayedBy ?? null;
    engine.previousPlayedBy = saved.previousPlayedBy ?? null;
    engine.wiaOutcome = saved.wiaOutcome ? { ...saved.wiaOutcome } : null;
    engine.deckPackCount = Math.max(0, Number(saved.deckPackCount) || 0);
    engine.version = (Number(saved.version) || 1) + 1;
    engine.lastEvent = 'Host reconnected and restored the room.';
    return engine;
  }

  addPlayer(playerId: string, name: string, connected = true): boolean {
    const safeName = name.trim().slice(0, 18) || 'Player';
    const existing = this.players.get(playerId);
    if (existing) {
      existing.name = safeName;
      existing.connected = connected;
      this.touch(`${safeName} reconnected.`);
      return false;
    }

    const player: InternalPlayer = {
      id: playerId,
      name: safeName,
      connected,
      joinedAt: Date.now(),
    };
    this.players.set(playerId, player);
    this.hands[playerId] = [];
    this.turnOrder.push(playerId);
    if (this.status === 'playing') {
      this.drawIntoHand(playerId, this.settings.startingHand);
      this.touch(`${safeName} joined the game and received ${this.settings.startingHand} cards.`);
    } else {
      this.touch(`${safeName} joined the room.`);
    }
    return true;
  }

  setConnected(playerId: string, connected: boolean): void {
    const player = this.players.get(playerId);
    if (!player || player.connected === connected) return;
    player.connected = connected;
    this.touch(connected ? `${player.name} reconnected.` : `${player.name} disconnected.`);
    if (this.status === 'playing' && !connected && this.currentPlayerId() === playerId && this.phase === 'turn') {
      this.advanceTurn(1);
      this.touch(`${player.name} was skipped because they disconnected.`);
    }
  }

  updateSettings(actorId: string, settings: GameSettings): string | null {
    if (actorId !== this.hostId) return 'Only the room creator can change the rules.';
    if (this.status !== 'lobby') return 'Rules can only be changed before the game starts.';
    this.settings = cleanSettings(settings);
    this.touch('The house rules were updated.');
    return null;
  }

  updateBackground(actorId: string, background: RoomBackground): string | null {
    if (actorId !== this.hostId) return 'Only the room creator can change the room background.';
    this.background = cleanBackground(background);
    this.touch('The room background was changed.');
    return null;
  }

  start(actorId: string): string | null {
    if (actorId !== this.hostId) return 'Only the room creator can start the game.';
    if (this.status !== 'lobby') return 'This game has already started.';
    const activePlayers = [...this.players.values()].filter(player => player.connected);
    if (activePlayers.length < 2) return 'At least two players are needed to start.';
    if (activePlayers.length > 20) return 'This room is limited to 20 players.';

    this.turnOrder = activePlayers.map(player => player.id);
    this.turnIndex = 0;
    this.direction = 1;
    this.pendingDraw = 0;
    this.activeColor = null;
    this.phase = 'turn';
    this.wia = null;
    this.wiaOutcome = null;
    this.winnerId = null;
    this.lastPlayedBy = null;
    this.previousPlayedBy = null;
    this.hasDrawnThisTurn = false;
    this.deckPackCount = Math.max(1, Math.ceil((activePlayers.length * this.settings.startingHand + 28) / 108));
    this.deck = shuffle(Array.from({ length: this.deckPackCount }, (_, i) => createDeck(i + 1)).flat());
    this.discard = [];

    for (const player of activePlayers) {
      this.hands[player.id] = [];
      this.drawIntoHand(player.id, this.settings.startingHand);
    }

    let first = this.takeCard();
    while (!isNumber(first)) {
      this.deck.unshift(first);
      first = this.takeCard();
    }
    this.discard.push(first);
    this.activeColor = first.color as NormalColor;
    this.status = 'playing';
    this.touch(`${activePlayers[0]?.name ?? 'The host'} started the game.`);
    return null;
  }

  applyIntent(actorId: string, intent: PlayerIntent): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (!this.players.has(actorId)) return fail('You are not listed in this room. Rejoin using the room invite.');

    switch (intent.type) {
      case 'START_GAME': {
        const error = this.start(actorId);
        return error ? fail(error) : { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...this.turnOrder], wiaStarted: false };
      }
      case 'SET_RULES': {
        const error = this.updateSettings(actorId, intent.settings);
        return error ? fail(error) : { result: { ok: true }, changedHands: [], wiaStarted: false };
      }
      case 'SET_BACKGROUND': {
        const error = this.updateBackground(actorId, intent.background);
        return error ? fail(error) : { result: { ok: true }, changedHands: [], wiaStarted: false };
      }
      case 'PLAY_CARD':
        return this.playCard(actorId, intent.cardId, intent.chosenColor);
      case 'DRAW_CARDS':
        return this.drawCards(actorId);
      case 'END_TURN':
        return this.endTurn(actorId);
      case 'WIA_PRESS':
        return this.resolveWia(actorId, 'call');
      case 'WIA_CATCH':
        return this.resolveWia(actorId, 'catch');
      case 'RESET_ROUND': {
        if (actorId !== this.hostId) return fail('Only the room creator can reset the round.');
        this.status = 'lobby';
        this.phase = 'turn';
        this.wia = null;
        this.wiaOutcome = null;
        this.pendingDraw = 0;
        this.winnerId = null;
        this.lastPlayedBy = null;
        this.previousPlayedBy = null;
        this.deck = [];
        this.discard = [];
        this.turnIndex = 0;
        this.turnOrder = [...this.players.values()].filter(player => player.connected).map(player => player.id);
        for (const id of this.players.keys()) this.hands[id] = [];
        this.touch('The room is ready for another round.');
        return { result: { ok: true }, changedHands: [...this.players.keys()], wiaStarted: false };
      }
      default:
        return fail('That action is not supported.');
    }
  }

  resolveWiaTimeout(): EngineMutation {
    if (this.phase !== 'wia' || !this.wia || Date.now() < this.wia.deadline) {
      return { result: { ok: false, error: 'The Wia window is still open.' }, changedHands: [], wiaStarted: false };
    }
    const targetId = this.wia.playerId;
    const targetName = this.players.get(targetId)?.name ?? 'The player';
    this.drawIntoHand(targetId, 2);
    this.wiaOutcome = { kind: 'missed', targetName, at: Date.now() };
    this.finishWia(`${targetName} missed Wia and drew 2 cards.`);
    return { result: { ok: true }, changedHands: [targetId], wiaStarted: false };
  }

  publicState(): PublicGameState {
    const players: PublicPlayer[] = [...this.players.values()].map(player => ({
      id: player.id,
      name: player.name,
      cardCount: this.hands[player.id]?.length ?? 0,
      connected: player.connected,
      isHost: player.id === this.hostId,
      joinedAt: player.joinedAt,
    }));
    const currentId = this.currentPlayerId();
    return {
      roomId: this.roomId,
      hostId: this.hostId,
      status: this.status,
      players,
      settings: { ...this.settings },
      background: { ...this.background },
      currentPlayerId: this.status === 'playing' ? currentId : null,
      direction: this.direction,
      topCard: this.discard.at(-1) ?? null,
      previousCard: this.discard.length >= 2 ? this.discard[this.discard.length - 2] : null,
      lastPlayedBy: this.lastPlayedBy,
      previousPlayedBy: this.previousPlayedBy,
      activeColor: this.activeColor,
      pendingDraw: this.pendingDraw,
      drawPileCount: this.deck.length,
      discardPileCount: this.discard.length,
      phase: this.phase,
      wia: this.wia ? { playerId: this.wia.playerId, deadline: this.wia.deadline } : null,
      wiaOutcome: this.wiaOutcome ? { ...this.wiaOutcome } : null,
      winnerId: this.winnerId,
      hasDrawnThisTurn: this.hasDrawnThisTurn,
      lastEvent: this.lastEvent,
      version: this.version,
    };
  }

  private playCard(actorId: string, cardId: string, chosenColor?: NormalColor): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the Wia challenge is resolved.');
    if (this.currentPlayerId() !== actorId) return fail('It is not your turn.');

    const hand = this.hands[actorId] ?? [];
    const cardIndex = hand.findIndex(card => card.id === cardId);
    if (cardIndex < 0) return fail('That card is not in your hand.');
    const card = hand[cardIndex];

    if ((card.face === 'wild' || card.face === 'wild4') && !isNormalColor(chosenColor)) {
      return fail('Choose a color before playing a wild card.');
    }
    if (hand.length === 1 && !this.isLastCardAllowed(card)) {
      const required = this.settings.lastCard === 'number' ? 'a number card' : 'a utility card';
      return fail(`Your final card must be ${required}.`);
    }

    if (this.pendingDraw > 0) {
      if (!this.canStack(card, chosenColor)) {
        return fail('Play a compatible +2 / +4, or draw the pending cards.');
      }
    } else if (!this.canPlayNormally(card)) {
      return fail('Match the active color or top card, or play a wild card.');
    }

    const previousTurnIndex = this.turnIndex;
    const wasStacking = this.pendingDraw > 0;
    hand.splice(cardIndex, 1);
    this.discard.push(card);
    this.previousPlayedBy = this.lastPlayedBy;
    this.lastPlayedBy = actorId;
    this.activeColor = (card.face === 'wild' || card.face === 'wild4')
      ? chosenColor!
      : card.color as NormalColor;

    let advanceSteps = 1;
    if (card.face === 'draw2') this.pendingDraw += 2;
    if (card.face === 'wild4') this.pendingDraw += 4;
    if (!wasStacking && card.face === 'skip') advanceSteps = 2;
    if (!wasStacking && card.face === 'reverse') {
      this.direction = this.direction === 1 ? -1 : 1;
      advanceSteps = this.turnOrder.length === 2 ? 2 : 1;
    }

    const playerName = this.players.get(actorId)?.name ?? 'A player';
    this.touch(`${playerName} played ${describeCard(card)}.`);

    if (hand.length === 0) {
      this.status = 'finished';
      this.winnerId = actorId;
      this.phase = 'turn';
      this.wia = null;
      this.touch(`${playerName} won the round!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
    }

    if (hand.length === 1) {
      this.phase = 'wia';
      this.wia = { playerId: actorId, deadline: Date.now() + this.settings.wiaSeconds * 1000, advanceSteps };
      this.pendingAdvanceSteps = advanceSteps;
      this.turnIndex = previousTurnIndex;
      this.touch(`${playerName} has one card left — call Wia!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: true };
    }

    this.advanceTurn(advanceSteps);
    return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
  }

  private drawCards(actorId: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the Wia challenge is resolved.');
    if (this.currentPlayerId() !== actorId) return fail('It is not your turn.');

    const name = this.players.get(actorId)?.name ?? 'A player';
    if (this.pendingDraw > 0) {
      const count = this.pendingDraw;
      this.pendingDraw = 0;
      this.drawIntoHand(actorId, count);
      this.hasDrawnThisTurn = true;
      this.touch(`${name} drew ${count} card${count === 1 ? '' : 's'} and kept their turn.`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
    }

    if (this.hasDrawnThisTurn) {
      return fail('You have already drawn this turn. Play a card or end your turn.');
    }

    let drawn = 0;
    if (this.settings.drawMode === 'draw-1') {
      this.drawIntoHand(actorId, 1);
      drawn = 1;
      this.touch(`${name} drew 1 card and kept their turn.`);
    } else {
      const hand = (this.hands[actorId] ??= []);
      const maxDraw = 60;
      while (drawn < maxDraw) {
        this.ensureDeck(1);
        const card = this.deck.pop();
        if (!card) break;
        hand.push(card);
        drawn += 1;
        const eligible = this.settings.drawMode === 'match-color'
          ? (card.color === 'wild' || card.color === this.activeColor)
          : this.canPlayNormally(card);
        if (eligible) break;
      }
      const reason = this.settings.drawMode === 'match-color'
        ? `until matching ${this.activeColor ?? 'a color'}`
        : 'until finding a playable card';
      this.touch(`${name} drew ${drawn} card${drawn === 1 ? '' : 's'} ${reason} and kept their turn.`);
    }

    this.hasDrawnThisTurn = true;
    return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
  }

  private endTurn(actorId: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the Wia challenge is resolved.');
    if (this.currentPlayerId() !== actorId) return fail('It is not your turn.');
    if (this.pendingDraw > 0) return fail(`You must draw ${this.pendingDraw} cards or stack a draw card first.`);
    this.advanceTurn(1);
    this.touch(`${this.players.get(actorId)?.name ?? 'A player'} ended their turn.`);
    return { result: { ok: true }, changedHands: [], wiaStarted: false };
  }

  private resolveWia(actorId: string, action: 'call' | 'catch'): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.phase !== 'wia' || !this.wia) return fail('There is no active Wia challenge.');
    if (Date.now() > this.wia.deadline) {
      const timeout = this.resolveWiaTimeout();
      return { ...timeout, result: { ok: false, error: 'Too late — the Wia window has closed.' } };
    }

    const targetId = this.wia.playerId;
    const targetName = this.players.get(targetId)?.name ?? 'Player';
    if (action === 'call') {
      if (actorId !== targetId) return fail('Only the player with one card can call Wia.');
      this.wiaOutcome = { kind: 'saved', targetName, at: Date.now() };
      this.finishWia(`${targetName} called Wia in time!`);
      return { result: { ok: true }, changedHands: [], wiaStarted: false };
    }

    if (actorId === targetId) return fail('You cannot catch your own Wia.');
    const catcherName = this.players.get(actorId)?.name ?? 'A player';
    this.drawIntoHand(targetId, 2);
    this.wiaOutcome = { kind: 'caught', targetName, catcherName, at: Date.now() };
    this.finishWia(`${catcherName} caught Wia — ${targetName} drew 2 cards.`);
    return { result: { ok: true }, changedHands: [targetId], wiaStarted: false };
  }

  private finishWia(event: string): void {
    const steps = this.wia?.advanceSteps ?? this.pendingAdvanceSteps;
    this.wia = null;
    this.phase = 'turn';
    this.advanceTurn(steps);
    this.touch(event);
  }

  private canPlayNormally(card: Card): boolean {
    if (card.face === 'wild' || card.face === 'wild4') return true;
    const top = this.discard.at(-1);
    if (!top || !this.activeColor) return true;
    return card.color === this.activeColor || card.face === top.face;
  }

  private canStack(card: Card, chosenColor?: NormalColor): boolean {
    if (!isDrawCard(card) || !this.discard.length || this.pendingDraw <= 0) return false;
    if (this.settings.stacking === 'none') return false;
    if (this.settings.stacking === 'unrestricted') return true;
    const top = this.discard.at(-1)!;
    const sameNumber = card.face === top.face;
    const playedColor: CardColor = (card.face === 'wild4') ? (chosenColor ?? 'wild') : card.color;
    const sameColor = playedColor !== 'wild' && playedColor === this.activeColor;
    return sameNumber || sameColor;
  }

  private isLastCardAllowed(card: Card): boolean {
    if (this.settings.lastCard === 'any') return true;
    if (this.settings.lastCard === 'number') return isNumber(card);
    return !isNumber(card);
  }

  private currentPlayerId(): string | null {
    return this.turnOrder[this.turnIndex] ?? null;
  }

  private advanceTurn(steps: number): void {
    if (this.turnOrder.length === 0) return;
    let candidate = this.turnIndex;
    let activeSteps = 0;
    let checks = 0;
    const maxChecks = this.turnOrder.length * Math.max(1, steps);
    while (activeSteps < Math.max(1, steps) && checks < maxChecks) {
      candidate = (candidate + this.direction + this.turnOrder.length) % this.turnOrder.length;
      checks += 1;
      const playerId = this.turnOrder[candidate];
      if (this.players.get(playerId)?.connected) activeSteps += 1;
    }
    this.turnIndex = candidate;
    this.hasDrawnThisTurn = false;
  }

  private drawIntoHand(playerId: string, amount: number): void {
    for (let i = 0; i < amount; i += 1) {
      this.ensureDeck(1);
      const card = this.deck.pop();
      if (!card) break;
      (this.hands[playerId] ??= []).push(card);
    }
  }

  private takeCard(): Card {
    this.ensureDeck(1);
    const card = this.deck.pop();
    if (!card) throw new Error('No cards remain in the draw pile.');
    return card;
  }

  private ensureDeck(needed: number): void {
    while (this.deck.length < needed) {
      const top = this.discard.pop();
      const recyclable = this.discard.splice(0);
      if (top) this.discard.push(top);
      if (recyclable.length) this.deck.push(...shuffle(recyclable));
      if (this.deck.length >= needed) break;
      this.deckPackCount += 1;
      this.deck.push(...shuffle(createDeck(this.deckPackCount)));
    }
  }

  private touch(event: string): void {
    this.lastEvent = event;
    this.version += 1;
  }
}
