import { joinRoom, roles, scale } from 'trystero';
import { DEFAULT_BACKGROUND, DEFAULT_SETTINGS, GameEngine, type PersistedEngineState } from '../game/engine';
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
const HOST_WAIT_TIMEOUT_MS = 20_000;
const SNAPSHOT_TIMEOUT_MS = 12_000;
const HOST_STORAGE_PREFIX = 'wia-host-room:';
const HOST_STORAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface StoredHostRecord {
  roomId: string;
  hostId: string;
  savedAt: number;
  engine: PersistedEngineState;
}

function pruneOldHostSnapshots(): void {
  try {
    const now = Date.now();
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (!key?.startsWith(HOST_STORAGE_PREFIX)) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<StoredHostRecord>;
      if (!parsed.savedAt || now - parsed.savedAt > HOST_STORAGE_MAX_AGE_MS) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
}

function saveHostSnapshot(fullRoomId: string, hostId: string, engine: GameEngine): void {
  try {
    const record: StoredHostRecord = {
      roomId: fullRoomId,
      hostId,
      savedAt: Date.now(),
      engine: engine.exportState(),
    };
    window.localStorage.setItem(`${HOST_STORAGE_PREFIX}${fullRoomId}`, JSON.stringify(record));
  } catch {
    // Ignore storage errors; gameplay continues in memory.
  }
}

function loadHostSnapshot(fullRoomId: string): StoredHostRecord | null {
  try {
    pruneOldHostSnapshots();
    const raw = window.localStorage.getItem(`${HOST_STORAGE_PREFIX}${fullRoomId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredHostRecord;
    if (!parsed || parsed.roomId !== fullRoomId || !parsed.hostId || !parsed.engine) return null;
    if (Date.now() - parsed.savedAt > HOST_STORAGE_MAX_AGE_MS) {
      window.localStorage.removeItem(`${HOST_STORAGE_PREFIX}${fullRoomId}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function clearHostSnapshot(fullRoomId: string): void {
  if (!fullRoomId) return;
  try {
    window.localStorage.removeItem(`${HOST_STORAGE_PREFIX}${fullRoomId}`);
  } catch {
    // Ignore storage errors.
  }
}

export function hasSavedHostRoom(rawRoomId: string): boolean {
  const fullRoomId = extractRoomId(rawRoomId);
  return Boolean(fullRoomId && loadHostSnapshot(fullRoomId));
}

export function readSavedPlayerName(): string {
  try {
    return window.localStorage.getItem('wia-player-name') ?? '';
  } catch {
    return '';
  }
}

export function writeSavedPlayerName(name: string): void {
  try {
    window.localStorage.setItem('wia-player-name', name.trim().slice(0, 18));
  } catch {
    // Ignore storage errors.
  }
}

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

function waitForHost(room: TrysteroRoom, hostId: string, timeoutMs: number): Promise<void> {
  const existing = room.getUsers?.() ?? {};
  if (existing[hostId]) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = () => {};
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      reject(new Error('Could not reach the room creator yet. Make sure their tab is still open and try again.'));
    }, timeoutMs);

    const stop = room.onUserJoin(({ userId }: { userId: string }) => {
      if (settled || userId !== hostId) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      resolve();
    });
    if (typeof stop === 'function') {
      unsubscribe = stop;
      if (settled) unsubscribe();
    }

    if (!settled && room.getUsers?.()?.[hostId]) {
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      resolve();
    }
  });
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
  private activeRoomId = '';
  private resyncInFlight = false;
  private cleanupLifecycle: (() => void) | null = null;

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
    const config: Record<string, unknown> = {
      appId: APP_ID,
      maxUsers: MAX_PLAYERS,
      use: [scale({ maxDirectPeers: MAX_DIRECT_PEERS }), host ? roles({ selfAsAdmin: true }) : roles()],
    };
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    const turnUrl = env?.VITE_TURN_URL;
    if (turnUrl) {
      const iceServer: Record<string, unknown> = { urls: turnUrl.split(',').map(part => part.trim()).filter(Boolean) };
      if (env?.VITE_TURN_USERNAME) iceServer.username = String(env.VITE_TURN_USERNAME);
      if (env?.VITE_TURN_CREDENTIAL) iceServer.credential = String(env.VITE_TURN_CREDENTIAL);
      config.turnConfig = [iceServer];
    }
    return config;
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
      this.activeRoomId = fullRoomId;
      this.engine = new GameEngine(displayCode, userId, playerName, settings, background);
      this.installSharedChannels(room, fullRoomId, userId, true);
      this.installLifecycleHandlers(room, fullRoomId, userId, true);
      writeSavedPlayerName(playerName);
      this.profileState.set({ name: playerName.trim().slice(0, 18) || 'Player', joinedAt: Date.now() });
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
        networkNote: 'Peer-to-peer room ready. Keep this tab open (background tabs are OK on desktop; refreshing can resume the room).',
      });
      this.publish();
      return fullRoomId;
    } catch (error) {
      await this.leave(false);
      throw error;
    }
  }

  async resumeHostRoom(rawRoomId: string): Promise<string> {
    const fullRoomId = extractRoomId(rawRoomId);
    const saved = loadHostSnapshot(fullRoomId);
    if (!saved) {
      throw new Error('No saved host session was found for this room in this browser.');
    }

    const baseCode = roomSlug(fullRoomId);
    await this.leave(false);
    this.update({ connecting: true, notice: 'Restoring your hosted room…' });
    const room = joinRoom(this.roomConfig(true) as any, baseCode) as TrysteroRoom;
    this.room = room;
    this.leaveRequested = false;

    try {
      await room.ready;
      const self = await room.getSelf();
      const userId = String(self.userId);
      const actualRoomId = String(self.roomId);
      if (userId !== saved.hostId || actualRoomId !== saved.roomId) {
        throw new Error('This browser profile does not match the original room creator.');
      }

      const engine = GameEngine.restore(saved.engine);
      this.activeRoomId = actualRoomId;
      this.engine = engine;
      const hostName = engine.publicState().players.find(player => player.id === userId)?.name ?? 'Host';
      this.installSharedChannels(room, actualRoomId, userId, true);
      this.installLifecycleHandlers(room, actualRoomId, userId, true);
      this.profileState.set({ name: hostName, joinedAt: Date.now() });
      this.update({
        connected: true,
        connecting: false,
        isHost: true,
        userId,
        hostId: userId,
        roomId: actualRoomId,
        playerName: hostName,
        hand: engine.getHand(userId),
        notice: 'Room restored! Players will sync back in automatically.',
        networkNote: 'Peer-to-peer room restored. Keep this tab open while hosting.',
      });

      const expired = engine.resolveWiaTimeout();
      if (expired.result.ok) {
        this.afterMutation(expired.changedHands, false);
      } else {
        this.publish();
        this.scheduleWiaTimer(Boolean(engine.publicState().wia));
      }
      return actualRoomId;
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
      if (userId === hostId) {
        throw new Error(
          'This browser profile is already hosting this room. Open the invite link in a Private/Incognito window, another browser, or another device to join as a second player.',
        );
      }
      this.activeRoomId = fullRoomId;
      this.installSharedChannels(room, fullRoomId, userId, false);
      this.installLifecycleHandlers(room, fullRoomId, userId, false);
      writeSavedPlayerName(playerName);
      this.profileState.set({ name: playerName.trim().slice(0, 18) || 'Player', joinedAt: Date.now() });
      this.update({
        connecting: true,
        isHost: false,
        userId,
        hostId,
        roomId: fullRoomId,
        playerName: playerName.trim() || 'Player',
        networkNote: 'Waiting to connect to the room creator…',
      });

      await waitForHost(room, hostId, HOST_WAIT_TIMEOUT_MS);
      if (this.room !== room) return;
      this.update({ networkNote: 'Connected to host, syncing table…' });

      let result: SnapshotResponse | null = null;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          result = await this.snapshotAction.request(
            { name: playerName.trim() || 'Player' },
            { target: hostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
          ) as SnapshotResponse;
          if (result?.game) break;
        } catch (error) {
          lastError = error;
          if (attempt < 4) await delay(800 + attempt * 400);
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

    room.onUserJoin(({ userId: joinedId }: { userId: string }) => {
      if (isHost) {
        if (this.engine?.hasPlayer(joinedId)) {
          this.engine.setConnected(joinedId, true);
          this.publish();
          this.syncPrivateHands([joinedId]);
        }
      } else if (joinedId === hostIdFromRoomId(fullRoomId) && this.snapshot.game) {
        this.update({ connected: true, networkNote: 'Connected peer-to-peer.' });
        void this.resyncGuestSnapshot(room, joinedId);
      }
    });

    room.onUserLeave(({ userId: departedId }: { userId: string }) => {
      if (isHost) {
        this.engine?.setConnected(departedId, false);
        this.publish();
      }
      if (departedId === this.snapshot.hostId || departedId === hostIdFromRoomId(fullRoomId)) {
        this.update({ connected: false, networkNote: 'Waiting for the room creator to reconnect…' });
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

  private installLifecycleHandlers(room: TrysteroRoom, fullRoomId: string, userId: string, isHost: boolean): void {
    this.cleanupLifecycle?.();
    const hostId = hostIdFromRoomId(fullRoomId);
    const onWake = () => {
      if (this.room !== room) return;
      if (isHost) {
        if (!this.engine) return;
        const expired = this.engine.resolveWiaTimeout();
        if (expired.result.ok) {
          this.afterMutation(expired.changedHands, false);
        } else {
          this.publish();
          const reachable = Object.keys(room.getUsers?.() ?? {}).filter(id => id !== userId && this.engine?.hasPlayer(id));
          if (reachable.length) this.syncPrivateHands(reachable);
          this.scheduleWiaTimer(Boolean(this.engine.publicState().wia));
        }
        return;
      }
      if (document.visibilityState === 'visible') {
        void this.resyncGuestSnapshot(room, hostId);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') onWake();
    };
    const onOnline = () => onWake();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    this.cleanupLifecycle = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }

  private async resyncGuestSnapshot(room: TrysteroRoom, hostId: string): Promise<void> {
    if (this.room !== room || this.resyncInFlight || !this.snapshotAction) return;
    if (!this.snapshot.playerName || this.snapshot.isHost) return;
    this.resyncInFlight = true;
    try {
      const users = room.getUsers?.() ?? {};
      if (!users[hostId]) {
        this.update({ networkNote: 'Reconnecting to the room creator…' });
        await waitForHost(room, hostId, 10_000);
        if (this.room !== room) return;
      }
      const result = await this.snapshotAction.request(
        { name: this.snapshot.playerName },
        { target: hostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      ) as SnapshotResponse;
      if (this.room !== room || !result?.game) return;
      this.update({
        connected: true,
        connecting: false,
        game: result.game,
        hand: result.hand ?? [],
        notice: '',
        networkNote: 'Connected peer-to-peer.',
      });
    } catch {
      if (this.room === room && !this.snapshot.connected) {
        this.update({ networkNote: 'Connection interrupted. Keep this tab open or tap Join again once back online.' });
      }
    } finally {
      this.resyncInFlight = false;
    }
  }

  private publish(): void {
    if (!this.engine || !this.gameState) return;
    const game = this.engine.publicState();
    this.gameState.set(game);
    this.update({ game, hand: this.engine.getHand(this.snapshot.userId) });
    if (this.snapshot.isHost && this.activeRoomId && this.snapshot.userId) {
      saveHostSnapshot(this.activeRoomId, this.snapshot.userId, this.engine);
    }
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
    this.cleanupLifecycle?.();
    this.cleanupLifecycle = null;
    this.resyncInFlight = false;
    if (clearNotice && this.snapshot.isHost && this.activeRoomId) {
      clearHostSnapshot(this.activeRoomId);
    }
    const room = this.room;
    this.room = null;
    this.engine = null;
    this.activeRoomId = '';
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
