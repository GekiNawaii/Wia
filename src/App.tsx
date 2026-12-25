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
  readSavedAvatar,
  readSavedPlayerName,
  writeSavedAvatar,
} from './lib/p2p';
import type {
  Card, DrawMode, GameSettings, HandSwapRule, LastCardRule, NormalColor,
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

function canPlay(card: Card, game: PublicGameState, hand: Card[], myTurn: boolean, myId: string): boolean {
  if (game.status !== 'playing') return false;
  // Jump In 1-second QTE window: only eligible players can tap their matching color + number card.
  if (game.phase === 'jumpin') {
    if (!game.jumpIn || !game.jumpIn.eligiblePlayerIds.includes(myId)) return false;
    const top = game.jumpIn.card ?? game.topCard;
    return Boolean(top && isNumberCard(card) && isNumberCard(top) && card.color === top.color && card.face === top.face);
  }
  if (game.phase !== 'turn') return false;
  // Fallback out-of-turn Jump In indicator if ever in turn phase.
  if (!myTurn) {
    if (!game.settings.jumpIn || game.pendingDraw > 0) return false;
    const top = game.topCard;
    return Boolean(top && isNumberCard(card) && isNumberCard(top) && card.color === top.color && card.face === top.face);
  }
  if (hand.length === 1 && game.settings.lastCard !== 'any') {
    if (game.settings.lastCard === 'number' && !isNumberCard(card)) return false;
    if (game.settings.lastCard === 'utility' && isNumberCard(card)) return false;
  }
  if (game.pendingDraw > 0) {
    // No U (reverse) can bounce a stacked plus penalty back!
    if (card.face === 'reverse' && game.lastPlayedBy && game.lastPlayedBy !== myId) return true;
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

function compressAvatarFile(file: File): Promise<string> {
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
        const side = Math.min(img.width || 1, img.height || 1);
        const sx = Math.floor(((img.width || side) - side) / 2);
        const sy = Math.floor(((img.height || side) - side) / 2);
        for (const size of [160, 128, 96]) {
          canvas.width = size;
          canvas.height = size;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          for (const quality of [0.8, 0.65, 0.5]) {
            const dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 60_000) {
              resolve(dataUrl);
              return;
            }
          }
        }
        reject(new Error('That avatar image is too large. Try another photo.'));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

function isValidAvatarInput(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)) {
    return value.length <= 65_000;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function PlayerAvatar({
  name,
  avatar,
  index,
  className = '',
}: {
  name: string;
  avatar?: string;
  index: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [avatar]);

  return (
    <div className={`player-avatar avatar-${index % 6} ${className}`}>
      {avatar && !failed ? (
        <img
          src={avatar}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        initials(name)
      )}
    </div>
  );
}

function AvatarEditor({
  name,
  value,
  onApply,
  onClose,
}: {
  name: string;
  value: string;
  onApply: (next: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [loadingFile, setLoadingFile] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPreviewFailed(false);
  }, [draft]);

  const isDataUrl = draft.startsWith('data:image/');

  async function onPickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    setLoadingFile(true);
    try {
      const dataUrl = await compressAvatarFile(file);
      setDraft(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load that image.');
    } finally {
      setLoadingFile(false);
    }
  }

  function apply() {
    const trimmed = draft.trim();
    if (!isValidAvatarInput(trimmed)) {
      setError('Enter a valid http:// or https:// image URL, or browse a local file.');
      return;
    }
    onApply(trimmed);
    onClose();
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card avatar-modal" role="dialog" aria-modal="true" aria-labelledby="avatar-modal-title">
        <div className="modal-heading">
          <div><span className="eyebrow">PLAYER PROFILE</span><h2 id="avatar-modal-title">Choose your avatar</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <div className="avatar-modal-preview">
          <PlayerAvatar name={name || 'Player'} avatar={draft && !previewFailed ? draft : undefined} index={0} className="avatar-preview-lg" />
          <div>
            <strong>{name || 'Player'}</strong>
            <span>Shown on the table, lobby, and player list.</span>
          </div>
        </div>

        <div className="image-url-field">
          <label className="field-label" htmlFor="avatar-url-input">IMAGE LINK OR LOCAL FILE</label>
          <input
            id="avatar-url-input"
            type="url"
            placeholder="https://example.com/avatar.jpg"
            value={isDataUrl ? '' : draft}
            onChange={event => { setError(''); setDraft(event.target.value); }}
          />
          <div className="file-upload-row">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={event => void onPickFile(event)}
            />
            <button
              type="button"
              className="button-secondary file-browse-button"
              onClick={() => fileRef.current?.click()}
              disabled={loadingFile}
            >
              {loadingFile ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}
              {loadingFile ? 'Optimizing…' : 'Browse local file'}
            </button>
            {draft && (
              <button
                type="button"
                className="text-button"
                onClick={() => { setDraft(''); setError(''); setPreviewFailed(false); }}
              >
                Remove avatar
              </button>
            )}
          </div>
          {draft && !isDataUrl && isValidAvatarInput(draft) && (
            <img
              src={draft}
              alt=""
              className="sr-only"
              referrerPolicy="no-referrer"
              onError={() => setPreviewFailed(true)}
            />
          )}
          {previewFailed && (
            <p className="inline-error"><AlertCircle size={15} />That link could not load an image. Try a direct image URL or browse a local file.</p>
          )}
          <p className="field-hint">Local images are cropped to a square and compressed automatically.</p>
        </div>

        {error && <p className="inline-error"><AlertCircle size={15} />{error}</p>}
        <div className="modal-actions">
          <button className="button-secondary" onClick={onClose}>Cancel</button>
          <button className="button-primary" onClick={apply}>Save avatar <Check size={16} /></button>
        </div>
      </section>
    </div>
  );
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

function getDrawStepMs(cardCount: number): number {
  return Math.max(500, 1_500 - Math.max(0, cardCount - 1) * 100);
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

      <label className="field-label" htmlFor="handswap-rule">HANDSWAP</label>
      <select id="handswap-rule" value={settings.handSwap ?? 'off'} disabled={disabled} onChange={event => change('handSwap', event.target.value as HandSwapRule)}>
        <option value="off">Off</option>
        <option value="only-7">Only 7 (swap with chosen player)</option>
        <option value="only-0">Only 0 (rotate hands)</option>
        <option value="both">Both 7 &amp; 0</option>
      </select>
      <p className="field-hint">7 lets you swap with anyone; 0 rotates every hand in the current direction.</p>

      <div className="toggle-rule-list">
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={Boolean(settings.jumpIn)}
            disabled={disabled}
            onChange={event => change('jumpIn', event.target.checked)}
          />
          <span><strong>Jump In</strong> — drop an identical color + number out of turn</span>
        </label>
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={Boolean(settings.varRule)}
            disabled={disabled}
            onChange={event => change('varRule', event.target.checked)}
          />
          <span><strong>VAR</strong> — challenge a +2 / +4 play (+2 penalty if wrong)</span>
        </label>
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={settings.restockDraw !== false}
            disabled={disabled}
            onChange={event => change('restockDraw', event.target.checked)}
          />
          <span><strong>Continue drawing on restock</strong> — auto-restock mid-draw instead of stopping when pile empties</span>
        </label>
      </div>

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
  const [avatar, setAvatar] = useState(() => readSavedAvatar());
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [joinValue, setJoinValue] = useState('');
  const [homeError, setHomeError] = useState('');
  const [showJoin, setShowJoin] = useState(false);
  const [canResumeHost, setCanResumeHost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stacking, setStacking] = useState<GameSettings['stacking']>(DEFAULT_SETTINGS.stacking);
  const [lastCard, setLastCard] = useState<GameSettings['lastCard']>(DEFAULT_SETTINGS.lastCard);
  const [drawMode, setDrawMode] = useState<GameSettings['drawMode']>(DEFAULT_SETTINGS.drawMode);
  const [handSwap, setHandSwap] = useState<HandSwapRule>(DEFAULT_SETTINGS.handSwap);
  const [jumpIn, setJumpIn] = useState(DEFAULT_SETTINGS.jumpIn);
  const [varRule, setVarRule] = useState(DEFAULT_SETTINGS.varRule);
  const [restockDraw, setRestockDraw] = useState(DEFAULT_SETTINGS.restockDraw);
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
        handSwap,
        jumpIn,
        varRule,
        restockDraw,
        wiaSeconds,
        startingHand: 7,
      }, customBackground, avatar);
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
      await gameStore.joinRoom(joinValue, name, avatar);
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
        localAvatar={avatar}
        onUpdateAvatar={next => {
          setAvatar(next);
          writeSavedAvatar(next);
        }}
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
          <label className="field-label" htmlFor="player-name">YOUR NICKNAME &amp; AVATAR</label>
          <div className="home-identity-row">
            <button
              type="button"
              className="avatar-trigger-btn"
              onClick={() => setAvatarOpen(true)}
              title="Set your avatar (local file or image link)"
              aria-label="Set your avatar"
            >
              <PlayerAvatar name={name || 'P'} avatar={avatar || undefined} index={0} />
              <span className="avatar-edit-dot" aria-hidden="true"><Images size={10} /></span>
            </button>
            <input id="player-name" className="large-input" maxLength={18} placeholder="What should we call you?" value={name} onChange={event => setName(event.target.value)} />
          </div>
          {!showJoin ? (
            <>
              <div className="panel-divider"><span>NEW ROOM SETTINGS</span></div>
              <div className="compact-rule-grid">
                <div><label className="field-label" htmlFor="home-stacking">STACKING</label><select id="home-stacking" value={stacking} onChange={event => setStacking(event.target.value as StackingRule)}><option value="same-number-or-color">Same number / color</option><option value="none">No stacking</option><option value="unrestricted">No restriction</option></select></div>
                <div><label className="field-label" htmlFor="home-last-card">FINAL CARD</label><select id="home-last-card" value={lastCard} onChange={event => setLastCard(event.target.value as LastCardRule)}><option value="number">Number only</option><option value="utility">Utility only</option><option value="any">Any card</option></select></div>
                <div><label className="field-label" htmlFor="home-draw-mode">DRAW RULE</label><select id="home-draw-mode" value={drawMode} onChange={event => setDrawMode(event.target.value as DrawMode)}><option value="draw-1">Draw 1</option><option value="match-color">Until match color</option><option value="until-playable">Until playable</option></select></div>
                <div><label className="field-label" htmlFor="home-handswap">HANDSWAP</label><select id="home-handswap" value={handSwap} onChange={event => setHandSwap(event.target.value as HandSwapRule)}><option value="off">Off</option><option value="only-7">Only 7</option><option value="only-0">Only 0</option><option value="both">Both 7 &amp; 0</option></select></div>
                <div className="rule-span-full"><label className="field-label" htmlFor="home-wia">WIA TIMER</label><select id="home-wia" value={wiaSeconds} onChange={event => setWiaSeconds(Number(event.target.value) as GameSettings['wiaSeconds'])}><option value={2}>2 seconds</option><option value={3}>3 seconds</option><option value={4}>4 seconds</option><option value={5}>5 seconds</option></select></div>
              </div>
              <div className="special-toggles-grid" role="group" aria-label="Special rules">
                <label className={`toggle-pill-card ${jumpIn ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={jumpIn} onChange={event => setJumpIn(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>Jump In</span>
                </label>
                <label className={`toggle-pill-card ${varRule ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={varRule} onChange={event => setVarRule(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>VAR</span>
                </label>
                <label className={`toggle-pill-card ${restockDraw ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={restockDraw} onChange={event => setRestockDraw(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>Restock</span>
                </label>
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
      {avatarOpen && (
        <AvatarEditor
          name={name}
          value={avatar}
          onApply={next => {
            setAvatar(next);
            writeSavedAvatar(next);
          }}
          onClose={() => setAvatarOpen(false)}
        />
      )}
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
  localAvatar,
  onUpdateAvatar,
}: {
  snapshot: ReturnType<typeof gameStore.getSnapshot>;
  onLeave: () => void;
  onOpenTheme: () => void;
  themeOpen: boolean;
  onCloseTheme: () => void;
  localAvatar: string;
  onUpdateAvatar: (next: string) => void;
}) {
  const game = snapshot.game;
  const maxVisible = useMaxVisibleCards();
  const canHover = useHoverCapable();
  const [copied, setCopied] = useState(false);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedWild, setSelectedWild] = useState<Card | null>(null);
  const [selectedSwapCard, setSelectedSwapCard] = useState<Card | null>(null);
  const [varStage, setVarStage] = useState<'call' | 'shuffle' | 'result'>('call');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [settingsDraft, setSettingsDraft] = useState<GameSettings | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [handPage, setHandPage] = useState(0);
  const [throwOrigin, setThrowOrigin] = useState<{ x: number; y: number }>({ x: 0, y: 120 });
  const [activeHype, setActiveHype] = useState<WiaOutcome | null>(null);
  const [displayedHand, setDisplayedHand] = useState<Card[]>(snapshot.hand);
  const [flyingDraws, setFlyingDraws] = useState<Array<{
    id: number;
    toLeftPct: number;
    toTopPct: number;
    delayMs: number;
    durationMs: number;
  }>>([]);

  const prevPlayersRef = useRef<Record<string, number>>({});
  const prevTopCardIdRef = useRef<string | null>(null);
  const lastOutcomeAtRef = useRef<number>(0);
  const drawAnimIdRef = useRef<number>(0);
  const handRevealTimerRef = useRef<number | null>(null);
  const displayedHandRef = useRef<Card[]>(snapshot.hand);
  const lastHandSigRef = useRef<string>(snapshot.hand.map(c => c.id).join('|'));
  const varLocalStartRef = useRef<{ key: number; localStart: number } | null>(null);

  useEffect(() => {
    displayedHandRef.current = displayedHand;
  }, [displayedHand]);

  // Single-source-of-truth sequential card draw into hand:
  // <= 5 cards drawn: 2s per card (flight + arrival synced)
  //  > 5 cards drawn: 1s per card (flight + arrival synced)
  // Keyed by card-ID signature so unrelated Firebase snapshots never reset or dump the queue.
  const handSignature = snapshot.hand.map(card => card.id).join('|');
  useEffect(() => {
    if (handSignature === lastHandSigRef.current) return;
    lastHandSigRef.current = handSignature;

    if (handRevealTimerRef.current !== null) {
      window.clearTimeout(handRevealTimerRef.current);
      handRevealTimerRef.current = null;
    }

    const current = displayedHandRef.current;
    const next = snapshot.hand;
    const nextIds = new Set(next.map(card => card.id));
    const currentIds = new Set(current.map(card => card.id));

    const kept = current.filter(card => nextIds.has(card.id));
    const added = next.filter(card => !currentIds.has(card.id));

    const isHandSwapEvent = Boolean(game && /swapped hands with|rotated all hands/i.test(game.lastEvent));

    // Sync immediately on initial load, empty hand, round reset, handswap, or full hand change.
    const isWholesaleChange = isHandSwapEvent || current.length === 0 || next.length === 0 || kept.length === 0;
    if (isWholesaleChange || added.length === 0) {
      setDisplayedHand(next);
      return;
    }

    setDisplayedHand(kept);
    const stepMs = getDrawStepMs(added.length);
    let idx = 0;

    const launchNext = () => {
      if (idx >= added.length) {
        handRevealTimerRef.current = null;
        return;
      }
      const nextCard = added[idx];
      idx += 1;

      // Launch the flying card back from the top-right pile to your hand.
      drawAnimIdRef.current += 1;
      const flyId = drawAnimIdRef.current;
      setFlyingDraws(curr => [
        ...curr,
        { id: flyId, toLeftPct: 50, toTopPct: 94, delayMs: 0, durationMs: stepMs },
      ]);

      // When the flying card lands in your hand, reveal that exact card and start the next one.
      handRevealTimerRef.current = window.setTimeout(() => {
        setFlyingDraws(curr => curr.filter(item => item.id !== flyId));
        setDisplayedHand(prev => (prev.some(c => c.id === nextCard.id) ? prev : [...prev, nextCard]));
        launchNext();
      }, stepMs);
    };

    launchNext();
  }, [handSignature, snapshot.hand]);

  useEffect(() => () => {
    if (handRevealTimerRef.current !== null) {
      window.clearTimeout(handRevealTimerRef.current);
      handRevealTimerRef.current = null;
    }
  }, []);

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

    // Spawn flying card backs for OPPONENTS only when cards are drawn from the pile (skip Handswap 7 / 0).
    const isHandSwapEvent = /swapped hands with|rotated all hands/i.test(game.lastEvent);
    const newlyFlying: Array<{ id: number; toLeftPct: number; toTopPct: number; delayMs: number; durationMs: number }> = [];
    if (!isHandSwapEvent) {
      for (const player of game.players) {
        if (player.id === myId) continue;
        const prevCount = prevCounts[player.id];
        if (prevCount === undefined || player.cardCount <= prevCount) continue;
        const totalGained = player.cardCount - prevCount;
        const gained = Math.min(12, totalGained);
        const isFirstHandDeal = prevCount === 0;
        const stepMs = isFirstHandDeal ? 320 : getDrawStepMs(totalGained);
        const staggerMs = isFirstHandDeal ? 90 : stepMs;
        const oppIdx = opponents.findIndex(item => item.id === player.id);
        const seat = oppIdx >= 0 && useArcSeating
          ? computeSeat(oppIdx, opponents.length)
          : { leftPct: 28, topPct: 14 };
        for (let i = 0; i < gained; i += 1) {
          drawAnimIdRef.current += 1;
          newlyFlying.push({
            id: drawAnimIdRef.current,
            toLeftPct: seat.leftPct,
            toTopPct: seat.topPct,
            delayMs: i * staggerMs,
            durationMs: stepMs,
          });
        }
      }
    }
    if (newlyFlying.length > 0) {
      const addedIds = new Set(newlyFlying.map(item => item.id));
      const maxEnd = Math.max(...newlyFlying.map(item => item.delayMs + item.durationMs));
      setFlyingDraws(current => [...current, ...newlyFlying]);
      window.setTimeout(() => {
        setFlyingDraws(current => current.filter(item => !addedIds.has(item.id)));
      }, maxEnd + 240);
    }

    const updatedCounts: Record<string, number> = {};
    for (const player of game.players) updatedCounts[player.id] = player.cardCount;
    prevPlayersRef.current = updatedCounts;
    prevTopCardIdRef.current = nextTopId;
  }, [game?.topCard?.id, game?.lastPlayedBy, game?.players, game?.lastEvent, myId, opponents, useArcSeating]);

  // Keep hand pagination clamped when cards are played/drawn or screen size changes.
  const totalPages = Math.max(1, Math.ceil(displayedHand.length / maxVisible));
  useEffect(() => {
    setHandPage(prev => Math.min(prev, totalPages - 1));
  }, [totalPages]);

  // Drive the 3-stage VAR animation using LOCAL elapsed time (immune to clock skew across devices):
  // 0–1s callout at caller's seat, 1–3s shuffle at target's seat, 3–5s global green ✓ / red ✕.
  useEffect(() => {
    const vc = game?.varChallenge;
    if (!vc || game?.phase !== 'var') {
      varLocalStartRef.current = null;
      return;
    }
    if (!varLocalStartRef.current || varLocalStartRef.current.key !== vc.startedAt) {
      varLocalStartRef.current = { key: vc.startedAt, localStart: Date.now() };
    }
    const localStart = varLocalStartRef.current.localStart;
    const syncStage = () => {
      const elapsed = Date.now() - localStart;
      if (elapsed < 1_000) setVarStage('call');
      else if (elapsed < 3_000) setVarStage('shuffle');
      else setVarStage('result');
    };
    syncStage();
    const timer = window.setInterval(syncStage, 100);
    return () => window.clearInterval(timer);
  }, [game?.phase, game?.varChallenge?.startedAt]);

  // Clear selection if turn ends or selected card is no longer valid/in hand.
  useEffect(() => {
    if (!game || !selectedCardId) return;
    const card = hand.find(item => item.id === selectedCardId);
    if (!card || !canPlay(card, game, hand, game.currentPlayerId === myId, myId)) {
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
  const endIndex = Math.min(displayedHand.length, startIndex + maxVisible);
  const visibleCards = displayedHand.slice(startIndex, endIndex);
  const leftHiddenCount = startIndex;
  const rightHiddenCount = displayedHand.length - endIndex;

  const selectedCard = selectedCardId ? hand.find(card => card.id === selectedCardId) ?? null : null;
  const canPlaySelected = Boolean(selectedCard && canPlay(selectedCard, game, hand, myTurn, myId) && !finished);
  const canDrawNow = Boolean(myTurn && game.phase === 'turn' && !finished && (!game.hasDrawnThisTurn || game.pendingDraw > 0));
  const hasPlayableCard = Boolean(
    myTurn && game.phase === 'turn' && !finished && hand.some(card => canPlay(card, game, hand, myTurn, myId)),
  );
  const shouldHighlightDraw = Boolean(canDrawNow && !hasPlayableCard);
  const canEndTurn = Boolean(myTurn && game.phase === 'turn' && game.pendingDraw === 0 && game.hasDrawnThisTurn && !finished);
  const canCallVar = Boolean(
    game.settings.varRule &&
    myTurn &&
    game.phase === 'turn' &&
    !finished &&
    game.pendingDraw > 0 &&
    game.lastPlayedBy &&
    game.lastPlayedBy !== myId,
  );
  const isJumpInPhase = game.phase === 'jumpin' && Boolean(game.jumpIn);
  const canJumpInNow = Boolean(isJumpInPhase && game.jumpIn?.eligiblePlayerIds.includes(myId));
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
    const swapOn7 = game && (game.settings.handSwap === 'only-7' || game.settings.handSwap === 'both');
    if (swapOn7 && card.face === '7' && hand.length > 1 && opponents.length > 0) {
      setSelectedSwapCard(card);
      return;
    }
    setSelectedCardId(null);
    await gameStore.act({ type: 'PLAY_CARD', cardId: card.id });
  }

  async function confirmSwapTarget(targetId: string) {
    if (!selectedSwapCard) return;
    const card = selectedSwapCard;
    setSelectedSwapCard(null);
    setSelectedCardId(null);
    await gameStore.act({ type: 'PLAY_CARD', cardId: card.id, swapTargetId: targetId });
  }

  async function onCardClick(card: Card, playable: boolean) {
    if (!playable || finished) return;
    if (canJumpInNow) {
      setSelectedCardId(null);
      await gameStore.act({ type: 'JUMP_IN', cardId: card.id });
      return;
    }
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

  async function applyAvatar(next: string) {
    onUpdateAvatar(next);
    await gameStore.act({ type: 'SET_AVATAR', avatar: next });
  }

  const me = game.players.find(player => player.id === myId);
  const myAvatar = me?.avatar ?? localAvatar;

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
          <button className="avatar-header-btn" onClick={() => setAvatarOpen(true)} title="Change your avatar" aria-label="Change your avatar">
            <PlayerAvatar name={me?.name ?? snapshot.playerName} avatar={myAvatar || undefined} index={0} />
          </button>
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
                    {player.id === myId ? (
                      <button type="button" className="avatar-trigger-btn avatar-trigger-sm" onClick={() => setAvatarOpen(true)} title="Change your avatar">
                        <PlayerAvatar name={player.name} avatar={player.avatar ?? (myAvatar || undefined)} index={index} />
                      </button>
                    ) : (
                      <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                    )}
                    <div className="player-name-stack"><strong>{player.name}{player.id === myId ? ' (you)' : ''}</strong><span>{player.connected ? 'At the table' : 'Disconnected'}</span></div>
                    {player.id === myId && (
                      <button type="button" className="lobby-avatar-btn" onClick={() => setAvatarOpen(true)}>Avatar</button>
                    )}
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

          {rulesOpen && (
            <div className="rules-popover" role="dialog" aria-label="Active house rules">
              <button className="popover-close" onClick={() => setRulesOpen(false)} aria-label="Close rules"><X size={14} /></button>
              <strong>Active rules</strong>
              <p>
                <b>Stacking:</b>{' '}
                {game.settings.stacking === 'none'
                  ? 'Off — pending +2 / +4 must be drawn immediately.'
                  : game.settings.stacking === 'unrestricted'
                    ? 'No restriction — any +2 or +4 can stack on any +2 / +4.'
                    : 'Same number or same active color only.'}
              </p>
              <p>
                <b>Final card:</b>{' '}
                {game.settings.lastCard === 'any'
                  ? 'Any legal card can win the round.'
                  : game.settings.lastCard === 'number'
                    ? 'Must win on a number card (0–9).'
                    : 'Must win on a utility card (Skip, No U, +2, Wild, or +4).'}
              </p>
              <p>
                <b>Draw rule:</b>{' '}
                {drawMode === 'match-color'
                  ? 'Draw until matching the active color (or Wild / +4). Colored utility cards keep drawing if they do not match.'
                  : drawMode === 'until-playable'
                    ? 'Draw until you pull a playable card (Wild / +4 count as playable).'
                    : 'Draw 1 card per turn.'}{' '}
                You keep your turn after drawing and must draw or play a card to end your turn.
              </p>
              <p>
                <b>No U (⇄):</b> Reverses direction (acts as Skip with 2 players). On a stacked +2 / +4, bounces the whole stack back to the last player who stacked.
              </p>
              <p>
                <b>Handswap:</b>{' '}
                {(game.settings.handSwap ?? 'off') === 'only-7'
                  ? 'Only 7 — playing a 7 lets you swap hands with any player.'
                  : (game.settings.handSwap ?? 'off') === 'only-0'
                    ? 'Only 0 — playing a 0 rotates every hand in the current direction.'
                    : (game.settings.handSwap ?? 'off') === 'both'
                      ? 'Both 7 & 0 — 7 swaps with a chosen player; 0 rotates every hand.'
                      : 'Off.'}
              </p>
              <p>
                <b>Jump In:</b>{' '}
                {game.settings.jumpIn
                  ? 'On — when you hold an identical color & number card after someone plays, a 1-second JUMP IN! QTE opens. Tap your matching card to hijack the turn.'
                  : 'Off.'}
              </p>
              <p>
                <b>VAR:</b>{' '}
                {game.settings.varRule
                  ? 'On — challenge the last +2 / +4 play. If they had another playable card, they draw it; otherwise you draw it +2 and end your turn.'
                  : 'Off.'}
              </p>
              <p>
                <b>Pile restock draw:</b>{' '}
                {game.settings.restockDraw !== false
                  ? 'On — if the pile runs out mid-draw, it auto-restocks and you keep drawing.'
                  : 'Off — you stop drawing when the pile empties; it restocks on the next player’s turn.'}
              </p>
              <p>
                <b>Wia timer:</b> {game.settings.wiaSeconds} seconds to call WIA! before others press CATCH!.
              </p>
            </div>
          )}

          {!useArcSeating && opponents.length > 0 && (
            <div className="opponents-strip" aria-label="Players in this game">
              {opponents.map((player, index) => (
                <div className={`opponent-chip ${player.id === game.currentPlayerId ? 'is-active' : ''} ${!player.connected ? 'is-away' : ''}`} key={player.id}>
                  <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                  <div className="opponent-info"><strong>{player.name}</strong><span>{player.cardCount} cards</span></div>
                  {player.id === game.currentPlayerId && <span className="turn-pip" />}
                  {player.cardCount === 1 && <span className="one-card-dot" title="One card left" />}
                </div>
              ))}
            </div>
          )}

          <div className={`table-stage ${useArcSeating ? 'has-arc-seats' : ''} ${game.activeColor ? `table-color-${game.activeColor}` : ''}`}>
            <div className="table-glow" />

            {/* Animated direction ring showing clockwise or counter-clockwise flow */}
            <div
              className={`table-direction-orbit ${game.direction === -1 ? 'is-ccw' : 'is-cw'}`}
              aria-hidden="true"
            >
              <svg viewBox="0 0 200 120" className="direction-orbit-svg">
                <ellipse
                  cx="100"
                  cy="60"
                  rx="82"
                  ry="44"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeDasharray="10 10"
                />
              </svg>
              <span className="orbit-chevron orbit-chevron-top">›</span>
              <span className="orbit-chevron orbit-chevron-bottom">‹</span>
            </div>

            {/* Flying drawn cards traveling from top-right pile to drawing player */}
            {flyingDraws.length > 0 && (
              <div className="flying-draw-layer" aria-hidden="true">
                {flyingDraws.map(item => (
                  <div
                    key={item.id}
                    className="flying-draw-card"
                    style={{
                      '--to-left': `${item.toLeftPct}%`,
                      '--to-top': `${item.toTopPct}%`,
                      animationDelay: `${item.delayMs}ms`,
                      animationDuration: `${item.durationMs}ms`,
                    } as CSSProperties}
                  >
                    <CardBack small />
                  </div>
                ))}
              </div>
            )}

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
                  <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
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

            {/* 1-second Jump In QTE banner (shown only when an eligible player holds a matching card) */}
            {isJumpInPhase && game.jumpIn && (
              canJumpInNow ? (
                <div className="jumpin-qte-banner" key={game.jumpIn.startedAt} aria-live="assertive">
                  <div className="jumpin-qte-copy">
                    <strong>⚡ JUMP IN!</strong>
                    <span>Tap your matching card now to hijack the turn!</span>
                  </div>
                  <div className="jumpin-qte-bar"><span /></div>
                </div>
              ) : (
                <div className="jumpin-wait-pill">Jump In window…</div>
              )
            )}

            {/* 2-second big center NO U bounce animation */}
            {game.phase === 'nou' && game.noUEffect && (
              <div className="nou-cinema-overlay" key={game.noUEffect.startedAt} aria-live="assertive">
                <div className="nou-cinema-burst" aria-hidden="true" />
                <div className="nou-cinema-card">
                  <CardView card={game.noUEffect.card} />
                </div>
                <div className="nou-cinema-caption">
                  <strong>NO U!</strong>
                  <span>{game.noUEffect.actorName} bounced +{game.noUEffect.penalty} back to {game.noUEffect.targetName}!</span>
                </div>
              </div>
            )}

            {/* 5-second 3-stage VAR animation rendered globally for every player */}
            {game.phase === 'var' && game.varChallenge && (
              <div className={`var-cinema-overlay stage-${varStage}`} key={game.varChallenge.startedAt} aria-live="assertive">
                {varStage === 'call' && (() => {
                  const callerIdx = opponents.findIndex(p => p.id === game.varChallenge!.challengerId);
                  const callerSeat = game.varChallenge!.challengerId === myId
                    ? { leftPct: 50, topPct: 80 }
                    : callerIdx >= 0 && useArcSeating
                      ? computeSeat(callerIdx, opponents.length)
                      : { leftPct: 50, topPct: 26 };
                  return (
                    <div
                      className="var-callout-badge"
                      style={{ left: `${Math.max(18, Math.min(82, callerSeat.leftPct))}%`, top: `${Math.max(16, Math.min(84, callerSeat.topPct))}%` }}
                    >
                      <span className="var-card-chip">VAR</span>
                      <strong>{game.varChallenge.challengerName} called VAR!</strong>
                    </div>
                  );
                })()}

                {varStage === 'shuffle' && (() => {
                  const targetIdx = opponents.findIndex(p => p.id === game.varChallenge!.targetId);
                  const targetSeat = game.varChallenge!.targetId === myId
                    ? { leftPct: 50, topPct: 76 }
                    : targetIdx >= 0 && useArcSeating
                      ? computeSeat(targetIdx, opponents.length)
                      : { leftPct: 50, topPct: 48 };
                  return (
                    <div
                      className="var-shuffle-box var-shuffle-positioned"
                      style={{ left: `${Math.max(22, Math.min(78, targetSeat.leftPct))}%`, top: `${Math.max(24, Math.min(76, targetSeat.topPct))}%` }}
                    >
                      <div className="var-shuffle-fan" aria-hidden="true">
                        <span className="var-s-card s1" />
                        <span className="var-s-card s2" />
                        <span className="var-s-card s3" />
                        <span className="var-s-card s4" />
                      </div>
                      <strong>Checking {game.varChallenge.targetName}&apos;s hand…</strong>
                      <span>
                        {game.varChallenge.againstLabel
                          ? `Looking for a playable card vs ${game.varChallenge.againstLabel}`
                          : 'Looking for another playable card'}
                      </span>
                    </div>
                  );
                })()}

                {varStage === 'result' && (
                  <div className={`var-result-badge ${game.varChallenge.hasPlayable ? 'is-valid' : 'is-denied'}`}>
                    <div className="var-result-icon" aria-hidden="true">
                      {game.varChallenge.hasPlayable ? '✓' : '✕'}
                    </div>
                    <strong>
                      {game.varChallenge.hasPlayable
                        ? `${game.varChallenge.targetName} HAD A PLAYABLE CARD!`
                        : `${game.varChallenge.targetName} HAD NO PLAYABLE CARD!`}
                    </strong>
                    <span>
                      {game.varChallenge.hasPlayable
                        ? `${game.varChallenge.targetName} draws +${game.varChallenge.penalty}!`
                        : `${game.varChallenge.challengerName} draws +${game.varChallenge.penalty + 2} (${game.varChallenge.penalty}+2)!`}
                    </span>
                  </div>
                )}
              </div>
            )}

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
              <span className={`round-direction ${game.direction === -1 ? 'is-ccw' : 'is-cw'}`}>
                <RotateCcw size={14} className={game.direction === 1 ? 'spin-cw-slow' : 'spin-ccw-slow'} />
                {game.direction === 1 ? 'Clockwise ↻' : 'Counter-clockwise ↺'}
              </span>
              <span className="last-event">{game.lastEvent}</span>
            </div>
          </div>

          {finished && (
            <div className="winner-banner"><div className="winner-cup"><Trophy size={22} /></div><div><span className="eyebrow">ROUND WINNER</span><strong>{game.players.find(player => player.id === game.winnerId)?.name ?? 'Player'}</strong></div>{isHost && <button className="button-primary" onClick={() => gameStore.act({ type: 'RESET_ROUND' })}>Play again <RotateCcw size={15} /></button>}</div>
          )}

          {/* Big middle-bottom action bar: Draw + Play + reserved WIA/CATCH slot + optional VAR */}
          <div className={`table-action-bar ${game.settings.varRule ? 'has-var-slot' : ''}`}>
            <button
              className={`button-secondary action-pill draw-action ${shouldHighlightDraw ? 'is-highlighted' : ''}`}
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
              <span>{selectedCard ? (myTurn ? 'Play card' : 'Jump In!') : 'Select a card'}</span>
            </button>

            {game.settings.varRule && (
              <button
                className={`button-secondary action-pill var-action ${canCallVar ? 'is-ready' : ''}`}
                disabled={!canCallVar}
                onClick={() => gameStore.act({ type: 'VAR_CHALLENGE' })}
                title="Challenge the last +2 / +4 play"
              >
                <span>VAR</span>
              </button>
            )}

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
                {displayedHand.length} card{displayedHand.length === 1 ? '' : 's'}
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
                  const playable = canPlay(card, game, hand, myTurn, myId);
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
                        animationDelay: `${Math.min(index * 25, 180)}ms`,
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
                {displayedHand.length === 0 && <span className="empty-hand">No cards in hand.</span>}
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
      {selectedSwapCard && (
        <div className="modal-backdrop">
          <section className="modal-card swap-modal" role="dialog" aria-modal="true" aria-labelledby="swap-title">
            <div className="modal-heading">
              <div><span className="eyebrow">HANDSWAP · 7</span><h2 id="swap-title">Swap hands with…</h2></div>
              <button className="icon-button" onClick={() => setSelectedSwapCard(null)} aria-label="Cancel"><X size={18} /></button>
            </div>
            <div className="swap-player-list">
              {opponents.map((player, index) => (
                <button key={player.id} className="swap-player-option" onClick={() => void confirmSwapTarget(player.id)}>
                  <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                  <div><strong>{player.name}</strong><span>{player.cardCount} card{player.cardCount === 1 ? '' : 's'}</span></div>
                  <ArrowRight size={15} />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      {themeOpen && <BackgroundEditor value={game.background} onApply={applyBackground} onClose={onCloseTheme} />}
      {avatarOpen && (
        <AvatarEditor
          name={me?.name ?? snapshot.playerName}
          value={myAvatar}
          onApply={next => void applyAvatar(next)}
          onClose={() => setAvatarOpen(false)}
        />
      )}
    </main>
  );
}

function InfoIcon() { return <CircleHelp size={15} aria-hidden="true" />; }
