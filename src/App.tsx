import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  AlertCircle, ArrowDownToLine, ArrowLeft, ArrowRight, Check, CheckCircle2,
  CircleHelp, Clock3, Copy, Crown, DoorOpen,
  Images, Link2, LoaderCircle, Palette, Paintbrush2, Plus, RotateCcw,
  Settings2, ShieldCheck, Shuffle, Sparkles, Trophy, Users, Wifi, WifiOff, X,
} from 'lucide-react';
import { CardBack, CardView } from './components/CardView';
import { DEFAULT_BACKGROUND, DEFAULT_SETTINGS } from './game/engine';
import {
  extractRoomId,
  gameStore,
  getDisplayRoomCode,
  hasSavedHostRoom,
  makeRoomInvite,
  MAX_PLAYERS,
  readSavedPlayerName,
} from './lib/p2p';
import type {
  Card, GameSettings, LastCardRule, NormalColor,
  PublicGameState, RoomBackground, StackingRule,
} from './types';

function useGameStore() {
  return useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getSnapshot);
}

function backgroundStyle(background: RoomBackground): CSSProperties {
  if (background.type === 'color') return { backgroundColor: background.value };
  if (background.type === 'image') {
    return {
      backgroundColor: '#14243c',
      backgroundImage: `linear-gradient(180deg, rgba(5, 10, 22, .38), rgba(5, 10, 22, .76)), url("${background.value}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  return { backgroundImage: background.value };
}

function isNumberCard(card: Card): boolean {
  return /^[0-9]$/.test(card.face);
}

function canPlay(card: Card, game: PublicGameState, hand: Card[], myTurn: boolean): boolean {
  if (!myTurn || game.phase !== 'turn' || game.status !== 'playing') return false;
  if (hand.length === 1 && game.settings.lastCard !== 'any') {
    if (game.settings.lastCard === 'number' && !isNumberCard(card)) return false;
    if (game.settings.lastCard === 'utility' && isNumberCard(card)) return false;
  }
  if (game.pendingDraw > 0) {
    if (game.settings.stacking === 'none') return false;
    if (card.face !== 'draw2' && card.face !== 'wild4') return false;
    if (game.settings.stacking === 'unrestricted') return true;
    const top = game.topCard;
    if (!top) return false;
    const sameRank = card.face === top.face;
    // +4 opens the color picker; the host validates the chosen color.
    if (card.face === 'wild4') return true;
    const sameColor = card.color !== 'wild' && card.color === game.activeColor;
    return sameRank || sameColor;
  }
  return card.face === 'wild' || card.face === 'wild4' || card.color === game.activeColor || card.face === game.topCard?.face;
}

function initials(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || '?';
}

function RuleFields({
  settings,
  disabled,
  onChange,
}: {
  settings: GameSettings;
  disabled: boolean;
  onChange: (settings: GameSettings) => void;
}) {
  const change = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <div className="rule-fields">
      <label className="field-label" htmlFor="stacking-rule">DRAW CARD STACKING</label>
      <select id="stacking-rule" value={settings.stacking} disabled={disabled} onChange={event => change('stacking', event.target.value as StackingRule)}>
        <option value="same-number-or-color">Same number or same color</option>
        <option value="none">No stacking</option>
        <option value="unrestricted">No restriction</option>
      </select>
      <p className="field-hint">“No restriction” lets +2 and +4 stack on any +2 / +4.</p>

      <label className="field-label" htmlFor="last-card-rule">FINAL CARD MUST BE</label>
      <select id="last-card-rule" value={settings.lastCard} disabled={disabled} onChange={event => change('lastCard', event.target.value as LastCardRule)}>
        <option value="number">Number card only</option>
        <option value="utility">Utility card only</option>
        <option value="any">Any card</option>
      </select>
      <p className="field-hint">Utility means every non-number card, including Wild and +4.</p>

      <label className="field-label" htmlFor="wia-time">WIA REACTION WINDOW</label>
      <select id="wia-time" value={settings.wiaSeconds} disabled={disabled} onChange={event => change('wiaSeconds', Number(event.target.value) as GameSettings['wiaSeconds'])}>
        <option value={2}>2 seconds</option>
        <option value={3}>3 seconds</option>
        <option value={4}>4 seconds</option>
        <option value={5}>5 seconds</option>
      </select>
      <p className="field-hint">The one-card player must call Wia before someone catches them.</p>
    </div>
  );
}

function BackgroundEditor({
  value,
  onApply,
  onClose,
}: {
  value: RoomBackground;
  onApply: (next: RoomBackground) => void;
  onClose: () => void;
}) {
  const [type, setType] = useState<RoomBackground['type']>(value.type);
  const [color, setColor] = useState(value.type === 'color' ? value.value : '#172c45');
  const [imageUrl, setImageUrl] = useState(value.type === 'image' ? value.value : '');
  const [gradient, setGradient] = useState(value.type === 'gradient' ? value.value : DEFAULT_BACKGROUND.value);
  const [error, setError] = useState('');

  function apply() {
    if (type === 'image') {
      try {
        const url = new URL(imageUrl.trim());
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
        onApply({ type, value: url.href });
        onClose();
      } catch {
        setError('Enter a valid http:// or https:// image URL.');
      }
      return;
    }
    onApply(type === 'color' ? { type, value: color } : { type, value: gradient });
    onClose();
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card theme-modal" role="dialog" aria-modal="true" aria-labelledby="theme-title">
        <div className="modal-heading">
          <div><span className="eyebrow">ROOM CUSTOMIZATION</span><h2 id="theme-title">Set the scene</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="theme-tabs">
          <button className={type === 'gradient' ? 'active' : ''} onClick={() => setType('gradient')}><Sparkles size={15} /> Gradient</button>
          <button className={type === 'color' ? 'active' : ''} onClick={() => setType('color')}><Palette size={15} /> Solid color</button>
          <button className={type === 'image' ? 'active' : ''} onClick={() => setType('image')}><Images size={15} /> Image URL</button>
        </div>
        {type === 'gradient' && (
          <div className="gradient-choices">
            {[
              ['Midnight', 'linear-gradient(135deg, #10182c 0%, #172c45 52%, #244d50 100%)'],
              ['Violet haze', 'linear-gradient(135deg, #191432 0%, #49356d 56%, #9b5c79 100%)'],
              ['Ocean', 'linear-gradient(135deg, #0c2742 0%, #126c78 55%, #54a18a 100%)'],
              ['Warm dusk', 'linear-gradient(135deg, #372033 0%, #80454d 55%, #d08b61 100%)'],
            ].map(([name, css]) => (
              <button key={name} className={`gradient-choice ${gradient === css ? 'selected' : ''}`} style={{ backgroundImage: css }} onClick={() => setGradient(css)}>
                <span>{name}</span>{gradient === css && <Check size={16} />}
              </button>
            ))}
          </div>
        )}
        {type === 'color' && (
          <div className="color-picker-row">
            <input type="color" value={color} onChange={event => setColor(event.target.value)} aria-label="Choose room color" />
            <div><strong>{color.toUpperCase()}</strong><span>Pick any solid room color.</span></div>
          </div>
        )}
        {type === 'image' && (
          <div className="image-url-field">
            <label className="field-label" htmlFor="room-image-url">IMAGE LINK</label>
            <input id="room-image-url" type="url" placeholder="https://example.com/background.jpg" value={imageUrl} onChange={event => setImageUrl(event.target.value)} />
            <p className="field-hint">Use a direct image URL. Everyone's browser loads it from the image host.</p>
          </div>
        )}
        {error && <p className="inline-error"><AlertCircle size={15} />{error}</p>}
        <div className="modal-actions"><button className="button-secondary" onClick={onClose}>Cancel</button><button className="button-primary" onClick={apply}>Apply background <ArrowRight size={16} /></button></div>
      </section>
    </div>
  );
}

export default function App() {
  const net = useGameStore();
  const [page, setPage] = useState<'home' | 'room'>('home');
  const [name, setName] = useState(() => readSavedPlayerName());
  const [joinValue, setJoinValue] = useState('');
  const [homeError, setHomeError] = useState('');
  const [showJoin, setShowJoin] = useState(false);
  const [canResumeHost, setCanResumeHost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stacking, setStacking] = useState<GameSettings['stacking']>(DEFAULT_SETTINGS.stacking);
  const [lastCard, setLastCard] = useState<GameSettings['lastCard']>(DEFAULT_SETTINGS.lastCard);
  const [wiaSeconds, setWiaSeconds] = useState<GameSettings['wiaSeconds']>(DEFAULT_SETTINGS.wiaSeconds);
  const [backgroundType, setBackgroundType] = useState<RoomBackground['type']>('gradient');
  const [backgroundColor, setBackgroundColor] = useState('#172c45');
  const [backgroundUrl, setBackgroundUrl] = useState('');
  const [themeOpen, setThemeOpen] = useState(false);

  useEffect(() => {
    const invite = window.location.hash.replace(/^#/, '');
    if (invite) {
      setJoinValue(invite);
      setShowJoin(true);
      setCanResumeHost(hasSavedHostRoom(invite));
    }
  }, []);

  useEffect(() => {
    if (net.game && net.connected) setPage('room');
  }, [net.game, net.connected]);

  const customBackground = useMemo<RoomBackground>(() => {
    if (backgroundType === 'color') return { type: 'color', value: backgroundColor };
    if (backgroundType === 'image') return { type: 'image', value: backgroundUrl };
    return DEFAULT_BACKGROUND;
  }, [backgroundType, backgroundColor, backgroundUrl]);

  async function create() {
    setHomeError('');
    if (!name.trim()) { setHomeError('Choose a nickname first.'); return; }
    if (backgroundType === 'image' && !/^https?:\/\//i.test(backgroundUrl.trim())) { setHomeError('Enter a valid image link, or choose a gradient / color.'); return; }
    setBusy(true);
    try {
      const roomId = await gameStore.createRoom(name, {
        stacking,
        lastCard,
        wiaSeconds,
        startingHand: 7,
      }, customBackground);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${roomId}`);
      setPage('room');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : 'Could not create the room.');
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    setHomeError('');
    if (!name.trim()) { setHomeError('Choose a nickname first.'); return; }
    if (!joinValue.trim()) { setHomeError('Paste the room invite link.'); return; }
    setBusy(true);
    try {
      await gameStore.joinRoom(joinValue, name);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${extractRoomId(joinValue)}`);
      setPage('room');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : 'Could not join the room.');
    } finally {
      setBusy(false);
    }
  }

  async function resume() {
    setHomeError('');
    if (!joinValue.trim()) { setHomeError('Paste the room invite link.'); return; }
    setBusy(true);
    try {
      const roomId = await gameStore.resumeHostRoom(joinValue);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${roomId}`);
      setCanResumeHost(false);
      setPage('room');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : 'Could not resume the hosted room.');
    } finally {
      setBusy(false);
    }
  }

  async function leaveRoom() {
    await gameStore.leave();
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setPage('home');
    setShowJoin(false);
    setCanResumeHost(false);
    setJoinValue('');
  }

  if (page === 'room' && net.game) {
    return (
      <RoomScreen
        snapshot={net}
        onLeave={leaveRoom}
        onOpenTheme={() => setThemeOpen(true)}
        themeOpen={themeOpen}
        onCloseTheme={() => setThemeOpen(false)}
      />
    );
  }

  const inviteCode = extractRoomId(joinValue);
  return (
    <main className="home-shell">
      <div className="home-noise" />
      <header className="home-header">
        <a className="brand-lockup" href="#top" onClick={event => event.preventDefault()}><span className="brand-mark">W</span><span>wia<span className="brand-period">.</span></span></a>
        <div className="home-header-badges"><span><ShieldCheck size={14} /> No login</span><span><Wifi size={14} /> Any network</span><span><Users size={14} /> Up to 20</span></div>
      </header>
      <div className="home-content" id="top">
        <section className="home-hero">
          <div className="hero-kicker"><span className="live-dot" /> YOUR TABLE. YOUR RULES.</div>
          <h1>One more card.<br /><span>One last “Wia”.</span></h1>
          <p>A casual card night, right in the browser. Create a room, invite the group, and play together without accounts or downloads.</p>
          <div className="hero-card-fan" aria-hidden="true">
            <div className="fan-card fan-card-blue">7</div><div className="fan-card fan-card-yellow">↻</div><div className="fan-card fan-card-red">+2</div><div className="fan-card fan-card-green">3</div>
          </div>
        </section>

        <section className="home-panel">
          <div className="home-panel-head"><span className="eyebrow">GET TO THE TABLE</span><span className="no-account"><CheckCircle2 size={13} /> No account needed</span></div>
          <label className="field-label" htmlFor="player-name">YOUR NICKNAME</label>
          <input id="player-name" className="large-input" maxLength={18} placeholder="What should we call you?" value={name} onChange={event => setName(event.target.value)} />
          {!showJoin ? (
            <>
              <div className="panel-divider"><span>NEW ROOM SETTINGS</span></div>
              <div className="compact-rule-grid">
                <div><label className="field-label" htmlFor="home-stacking">STACKING</label><select id="home-stacking" value={stacking} onChange={event => setStacking(event.target.value as StackingRule)}><option value="same-number-or-color">Same number / color</option><option value="none">No stacking</option><option value="unrestricted">No restriction</option></select></div>
                <div><label className="field-label" htmlFor="home-last-card">FINAL CARD</label><select id="home-last-card" value={lastCard} onChange={event => setLastCard(event.target.value as LastCardRule)}><option value="number">Number only</option><option value="utility">Utility only</option><option value="any">Any card</option></select></div>
                <div><label className="field-label" htmlFor="home-wia">WIA TIMER</label><select id="home-wia" value={wiaSeconds} onChange={event => setWiaSeconds(Number(event.target.value) as GameSettings['wiaSeconds'])}><option value={2}>2 seconds</option><option value={3}>3 seconds</option><option value={4}>4 seconds</option><option value={5}>5 seconds</option></select></div>
              </div>
              <div className="panel-divider"><span>ROOM BACKGROUND</span></div>
              <div className="background-options">
                <button className={backgroundType === 'gradient' ? 'selected' : ''} onClick={() => setBackgroundType('gradient')}><span className="background-swatch swatch-gradient" />Gradient</button>
                <button className={backgroundType === 'color' ? 'selected' : ''} onClick={() => setBackgroundType('color')}><span className="background-swatch swatch-color" />Color</button>
                <button className={backgroundType === 'image' ? 'selected' : ''} onClick={() => setBackgroundType('image')}><span className="background-swatch swatch-image" />Image URL</button>
              </div>
              {backgroundType === 'color' && <div className="home-color-row"><input type="color" value={backgroundColor} onChange={event => setBackgroundColor(event.target.value)} /><span>{backgroundColor.toUpperCase()}</span></div>}
              {backgroundType === 'image' && <input className="image-input-small" type="url" placeholder="https://example.com/background.jpg" value={backgroundUrl} onChange={event => setBackgroundUrl(event.target.value)} />}
              <button className="button-primary create-room-button" onClick={create} disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />}{busy ? 'Creating room…' : 'Create a room'}<ArrowRight size={17} /></button>
              <button className="text-button join-toggle" onClick={() => { setShowJoin(true); setHomeError(''); }}>Already have an invite? Join a room <ArrowRight size={14} /></button>
            </>
          ) : (
            <>
              <div className="panel-divider"><span>{inviteCode ? `INVITED TO ${inviteCode}` : 'JOIN AN EXISTING ROOM'}</span></div>
              {canResumeHost && (
                <button className="button-secondary create-room-button" onClick={resume} disabled={busy}>
                  {busy ? <LoaderCircle className="spin" size={17} /> : <RotateCcw size={17} />}
                  Resume your hosted room
                </button>
              )}
              <label className="field-label" htmlFor="join-link">ROOM CODE OR INVITE LINK</label>
              <textarea id="join-link" className="join-textarea" rows={2} placeholder="Paste the 6-character code or full Wia invite link…" value={joinValue} onChange={event => setJoinValue(event.target.value)} />
              <p className="field-hint">Works with the 6-character code or invite link on any network. Testing two players on one PC? Use a Private/Incognito window or second browser.</p>
              <button className="button-primary create-room-button" onClick={join} disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <Link2 size={17} />}{busy ? 'Joining…' : 'Join room'}<ArrowRight size={17} /></button>
              <button className="text-button join-toggle" onClick={() => { setShowJoin(false); setHomeError(''); }}> <ArrowLeft size={14} /> Back to create a room</button>
            </>
          )}
          {homeError && <div className="inline-error home-error"><AlertCircle size={15} />{homeError}</div>}
          <div className="home-footnote"><ShieldCheck size={15} /><span>No accounts, ads, or downloads. Synced securely over HTTPS/WebSocket with anonymous auth.</span></div>
        </section>
      </div>
      <footer className="home-footer"><span>WIA CARD PARTY</span><span>Made for the group chat.</span></footer>
    </main>
  );
}

function RoomScreen({
  snapshot,
  onLeave,
  onOpenTheme,
  themeOpen,
  onCloseTheme,
}: {
  snapshot: ReturnType<typeof gameStore.getSnapshot>;
  onLeave: () => void;
  onOpenTheme: () => void;
  themeOpen: boolean;
  onCloseTheme: () => void;
}) {
  const game = snapshot.game;
  const [copied, setCopied] = useState(false);
  const [selectedWild, setSelectedWild] = useState<Card | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [settingsDraft, setSettingsDraft] = useState<GameSettings | null>(null);
  const [showInvite, setShowInvite] = useState(false);

  useEffect(() => {
    if (!game?.wia) { setSecondsLeft(0); return; }
    const updateTime = () => setSecondsLeft(Math.max(0, Math.ceil((game.wia!.deadline - Date.now()) / 1000)));
    updateTime();
    const timer = window.setInterval(updateTime, 180);
    return () => window.clearInterval(timer);
  }, [game?.wia?.deadline]);

  useEffect(() => {
    if (game) setSettingsDraft(game.settings);
  }, [game?.settings]);

  if (!game) return null;
  const myId = snapshot.userId;
  const isHost = snapshot.isHost;
  const myTurn = game.currentPlayerId === myId;
  const finished = game.status === 'finished';
  const hand = snapshot.hand;
  const host = game.players.find(player => player.id === game.hostId);
  const displayCode = getDisplayRoomCode(snapshot.roomId);
  const inviteUrl = makeRoomInvite(snapshot.roomId);
  const wiaPlayer = game.wia ? game.players.find(player => player.id === game.wia?.playerId) : undefined;
  const isWiaPlayer = game.wia?.playerId === myId;
  const background = backgroundStyle(game.background);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setShowInvite(true);
    }
  }

  async function play(card: Card) {
    if (card.face === 'wild' || card.face === 'wild4') {
      setSelectedWild(card);
      return;
    }
    await gameStore.act({ type: 'PLAY_CARD', cardId: card.id });
  }

  async function chooseWild(color: NormalColor) {
    if (!selectedWild) return;
    const chosen = selectedWild;
    setSelectedWild(null);
    await gameStore.act({ type: 'PLAY_CARD', cardId: chosen.id, chosenColor: color });
  }

  async function updateRules(settings: GameSettings) {
    setSettingsDraft(settings);
    await gameStore.act({ type: 'SET_RULES', settings });
  }

  async function applyBackground(background: RoomBackground) {
    await gameStore.act({ type: 'SET_BACKGROUND', background });
  }

  return (
    <main className="room-shell" style={background}>
      <div className="room-overlay" />
      <header className="room-header">
        <a className="brand-lockup room-brand" href="#" onClick={event => event.preventDefault()}><span className="brand-mark">W</span><span>wia<span className="brand-period">.</span></span></a>
        <button className="room-code-pill" onClick={copyInvite} title="Copy room invite"><span className="room-code-label">ROOM</span><strong>{displayCode}</strong>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
        <div className="room-header-right">
          <span className={`connection-status ${snapshot.connected ? 'online' : 'offline'}`}>{snapshot.connected ? <Wifi size={14} /> : <WifiOff size={14} />}{snapshot.connected ? 'Connected' : 'Reconnecting'}</span>
          <span className="header-player-count"><Users size={14} />{game.players.filter(player => player.connected).length}/{MAX_PLAYERS}</span>
          <button className="icon-button header-action" onClick={onOpenTheme} title="Change room background" disabled={!isHost}><Palette size={17} /></button>
          <button className="icon-button header-action" onClick={() => setRulesOpen(!rulesOpen)} title="Room rules"><Settings2 size={17} /></button>
          <button className="icon-button header-action" onClick={onLeave} title="Leave room"><DoorOpen size={17} /></button>
        </div>
      </header>

      {snapshot.notice && <div className="room-toast"><AlertCircle size={15} />{snapshot.notice}</div>}
      {snapshot.networkNote && !snapshot.networkNote.includes('Connected over HTTPS relay') && <div className="network-note"><InfoIcon />{snapshot.networkNote}</div>}

      {game.status === 'lobby' ? (
        <section className="lobby-screen">
          <div className="lobby-left">
            <div className="eyebrow"><span className="live-dot" /> ROOM LOBBY</div>
            <h1>Gather the<br /><span>usual suspects.</span></h1>
            <p className="lobby-description">Send the invite link to your group. They can join now or jump in after the game starts.</p>
            <div className="invite-panel">
              <div><span className="room-code-label">YOUR ROOM CODE</span><strong>{displayCode}</strong></div>
              <button className="button-primary" onClick={copyInvite}>{copied ? <Check size={16} /> : <Link2 size={16} />}{copied ? 'Copied!' : 'Copy invite link'}</button>
            </div>
            {showInvite && <div className="invite-fallback"><textarea readOnly value={inviteUrl} onFocus={event => event.currentTarget.select()} /><button onClick={() => setShowInvite(false)}><X size={14} /></button></div>}
            <div className="players-card">
              <div className="section-heading"><div><span className="eyebrow">THE TABLE</span><h2>Players <span className="count-bubble">{game.players.length}</span></h2></div><span className="max-cap">MAX {MAX_PLAYERS}</span></div>
              <div className="lobby-player-list">
                {game.players.map((player, index) => (
                  <div className="lobby-player-row" key={player.id}>
                    <div className={`player-avatar avatar-${index % 6}`}>{initials(player.name)}</div>
                    <div className="player-name-stack"><strong>{player.name}{player.id === myId ? ' (you)' : ''}</strong><span>{player.connected ? 'At the table' : 'Disconnected'}</span></div>
                    {player.isHost && <span className="host-label"><Crown size={12} /> HOST</span>}
                    <span className={`presence-dot ${player.connected ? 'online' : ''}`} />
                  </div>
                ))}
              </div>
            </div>
            {isHost ? (
              <button className="button-primary start-button" disabled={game.players.filter(player => player.connected).length < 2} onClick={() => gameStore.act({ type: 'START_GAME' })}>Deal the cards <ArrowRight size={17} /></button>
            ) : <div className="waiting-card"><span className="waiting-pulse" /> Waiting for {host?.name ?? 'the host'} to deal…</div>}
            <p className="lobby-footnote"><ShieldCheck size={14} /> Switching tabs or refreshing keeps your seat and hand. Only the host sees the full deck.</p>
          </div>
          <aside className="lobby-right">
            <div className="side-card">
              <div className="side-card-title"><Settings2 size={17} /><div><h3>House rules</h3><span>{isHost ? 'Make it your kind of game.' : 'Set by the room creator.'}</span></div></div>
              <RuleFields settings={settingsDraft ?? game.settings} disabled={!isHost} onChange={updateRules} />
              {!isHost && <div className="locked-note"><ShieldCheck size={14} /> Only {host?.name ?? 'the host'} can change rules.</div>}
            </div>
            <div className="side-card side-card-compact">
              <div className="side-card-title"><Paintbrush2 size={17} /><div><h3>Room look</h3><span>Gradient, color, or image URL.</span></div></div>
              <button className="button-secondary full-width" onClick={onOpenTheme} disabled={!isHost}><Palette size={16} /> Customize background</button>
              {!isHost && <p className="field-hint">The room creator controls the shared background.</p>}
            </div>
            <div className="side-card network-card"><div className="network-card-icon"><Wifi size={18} /></div><div><strong>HTTPS / Firebase relay</strong><p>Works on Wi-Fi, 4G/5G, VPNs, and strict firewalls. Hands stay private per player.</p></div></div>
          </aside>
        </section>
      ) : (
        <section className="game-screen">
          <div className="game-topline">
            <div className="game-mode-label"><span className={`status-dot ${finished ? 'finished' : 'playing'}`} />{finished ? 'ROUND COMPLETE' : 'LIVE TABLE'}</div>
            <div className="game-meta"><span><Users size={14} /> {game.players.length} players</span><span><Shuffle size={14} /> {game.drawPileCount} draw cards</span></div>
            <button className="small-rules-button" onClick={() => setRulesOpen(!rulesOpen)}><CircleHelp size={14} /> Rules</button>
          </div>

          {rulesOpen && <div className="rules-popover"><button className="popover-close" onClick={() => setRulesOpen(false)}><X size={14} /></button><strong>House rules</strong><p>Stacking: {game.settings.stacking === 'none' ? 'Off' : game.settings.stacking === 'unrestricted' ? 'No restriction' : 'Same number or same color'}.</p><p>Final card: {game.settings.lastCard === 'any' ? 'Any card' : game.settings.lastCard === 'number' ? 'Number only' : 'Utility only'}.</p><p>Wia timer: {game.settings.wiaSeconds} seconds.</p></div>}

          <div className="opponents-strip" aria-label="Players in this game">
            {game.players.filter(player => player.id !== myId).map((player, index) => (
              <div className={`opponent-chip ${player.id === game.currentPlayerId ? 'is-active' : ''} ${!player.connected ? 'is-away' : ''}`} key={player.id}>
                <div className={`player-avatar avatar-${index % 6}`}>{initials(player.name)}</div>
                <div className="opponent-info"><strong>{player.name}</strong><span>{player.cardCount} cards</span></div>
                {player.id === game.currentPlayerId && <span className="turn-pip" />}
                {player.cardCount === 1 && <span className="one-card-dot" title="One card left" />}
              </div>
            ))}
          </div>

          <div className="table-stage">
            <div className="table-glow" />
            <div className="turn-announcement">
              {finished ? <><Trophy size={16} /> {game.players.find(player => player.id === game.winnerId)?.name ?? 'Someone'} wins!</> : myTurn ? <><Sparkles size={15} /> Your turn</> : <><Clock3 size={15} /> {game.players.find(player => player.id === game.currentPlayerId)?.name ?? 'Waiting'} is playing</>}
            </div>
            {game.pendingDraw > 0 && <div className="stack-alert"><span className="stack-alert-value">+{game.pendingDraw}</span><span>cards waiting — stack or draw</span></div>}
            <div className="table-center-content">
              <div className="draw-pile-column">
                <button className="draw-pile-button" disabled={!myTurn || game.phase !== 'turn' || game.hasDrawnThisTurn && game.pendingDraw === 0 || finished} onClick={() => gameStore.act({ type: 'DRAW_CARDS' })} aria-label="Draw cards">
                  <CardBack />
                  <span className="pile-count">{game.drawPileCount}</span>
                </button>
                <span className="pile-label">DRAW PILE</span>
              </div>
              <div className="discard-column">
                <div className="discard-pile" key={game.topCard?.id ?? 'empty'}>
                  {game.topCard ? <CardView card={game.topCard} /> : <div className="empty-discard">PLAY<br />HERE</div>}
                </div>
                <span className="pile-label">ON THE TABLE</span>
                {game.activeColor && <span className={`active-color-tag color-tag-${game.activeColor}`}><i /> {game.activeColor.toUpperCase()}</span>}
              </div>
              {game.wia && (
                <div className={`wia-challenge ${isWiaPlayer ? 'wia-own' : 'wia-catch'}`}>
                  <div className="wia-copy"><span className="wia-eyebrow">ONE CARD LEFT</span><strong>{isWiaPlayer ? 'Say it. Now.' : `${wiaPlayer?.name ?? 'Player'} has one card!`}</strong><span className="wia-countdown">{secondsLeft}s remaining</span></div>
                  <button className="wia-button" onClick={() => gameStore.act({ type: isWiaPlayer ? 'WIA_PRESS' : 'WIA_CATCH' })}>
                    {isWiaPlayer ? 'WIA!' : 'CATCH!'} <span>{isWiaPlayer ? '⚡' : '✋'}</span>
                  </button>
                </div>
              )}
            </div>
            <div className="table-bottom-info"><span className="round-direction"><RotateCcw size={13} className={game.direction === -1 ? 'reverse-direction' : ''} /> {game.direction === 1 ? 'Clockwise' : 'Counter-clockwise'}</span><span className="last-event">{game.lastEvent}</span></div>
          </div>

          {finished && (
            <div className="winner-banner"><div className="winner-cup"><Trophy size={22} /></div><div><span className="eyebrow">ROUND WINNER</span><strong>{game.players.find(player => player.id === game.winnerId)?.name ?? 'Player'}</strong></div>{isHost && <button className="button-primary" onClick={() => gameStore.act({ type: 'RESET_ROUND' })}>Play again <RotateCcw size={15} /></button>}</div>
          )}

          <div className={`your-hand-panel ${myTurn && !finished ? 'your-turn' : ''}`}>
            <div className="hand-heading"><div><span className="eyebrow">YOUR HAND</span><strong>{hand.length} <span>cards</span></strong></div><div className="hand-status">{myTurn && !finished ? <span className="your-turn-pill"><span className="live-dot" /> YOUR TURN</span> : <span>{game.players.find(player => player.id === game.currentPlayerId)?.name ?? 'Round over'} is up</span>}</div></div>
            <div className="hand-cards" aria-label="Your cards">
              {hand.map((card, index) => {
                const playable = canPlay(card, game, hand, myTurn);
                return <div className="hand-card-wrap" style={{ zIndex: index + 1, animationDelay: `${Math.min(index * 18, 180)}ms` }} key={card.id}><CardView card={card} onClick={() => play(card)} disabled={!playable || finished} /></div>;
              })}
              {hand.length === 0 && <span className="empty-hand">No cards in hand.</span>}
            </div>
            <div className="hand-actions">
              <button className="button-secondary draw-action" disabled={!myTurn || game.phase !== 'turn' || finished || (game.hasDrawnThisTurn && game.pendingDraw === 0)} onClick={() => gameStore.act({ type: 'DRAW_CARDS' })}><ArrowDownToLine size={16} />{game.pendingDraw > 0 ? `Draw ${game.pendingDraw}` : 'Draw card'}</button>
              <button className="button-primary end-turn-action" disabled={!myTurn || game.phase !== 'turn' || game.pendingDraw > 0 || finished} onClick={() => gameStore.act({ type: 'END_TURN' })}>End turn <ArrowRight size={16} /></button>
            </div>
          </div>
        </section>
      )}

      {selectedWild && <div className="modal-backdrop"><section className="modal-card wild-modal"><div className="modal-heading"><div><span className="eyebrow">WILD CARD</span><h2>Choose a color</h2></div><button className="icon-button" onClick={() => setSelectedWild(null)}><X size={18} /></button></div><div className="wild-colors">{(['red', 'yellow', 'green', 'blue'] as NormalColor[]).map(color => <button key={color} className={`wild-color-button ${color}`} onClick={() => chooseWild(color)}><span />{color}</button>)}</div></section></div>}
      {themeOpen && <BackgroundEditor value={game.background} onApply={applyBackground} onClose={onCloseTheme} />}
    </main>
  );
}

function InfoIcon() { return <CircleHelp size={15} aria-hidden="true" />; }
