import type {
  ActionResult,
  Card,
  CardColor,
  CardFace,
  GameSettings,
  HandSwapRule,
  JumpInChallenge,
  NoUEffect,
  NormalColor,
  PlayerIntent,
  PublicGameState,
  PublicPlayer,
  RoomBackground,
  VarChallenge,
  WiaOutcome,
} from '../types';

const COLORS: NormalColor[] = ['red', 'yellow', 'green', 'blue'];
const NUMBER_FACES: CardFace[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const DRAW_FACES: CardFace[] = ['draw2', 'wild4'];

export const DEFAULT_SETTINGS: GameSettings = {
  stacking: 'same-number-or-color',
  lastCard: 'number',
  drawMode: 'draw-1',
  handSwap: 'off',
  jumpIn: false,
  varRule: false,
  restockDraw: true,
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
  avatar?: string;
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
  timedPhase?: 'var' | 'nou' | 'jumpin' | null;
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
  pendingDrawStackCount?: number;
  activeColor: NormalColor | null;
  previousActiveColor?: NormalColor | null;
  phase: PublicGameState['phase'];
  wia: WiaState | null;
  varChallenge?: VarChallenge | null;
  noUEffect?: NoUEffect | null;
  jumpIn?: JumpInChallenge | null;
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
    skip: 'Freeze', reverse: 'No U', draw2: '+2', wild: 'Prism', wild4: 'Chaos +4',
  };
  const suit: Record<CardColor, string> = {
    red: 'orange',
    yellow: 'purple',
    green: 'teal',
    blue: 'pink',
    wild: '',
  };
  return `${face[card.face]}${card.color === 'wild' ? '' : ` ${suit[card.color]}`}`;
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
  const handSwap: HandSwapRule =
    settings.handSwap === 'only-7' || settings.handSwap === 'only-0' || settings.handSwap === 'both'
      ? settings.handSwap
      : 'off';
  const rawSeconds = Number(settings.wiaSeconds ?? 3);
  const wiaSeconds = ([2, 3, 4, 5].includes(rawSeconds) ? rawSeconds : 3) as GameSettings['wiaSeconds'];
  return {
    stacking,
    lastCard,
    drawMode,
    handSwap,
    jumpIn: Boolean(settings.jumpIn),
    varRule: Boolean(settings.varRule),
    restockDraw: settings.restockDraw !== false,
    wiaSeconds,
    startingHand: Math.min(12, Math.max(3, Number(settings.startingHand ?? 7))),
  };
}

const MAX_BG_DATA_URL_LENGTH = 350_000;
const MAX_AVATAR_DATA_URL_LENGTH = 65_000;

export function cleanAvatar(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= MAX_AVATAR_DATA_URL_LENGTH) {
    return value;
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    // Invalid URL.
  }
  return undefined;
}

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
  hostId: string;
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
  private pendingDrawStackCount = 0;
  private activeColor: NormalColor | null = null;
  private previousActiveColor: NormalColor | null = null;
  private phase: PublicGameState['phase'] = 'turn';
  private wia: WiaState | null = null;
  private varChallenge: VarChallenge | null = null;
  private noUEffect: NoUEffect | null = null;
  private jumpIn: JumpInChallenge | null = null;
  private pendingAdvanceSteps = 1;
  private hasDrawnThisTurn = false;
  private winnerId: string | null = null;
  private lastPlayedBy: string | null = null;
  private previousPlayedBy: string | null = null;
  private wiaOutcome: WiaOutcome | null = null;
  private lastEvent: string;
  private version = 1;
  private deckPackCount = 0;

  constructor(roomId: string, hostId: string, hostName: string, settings: Partial<GameSettings>, background = DEFAULT_BACKGROUND, hostAvatar?: string) {
    this.roomId = roomId;
    this.hostId = hostId;
    this.settings = cleanSettings(settings);
    this.background = cleanBackground(background);
    this.lastEvent = `${hostName} opened the room.`;
    this.addPlayer(hostId, hostName, true, hostAvatar);
  }

  getHand(playerId: string): Card[] {
    return [...(this.hands[playerId] ?? [])];
  }

  hasPlayer(playerId: string): boolean {
    return this.players.has(playerId);
  }

  promoteHost(newHostId: string): boolean {
    if (this.hostId === newHostId) return false;
    const player = this.players.get(newHostId);
    if (!player) return false;
    this.hostId = newHostId;
    this.touch(`${player.name} is now the room host.`);
    return true;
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
      pendingDrawStackCount: this.pendingDrawStackCount,
      activeColor: this.activeColor,
      previousActiveColor: this.previousActiveColor,
      phase: this.phase,
      wia: this.wia ? { ...this.wia } : null,
      varChallenge: this.varChallenge ? { ...this.varChallenge } : null,
      noUEffect: this.noUEffect ? { ...this.noUEffect, card: { ...this.noUEffect.card } } : null,
      jumpIn: this.jumpIn ? { ...this.jumpIn, card: { ...this.jumpIn.card }, eligiblePlayerIds: [...this.jumpIn.eligiblePlayerIds] } : null,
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

  static restore(saved: PersistedEngineState, connectedIds?: ReadonlySet<string>): GameEngine {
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
          ...(cleanAvatar(player.avatar) ? { avatar: cleanAvatar(player.avatar) } : {}),
          connected: connectedIds ? connectedIds.has(player.id) : player.id === saved.hostId,
          joinedAt: Number(player.joinedAt) || Date.now(),
        },
      ]),
    );
    engine.turnOrder = Array.isArray(saved.turnOrder)
      ? [...new Set(saved.turnOrder.filter(id => engine.players.has(id)))]
      : [];
    engine.hands = {};
    for (const [id, cards] of Object.entries(saved.hands ?? {})) {
      engine.hands[id] = Array.isArray(cards) ? cards.map(card => ({ ...card })) : [];
    }
    for (const id of engine.players.keys()) {
      if (!Array.isArray(engine.hands[id])) engine.hands[id] = [];
    }
    engine.deck = Array.isArray(saved.deck) ? saved.deck.map(card => ({ ...card })) : [];
    engine.discard = Array.isArray(saved.discard) ? saved.discard.map(card => ({ ...card })) : [];
    engine.settings = cleanSettings(saved.settings);
    engine.background = cleanBackground(saved.background);
    engine.status = saved.status === 'playing' || saved.status === 'finished' ? saved.status : 'lobby';
    engine.direction = saved.direction === -1 ? -1 : 1;
    engine.turnIndex = Math.max(0, Math.min(Math.max(0, engine.turnOrder.length - 1), Number(saved.turnIndex) || 0));
    engine.pendingDraw = Math.max(0, Number(saved.pendingDraw) || 0);
    engine.pendingDrawStackCount = Math.max(
      0,
      saved.pendingDrawStackCount !== undefined
        ? Number(saved.pendingDrawStackCount) || 0
        : engine.pendingDraw > 0 ? 1 : 0,
    );
    engine.activeColor = isNormalColor(saved.activeColor) ? saved.activeColor : null;
    engine.previousActiveColor = isNormalColor(saved.previousActiveColor) ? saved.previousActiveColor : null;
    engine.varChallenge = saved.varChallenge ? { ...saved.varChallenge } : null;
    engine.noUEffect = saved.noUEffect ? { ...saved.noUEffect, card: { ...saved.noUEffect.card } } : null;
    engine.jumpIn = saved.jumpIn
      ? { ...saved.jumpIn, card: { ...saved.jumpIn.card }, eligiblePlayerIds: [...saved.jumpIn.eligiblePlayerIds] }
      : null;
    engine.phase =
      saved.phase === 'wia' && saved.wia
        ? 'wia'
        : saved.phase === 'var' && engine.varChallenge
          ? 'var'
          : saved.phase === 'nou' && engine.noUEffect
            ? 'nou'
            : saved.phase === 'jumpin' && engine.jumpIn
              ? 'jumpin'
              : 'turn';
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

  addPlayer(playerId: string, name: string, connected = true, avatar?: string): boolean {
    const safeName = name.trim().slice(0, 18) || 'Player';
    const safeAvatar = cleanAvatar(avatar);
    const existing = this.players.get(playerId);
    if (existing) {
      existing.name = safeName;
      existing.connected = connected;
      if (avatar !== undefined) existing.avatar = safeAvatar;
      this.touch(`${safeName} reconnected.`);
      return false;
    }

    const player: InternalPlayer = {
      id: playerId,
      name: safeName,
      ...(safeAvatar ? { avatar: safeAvatar } : {}),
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

  updateAvatar(actorId: string, avatar: string): string | null {
    const player = this.players.get(actorId);
    if (!player) return 'Player not found.';
    const trimmed = String(avatar ?? '').trim();
    if (!trimmed) {
      delete player.avatar;
      this.touch(`${player.name} cleared their avatar.`);
      return null;
    }
    const safe = cleanAvatar(trimmed);
    if (!safe) return 'Use a valid http:// or https:// image URL, or a smaller local image.';
    player.avatar = safe;
    this.touch(`${player.name} updated their avatar.`);
    return null;
  }

  start(actorId: string): string | null {
    if (actorId !== this.hostId) return 'Only the room creator can start the game.';
    if (this.status !== 'lobby') return 'This game has already started.';
    const activePlayers = [...this.players.values()].filter(player => player.connected);
    if (activePlayers.length < 2) return 'At least two players are needed to start.';
    if (activePlayers.length > 20) return 'This room is limited to 20 players.';

    this.turnOrder = [...new Set(activePlayers.map(player => player.id))];
    this.turnIndex = 0;
    this.direction = 1;
    this.pendingDraw = 0;
    this.pendingDrawStackCount = 0;
    this.activeColor = null;
    this.previousActiveColor = null;
    this.phase = 'turn';
    this.wia = null;
    this.varChallenge = null;
    this.noUEffect = null;
    this.jumpIn = null;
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
    const flushed = this.flushExpiredPhases();
    const withFlushed = (mutation: EngineMutation): EngineMutation => ({
      ...mutation,
      changedHands: [...new Set([...flushed.changedHands, ...mutation.changedHands])],
    });
    const fail = (error: string): EngineMutation => withFlushed({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (!this.players.has(actorId)) return fail('You are not listed in this room. Rejoin using the room invite.');

    switch (intent.type) {
      case 'START_GAME': {
        const error = this.start(actorId);
        return error ? fail(error) : withFlushed({ result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...this.turnOrder], wiaStarted: false });
      }
      case 'SET_RULES': {
        const error = this.updateSettings(actorId, intent.settings);
        return error ? fail(error) : withFlushed({ result: { ok: true }, changedHands: [], wiaStarted: false });
      }
      case 'SET_BACKGROUND': {
        const error = this.updateBackground(actorId, intent.background);
        return error ? fail(error) : withFlushed({ result: { ok: true }, changedHands: [], wiaStarted: false });
      }
      case 'SET_AVATAR': {
        const error = this.updateAvatar(actorId, intent.avatar);
        return error ? fail(error) : withFlushed({ result: { ok: true }, changedHands: [], wiaStarted: false });
      }
      case 'TRANSFER_HOST': {
        if (actorId !== this.hostId) return fail('Only the room host can transfer host.');
        if (!this.players.has(intent.targetId) || !this.players.get(intent.targetId)?.connected) {
          return fail('Choose a connected player to become host.');
        }
        this.promoteHost(intent.targetId);
        return withFlushed({ result: { ok: true }, changedHands: [], wiaStarted: false });
      }
      case 'PLAY_CARD':
        return withFlushed(this.playCard(actorId, intent.cardId, intent.chosenColor, intent.swapTargetId));
      case 'DRAW_CARDS':
        return withFlushed(this.drawCards(actorId));
      case 'END_TURN':
        return withFlushed(this.endTurn(actorId));
      case 'WIA_PRESS':
        return withFlushed(this.resolveWia(actorId, 'call'));
      case 'WIA_CATCH':
        return withFlushed(this.resolveWia(actorId, 'catch'));
      case 'VAR_CHALLENGE':
        return withFlushed(this.startVarChallenge(actorId));
      case 'JUMP_IN':
        return withFlushed(this.resolveJumpInPlay(actorId, intent.cardId));
      case 'RESET_ROUND': {
        if (actorId !== this.hostId) return fail('Only the room creator can reset the round.');
        this.status = 'lobby';
        this.phase = 'turn';
        this.wia = null;
        this.varChallenge = null;
        this.noUEffect = null;
        this.jumpIn = null;
        this.wiaOutcome = null;
        this.pendingDraw = 0;
        this.pendingDrawStackCount = 0;
        this.winnerId = null;
        this.lastPlayedBy = null;
        this.previousPlayedBy = null;
        this.deck = [];
        this.discard = [];
        this.turnIndex = 0;
        this.turnOrder = [...this.players.values()].filter(player => player.connected).map(player => player.id);
        for (const id of this.players.keys()) this.hands[id] = [];
        this.touch('The room is ready for another round.');
        return withFlushed({ result: { ok: true }, changedHands: [...this.players.keys()], wiaStarted: false });
      }
      default:
        return fail('That action is not supported.');
    }
  }

  flushExpiredPhases(): { flushed: boolean; changedHands: string[] } {
    if (this.status !== 'playing') return { flushed: false, changedHands: [] };
    const now = Date.now();
    if (this.phase === 'wia') {
      if (!this.wia) {
        this.phase = 'turn';
        this.advanceTurn(this.pendingAdvanceSteps || 1);
        this.touch('Wia challenge cleared.');
        return { flushed: true, changedHands: [] };
      }
      if (now >= this.wia.deadline) {
        const res = this.resolveWiaTimeout();
        return { flushed: res.result.ok, changedHands: res.changedHands };
      }
    } else if (this.phase === 'var') {
      if (!this.varChallenge) {
        this.phase = 'turn';
        this.touch('VAR review cleared.');
        return { flushed: true, changedHands: [] };
      }
      if (now >= this.varChallenge.resolveAt) {
        const res = this.resolveVarTimeout();
        return { flushed: res.result.ok, changedHands: res.changedHands };
      }
    } else if (this.phase === 'nou') {
      if (!this.noUEffect) {
        this.phase = 'turn';
        this.touch('No U effect cleared.');
        return { flushed: true, changedHands: [] };
      }
      if (now >= this.noUEffect.resolveAt) {
        const res = this.resolveNoUTimeout();
        return { flushed: res.result.ok, changedHands: res.changedHands };
      }
    } else if (this.phase === 'jumpin') {
      if (!this.jumpIn) {
        this.phase = 'turn';
        this.advanceTurn(this.pendingAdvanceSteps || 1);
        this.touch('Jump In window closed.');
        return { flushed: true, changedHands: [] };
      }
      if (now >= this.jumpIn.deadline) {
        const res = this.resolveJumpInTimeout();
        return { flushed: res.result.ok, changedHands: res.changedHands };
      }
    }
    return { flushed: false, changedHands: [] };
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

  resolveVarTimeout(): EngineMutation {
    if (this.phase !== 'var' || !this.varChallenge || Date.now() < this.varChallenge.resolveAt) {
      return { result: { ok: false, error: 'VAR review is still in progress.' }, changedHands: [], wiaStarted: false };
    }
    const challenge = this.varChallenge;
    this.varChallenge = null;
    this.phase = 'turn';
    this.pendingDraw = 0;
    this.pendingDrawStackCount = 0;

    if (challenge.hasPlayable) {
      this.drawIntoHand(challenge.targetId, challenge.penalty);
      this.advanceTurn(1);
      this.touch(`VAR CONFIRMED! ${challenge.targetName} had a playable card and drew ${challenge.penalty}.`);
      return { result: { ok: true }, changedHands: [challenge.targetId], wiaStarted: false };
    }

    const totalPenalty = challenge.penalty + 2;
    this.drawIntoHand(challenge.challengerId, totalPenalty);
    this.advanceTurn(1);
    this.touch(`VAR DENIED! ${challenge.challengerName} drew ${totalPenalty} (${challenge.penalty}+2) and ended their turn.`);
    return { result: { ok: true }, changedHands: [challenge.challengerId], wiaStarted: false };
  }

  resolveNoUTimeout(): EngineMutation {
    if (this.phase !== 'nou' || !this.noUEffect || Date.now() < this.noUEffect.resolveAt) {
      return { result: { ok: false, error: 'No U animation is still playing.' }, changedHands: [], wiaStarted: false };
    }
    const effect = this.noUEffect;
    this.noUEffect = null;
    this.phase = 'turn';
    this.pendingDraw = 0;
    this.pendingDrawStackCount = 0;
    this.drawIntoHand(effect.targetId, effect.penalty);
    this.advanceTurn(1);
    this.touch(`NO U! ${effect.targetName} drew ${effect.penalty} card${effect.penalty === 1 ? '' : 's'}!`);
    return { result: { ok: true }, changedHands: [effect.targetId], wiaStarted: false };
  }

  resolveJumpInTimeout(): EngineMutation {
    if (this.phase !== 'jumpin') {
      return { result: { ok: false, error: 'Jump In window is not active.' }, changedHands: [], wiaStarted: false };
    }
    if (!this.jumpIn) {
      this.phase = 'turn';
      this.advanceTurn(this.pendingAdvanceSteps || 1);
      this.touch('Jump In window closed.');
      return { result: { ok: true }, changedHands: [], wiaStarted: false };
    }
    if (Date.now() < this.jumpIn.deadline) {
      return { result: { ok: false, error: 'Jump In window is still open.' }, changedHands: [], wiaStarted: false };
    }
    const steps = this.jumpIn.advanceSteps;
    this.jumpIn = null;
    this.phase = 'turn';
    this.advanceTurn(steps);
    this.touch('Jump In window closed.');
    return { result: { ok: true }, changedHands: [], wiaStarted: false };
  }

  private resolveJumpInPlay(actorId: string, cardId: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'jumpin' || !this.jumpIn) return fail('The Jump In window has closed.');
    if (Date.now() > this.jumpIn.deadline) {
      const timeout = this.resolveJumpInTimeout();
      return { ...timeout, result: { ok: false, error: 'Too late — the Jump In window closed.' } };
    }
    if (!this.jumpIn.eligiblePlayerIds.includes(actorId)) {
      return fail('You do not have an identical card to Jump In.');
    }

    const hand = this.hands[actorId] ?? [];
    const cardIndex = hand.findIndex(c => c.id === cardId);
    if (cardIndex < 0) return fail('That card is not in your hand.');
    const card = hand[cardIndex];
    const top = this.discard.at(-1);
    if (!top || !isNumber(card) || !isNumber(top) || card.color !== top.color || card.face !== top.face) {
      return fail('Only an identical color and number card can Jump In.');
    }

    this.jumpIn = null;
    this.phase = 'turn';
    const jumpIndex = this.turnOrder.indexOf(actorId);
    if (jumpIndex >= 0) this.turnIndex = jumpIndex;

    this.previousActiveColor = this.activeColor;
    hand.splice(cardIndex, 1);
    this.discard.push(card);
    this.previousPlayedBy = this.lastPlayedBy;
    this.lastPlayedBy = actorId;
    this.activeColor = card.color as NormalColor;

    const changedHands = new Set<string>([actorId]);
    const playerName = this.players.get(actorId)?.name ?? 'A player';

    // Handle 0 rotate if Handswap includes 0
    const rotateOn0 = (this.settings.handSwap === 'only-0' || this.settings.handSwap === 'both') && card.face === '0';
    if (rotateOn0 && this.turnOrder.length > 1) {
      const activeIds = [...new Set(this.turnOrder.filter(id => this.players.has(id)))];
      if (activeIds.length > 1) {
        const snapshotHands = activeIds.map(id => [...(this.hands[id] ?? [])]);
        for (let i = 0; i < activeIds.length; i += 1) {
          const destIndex = (i + this.direction + activeIds.length) % activeIds.length;
          const destId = activeIds[destIndex];
          this.hands[destId] = snapshotHands[i];
          changedHands.add(destId);
        }
      }
    }

    this.touch(`${playerName} jumped in with ${describeCard(card)}${rotateOn0 ? ' and rotated all hands' : ''}!`);

    const remainingCount = this.hands[actorId]?.length ?? 0;
    if (remainingCount === 0) {
      this.status = 'finished';
      this.winnerId = actorId;
      this.phase = 'turn';
      this.wia = null;
      this.touch(`${playerName} won the round!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: false };
    }
    if (remainingCount === 1) {
      this.phase = 'wia';
      this.wia = { playerId: actorId, deadline: Date.now() + this.settings.wiaSeconds * 1000, advanceSteps: 1 };
      this.pendingAdvanceSteps = 1;
      this.touch(`${playerName} has one card left — call Wia!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: true };
    }

    this.advanceTurn(1);
    return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: false };
  }

  publicState(): PublicGameState {
    const players: PublicPlayer[] = [...this.players.values()].map(player => ({
      id: player.id,
      name: player.name,
      ...(player.avatar ? { avatar: player.avatar } : {}),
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
      pendingDrawStackCount: this.pendingDrawStackCount,
      drawPileCount: this.deck.length,
      discardPileCount: this.discard.length,
      phase: this.phase,
      wia: this.wia ? { playerId: this.wia.playerId, deadline: this.wia.deadline } : null,
      wiaOutcome: this.wiaOutcome ? { ...this.wiaOutcome } : null,
      varChallenge: this.varChallenge ? { ...this.varChallenge } : null,
      noUEffect: this.noUEffect ? { ...this.noUEffect, card: { ...this.noUEffect.card } } : null,
      jumpIn: this.jumpIn ? { ...this.jumpIn, card: { ...this.jumpIn.card }, eligiblePlayerIds: [...this.jumpIn.eligiblePlayerIds] } : null,
      winnerId: this.winnerId,
      hasDrawnThisTurn: this.hasDrawnThisTurn,
      lastEvent: this.lastEvent,
      version: this.version,
    };
  }

  private canJumpInWith(card: Card): boolean {
    if (!this.settings.jumpIn || this.pendingDraw > 0 || this.phase !== 'turn') return false;
    const top = this.discard.at(-1);
    if (!top || !isNumber(card) || !isNumber(top)) return false;
    return card.color === top.color && card.face === top.face;
  }

  private playCard(actorId: string, cardId: string, chosenColor?: NormalColor, swapTargetId?: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the current action finishes.');

    const hand = this.hands[actorId] ?? [];
    const cardIndex = hand.findIndex(card => card.id === cardId);
    if (cardIndex < 0) return fail('That card is not in your hand.');
    const card = hand[cardIndex];
    const isMyTurn = this.currentPlayerId() === actorId;
    const isJumpIn = !isMyTurn && this.canJumpInWith(card);

    if (!isMyTurn && !isJumpIn) {
      return fail('It is not your turn.');
    }

    if ((card.face === 'wild' || card.face === 'wild4') && !isNormalColor(chosenColor)) {
      return fail('Choose a color before playing a wild card.');
    }
    if (hand.length === 1 && !this.isLastCardAllowed(card)) {
      const required = this.settings.lastCard === 'number' ? 'a number card' : 'a utility card';
      return fail(`Your final card must be ${required}.`);
    }

    // No U (reverse) can bounce a pending stacked plus penalty back to the last player who stacked!
    const isNoUBounce = this.pendingDraw > 0 && card.face === 'reverse' && Boolean(this.lastPlayedBy) && this.lastPlayedBy !== actorId;

    if (this.pendingDraw > 0) {
      if (!isNoUBounce && !this.canStack(card, chosenColor)) {
        return fail('Play a compatible +2 / +4, a No U card, or draw the pending cards.');
      }
    } else if (!isJumpIn && !this.canPlayNormally(card)) {
      return fail('Match the active color or top card, or play a wild card.');
    }

    // Validate optional Handswap target for 7 when enabled and player won't win immediately.
    const canSwap7 = (this.settings.handSwap === 'only-7' || this.settings.handSwap === 'both') && card.face === '7' && hand.length > 1;
    const validSwapTarget = canSwap7 && swapTargetId && swapTargetId !== actorId && this.players.has(swapTargetId)
      ? swapTargetId
      : null;

    if (isJumpIn) {
      const jumpIndex = this.turnOrder.indexOf(actorId);
      if (jumpIndex >= 0) this.turnIndex = jumpIndex;
    }

    const previousTurnIndex = this.turnIndex;
    const wasStacking = this.pendingDraw > 0;
    const bouncedTargetId = isNoUBounce ? this.lastPlayedBy! : null;
    const bouncedPenalty = isNoUBounce ? this.pendingDraw : 0;

    this.previousActiveColor = this.activeColor;
    hand.splice(cardIndex, 1);
    this.discard.push(card);
    this.previousPlayedBy = this.lastPlayedBy;
    this.lastPlayedBy = actorId;
    this.activeColor = (card.face === 'wild' || card.face === 'wild4')
      ? chosenColor!
      : card.color as NormalColor;

    const changedHands = new Set<string>([actorId]);
    const playerName = this.players.get(actorId)?.name ?? 'A player';

    // Handle No U stack bounce (2-second dramatic animation, then target draws & ends turn).
    if (isNoUBounce && bouncedTargetId) {
      this.direction = this.direction === 1 ? -1 : 1;
      const targetName = this.players.get(bouncedTargetId)?.name ?? 'Player';
      const now = Date.now();
      this.phase = 'nou';
      this.noUEffect = {
        actorId,
        actorName: playerName,
        targetId: bouncedTargetId,
        targetName,
        card: { ...card },
        penalty: bouncedPenalty,
        startedAt: now,
        resolveAt: now + 2_000,
      };
      this.touch(`${playerName} played NO U! Bouncing +${bouncedPenalty} back to ${targetName}!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: false, timedPhase: 'nou' };
    }

    // Handle Handswap on 7 (swap with chosen player)
    if (validSwapTarget) {
      const myHand = this.hands[actorId] ?? [];
      const targetHand = this.hands[validSwapTarget] ?? [];
      this.hands[actorId] = targetHand;
      this.hands[validSwapTarget] = myHand;
      changedHands.add(validSwapTarget);
    }

    // Handle Handswap on 0 (rotate all connected hands around the table in current direction)
    const rotateOn0 = (this.settings.handSwap === 'only-0' || this.settings.handSwap === 'both') && card.face === '0';
    if (rotateOn0 && this.turnOrder.length > 1) {
      const activeIds = [...new Set(this.turnOrder.filter(id => this.players.has(id)))];
      if (activeIds.length > 1) {
        const snapshotHands = activeIds.map(id => [...(this.hands[id] ?? [])]);
        for (let i = 0; i < activeIds.length; i += 1) {
          const destIndex = (i + this.direction + activeIds.length) % activeIds.length;
          const destId = activeIds[destIndex];
          this.hands[destId] = snapshotHands[i];
          changedHands.add(destId);
        }
      }
    }

    let advanceSteps = 1;
    if (card.face === 'draw2') {
      this.pendingDraw += 2;
      this.pendingDrawStackCount += 1;
    }
    if (card.face === 'wild4') {
      this.pendingDraw += 4;
      this.pendingDrawStackCount += 1;
    }
    if (!wasStacking && card.face === 'skip') advanceSteps = 2;
    if (!wasStacking && card.face === 'reverse') {
      this.direction = this.direction === 1 ? -1 : 1;
      advanceSteps = this.turnOrder.length === 2 ? 2 : 1;
    }

    const extraNote = validSwapTarget
      ? ` and swapped hands with ${this.players.get(validSwapTarget)?.name ?? 'a player'}`
      : rotateOn0
        ? ' and rotated all hands'
        : '';
    this.touch(`${playerName}${isJumpIn ? ' jumped in with' : ' played'} ${describeCard(card)}${extraNote}.`);

    const remainingCount = this.hands[actorId]?.length ?? 0;
    if (remainingCount === 0) {
      this.status = 'finished';
      this.winnerId = actorId;
      this.phase = 'turn';
      this.wia = null;
      this.touch(`${playerName} won the round!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: false };
    }

    if (remainingCount === 1) {
      this.phase = 'wia';
      this.wia = { playerId: actorId, deadline: Date.now() + this.settings.wiaSeconds * 1000, advanceSteps };
      this.pendingAdvanceSteps = advanceSteps;
      this.turnIndex = previousTurnIndex;
      this.touch(`${playerName} has one card left — call Wia!`);
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: true };
    }

    // If Jump In is enabled and this was a number card with no pending draw, check if any other
    // connected player holds an identical color-and-number card and open a 1-second QTE window.
    if (this.settings.jumpIn && this.pendingDraw === 0 && isNumber(card)) {
      const eligiblePlayerIds = this.turnOrder.filter(id => {
        if (id === actorId) return false;
        if (!this.players.get(id)?.connected) return false;
        const otherHand = this.hands[id] ?? [];
        return otherHand.some(c => isNumber(c) && c.color === card.color && c.face === card.face);
      });
      if (eligiblePlayerIds.length > 0) {
        const now = Date.now();
        this.phase = 'jumpin';
        this.jumpIn = {
          playedBy: actorId,
          card: { ...card },
          eligiblePlayerIds,
          startedAt: now,
          deadline: now + 1_000,
          advanceSteps,
        };
        this.touch(`${playerName} played ${describeCard(card)} — Jump In open!`);
        return {
          result: { ok: true, hand: this.getHand(actorId) },
          changedHands: [...changedHands],
          wiaStarted: false,
          timedPhase: 'jumpin',
        };
      }
    }

    this.advanceTurn(advanceSteps);
    return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [...changedHands], wiaStarted: false };
  }

  private startVarChallenge(actorId: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (!this.settings.varRule) return fail('VAR rule is not enabled.');
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the current action finishes.');
    if (this.currentPlayerId() !== actorId) return fail('It is not your turn.');
    if (this.pendingDraw <= 0) return fail('You can only call VAR when facing a draw penalty.');
    if (this.pendingDrawStackCount !== 1) return fail('VAR is only allowed on the first +2 / +4 — it is disabled once stacked.');
    const targetId = this.lastPlayedBy;
    if (!targetId || targetId === actorId || !this.players.has(targetId)) {
      return fail('No player to challenge with VAR.');
    }

    const prevCard = this.discard.length >= 2 ? this.discard[this.discard.length - 2] : null;
    const prevColor = this.previousActiveColor ?? (prevCard && prevCard.color !== 'wild' ? prevCard.color as NormalColor : null);
    const targetHand = this.hands[targetId] ?? [];
    // Check if the player who just played the +2 / +4 (targetId = lastPlayedBy) had ANY other
    // playable card against the previously played card/color (excluding +2 / +4 plus cards).
    const hasPlayable = targetHand.some(card => {
      if (card.face === 'draw2' || card.face === 'wild4') return false;
      if (card.face === 'wild') return true;
      if (!prevCard || !prevColor) return true;
      return card.color === prevColor || card.face === prevCard.face;
    });

    const againstLabel = prevCard
      ? prevCard.color === 'wild' && prevColor
        ? `${describeCard(prevCard)} (${prevColor})`
        : describeCard(prevCard)
      : (prevColor ?? 'last card');

    const challengerName = this.players.get(actorId)?.name ?? 'Player';
    const targetName = this.players.get(targetId)?.name ?? 'Player';
    const now = Date.now();
    this.phase = 'var';
    this.varChallenge = {
      challengerId: actorId,
      challengerName,
      targetId,
      targetName,
      againstLabel,
      hasPlayable,
      penalty: this.pendingDraw,
      startedAt: now,
      resolveAt: now + 5_000, // 1s VAR call + 2s shuffle + 2s result reveal
    };
    this.touch(`${challengerName} called VAR on ${targetName}! Checking ${targetName}'s hand vs ${againstLabel}.`);
    return { result: { ok: true }, changedHands: [], wiaStarted: false, timedPhase: 'var' };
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
      this.pendingDrawStackCount = 0;
      const drawnCount = this.drawIntoHand(actorId, count, this.settings.restockDraw !== false);
      this.hasDrawnThisTurn = true;
      this.touch(
        drawnCount < count
          ? `${name} drew ${drawnCount} card${drawnCount === 1 ? '' : 's'} (pile ran out — restocks next turn).`
          : `${name} drew ${drawnCount} card${drawnCount === 1 ? '' : 's'} and kept their turn.`,
      );
      return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
    }

    if (this.hasDrawnThisTurn) {
      return fail('You have already drawn this turn. Play a card or end your turn.');
    }

    let drawn = 0;
    const allowRestock = this.settings.restockDraw !== false;
    if (this.settings.drawMode === 'draw-1') {
      drawn = this.drawIntoHand(actorId, 1, allowRestock);
      this.touch(
        drawn > 0
          ? `${name} drew 1 card and kept their turn.`
          : `${name} could not draw — the pile is empty until next turn.`,
      );
    } else {
      const hand = (this.hands[actorId] ??= []);
      const maxDraw = 60;
      let ranOut = false;
      while (drawn < maxDraw) {
        if (allowRestock) {
          this.ensureDeck(1);
        } else if (this.deck.length === 0) {
          ranOut = true;
          break;
        }
        const card = this.deck.pop();
        if (!card) {
          ranOut = true;
          break;
        }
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
      this.touch(
        ranOut
          ? `${name} drew ${drawn} card${drawn === 1 ? '' : 's'} — pile ran out (restocks next turn).`
          : `${name} drew ${drawn} card${drawn === 1 ? '' : 's'} ${reason} and kept their turn.`,
      );
    }

    this.hasDrawnThisTurn = true;
    return { result: { ok: true, hand: this.getHand(actorId) }, changedHands: [actorId], wiaStarted: false };
  }

  private endTurn(actorId: string): EngineMutation {
    const fail = (error: string): EngineMutation => ({ result: { ok: false, error }, changedHands: [], wiaStarted: false });
    if (this.status !== 'playing') return fail('The game has not started.');
    if (this.phase !== 'turn') return fail('Wait until the current action finishes.');
    if (this.currentPlayerId() !== actorId) return fail('It is not your turn.');
    if (this.pendingDraw > 0) return fail(`You must draw ${this.pendingDraw} cards or stack a draw card first.`);
    if (!this.hasDrawnThisTurn) return fail('Draw or play a card before ending your turn.');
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
    // Restock empty pile at the start of the next player's turn (covers restockDraw = false).
    if (this.deck.length === 0) {
      this.ensureDeck(1);
    }
  }

  private drawIntoHand(playerId: string, amount: number, allowRestock = this.settings.restockDraw !== false): number {
    let drawn = 0;
    for (let i = 0; i < amount; i += 1) {
      if (allowRestock) {
        this.ensureDeck(1);
      } else if (this.deck.length === 0) {
        break;
      }
      const card = this.deck.pop();
      if (!card) break;
      (this.hands[playerId] ??= []).push(card);
      drawn += 1;
    }
    return drawn;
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
