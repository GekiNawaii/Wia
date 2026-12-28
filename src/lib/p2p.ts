import {
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  runTransaction,
  set,
  update,
  type Database,
  type Unsubscribe,
} from 'firebase/database';
import { cleanAvatar, DEFAULT_BACKGROUND, DEFAULT_SETTINGS, GameEngine, type PersistedEngineState } from '../game/engine';
import type {
  ActionResult,
  Card,
  GameSettings,
  PlayerIntent,
  PlayerProfile,
  PublicGameState,
  RoomBackground,
} from '../types';
import { ensureAnonymousUser, getRealtimeDb } from './firebase';

export const MAX_PLAYERS = 20;
const INTENT_TIMEOUT_MS = 10_000;
const HOST_TAKEOVER_GRACE_MS = 2_500;
const PLAYER_NAME_KEY = 'wia-player-name';
const PLAYER_AVATAR_KEY = 'wia-player-avatar';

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

interface IntentRecord {
  actorId: string;
  intent: PlayerIntent;
  createdAt: number;
}

function cleanJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function randomRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

export function extractRoomId(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  let candidate = value;
  try {
    if (/^https?:\/\//i.test(value)) {
      const url = new URL(value);
      const fragment = url.hash.replace(/^#/, '');
      const query = url.searchParams.get('room');
      candidate = decodeURIComponent(fragment || query || '');
    } else {
      candidate = decodeURIComponent(value.replace(/^#/, '').trim());
    }
  } catch {
    candidate = value.replace(/^#/, '').trim();
  }
  return (candidate.split('~')[0] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function readSavedPlayerName(): string {
  try {
    return window.localStorage.getItem(PLAYER_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeSavedPlayerName(name: string): void {
  try {
    window.localStorage.setItem(PLAYER_NAME_KEY, name.trim().slice(0, 18));
  } catch {
    // Ignore storage errors.
  }
}

export function readSavedAvatar(): string {
  try {
    return cleanAvatar(window.localStorage.getItem(PLAYER_AVATAR_KEY) ?? '') ?? '';
  } catch {
    return '';
  }
}

export function writeSavedAvatar(avatar: string): void {
  try {
    const safe = cleanAvatar(avatar);
    if (safe) window.localStorage.setItem(PLAYER_AVATAR_KEY, safe);
    else window.localStorage.removeItem(PLAYER_AVATAR_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function hasSavedHostRoom(_rawRoomId: string): boolean {
  // Opening the same room code as the original host automatically resumes hostState
  // via Firebase Anonymous Auth UID verification.
  return false;
}

function sanitizeName(raw: string): string {
  return raw.trim().slice(0, 18) || 'Player';
}

export class WiaFirebaseStore {
  private listeners = new Set<Listener>();
  private snapshot: GameStoreSnapshot = initialSnapshot;
  private db: Database | null = null;
  private engine: GameEngine | null = null;
  private unsubscribers: Unsubscribe[] = [];
  private hostUnsubscribers: Unsubscribe[] = [];
  private presenceMap: Record<string, PlayerProfile> = {};
  private activeRoomCode = '';
  private userId = '';
  private hostId = '';
  private joinedAt = 0;
  private sessionToken = 0;
  private wiaTimer: number | null = null;
  private phaseTimer: number | null = null;
  private takeoverTimer: number | null = null;
  private promoting = false;
  private processedIntentIds = new Set<string>();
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

  private roomPath(roomCode: string, suffix = ''): string {
    return suffix ? `rooms/${roomCode}/${suffix}` : `rooms/${roomCode}`;
  }

  async createRoom(
    playerName: string,
    settings: GameSettings = DEFAULT_SETTINGS,
    background: RoomBackground = DEFAULT_BACKGROUND,
    avatar = '',
  ): Promise<string> {
    await this.leave(false);
    const token = ++this.sessionToken;
    const safeName = sanitizeName(playerName);
    const safeAvatar = cleanAvatar(avatar);
    if (avatar !== undefined) writeSavedAvatar(safeAvatar ?? '');
    this.update({
      connecting: true,
      connected: false,
      playerName: safeName,
      notice: 'Opening your room…',
      networkNote: 'Signing in anonymously…',
    });

    try {
      const userId = await ensureAnonymousUser();
      const db = getRealtimeDb();
      const roomCode = await this.allocateRoomCode(db);
      if (token !== this.sessionToken) return roomCode;

      const joinedAt = Date.now();
      this.db = db;
      this.userId = userId;
      this.hostId = userId;
      this.activeRoomCode = roomCode;
      this.joinedAt = joinedAt;
      this.presenceMap = {
        [userId]: { name: safeName, ...(safeAvatar ? { avatar: safeAvatar } : {}), joinedAt },
      };
      this.processedIntentIds.clear();
      writeSavedPlayerName(safeName);

      const engine = new GameEngine(roomCode, userId, safeName, settings, background, safeAvatar);
      this.engine = engine;
      const publicState = engine.publicState();

      // Claim meta/hostId first so strict RTDB rules authorize the rest of the room writes.
      await set(ref(db, this.roomPath(roomCode, 'meta/hostId')), userId);
      if (token !== this.sessionToken) return roomCode;

      const initialUpdates: Record<string, unknown> = {
        [this.roomPath(roomCode, 'meta/updatedAt')]: joinedAt,
        [this.roomPath(roomCode, 'public')]: cleanJson(publicState),
        [this.roomPath(roomCode, 'hostState')]: cleanJson(engine.exportState()),
        [this.roomPath(roomCode, `presence/${userId}`)]: {
          name: safeName,
          ...(safeAvatar ? { avatar: safeAvatar } : {}),
          joinedAt,
        },
        [this.roomPath(roomCode, `hands/${userId}`)]: cleanJson(engine.getHand(userId)),
      };
      await update(ref(db), initialUpdates);
      if (token !== this.sessionToken) return roomCode;

      this.registerDisconnectHandler(db, roomCode, userId);
      this.attachRoomListeners(db, roomCode, userId, safeName, token, true);
      this.attachHostListeners(db, roomCode, token);
      this.installLifecycleHandlers(token, true);

      this.update({
        connected: true,
        connecting: false,
        isHost: true,
        userId,
        hostId: userId,
        roomId: roomCode,
        playerName: safeName,
        game: publicState,
        hand: engine.getHand(userId),
        notice: '',
        networkNote: 'Connected over HTTPS relay.',
      });
      return roomCode;
    } catch (error) {
      await this.leave(false);
      throw error;
    }
  }

  async resumeHostRoom(rawRoomId: string): Promise<string> {
    await this.joinRoom(rawRoomId, readSavedPlayerName() || 'Host');
    return extractRoomId(rawRoomId);
  }

  async joinRoom(rawRoomId: string, playerName: string, avatar = readSavedAvatar()): Promise<void> {
    const roomCode = extractRoomId(rawRoomId);
    if (!roomCode || roomCode.length < 4) {
      throw new Error('Enter a valid 6-character room code or invite link.');
    }

    await this.leave(false);
    const token = ++this.sessionToken;
    const safeName = sanitizeName(playerName);
    const safeAvatar = cleanAvatar(avatar);
    writeSavedPlayerName(safeName);
    writeSavedAvatar(safeAvatar ?? '');

    this.update({
      connecting: true,
      connected: false,
      playerName: safeName,
      notice: 'Joining the room…',
      networkNote: 'Signing in anonymously…',
    });

    try {
      const userId = await ensureAnonymousUser();
      const db = getRealtimeDb();
      if (token !== this.sessionToken) return;

      const metaSnap = await get(ref(db, this.roomPath(roomCode, 'meta/hostId')));
      if (token !== this.sessionToken) return;
      if (!metaSnap.exists()) {
        throw new Error(`Room ${roomCode} was not found. Check the code or ask the host to create a new room.`);
      }
      const hostId = String(metaSnap.val() ?? '');
      const isHost = hostId === userId;

      const publicSnap = await get(ref(db, this.roomPath(roomCode, 'public')));
      if (token !== this.sessionToken) return;
      if (!publicSnap.exists()) {
        throw new Error(`Room ${roomCode} is not ready yet. Ask the host to reopen the room.`);
      }
      const existingPublic = publicSnap.val() as PublicGameState;

      const presenceSnap = await get(ref(db, this.roomPath(roomCode, 'presence')));
      if (token !== this.sessionToken) return;
      const existingPresence = (presenceSnap.val() as Record<string, PlayerProfile> | null) ?? {};
      if (!isHost && !existingPresence[userId] && Object.keys(existingPresence).length >= MAX_PLAYERS) {
        throw new Error(`This room has reached its ${MAX_PLAYERS}-player limit.`);
      }

      const joinedAt = existingPresence[userId]?.joinedAt ?? Date.now();
      const myPresence: PlayerProfile = {
        name: safeName,
        ...(safeAvatar ? { avatar: safeAvatar } : {}),
        joinedAt,
      };
      this.db = db;
      this.userId = userId;
      this.hostId = hostId;
      this.activeRoomCode = roomCode;
      this.joinedAt = joinedAt;
      this.presenceMap = { ...existingPresence, [userId]: myPresence };
      this.processedIntentIds.clear();

      await set(ref(db, this.roomPath(roomCode, `presence/${userId}`)), myPresence);
      if (token !== this.sessionToken) return;
      this.registerDisconnectHandler(db, roomCode, userId);

      if (isHost) {
        const hostStateSnap = await get(ref(db, this.roomPath(roomCode, 'hostState')));
        if (token !== this.sessionToken) return;
        if (!hostStateSnap.exists()) {
          throw new Error('Could not restore the hosted room state.');
        }
        const engine = GameEngine.restore(hostStateSnap.val() as PersistedEngineState);
        for (const [id, profile] of Object.entries(this.presenceMap)) {
          if (profile?.name) engine.addPlayer(id, profile.name, true, profile.avatar);
        }
        this.engine = engine;
        this.attachRoomListeners(db, roomCode, userId, safeName, token, true);
        this.attachHostListeners(db, roomCode, token);
        this.installLifecycleHandlers(token, true);

        const expired = engine.resolveWiaTimeout();
        const varExpired = engine.resolveVarTimeout();
        const nouExpired = engine.resolveNoUTimeout();
        const jumpExpired = engine.resolveJumpInTimeout();
        const changed = [...new Set([...expired.changedHands, ...varExpired.changedHands, ...nouExpired.changedHands, ...jumpExpired.changedHands])];
        await this.publish(changed);
        this.scheduleWiaTimer(Boolean(engine.publicState().wia));
        this.schedulePhaseTimer();

        this.update({
          connected: true,
          connecting: false,
          isHost: true,
          userId,
          hostId,
          roomId: roomCode,
          playerName: safeName,
          game: engine.publicState(),
          hand: engine.getHand(userId),
          notice: 'Resumed your hosted room.',
          networkNote: 'Connected over HTTPS relay.',
        });
        return;
      }

      const handSnap = await get(ref(db, this.roomPath(roomCode, `hands/${userId}`)));
      if (token !== this.sessionToken) return;
      const initialHand = Array.isArray(handSnap.val()) ? (handSnap.val() as Card[]) : [];

      this.attachRoomListeners(db, roomCode, userId, safeName, token, false);
      this.installLifecycleHandlers(token, false);

      this.update({
        connected: true,
        connecting: false,
        isHost: false,
        userId,
        hostId,
        roomId: roomCode,
        playerName: safeName,
        game: existingPublic,
        hand: initialHand,
        notice: '',
        networkNote: existingPresence[hostId]
          ? 'Connected over HTTPS relay.'
          : 'Waiting for the room creator to come back online…',
      });
    } catch (error) {
      await this.leave(false);
      throw error;
    }
  }

  private async allocateRoomCode(db: Database): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = randomRoomCode();
      const snap = await get(ref(db, this.roomPath(code, 'meta/hostId')));
      if (!snap.exists()) return code;
    }
    return randomRoomCode();
  }

  private registerDisconnectHandler(db: Database, roomCode: string, userId: string): void {
    const presenceRef = ref(db, this.roomPath(roomCode, `presence/${userId}`));
    void onDisconnect(presenceRef).remove().catch(() => undefined);
  }

  private attachRoomListeners(
    db: Database,
    roomCode: string,
    userId: string,
    safeName: string,
    token: number,
    isHost: boolean,
  ): void {
    const unsubConn = onValue(ref(db, '.info/connected'), snap => {
      if (token !== this.sessionToken) return;
      const connected = Boolean(snap.val());
      this.update({
        connected,
        networkNote: connected
          ? (isHost || this.presenceMap[this.hostId]
              ? 'Connected over HTTPS relay.'
              : 'Waiting for the room creator to come back online…')
          : 'Connection interrupted — reconnecting automatically…',
      });
      if (connected) {
        this.registerDisconnectHandler(db, roomCode, userId);
        const currentAvatar = cleanAvatar(this.presenceMap[userId]?.avatar ?? readSavedAvatar());
        void set(ref(db, this.roomPath(roomCode, `presence/${userId}`)), {
          name: safeName,
          ...(currentAvatar ? { avatar: currentAvatar } : {}),
          joinedAt: this.joinedAt || Date.now(),
        }).catch(() => undefined);
        if (isHost && this.engine) {
          this.flushHostWiaTimeout();
          this.flushHostPhaseTimeout();
          this.scheduleWiaTimer(Boolean(this.engine.publicState().wia));
          this.schedulePhaseTimer();
        }
      }
    });

    const unsubPublic = onValue(ref(db, this.roomPath(roomCode, 'public')), snap => {
      if (token !== this.sessionToken) return;
      const game = snap.val() as PublicGameState | null;
      if (game) {
        this.update({ game });
        if (this.snapshot.isHost && this.engine) {
          const engPhase = this.engine.publicState().phase;
          if (engPhase === 'jumpin' || engPhase === 'var' || engPhase === 'nou') {
            this.schedulePhaseTimer();
          }
        }
      }
    });

    const unsubHand = onValue(ref(db, this.roomPath(roomCode, `hands/${userId}`)), snap => {
      if (token !== this.sessionToken) return;
      const hand = snap.val();
      if (Array.isArray(hand)) {
        this.update({ hand: hand as Card[] });
        return;
      }
      // Firebase strips empty arrays to null; avoid wiping a live hand during transient sync gaps.
      const game = this.snapshot.game;
      const myPublic = game?.players.find(player => player.id === userId);
      if (!game || game.status !== 'playing' || !myPublic || myPublic.cardCount === 0) {
        this.update({ hand: [] });
      }
    });

    const unsubPresence = onValue(ref(db, this.roomPath(roomCode, 'presence')), snap => {
      if (token !== this.sessionToken) return;
      const next = (snap.val() as Record<string, PlayerProfile> | null) ?? {};
      const previous = this.presenceMap;
      this.presenceMap = next;

      if (this.snapshot.isHost && this.engine) {
        this.reconcilePresenceWithEngine(previous, next);
      } else if (this.snapshot.connected) {
        if (!this.hostId || !next[this.hostId]) {
          this.update({ networkNote: 'Host disconnected — transferring host automatically…' });
          this.scheduleHostFailover(db, roomCode, token);
        } else {
          this.clearTakeoverTimer();
          this.update({ networkNote: 'Connected over HTTPS relay.' });
        }
      }
    });

    const unsubMetaHost = onValue(ref(db, this.roomPath(roomCode, 'meta/hostId')), snap => {
      if (token !== this.sessionToken) return;
      if (!snap.exists()) {
        if (!this.snapshot.isHost) {
          this.update({
            networkNote: 'The room creator closed the room.',
            notice: 'The host ended this room.',
          });
        }
        return;
      }
      const nextHostId = String(snap.val() ?? '');
      this.hostId = nextHostId;
      const amHost = Boolean(nextHostId && nextHostId === userId);
      this.update({ hostId: nextHostId, isHost: amHost });

      if (amHost) {
        this.clearTakeoverTimer();
        if (!this.engine) {
          void this.becomeHost(db, roomCode, token);
        }
      } else {
        this.detachHostListeners();
        this.engine = null;
        if (!nextHostId || !this.presenceMap[nextHostId]) {
          this.scheduleHostFailover(db, roomCode, token);
        } else {
          this.clearTakeoverTimer();
        }
      }
    });

    this.unsubscribers.push(unsubConn, unsubPublic, unsubHand, unsubPresence, unsubMetaHost);
  }

  private clearTakeoverTimer(): void {
    if (this.takeoverTimer !== null) {
      window.clearTimeout(this.takeoverTimer);
      this.takeoverTimer = null;
    }
  }

  private scheduleHostFailover(db: Database, roomCode: string, token: number): void {
    if (this.promoting || this.snapshot.isHost || this.takeoverTimer !== null) return;
    this.takeoverTimer = window.setTimeout(() => {
      this.takeoverTimer = null;
      if (token !== this.sessionToken || !this.snapshot.connected) return;
      if (this.hostId && this.presenceMap[this.hostId]) return;

      const candidates = Object.entries(this.presenceMap)
        .sort((a, b) => (a[1]?.joinedAt ?? 0) - (b[1]?.joinedAt ?? 0) || a[0].localeCompare(b[0]));
      const electedId = candidates[0]?.[0];
      if (electedId !== this.userId) return;

      void this.attemptClaimHost(db, roomCode, token);
    }, HOST_TAKEOVER_GRACE_MS);
  }

  private async attemptClaimHost(db: Database, roomCode: string, token: number): Promise<void> {
    if (this.promoting || token !== this.sessionToken) return;
    this.promoting = true;
    try {
      const hostRef = ref(db, this.roomPath(roomCode, 'meta/hostId'));
      const tx = await runTransaction(hostRef, current => {
        if (!current || !this.presenceMap[String(current)]) return this.userId;
        return undefined;
      });
      if (token !== this.sessionToken || !tx.committed || tx.snapshot.val() !== this.userId) return;
      this.hostId = this.userId;
      this.update({ isHost: true, hostId: this.userId });
      await this.becomeHost(db, roomCode, token);
    } catch {
      // Another player may have claimed host first.
    } finally {
      this.promoting = false;
    }
  }

  private async becomeHost(db: Database, roomCode: string, token: number): Promise<void> {
    if (token !== this.sessionToken) return;
    const hostStateSnap = await get(ref(db, this.roomPath(roomCode, 'hostState')));
    if (token !== this.sessionToken || !hostStateSnap.exists()) return;

    const saved = hostStateSnap.val() as PersistedEngineState;
    const onlineIds = new Set(Object.keys(this.presenceMap));
    onlineIds.add(this.userId);
    const engine = GameEngine.restore(saved, onlineIds);
    engine.promoteHost(this.userId);

    const newPlayers: string[] = [];
    for (const [id, profile] of Object.entries(this.presenceMap)) {
      if (profile?.name && !engine.hasPlayer(id)) {
        engine.addPlayer(id, profile.name, true, profile.avatar);
        newPlayers.push(id);
      }
    }

    this.engine = engine;
    this.attachHostListeners(db, roomCode, token);
    this.update({
      isHost: true,
      hostId: this.userId,
      networkNote: 'Connected over HTTPS relay.',
    });

    const expired = engine.resolveWiaTimeout();
    const varExpired = engine.resolveVarTimeout();
    const nouExpired = engine.resolveNoUTimeout();
    const jumpExpired = engine.resolveJumpInTimeout();
    const changed = [
      ...new Set([
        ...newPlayers,
        ...expired.changedHands,
        ...varExpired.changedHands,
        ...nouExpired.changedHands,
        ...jumpExpired.changedHands,
      ]),
    ];
    await this.publish(changed);
    this.scheduleWiaTimer(Boolean(engine.publicState().wia));
    this.schedulePhaseTimer();
  }

  async transferHost(targetId: string): Promise<ActionResult> {
    if (!this.db || !this.activeRoomCode || !this.snapshot.isHost || !this.engine) {
      return { ok: false, error: 'Only the current room host can transfer host.' };
    }
    if (!targetId || targetId === this.userId || !this.presenceMap[targetId]) {
      return { ok: false, error: 'Choose another connected player to become host.' };
    }

    const db = this.db;
    const roomCode = this.activeRoomCode;
    const prevEngine = this.engine;
    const mutation = prevEngine.applyIntent(this.userId, { type: 'TRANSFER_HOST', targetId });
    if (!mutation.result.ok) {
      if (mutation.result.error) this.setNotice(mutation.result.error);
      return mutation.result;
    }

    try {
      // Save updated public & hostState FIRST while we are still authorized as host,
      // then switch meta/hostId so the new host takes over seamlessly.
      const updates: Record<string, unknown> = {
        [this.roomPath(roomCode, 'public')]: cleanJson(prevEngine.publicState()),
        [this.roomPath(roomCode, 'hostState')]: cleanJson(prevEngine.exportState()),
        [this.roomPath(roomCode, 'meta/updatedAt')]: Date.now(),
      };
      await update(ref(db), updates);
      await set(ref(db, this.roomPath(roomCode, 'meta/hostId')), targetId);
      this.hostId = targetId;
      this.detachHostListeners();
      this.engine = null;
      this.update({
        isHost: false,
        hostId: targetId,
        game: prevEngine.publicState(),
        notice: '',
      });
      return { ok: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Could not transfer host.';
      this.setNotice(msg);
      return { ok: false, error: msg };
    }
  }

  private attachHostListeners(db: Database, roomCode: string, token: number): void {
    this.detachHostListeners();
    const intentsRef = ref(db, this.roomPath(roomCode, 'intents'));
    const unsubIntents = onChildAdded(intentsRef, snap => {
      if (token !== this.sessionToken || !this.engine) return;
      const intentKey = snap.key;
      if (!intentKey || this.processedIntentIds.has(intentKey)) return;
      this.processedIntentIds.add(intentKey);

      const record = snap.val() as IntentRecord | null;
      if (!record?.actorId || !record?.intent) {
        void remove(ref(db, this.roomPath(roomCode, `intents/${intentKey}`))).catch(() => undefined);
        return;
      }

      const result = this.handleHostIntent(record.actorId, record.intent);
      const updates: Record<string, unknown> = {
        [this.roomPath(roomCode, `intents/${intentKey}`)]: null,
        [this.roomPath(roomCode, `responses/${record.actorId}/${intentKey}`)]: cleanJson(result),
      };
      void update(ref(db), updates).catch(() => undefined);
    });
    this.hostUnsubscribers.push(unsubIntents);
  }

  private detachHostListeners(): void {
    while (this.hostUnsubscribers.length) {
      this.hostUnsubscribers.pop()?.();
    }
    if (this.wiaTimer !== null) {
      window.clearTimeout(this.wiaTimer);
      this.wiaTimer = null;
    }
    if (this.phaseTimer !== null) {
      window.clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  private reconcilePresenceWithEngine(
    previous: Record<string, PlayerProfile>,
    next: Record<string, PlayerProfile>,
  ): void {
    if (!this.engine) return;
    let changed = false;
    const changedHands: string[] = [];

    for (const [id, profile] of Object.entries(next)) {
      if (!profile?.name) continue;
      const prev = previous[id];
      if (!this.engine.hasPlayer(id) || !prev) {
        this.engine.addPlayer(id, profile.name, true, profile.avatar);
        changedHands.push(id);
        changed = true;
      } else if (prev.avatar !== profile.avatar) {
        this.engine.updateAvatar(id, profile.avatar ?? '');
        changed = true;
      }
    }

    for (const id of Object.keys(previous)) {
      if (!next[id] && id !== this.userId && this.engine.hasPlayer(id)) {
        this.engine.setConnected(id, false);
        changed = true;
      }
    }

    if (changed) void this.publish(changedHands);
  }

  private handleHostIntent(actorId: string, intent: PlayerIntent): ActionResult {
    if (!this.engine) return { ok: false, error: 'The room host is still syncing.' };
    const beforePhase = this.engine.publicState().phase;
    const mutation = this.engine.applyIntent(actorId, intent);
    const afterPhase = this.engine.publicState().phase;
    if (
      mutation.result.ok ||
      mutation.changedHands.length > 0 ||
      mutation.wiaStarted ||
      mutation.timedPhase ||
      beforePhase !== afterPhase
    ) {
      void this.publish(mutation.changedHands);
      this.scheduleWiaTimer(mutation.wiaStarted);
      if (afterPhase === 'var' || afterPhase === 'nou' || afterPhase === 'jumpin') {
        this.schedulePhaseTimer();
      }
    }
    if (!mutation.result.ok) return mutation.result;
    return { ...mutation.result, hand: this.engine.getHand(actorId) };
  }

  async act(intent: PlayerIntent): Promise<ActionResult> {
    if (!this.db || !this.activeRoomCode || !this.snapshot.connected) {
      return { ok: false, error: 'You are not connected to a room.' };
    }
    if (this.snapshot.isHost && this.engine) {
      const result = this.handleHostIntent(this.userId, intent);
      if (!result.ok && result.error) this.setNotice(result.error);
      else this.setNotice('');
      return result;
    }

    const db = this.db;
    const roomCode = this.activeRoomCode;
    const token = this.sessionToken;
    const intentRef = push(ref(db, this.roomPath(roomCode, 'intents')));
    const intentKey = intentRef.key;
    if (!intentKey) return { ok: false, error: 'Could not send that action.' };

    const record: IntentRecord = {
      actorId: this.userId,
      intent: cleanJson(intent),
      createdAt: Date.now(),
    };

    try {
      const responsePromise = this.waitForIntentResponse(db, roomCode, this.userId, intentKey, token);
      await set(intentRef, record);
      const result = await responsePromise;
      if (result?.hand) this.update({ hand: result.hand });
      if (!result?.ok && result?.error) this.setNotice(result.error);
      else this.setNotice('');
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The room host did not respond.';
      this.setNotice(`Move not confirmed: ${message}`);
      return { ok: false, error: message };
    }
  }

  private waitForIntentResponse(
    db: Database,
    roomCode: string,
    userId: string,
    intentKey: string,
    token: number,
  ): Promise<ActionResult> {
    const responseRef = ref(db, this.roomPath(roomCode, `responses/${userId}/${intentKey}`));
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribe: Unsubscribe = () => undefined;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        unsubscribe();
        reject(new Error('Request timed out. Wait for the host and try again.'));
      }, INTENT_TIMEOUT_MS);

      unsubscribe = onValue(responseRef, snap => {
        if (settled || token !== this.sessionToken || !snap.exists()) return;
        settled = true;
        window.clearTimeout(timer);
        unsubscribe();
        const result = snap.val() as ActionResult;
        void remove(responseRef).catch(() => undefined);
        resolve(result);
      });
    });
  }

  private async publish(changedHands: string[] = []): Promise<void> {
    if (!this.db || !this.activeRoomCode || !this.engine) return;
    const roomCode = this.activeRoomCode;
    const game = this.engine.publicState();
    const updates: Record<string, unknown> = {
      [this.roomPath(roomCode, 'public')]: cleanJson(game),
      [this.roomPath(roomCode, 'hostState')]: cleanJson(this.engine.exportState()),
      [this.roomPath(roomCode, 'meta/updatedAt')]: Date.now(),
    };
    for (const playerId of new Set(changedHands)) {
      updates[this.roomPath(roomCode, `hands/${playerId}`)] = cleanJson(this.engine.getHand(playerId));
    }
    this.update({ game, hand: this.engine.getHand(this.userId) });
    try {
      await update(ref(this.db), updates);
    } catch {
      this.update({ networkNote: 'Sync delayed — will retry automatically when back online.' });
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
    this.wiaTimer = window.setTimeout(() => this.flushHostWiaTimeout(), wait);
  }

  private flushHostWiaTimeout(): void {
    if (!this.snapshot.isHost || !this.engine) return;
    const mutation = this.engine.resolveWiaTimeout();
    if (mutation.result.ok) {
      void this.publish(mutation.changedHands);
      this.scheduleWiaTimer(false);
    }
  }

  private schedulePhaseTimer(): void {
    if (this.phaseTimer !== null) {
      window.clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
    if (!this.snapshot.isHost || !this.engine) return;
    const game = this.engine.publicState();
    const resolveAt = game.phase === 'var'
      ? game.varChallenge?.resolveAt
      : game.phase === 'nou'
        ? game.noUEffect?.resolveAt
        : game.phase === 'jumpin'
          ? game.jumpIn?.deadline
          : null;
    if (!resolveAt) return;
    const wait = Math.max(0, resolveAt - Date.now()) + 220;
    this.phaseTimer = window.setTimeout(() => this.flushHostPhaseTimeout(), wait);
  }

  private flushHostPhaseTimeout(): void {
    if (!this.snapshot.isHost || !this.engine) return;
    const game = this.engine.publicState();
    if (game.phase === 'var') {
      const mutation = this.engine.resolveVarTimeout();
      if (mutation.result.ok) void this.publish(mutation.changedHands);
    } else if (game.phase === 'nou') {
      const mutation = this.engine.resolveNoUTimeout();
      if (mutation.result.ok) void this.publish(mutation.changedHands);
    } else if (game.phase === 'jumpin') {
      const mutation = this.engine.resolveJumpInTimeout();
      if (mutation.result.ok) void this.publish(mutation.changedHands);
    }
  }

  private installLifecycleHandlers(token: number, isHost: boolean): void {
    this.cleanupLifecycle?.();
    const onWake = () => {
      if (token !== this.sessionToken || !this.db || !this.activeRoomCode) return;
      if (isHost && this.engine) {
        this.flushHostWiaTimeout();
        this.flushHostPhaseTimeout();
        this.scheduleWiaTimer(Boolean(this.engine.publicState().wia));
        this.schedulePhaseTimer();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onWake();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onWake);
    this.cleanupLifecycle = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onWake);
    };
  }

  async leave(clearNotice = true): Promise<void> {
    const prevDb = this.db;
    const prevRoom = this.activeRoomCode;
    const prevUserId = this.userId;
    const wasHost = this.snapshot.isHost;
    const prevEngine = this.engine;
    const others = Object.entries(this.presenceMap)
      .filter(([id]) => id !== prevUserId)
      .sort((a, b) => (a[1]?.joinedAt ?? 0) - (b[1]?.joinedAt ?? 0) || a[0].localeCompare(b[0]));

    this.sessionToken += 1;
    this.clearTakeoverTimer();
    this.detachHostListeners();
    this.cleanupLifecycle?.();
    this.cleanupLifecycle = null;
    while (this.unsubscribers.length) {
      this.unsubscribers.pop()?.();
    }

    if (prevDb && prevRoom && prevUserId && clearNotice) {
      try {
        if (wasHost) {
          if (others.length > 0) {
            const nextHostId = others[0][0];
            if (prevEngine) {
              prevEngine.setConnected(prevUserId, false);
              prevEngine.promoteHost(nextHostId);
              await update(ref(prevDb), {
                [this.roomPath(prevRoom, 'public')]: cleanJson(prevEngine.publicState()),
                [this.roomPath(prevRoom, 'hostState')]: cleanJson(prevEngine.exportState()),
                [this.roomPath(prevRoom, 'meta/updatedAt')]: Date.now(),
              });
            }
            await set(ref(prevDb, this.roomPath(prevRoom, 'meta/hostId')), nextHostId);
            await remove(ref(prevDb, this.roomPath(prevRoom, `presence/${prevUserId}`)));
          } else {
            const cleanup: Record<string, unknown> = {
              [this.roomPath(prevRoom, `presence/${prevUserId}`)]: null,
              [this.roomPath(prevRoom, 'public')]: null,
              [this.roomPath(prevRoom, 'hostState')]: null,
              [this.roomPath(prevRoom, 'meta/updatedAt')]: null,
            };
            const knownIds = prevEngine ? Object.keys(prevEngine.exportState().hands) : [prevUserId];
            for (const pid of new Set(knownIds)) {
              cleanup[this.roomPath(prevRoom, `hands/${pid}`)] = null;
            }
            await update(ref(prevDb), cleanup);
            await remove(ref(prevDb, this.roomPath(prevRoom, 'meta/hostId')));
          }
        } else {
          await remove(ref(prevDb, this.roomPath(prevRoom, `presence/${prevUserId}`)));
        }
      } catch {
        // Ignore network errors while leaving.
      }
    }

    this.db = null;
    this.engine = null;
    this.activeRoomCode = '';
    this.hostId = '';
    this.presenceMap = {};
    this.processedIntentIds.clear();
    this.promoting = false;
    this.update({
      ...initialSnapshot,
      notice: clearNotice ? '' : this.snapshot.notice,
    });
  }
}

export const gameStore = new WiaFirebaseStore();

export function makeRoomInvite(roomCode: string): string {
  const url = new URL(window.location.href);
  url.hash = extractRoomId(roomCode);
  return url.toString();
}

export function getDisplayRoomCode(roomCode: string): string {
  return extractRoomId(roomCode) || '------';
}
