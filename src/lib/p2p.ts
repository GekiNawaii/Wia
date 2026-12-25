import { joinRoom, roles, scale } from 'trystero';
import { DEFAULT_BACKGROUND, DEFAULT_SETTINGS, GameEngine } from '../game/engine';
import type {
  ActionResult,
  Card,
  GameSettings,
  PlayerIntent,
  PlayerProfile,
  PublicGameState,
  RoomBackground,
  SnapshotResponse,
} from '../types';

// Replace this with a stable identifier tied to your app/domain before publishing.
// It is a namespace for public signaling, not a server address or API key.
const APP_ID = 'wia-card-party/antigravity-starter-v1';
export const MAX_PLAYERS = 20;
const MAX_DIRECT_PEERS = 6;
const SNAPSHOT_TIMEOUT_MS = 12_000;

export interface GameStoreSnapshot {
  connected: boolean;
  connecting: boolean;
  isHost: boolean;
  userId: string;
  hostId: string;
  roomId: string;
  playerName: string;
  game: PublicGameState | null;
  hand: Card[];
  notice: string;
  networkNote: string;
}

const initialSnapshot: GameStoreSnapshot = {
  connected: false,
  connecting: false,
  isHost: false,
  userId: '',
  hostId: '',
  roomId: '',
  playerName: '',
  game: null,
  hand: [],
  notice: '',
  networkNote: '',
};

type Listener = () => void;
type TrysteroRoom = any;
type TrysteroAction = any;
type TrysteroState = any;
type TrysteroUserState = any;

function randomRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

export function extractRoomId(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  try {
    if (/^https?:\/\//i.test(value)) {
      const url = new URL(value);
      const fragment = url.hash.replace(/^#/, '');
      const query = url.searchParams.get('room');
      return decodeURIComponent(fragment || query || '');
    }
  } catch {
    // It may be a copied raw room id instead of a URL.
  }
  return decodeURIComponent(value.replace(/^#/, '').trim());
}

function roomSlug(roomId: string): string {
  return roomId.split('~')[0]?.toUpperCase() || '------';
}

function hostIdFromRoomId(roomId: string): string {
  const separator = roomId.lastIndexOf('~');
  return separator >= 0 ? roomId.slice(separator + 1) : '';
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms));
}

export class WiaP2PStore {
  private listeners = new Set<Listener>();
  private snapshot: GameStoreSnapshot = initialSnapshot;
  private room: TrysteroRoom | null = null;
  private gameState: TrysteroState | null = null;
  private profileState: TrysteroUserState | null = null;
  private intentAction: TrysteroAction | null = null;
  private snapshotAction: TrysteroAction | null = null;
  private privateHandAction: TrysteroAction | null = null;
  private engine: GameEngine | null = null;
  private wiaTimer: number | null = null;
  private leaveRequested = false;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private update(patch: Partial<GameStoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach(listener => listener());
  }

  private setNotice(notice: string): void {
    this.update({ notice });
  }

  private roomConfig(host: boolean): Record<string, unknown> {
    return {
      appId: APP_ID,
      maxUsers: MAX_PLAYERS,
      use: [scale({ maxDirectPeers: MAX_DIRECT_PEERS }), host ? roles({ selfAsAdmin: true }) : roles()],
    };
  }

  async createRoom(
    playerName: string,
    settings: GameSettings = DEFAULT_SETTINGS,
    background: RoomBackground = DEFAULT_BACKGROUND,
  ): Promise<string> {
    await this.leave(false);
    this.update({ connecting: true, notice: 'Opening your room…', playerName: playerName.trim() || 'Player' });
    const baseCode = randomRoomCode();
    const room = joinRoom(this.roomConfig(true) as any, baseCode) as TrysteroRoom;
    this.room = room;
    this.leaveRequested = false;

    try {
      await room.ready;
      const self = await room.getSelf();
      const fullRoomId = String(self.roomId);
      const userId = String(self.userId);
      const displayCode = roomSlug(fullRoomId);
      this.engine = new GameEngine(displayCode, userId, playerName, settings, background);
      this.installSharedChannels(room, fullRoomId, userId, true);
      this.profileState.set({ name: playerName.trim().slice(0, 18) || 'Player', joinedAt: Date.now() });
      this.publish();
      this.update({
        connected: true,
        connecting: false,
        isHost: true,
        userId,
        hostId: userId,
        roomId: fullRoomId,
        playerName: playerName.trim() || 'Player',
        hand: this.engine.getHand(userId),
        notice: '',
        networkNote: 'Peer-to-peer room ready. Keep this tab open while hosting.',
      });
      return fullRoomId;
    } catch (error) {
      await this.leave(false);
      throw error;
    }
  }

  async joinRoom(rawRoomId: string, playerName: string): Promise<void> {
    const fullRoomId = extractRoomId(rawRoomId);
    const hostId = hostIdFromRoomId(fullRoomId);
    if (!fullRoomId || !hostId) {
      throw new Error('Paste the full Wia invite link. A short display code alone cannot locate a host without a room registry.');
    }

    await this.leave(false);
    this.update({ connecting: true, notice: 'Finding the room…', playerName: playerName.trim() || 'Player' });
    const room = joinRoom(this.roomConfig(false) as any, fullRoomId) as TrysteroRoom;
    this.room = room;
    this.leaveRequested = false;

    try {
      await room.ready;
      const self = await room.getSelf();
      const userId = String(self.userId);
      this.installSharedChannels(room, fullRoomId, userId, false);
      this.profileState.set({ name: playerName.trim().slice(0, 18) || 'Player', joinedAt: Date.now() });
      this.update({
        connecting: true,
        isHost: false,
        userId,
        hostId,
        roomId: fullRoomId,
        playerName: playerName.trim() || 'Player',
        networkNote: 'Connecting directly to the room…',
      });

      let result: SnapshotResponse | null = null;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          result = await this.snapshotAction.request(
            { name: playerName.trim() || 'Player' },
            { target: hostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
          ) as SnapshotResponse;
          if (result?.game) break;
        } catch (error) {
          lastError = error;
          if (attempt < 2) await delay(900 + attempt * 500);
        }
      }
      if (!result?.game) {
        throw new Error(lastError instanceof Error ? lastError.message : 'Could not reach the room creator. Check the invite link and try again.');
      }

      this.update({
        connected: true,
        connecting: false,
        game: result.game,
        hand: result.hand ?? [],
        notice: '',
        networkNote: 'Connected peer-to-peer.',
      });
    } catch (error) {
      await this.leave(false);
      throw error;
    }
  }

  private installSharedChannels(room: TrysteroRoom, fullRoomId: string, userId: string, isHost: boolean): void {
    this.gameState = room.makeState('game', null, { roles: ['admin'], maxBytes: 14_000 });
    this.profileState = room.makeUserState('profile', { name: 'Player', joinedAt: Date.now() }, { maxBytes: 512 });
    this.intentAction = room.makeAction('intent', { kind: 'request' });
    this.snapshotAction = room.makeAction('snapshot', { kind: 'request' });
    this.privateHandAction = room.makeAction('private-hand');

    this.gameState.onChange((game: PublicGameState | null) => {
      if (game) this.update({ game });
    }, { replay: true });

    this.privateHandAction.onMessage((payload: { hand?: Card[] }) => {
      if (Array.isArray(payload?.hand)) this.update({ hand: payload.hand });
    });

    room.onError((error: { code?: string; message?: string }) => {
      if (error?.code === 'room-full') {
        this.setNotice(`This room has reached its ${MAX_PLAYERS}-player limit.`);
      } else if (error?.code === 'peer-connect-failed') {
        this.update({
          networkNote: 'A direct path failed on this network. Try switching between Wi-Fi and mobile data; some networks need a TURN relay.',
        });
      } else if (error?.code === 'banned') {
        this.setNotice('You can no longer join this room.');
      } else if (error?.message) {
        this.setNotice(error.message);
      }
    });

    room.onUserLeave(({ userId: departedId }: { userId: string }) => {
      if (isHost) {
        this.engine?.setConnected(departedId, false);
        this.publish();
      }
      if (departedId === this.snapshot.hostId || departedId === hostIdFromRoomId(fullRoomId)) {
        this.update({ connected: false, networkNote: 'The room creator disconnected. The game cannot continue without their browser tab.' });
      }
    });

    if (isHost) {
      this.intentAction.onRequest((intent: PlayerIntent, context: { userId: string }) => {
        return this.handleHostIntent(context.userId, intent);
      });

      this.snapshotAction.onRequest((payload: { name?: string }, context: { userId: string }) => {
        const name = String(payload?.name ?? 'Player').slice(0, 18) || 'Player';
        const wasKnown = Boolean(this.engine?.hasPlayer(context.userId));
        this.engine?.addPlayer(context.userId, name, true);
        this.publish();
        if (!wasKnown) this.syncPrivateHands([context.userId]);
        if (!this.engine) throw new Error('The host game state is unavailable.');
        return {
          game: this.engine.publicState(),
          hand: this.engine.getHand(context.userId),
        } satisfies SnapshotResponse;
      });

      this.profileState.onChange((profile: PlayerProfile | null, meta: { userId: string; removed?: boolean }) => {
        if (!this.engine || meta.userId === userId) return;
        if (meta.removed) {
          this.engine.setConnected(meta.userId, false);
          this.publish();
        } else if (profile?.name) {
          const wasKnown = this.engine.hasPlayer(meta.userId);
          this.engine.addPlayer(meta.userId, profile.name, true);
          this.publish();
          if (!wasKnown) this.syncPrivateHands([meta.userId]);
        }
      }, { replay: true });
    }
  }

  private handleHostIntent(userId: string, intent: PlayerIntent): ActionResult {
    if (!this.engine) return { ok: false, error: 'The host game state is unavailable.' };
    const mutation = this.engine.applyIntent(userId, intent);
    // A late Wia press can resolve the timeout as part of this request.
    // Publish any resulting state/hand changes even when the press itself is rejected.
    if (mutation.result.ok || mutation.changedHands.length > 0 || mutation.wiaStarted) {
      this.afterMutation(mutation.changedHands, mutation.wiaStarted);
    }
    if (!mutation.result.ok) return mutation.result;
    return { ...mutation.result, hand: this.engine.getHand(userId) };
  }

  async act(intent: PlayerIntent): Promise<ActionResult> {
    if (!this.snapshot.connected || !this.room) return { ok: false, error: 'You are not connected to a room.' };
    if (this.snapshot.isHost) {
      const result = this.handleHostIntent(this.snapshot.userId, intent);
      if (!result.ok && result.error) this.setNotice(result.error);
      return result;
    }

    try {
      const result = await this.intentAction.request(intent, {
        target: this.snapshot.hostId,
        timeoutMs: 10_000,
      }) as ActionResult;
      if (result?.hand) this.update({ hand: result.hand });
      if (!result?.ok && result?.error) this.setNotice(result.error);
      else this.setNotice('');
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The host did not respond.';
      this.setNotice(`Move not confirmed: ${message}`);
      return { ok: false, error: message };
    }
  }

  private afterMutation(changedHands: string[], wiaStarted: boolean): void {
    this.publish();
    if (changedHands.length) this.syncPrivateHands(changedHands);
    this.scheduleWiaTimer(wiaStarted);
  }

  private publish(): void {
    if (!this.engine || !this.gameState) return;
    const game = this.engine.publicState();
    this.gameState.set(game);
    this.update({ game, hand: this.engine.getHand(this.snapshot.userId) });
  }

  private syncPrivateHands(playerIds: string[]): void {
    if (!this.engine || !this.privateHandAction) return;
    for (const playerId of new Set(playerIds)) {
      const hand = this.engine.getHand(playerId);
      if (playerId === this.snapshot.userId) {
        this.update({ hand });
      } else {
        void this.privateHandAction.send({ hand }, { target: playerId }).catch(() => undefined);
      }
    }
  }

  private scheduleWiaTimer(wiaStarted: boolean): void {
    if (this.wiaTimer !== null) {
      window.clearTimeout(this.wiaTimer);
      this.wiaTimer = null;
    }
    if (!this.snapshot.isHost || !this.engine) return;
    const game = this.engine.publicState();
    if (!wiaStarted || !game.wia) return;
    const wait = Math.max(0, game.wia.deadline - Date.now()) + 40;
    this.wiaTimer = window.setTimeout(() => {
      if (!this.engine) return;
      const mutation = this.engine.resolveWiaTimeout();
      if (mutation.result.ok) this.afterMutation(mutation.changedHands, false);
    }, wait);
  }

  async leave(clearNotice = true): Promise<void> {
    if (this.wiaTimer !== null) window.clearTimeout(this.wiaTimer);
    this.wiaTimer = null;
    const room = this.room;
    this.room = null;
    this.engine = null;
    this.gameState = null;
    this.profileState = null;
    this.intentAction = null;
    this.snapshotAction = null;
    this.privateHandAction = null;
    if (room && !this.leaveRequested) {
      this.leaveRequested = true;
      try { await room.leave(); } catch { /* The room may already be disconnected. */ }
    }
    this.update({
      ...initialSnapshot,
      notice: clearNotice ? '' : this.snapshot.notice,
    });
  }
}

export const gameStore = new WiaP2PStore();

export function makeRoomInvite(fullRoomId: string): string {
  const url = new URL(window.location.href);
  url.hash = fullRoomId;
  return url.toString();
}

export function getDisplayRoomCode(fullRoomId: string): string {
  return roomSlug(fullRoomId);
}
