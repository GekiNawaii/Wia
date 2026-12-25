import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type CSSProperties } from 'react';
import {
  AlertCircle, ArrowDownToLine, ArrowLeft, ArrowRight, Check, CheckCircle2,
  CircleHelp, Clock3, Copy, Crown, DoorOpen,
  Images, Link2, LoaderCircle, Palette, Paintbrush2, Play, Plus, RotateCcw,
  Settings2, ShieldCheck, Shuffle, Sparkles, Trophy, Upload, Users, Wifi, WifiOff, X,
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
  Card, DrawMode, GameSettings, LastCardRule, NormalColor,
  PublicGameState, PublicPlayer, RoomBackground, StackingRule, WiaOutcome,
} from './types';

function useGameStore() {
  return useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getSnapshot);
}

function getMaxVisibleCards(width: number): number {
  if (width >= 2560) return 20;
  if (width >= 1920) return 18;
  if (width >= 1280) return 15;
  if (width >= 761) return 12;
  return 10;
}

function useMaxVisibleCards(): number {
  const [maxCards, setMaxCards] = useState(() =>
    typeof window === 'undefined' ? 12 : getMaxVisibleCards(window.innerWidth),
  );
  useEffect(() => {
    const onResize = () => setMaxCards(getMaxVisibleCards(window.innerWidth));
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return maxCards;
}

function useHoverCapable(): boolean {
  const [canHover, setCanHover] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const update = () => setCanHover(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);
  return canHover;
}

function backgroundStyle(background: RoomBackground): CSSProperties {
  if (background.type === 'color') {
    return { backgroundColor: background.value, backgroundImage: 'none' };
  }
  if (background.type === 'image') {
    // The image itself renders via <img referrerPolicy="no-referrer" /> for reliable hotlink loading.
    return { backgroundColor: '#101b2e', backgroundImage: 'none' };
  }
  return { backgroundImage: background.value };
}

function isValidImageBackground(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)) {
    return value.length <= 350_000;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please choose an image file (JPG, PNG, WebP, or GIF).'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.onload = () => {
      const src = String(reader.result ?? '');
      const img = new Image();
      img.onerror = () => reject(new Error('That image could not be decoded.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Browser canvas is unavailable.'));
          return;
        }
        const maxSideOptions = [1280, 1024, 800, 640];
        const qualityOptions = [0.76, 0.62, 0.48];
        for (const maxSide of maxSideOptions) {
          const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          for (const quality of qualityOptions) {
            const dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 320_000) {
              resolve(dataUrl);
              return;
            }
          }
        }
        reject(new Error('That image is too large even after compression. Try a smaller photo.'));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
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
    if (card.face === 'wild4') return true;
    const sameColor = card.color !== 'wild' && card.color === game.activeColor;
    return sameRank || sameColor;
  }
  return card.face === 'wild' || card.face === 'wild4' || card.color === game.activeColor || card.face === game.topCard?.face;
}

function initials(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || '?';
}

interface SeatCoords {
  leftPct: number;
  topPct: number;
  fromX: number;
  fromY: number;
}

function computeSeat(index: number, count: number): SeatCoords {
  if (count <= 0) return { leftPct: 50, topPct: 16, fromX: 0, fromY: -120 };
  // Spread players along a smooth arc around the table (avoiding the top-right draw pile corner).
  const startDeg = count === 1 ? 268 : 168;
  const endDeg = count === 1 ? 268 : 318;
  const t = count === 1 ? 0.5 : index / (count - 1);
  const rad = ((startDeg + (endDeg - startDeg) * t) * Math.PI) / 180;
  const rx = count >= 6 ? 41 : 38;
  const ry = count >= 6 ? 34 : 32;
  const leftPct = 47 + Math.cos(rad) * rx;
  const topPct = 51 + Math.sin(rad) * ry;
  return {
    leftPct,
    topPct,
    fromX: Math.round((leftPct - 50) * 5.2),
    fromY: Math.round((topPct - 50) * 2.8),
  };
}

function getSeatTiltDeg(
  playerId: string | null | undefined,
  myId: string,
  opponents: PublicPlayer[],
  useArcSeating: boolean,
): number {
  if (!playerId) return 0;
  if (playerId === myId) return 2;
  const oppIdx = opponents.findIndex(player => player.id === playerId);
  if (oppIdx < 0) return 0;
  if (useArcSeating) {
    const seat = computeSeat(oppIdx, opponents.length);
    return Math.max(-34, Math.min(34, Math.round(((seat.leftPct - 50) / 40) * 30)));
  }
  const t = opponents.length <= 1 ? 0.5 : oppIdx / (opponents.length - 1);
  return Math.round((t - 0.5) * 44);
}

function drawModeLabel(mode: DrawMode): string {
  if (mode === 'match-color') return 'Draw until match color';
  if (mode === 'until-playable') return 'Draw until playable card';
  return 'Draw 1';
}

function drawButtonLabel(mode: DrawMode, pendingDraw: number): string {
  if (pendingDraw > 0) return `Draw +${pendingDraw}`;
  if (mode === 'match-color') return 'Draw to match';
  if (mode === 'until-playable') return 'Draw playable';
  return 'Draw 1';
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

      <label className="field-label" htmlFor="draw-mode-rule">DRAW RULE</label>
      <select id="draw-mode-rule" value={settings.drawMode} disabled={disabled} onChange={event => change('drawMode', event.target.value as DrawMode)}>
        <option value="draw-1">Draw 1</option>
        <option value="match-color">Draw until match color</option>
        <option value="until-playable">Draw until playable card</option>
      </select>
      <p className="field-hint">Wild / +4 (no color) count as eligible. Colored utility cards must still match color.</p>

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
  const [loadingFile, setLoadingFile] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPreviewFailed(false);
  }, [imageUrl]);

  async function onPickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    setLoadingFile(true);
    try {
      const dataUrl = await compressImageFile(file);
      setImageUrl(dataUrl);
      setPreviewFailed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load that image file.');
    } finally {
      setLoadingFile(false);
    }
  }

  function apply() {
    if (type === 'image') {
      const trimmed = imageUrl.trim();
      if (!isValidImageBackground(trimmed)) {
        setError('Enter a valid http:// or https:// image URL, or browse a local image file.');
        return;
      }
      onApply({ type, value: trimmed });
      onClose();
      return;
    }
    onApply(type === 'color' ? { type, value: color } : { type, value: gradient });
    onClose();
  }

  const isDataUrl = imageUrl.startsWith('data:image/');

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
          <button className={type === 'image' ? 'active' : ''} onClick={() => setType('image')}><Images size={15} /> Image</button>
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
            <label className="field-label" htmlFor="room-image-url">IMAGE LINK OR LOCAL FILE</label>
            <input
              id="room-image-url"
              type="url"
              placeholder="https://example.com/background.jpg"
              value={isDataUrl ? '' : imageUrl}
              onChange={event => { setError(''); setImageUrl(event.target.value); }}
            />
            <div className="file-upload-row">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={event => void onPickFile(event)}
              />
              <button
                type="button"
                className="button-secondary file-browse-button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loadingFile}
              >
                {loadingFile ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}
                {loadingFile ? 'Optimizing…' : 'Browse local file'}
              </button>
              {imageUrl && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => { setImageUrl(''); setPreviewFailed(false); setError(''); }}
                >
                  Clear
                </button>
              )}
            </div>
            {imageUrl && isValidImageBackground(imageUrl) && !previewFailed && (
              <div className="bg-preview-box">
                <img
                  src={imageUrl}
                  alt="Background preview"
                  referrerPolicy="no-referrer"
                  onError={() => setPreviewFailed(true)}
                />
                {isDataUrl && <span className="bg-preview-tag">Local image ready (shared with room)</span>}
              </div>
            )}
            {previewFailed && (
              <p className="inline-error"><AlertCircle size={15} />That link could not load an image. Use a direct image URL (ending in .jpg/.png/.webp) or browse a local file.</p>
            )}
            <p className="field-hint">Local images are resized automatically so everyone in the room sees them.</p>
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
  const [drawMode, setDrawMode] = useState<GameSettings['drawMode']>(DEFAULT_SETTINGS.drawMode);
  const [wiaSeconds, setWiaSeconds] = useState<GameSettings['wiaSeconds']>(DEFAULT_SETTINGS.wiaSeconds);
  const [backgroundType, setBackgroundType] = useState<RoomBackground['type']>('gradient');
  const [backgroundColor, setBackgroundColor] = useState('#172c45');
  const [backgroundUrl, setBackgroundUrl] = useState('');
  const [loadingBgFile, setLoadingBgFile] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const homeFileRef = useRef<HTMLInputElement | null>(null);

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

  async function onPickHomeFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setHomeError('');
    setLoadingBgFile(true);
    try {
      const dataUrl = await compressImageFile(file);
      setBackgroundUrl(dataUrl);
      setBackgroundType('image');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : 'Could not load that image.');
    } finally {
      setLoadingBgFile(false);
    }
  }

  async function create() {
    setHomeError('');
    if (!name.trim()) { setHomeError('Choose a nickname first.'); return; }
    if (backgroundType === 'image' && !isValidImageBackground(backgroundUrl)) {
      setHomeError('Enter a valid image link, browse a local image, or choose a gradient / color.');
      return;
    }
    setBusy(true);
    try {
      const roomId = await gameStore.createRoom(name, {
        stacking,
        lastCard,
        drawMode,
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
    if (!joinValue.trim()) { setHomeError('Paste the room code or invite link.'); return; }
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
    if (!joinValue.trim()) { setHomeError('Paste the room code or invite link.'); return; }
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
                <div><label className="field-label" htmlFor="home-draw-mode">DRAW RULE</label><select id="home-draw-mode" value={drawMode} onChange={event => setDrawMode(event.target.value as DrawMode)}><option value="draw-1">Draw 1</option><option value="match-color">Until match color</option><option value="until-playable">Until playable</option></select></div>
                <div><label className="field-label" htmlFor="home-wia">WIA TIMER</label><select id="home-wia" value={wiaSeconds} onChange={event => setWiaSeconds(Number(event.target.value) as GameSettings['wiaSeconds'])}><option value={2}>2 seconds</option><option value={3}>3 seconds</option><option value={4}>4 seconds</option><option value={5}>5 seconds</option></select></div>
              </div>
              <div className="panel-divider"><span>ROOM BACKGROUND</span></div>
              <div className="background-options">
                <button className={backgroundType === 'gradient' ? 'selected' : ''} onClick={() => setBackgroundType('gradient')}><span className="background-swatch swatch-gradient" />Gradient</button>
                <button className={backgroundType === 'color' ? 'selected' : ''} onClick={() => setBackgroundType('color')}><span className="background-swatch swatch-color" />Color</button>
                <button className={backgroundType === 'image' ? 'selected' : ''} onClick={() => setBackgroundType('image')}><span className="background-swatch swatch-image" />Image</button>
              </div>
              {backgroundType === 'color' && <div className="home-color-row"><input type="color" value={backgroundColor} onChange={event => setBackgroundColor(event.target.value)} /><span>{backgroundColor.toUpperCase()}</span></div>}
              {backgroundType === 'image' && (
                <div className="home-image-picker">
                  <input
                    className="image-input-small"
                    type="url"
                    placeholder="https://example.com/background.jpg"
                    value={backgroundUrl.startsWith('data:image/') ? '' : backgroundUrl}
                    onChange={event => setBackgroundUrl(event.target.value)}
                  />
                  <div className="file-upload-row">
                    <input ref={homeFileRef} type="file" accept="image/*" className="sr-only" onChange={event => void onPickHomeFile(event)} />
                    <button type="button" className="button-secondary file-browse-button" onClick={() => homeFileRef.current?.click()} disabled={loadingBgFile}>
                      {loadingBgFile ? <LoaderCircle className="spin" size={14} /> : <Upload size={14} />}
                      {loadingBgFile ? 'Optimizing…' : 'Browse local file'}
                    </button>
                    {backgroundUrl && (
                      <button type="button" className="text-button" onClick={() => setBackgroundUrl('')}>Clear</button>
                    )}
                  </div>
                  {backgroundUrl && isValidImageBackground(backgroundUrl) && (
                    <div className="bg-preview-box bg-preview-compact">
                      <img src={backgroundUrl} alt="Selected background" referrerPolicy="no-referrer" />
                    </div>
                  )}
                </div>
              )}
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

function HandStackButton({
  side,
  count,
  canHover,
  onStep,
}: {
  side: 'left' | 'right';
  count: number;
  canHover: boolean;
  onStep: () => void;
}) {
  const hoverTimerRef = useRef<number | null>(null);
  const trigger = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    onStep();
  };
  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);

  return (
    <button
      type="button"
      className={`hand-stack-button hand-stack-${side}`}
      onClick={trigger}
      onMouseEnter={canHover ? () => {
        if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = window.setTimeout(() => {
          hoverTimerRef.current = null;
          onStep();
        }, 160);
      } : undefined}
      onMouseLeave={canHover ? () => {
        if (hoverTimerRef.current !== null) {
          window.clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
      } : undefined}
      aria-label={`Show ${side === 'left' ? 'previous' : 'next'} cards (${count} hidden)`}
      title={`${count} more card${count === 1 ? '' : 's'} — ${canHover ? 'hover or click' : 'tap'} to flip`}
    >
      <span className="stack-card-layer stack-layer-2" aria-hidden="true" />
      <span className="stack-card-layer stack-layer-1" aria-hidden="true" />
      <span className="stack-card-front">
        <span className="stack-arrow">{side === 'left' ? '‹' : '›'}</span>
        <strong>{count}</strong>
        <span className="stack-sub">{side === 'left' ? 'PREV' : 'NEXT'}</span>
      </span>
    </button>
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
  const maxVisible = useMaxVisibleCards();
  const canHover = useHoverCapable();
  const [copied, setCopied] = useState(false);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedWild, setSelectedWild] = useState<Card | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [settingsDraft, setSettingsDraft] = useState<GameSettings | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [handPage, setHandPage] = useState(0);
  const [throwOrigin, setThrowOrigin] = useState<{ x: number; y: number }>({ x: 0, y: 120 });
  const [activeHype, setActiveHype] = useState<WiaOutcome | null>(null);

  const prevPlayersRef = useRef<Record<string, number>>({});
  const prevTopCardIdRef = useRef<string | null>(null);
  const lastOutcomeAtRef = useRef<number>(0);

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

  const myId = snapshot.userId;
  const hand = snapshot.hand;
  const opponents = useMemo<PublicPlayer[]>(
    () => (game ? game.players.filter(player => player.id !== myId) : []),
    [game, myId],
  );
  const useArcSeating = opponents.length > 0 && opponents.length <= 8;

  // Trigger brief hype overlay when WIA is saved, caught/blocked, or missed.
  useEffect(() => {
    const outcome = game?.wiaOutcome;
    if (!outcome || outcome.at === lastOutcomeAtRef.current) return;
    if (Date.now() - outcome.at > 6_000) {
      lastOutcomeAtRef.current = outcome.at;
      return;
    }
    lastOutcomeAtRef.current = outcome.at;
    setActiveHype(outcome);
    const timer = window.setTimeout(() => setActiveHype(null), 2_400);
    return () => window.clearTimeout(timer);
  }, [game?.wiaOutcome]);

  // Detect which seat played the new top card so it flies in from that player's corner.
  useEffect(() => {
    if (!game) return;
    const prevCounts = prevPlayersRef.current;
    const nextTopId = game.topCard?.id ?? null;

    if (prevTopCardIdRef.current && nextTopId && nextTopId !== prevTopCardIdRef.current) {
      const actorId = game.lastPlayedBy;
      let actor = actorId ? game.players.find(player => player.id === actorId) : undefined;
      if (!actor) {
        actor = game.players.find(
          player => prevCounts[player.id] !== undefined && player.cardCount < prevCounts[player.id],
        );
      }
      if (!actor && game.lastEvent) {
        actor = game.players.find(player => game.lastEvent.startsWith(`${player.name} played`));
      }
      if (actor?.id === myId) {
        setThrowOrigin({ x: 0, y: 165 });
      } else if (actor) {
        const oppIdx = opponents.findIndex(player => player.id === actor!.id);
        if (oppIdx >= 0 && useArcSeating) {
          const seat = computeSeat(oppIdx, opponents.length);
          setThrowOrigin({ x: seat.fromX, y: seat.fromY });
        } else {
          setThrowOrigin({ x: -120, y: -120 });
        }
      } else {
        setThrowOrigin({ x: 150, y: -120 });
      }
    }

    const updatedCounts: Record<string, number> = {};
    for (const player of game.players) updatedCounts[player.id] = player.cardCount;
    prevPlayersRef.current = updatedCounts;
    prevTopCardIdRef.current = nextTopId;
  }, [game?.topCard?.id, game?.lastPlayedBy, game?.players, game?.lastEvent, myId, opponents, useArcSeating]);

  // Keep hand pagination clamped when cards are played/drawn or screen size changes.
  const totalPages = Math.max(1, Math.ceil(hand.length / maxVisible));
  useEffect(() => {
    setHandPage(prev => Math.min(prev, totalPages - 1));
  }, [totalPages]);

  // Clear selection if turn ends or selected card is no longer valid/in hand.
  useEffect(() => {
    if (!game || !selectedCardId) return;
    const card = hand.find(item => item.id === selectedCardId);
    if (!card || !canPlay(card, game, hand, game.currentPlayerId === myId)) {
      setSelectedCardId(null);
    }
  }, [game, hand, myId, selectedCardId]);

  if (!game) return null;
  const isHost = snapshot.isHost;
  const myTurn = game.currentPlayerId === myId;
  const finished = game.status === 'finished';
  const host = game.players.find(player => player.id === game.hostId);
  const displayCode = getDisplayRoomCode(snapshot.roomId);
  const inviteUrl = makeRoomInvite(snapshot.roomId);
  const wiaPlayer = game.wia ? game.players.find(player => player.id === game.wia?.playerId) : undefined;
  const isWiaPlayer = game.wia?.playerId === myId;
  const background = backgroundStyle(game.background);

  const startIndex = handPage * maxVisible;
  const endIndex = Math.min(hand.length, startIndex + maxVisible);
  const visibleCards = hand.slice(startIndex, endIndex);
  const leftHiddenCount = startIndex;
  const rightHiddenCount = hand.length - endIndex;

  const selectedCard = selectedCardId ? hand.find(card => card.id === selectedCardId) ?? null : null;
  const canPlaySelected = Boolean(selectedCard && canPlay(selectedCard, game, hand, myTurn) && !finished);
  const canDrawNow = Boolean(myTurn && game.phase === 'turn' && !finished && (!game.hasDrawnThisTurn || game.pendingDraw > 0));
  const canEndTurn = Boolean(myTurn && game.phase === 'turn' && game.pendingDraw === 0 && !finished);
  const topTiltDeg = getSeatTiltDeg(game.lastPlayedBy, myId, opponents, useArcSeating);
  const prevTiltDeg = getSeatTiltDeg(game.previousPlayedBy, myId, opponents, useArcSeating);
  const drawMode = game.settings.drawMode ?? 'draw-1';

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setShowInvite(true);
    }
  }

  async function commitPlay(card: Card) {
    if (card.face === 'wild' || card.face === 'wild4') {
      setSelectedWild(card);
      return;
    }
    setSelectedCardId(null);
    await gameStore.act({ type: 'PLAY_CARD', cardId: card.id });
  }

  async function onCardClick(card: Card, playable: boolean) {
    if (!playable || finished) return;
    if (selectedCardId === card.id) {
      await commitPlay(card);
    } else {
      setSelectedCardId(card.id);
    }
  }

  async function playSelectedCard() {
    if (!selectedCard || !canPlaySelected) return;
    await commitPlay(selectedCard);
  }

  async function chooseWild(color: NormalColor) {
    if (!selectedWild) return;
    const chosen = selectedWild;
    setSelectedWild(null);
    setSelectedCardId(null);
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
      {game.background.type === 'image' && game.background.value && (
        <img
          className="room-bg-img"
          src={game.background.value}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
        />
      )}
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

          {rulesOpen && <div className="rules-popover"><button className="popover-close" onClick={() => setRulesOpen(false)}><X size={14} /></button><strong>House rules</strong><p>Stacking: {game.settings.stacking === 'none' ? 'Off' : game.settings.stacking === 'unrestricted' ? 'No restriction' : 'Same number or same color'}.</p><p>Final card: {game.settings.lastCard === 'any' ? 'Any card' : game.settings.lastCard === 'number' ? 'Number only' : 'Utility only'}.</p><p>Draw rule: {drawModeLabel(drawMode)}.</p><p>Wia timer: {game.settings.wiaSeconds} seconds.</p></div>}

          {!useArcSeating && opponents.length > 0 && (
            <div className="opponents-strip" aria-label="Players in this game">
              {opponents.map((player, index) => (
                <div className={`opponent-chip ${player.id === game.currentPlayerId ? 'is-active' : ''} ${!player.connected ? 'is-away' : ''}`} key={player.id}>
                  <div className={`player-avatar avatar-${index % 6}`}>{initials(player.name)}</div>
                  <div className="opponent-info"><strong>{player.name}</strong><span>{player.cardCount} cards</span></div>
                  {player.id === game.currentPlayerId && <span className="turn-pip" />}
                  {player.cardCount === 1 && <span className="one-card-dot" title="One card left" />}
                </div>
              ))}
            </div>
          )}

          <div className={`table-stage ${useArcSeating ? 'has-arc-seats' : ''}`}>
            <div className="table-glow" />

            {/* Draw pile pinned to top-right corner */}
            <div className="draw-pile-corner">
              <button
                className="draw-pile-button"
                disabled={!canDrawNow}
                onClick={() => gameStore.act({ type: 'DRAW_CARDS' })}
                aria-label={game.pendingDraw > 0 ? `Draw ${game.pendingDraw} penalty cards` : 'Draw a card'}
              >
                <CardBack small />
                <span className="pile-count">{game.drawPileCount}</span>
              </button>
              <span className="pile-label">PILE</span>
            </div>

            {/* Opponents seated around the table arc */}
            {useArcSeating && opponents.map((player, index) => {
              const seat = computeSeat(index, opponents.length);
              return (
                <div
                  key={player.id}
                  className={`table-seat ${player.id === game.currentPlayerId ? 'is-active' : ''} ${!player.connected ? 'is-away' : ''}`}
                  style={{ left: `${seat.leftPct}%`, top: `${seat.topPct}%` }}
                >
                  <div className={`player-avatar avatar-${index % 6}`}>{initials(player.name)}</div>
                  <div className="opponent-info"><strong>{player.name}</strong><span>{player.cardCount} cards</span></div>
                  {player.id === game.currentPlayerId && <span className="turn-pip" />}
                  {player.cardCount === 1 && <span className="one-card-dot" title="One card left" />}
                </div>
              );
            })}

            <div className="turn-announcement">
              {finished ? <><Trophy size={16} /> {game.players.find(player => player.id === game.winnerId)?.name ?? 'Someone'} wins!</> : myTurn ? <><Sparkles size={15} /> Your turn</> : <><Clock3 size={15} /> {game.players.find(player => player.id === game.currentPlayerId)?.name ?? 'Waiting'} is playing</>}
            </div>

            {game.pendingDraw > 0 && <div className="stack-alert"><span className="stack-alert-value">+{game.pendingDraw}</span><span>cards waiting — stack or draw</span></div>}

            {activeHype && (
              <div className={`wia-hype-overlay hype-${activeHype.kind}`} key={activeHype.at} aria-live="assertive">
                <div className="wia-hype-ring" aria-hidden="true" />
                <div className="wia-hype-badge">
                  <span className="wia-hype-kicker">
                    {activeHype.kind === 'saved' ? 'SAFE!' : activeHype.kind === 'caught' ? 'BLOCKED!' : 'TOO SLOW!'}
                  </span>
                  <strong>
                    {activeHype.kind === 'saved'
                      ? 'WIA!'
                      : activeHype.kind === 'caught'
                        ? 'CAUGHT! +2'
                        : 'MISSED! +2'}
                  </strong>
                  <span className="wia-hype-sub">
                    {activeHype.kind === 'saved'
                      ? `${activeHype.targetName} called Wia in time!`
                      : activeHype.kind === 'caught'
                        ? `${activeHype.catcherName ?? 'Someone'} blocked ${activeHype.targetName}!`
                        : `${activeHype.targetName} forgot to call Wia!`}
                  </span>
                </div>
              </div>
            )}

            <div className="table-center-content">
              <div className="discard-column">
                <div className="discard-stack">
                  {game.previousCard && (
                    <div
                      className="previous-card-wrap"
                      key={`prev-${game.previousCard.id}`}
                      style={{ '--prev-tilt': `${prevTiltDeg}deg` } as CSSProperties}
                      title="Previous card played"
                    >
                      <CardView card={game.previousCard} />
                    </div>
                  )}
                  <div
                    className="discard-pile"
                    key={game.topCard?.id ?? 'empty'}
                    style={{
                      '--from-x': `${throwOrigin.x}px`,
                      '--from-y': `${throwOrigin.y}px`,
                      '--card-tilt': `${topTiltDeg}deg`,
                    } as CSSProperties}
                  >
                    {game.topCard ? <CardView card={game.topCard} /> : <div className="empty-discard">PLAY<br />HERE</div>}
                  </div>
                </div>
                <span className="pile-label">{game.previousCard ? 'PREV · ACTIVE' : 'ON THE TABLE'}</span>
                {game.activeColor && <span className={`active-color-tag color-tag-${game.activeColor}`}><i /> {game.activeColor.toUpperCase()}</span>}
              </div>
            </div>

            <div className="table-bottom-info">
              <span className="round-direction"><RotateCcw size={13} className={game.direction === -1 ? 'reverse-direction' : ''} /> {game.direction === 1 ? 'Clockwise' : 'Counter-clockwise'}</span>
              <span className="last-event">{game.lastEvent}</span>
            </div>
          </div>

          {finished && (
            <div className="winner-banner"><div className="winner-cup"><Trophy size={22} /></div><div><span className="eyebrow">ROUND WINNER</span><strong>{game.players.find(player => player.id === game.winnerId)?.name ?? 'Player'}</strong></div>{isHost && <button className="button-primary" onClick={() => gameStore.act({ type: 'RESET_ROUND' })}>Play again <RotateCcw size={15} /></button>}</div>
          )}

          {/* Big middle-bottom action bar: Draw + Play + reserved WIA/CATCH slot */}
          <div className="table-action-bar">
            <button
              className="button-secondary action-pill draw-action"
              disabled={!canDrawNow}
              onClick={() => gameStore.act({ type: 'DRAW_CARDS' })}
            >
              <ArrowDownToLine size={18} />
              <span>{drawButtonLabel(drawMode, game.pendingDraw)}</span>
            </button>

            <button
              className={`button-primary action-pill play-action ${canPlaySelected ? 'is-ready' : ''}`}
              disabled={!canPlaySelected}
              onClick={playSelectedCard}
            >
              <Play size={17} />
              <span>{selectedCard ? 'Play card' : 'Select a card'}</span>
            </button>

            <div className="wia-slot">
              {game.wia ? (
                <button
                  className={`wia-action-button ${isWiaPlayer ? 'is-own' : 'is-catch'}`}
                  onClick={() => gameStore.act({ type: isWiaPlayer ? 'WIA_PRESS' : 'WIA_CATCH' })}
                >
                  <span>{isWiaPlayer ? 'WIA! ⚡' : 'CATCH! ✋'}</span>
                  <small>{secondsLeft}s{!isWiaPlayer && wiaPlayer ? ` · ${wiaPlayer.name}` : ''}</small>
                </button>
              ) : canEndTurn ? (
                <button
                  className="button-secondary action-pill end-turn-action"
                  onClick={() => gameStore.act({ type: 'END_TURN' })}
                >
                  <span>End turn</span>
                  <ArrowRight size={16} />
                </button>
              ) : (
                <div className="wia-slot-placeholder" aria-hidden="true">WIA</div>
              )}
            </div>
          </div>

          {/* Invisible curved hand fan with dynamic screen-size paging & side stacks */}
          <div className={`your-hand-area ${myTurn && !finished ? 'your-turn' : ''}`}>
            <div className="hand-meta-row">
              <span className="hand-count-label">
                {hand.length} card{hand.length === 1 ? '' : 's'}
                {totalPages > 1 ? ` · showing ${startIndex + 1}–${endIndex}` : ''}
              </span>
              {myTurn && !finished ? (
                <span className="your-turn-pill"><span className="live-dot" /> YOUR TURN</span>
              ) : (
                <span className="waiting-turn-label">{game.players.find(player => player.id === game.currentPlayerId)?.name ?? 'Round over'} is up</span>
              )}
            </div>

            <div className="hand-fan-row" aria-label="Your cards">
              {leftHiddenCount > 0 && (
                <HandStackButton
                  side="left"
                  count={leftHiddenCount}
                  canHover={canHover}
                  onStep={() => setHandPage(prev => Math.max(0, prev - 1))}
                />
              )}

              <div className="hand-fan-arc">
                {visibleCards.map((card, index) => {
                  const playable = canPlay(card, game, hand, myTurn);
                  const isSelected = selectedCardId === card.id;
                  const count = visibleCards.length;
                  const mid = (count - 1) / 2;
                  const norm = count <= 1 ? 0 : (index - mid) / Math.max(1, mid);
                  const maxAngle = count <= 5 ? 8 : count <= 10 ? 15 : 19;
                  const maxDrop = count <= 5 ? 12 : count <= 10 ? 28 : 34;
                  const fanAngle = norm * maxAngle;
                  const fanDrop = norm * norm * maxDrop;
                  const overlapPx = count <= 5 ? -10 : count <= 8 ? -24 : count <= 12 ? -34 : count <= 16 ? -40 : -45;
                  return (
                    <div
                      className={`hand-card-wrap ${isSelected ? 'is-selected' : ''} ${playable ? 'is-playable' : ''}`}
                      style={{
                        zIndex: isSelected ? 120 : index + 1,
                        marginLeft: index === 0 ? 0 : `${overlapPx}px`,
                        animationDelay: `${Math.min(index * 22, 220)}ms`,
                        '--fan-angle': `${fanAngle.toFixed(2)}deg`,
                        '--fan-drop': `${fanDrop.toFixed(1)}px`,
                      } as CSSProperties}
                      key={card.id}
                    >
                      <CardView
                        card={card}
                        onClick={() => void onCardClick(card, playable)}
                        disabled={!playable || finished}
                        selected={isSelected}
                      />
                    </div>
                  );
                })}
                {hand.length === 0 && <span className="empty-hand">No cards in hand.</span>}
              </div>

              {rightHiddenCount > 0 && (
                <HandStackButton
                  side="right"
                  count={rightHiddenCount}
                  canHover={canHover}
                  onStep={() => setHandPage(prev => Math.min(totalPages - 1, prev + 1))}
                />
              )}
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
