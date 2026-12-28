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
  readSavedLang,
  translations,
  writeSavedLang,
  type Lang,
  type Translation,
} from './lib/i18n';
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

function LanguageSwitch({
  lang,
  onChange,
  title,
}: {
  lang: Lang;
  onChange: (next: Lang) => void;
  title: string;
}) {
  return (
    <div className="lang-switch" role="group" aria-label={title} title={title}>
      <button type="button" className={lang === 'en' ? 'active' : ''} onClick={() => onChange('en')}>EN</button>
      <button type="button" className={lang === 'vi' ? 'active' : ''} onClick={() => onChange('vi')}>VI</button>
    </div>
  );
}

function AvatarEditor({
  name,
  value,
  onApply,
  onClose,
  t,
}: {
  name: string;
  value: string;
  onApply: (next: string) => void;
  onClose: () => void;
  t: Translation;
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
      setError(err instanceof Error ? err.message : t.errAvatarLoad);
    } finally {
      setLoadingFile(false);
    }
  }

  function apply() {
    const trimmed = draft.trim();
    if (!isValidAvatarInput(trimmed)) {
      setError(t.errAvatarUrlOrFile);
      return;
    }
    onApply(trimmed);
    onClose();
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card avatar-modal" role="dialog" aria-modal="true" aria-labelledby="avatar-modal-title">
        <div className="modal-heading">
          <div><span className="eyebrow">{t.playerProfile}</span><h2 id="avatar-modal-title">{t.chooseAvatar}</h2></div>
          <button className="icon-button" onClick={onClose} aria-label={t.cancel}><X size={18} /></button>
        </div>

        <div className="avatar-modal-preview">
          <PlayerAvatar name={name || 'Player'} avatar={draft && !previewFailed ? draft : undefined} index={0} className="avatar-preview-lg" />
          <div>
            <strong>{name || 'Player'}</strong>
            <span>{t.avatarShown}</span>
          </div>
        </div>

        <div className="image-url-field">
          <label className="field-label" htmlFor="avatar-url-input">{t.imageLinkOrFile}</label>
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
              {loadingFile ? t.optimizing : t.browseLocal}
            </button>
            {draft && (
              <button
                type="button"
                className="text-button"
                onClick={() => { setDraft(''); setError(''); setPreviewFailed(false); }}
              >
                {t.removeAvatar}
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
            <p className="inline-error"><AlertCircle size={15} />{t.errAvatarLoad}</p>
          )}
          <p className="field-hint">{t.localAvatarHint}</p>
        </div>

        {error && <p className="inline-error"><AlertCircle size={15} />{error}</p>}
        <div className="modal-actions">
          <button className="button-secondary" onClick={onClose}>{t.cancel}</button>
          <button className="button-primary" onClick={apply}>{t.saveAvatar} <Check size={16} /></button>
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

function drawButtonLabel(mode: DrawMode, pendingDraw: number, t: Translation): string {
  if (pendingDraw > 0) return t.drawPlus(pendingDraw);
  if (mode === 'match-color') return t.drawToMatch;
  if (mode === 'until-playable') return t.drawPlayable;
  return t.draw1Btn;
}

function RuleFields({
  settings,
  disabled,
  onChange,
  t,
}: {
  settings: GameSettings;
  disabled: boolean;
  onChange: (settings: GameSettings) => void;
  t: Translation;
}) {
  const change = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <div className="rule-fields">
      <label className="field-label" htmlFor="stacking-rule">{t.stacking}</label>
      <select id="stacking-rule" value={settings.stacking} disabled={disabled} onChange={event => change('stacking', event.target.value as StackingRule)}>
        <option value="same-number-or-color">{t.stackingSameLong}</option>
        <option value="none">{t.stackingNone}</option>
        <option value="unrestricted">{t.stackingUnrestricted}</option>
      </select>
      <p className="field-hint">{t.stackingHint}</p>

      <label className="field-label" htmlFor="last-card-rule">{t.finalCardLabel}</label>
      <select id="last-card-rule" value={settings.lastCard} disabled={disabled} onChange={event => change('lastCard', event.target.value as LastCardRule)}>
        <option value="number">{t.finalNumberLong}</option>
        <option value="utility">{t.finalUtilityLong}</option>
        <option value="any">{t.finalAny}</option>
      </select>
      <p className="field-hint">{t.finalHint}</p>

      <label className="field-label" htmlFor="draw-mode-rule">{t.drawRule}</label>
      <select id="draw-mode-rule" value={settings.drawMode} disabled={disabled} onChange={event => change('drawMode', event.target.value as DrawMode)}>
        <option value="draw-1">{t.draw1}</option>
        <option value="match-color">{t.drawMatchColorLong}</option>
        <option value="until-playable">{t.drawPlayableLong}</option>
      </select>
      <p className="field-hint">{t.drawHint}</p>

      <label className="field-label" htmlFor="handswap-rule">{t.handswap}</label>
      <select id="handswap-rule" value={settings.handSwap ?? 'off'} disabled={disabled} onChange={event => change('handSwap', event.target.value as HandSwapRule)}>
        <option value="off">{t.handswapOff}</option>
        <option value="only-7">{t.handswap7Long}</option>
        <option value="only-0">{t.handswap0Long}</option>
        <option value="both">{t.handswapBoth}</option>
      </select>
      <p className="field-hint">{t.handswapHint}</p>

      <div className="toggle-rule-list">
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={Boolean(settings.jumpIn)}
            disabled={disabled}
            onChange={event => change('jumpIn', event.target.checked)}
          />
          <span><strong>{t.jumpIn}</strong> — {t.jumpInDesc}</span>
        </label>
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={Boolean(settings.varRule)}
            disabled={disabled}
            onChange={event => change('varRule', event.target.checked)}
          />
          <span><strong>{t.varLabel}</strong> — {t.varDesc}</span>
        </label>
        <label className="toggle-rule-row">
          <input
            type="checkbox"
            checked={settings.restockDraw !== false}
            disabled={disabled}
            onChange={event => change('restockDraw', event.target.checked)}
          />
          <span><strong>{t.restock}</strong> — {t.restockDesc}</span>
        </label>
      </div>

      <label className="field-label" htmlFor="wia-time">{t.wiaWindowLabel}</label>
      <select id="wia-time" value={settings.wiaSeconds} disabled={disabled} onChange={event => change('wiaSeconds', Number(event.target.value) as GameSettings['wiaSeconds'])}>
        <option value={2}>{t.seconds(2)}</option>
        <option value={3}>{t.seconds(3)}</option>
        <option value={4}>{t.seconds(4)}</option>
        <option value={5}>{t.seconds(5)}</option>
      </select>
      <p className="field-hint">{t.wiaHint}</p>
    </div>
  );
}

function BackgroundEditor({
  value,
  onApply,
  onClose,
  t,
}: {
  value: RoomBackground;
  onApply: (next: RoomBackground) => void;
  onClose: () => void;
  t: Translation;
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
      setError(err instanceof Error ? err.message : t.errImageLoad);
    } finally {
      setLoadingFile(false);
    }
  }

  function apply() {
    if (type === 'image') {
      const trimmed = imageUrl.trim();
      if (!isValidImageBackground(trimmed)) {
        setError(t.errImageUrlOrFile);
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
          <div><span className="eyebrow">{t.roomCustomization}</span><h2 id="theme-title">{t.setTheScene}</h2></div>
          <button className="icon-button" onClick={onClose} aria-label={t.cancel}><X size={18} /></button>
        </div>
        <div className="theme-tabs">
          <button className={type === 'gradient' ? 'active' : ''} onClick={() => setType('gradient')}><Sparkles size={15} /> {t.gradient}</button>
          <button className={type === 'color' ? 'active' : ''} onClick={() => setType('color')}><Palette size={15} /> {t.solidColor}</button>
          <button className={type === 'image' ? 'active' : ''} onClick={() => setType('image')}><Images size={15} /> {t.image}</button>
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
                <span>{t.gradients[name] ?? name}</span>{gradient === css && <Check size={16} />}
              </button>
            ))}
          </div>
        )}
        {type === 'color' && (
          <div className="color-picker-row">
            <input type="color" value={color} onChange={event => setColor(event.target.value)} aria-label={t.pickSolidColor} />
            <div><strong>{color.toUpperCase()}</strong><span>{t.pickSolidColor}</span></div>
          </div>
        )}
        {type === 'image' && (
          <div className="image-url-field">
            <label className="field-label" htmlFor="room-image-url">{t.imageLinkOrFile}</label>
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
                {loadingFile ? t.optimizing : t.browseLocal}
              </button>
              {imageUrl && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => { setImageUrl(''); setPreviewFailed(false); setError(''); }}
                >
                  {t.clear}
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
                {isDataUrl && <span className="bg-preview-tag">{t.localBgReady}</span>}
              </div>
            )}
            {previewFailed && (
              <p className="inline-error"><AlertCircle size={15} />{t.errImageLoad}</p>
            )}
            <p className="field-hint">{t.localBgHint}</p>
          </div>
        )}
        {error && <p className="inline-error"><AlertCircle size={15} />{error}</p>}
        <div className="modal-actions"><button className="button-secondary" onClick={onClose}>{t.cancel}</button><button className="button-primary" onClick={apply}>{t.applyBg} <ArrowRight size={16} /></button></div>
      </section>
    </div>
  );
}

export default function App() {
  const net = useGameStore();
  const [lang, setLang] = useState<Lang>(() => readSavedLang());
  const t = translations[lang];
  const changeLang = (next: Lang) => {
    setLang(next);
    writeSavedLang(next);
  };
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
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
    if (!name.trim()) { setHomeError(t.errNickname); return; }
    if (backgroundType === 'image' && !isValidImageBackground(backgroundUrl)) {
      setHomeError(t.errImageBg);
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
      setHomeError(error instanceof Error ? error.message : t.errCreateRoom);
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    setHomeError('');
    if (!name.trim()) { setHomeError(t.errNickname); return; }
    if (!joinValue.trim()) { setHomeError(t.errJoinEmpty); return; }
    setBusy(true);
    try {
      await gameStore.joinRoom(joinValue, name, avatar);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${extractRoomId(joinValue)}`);
      setPage('room');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : t.errJoinRoom);
    } finally {
      setBusy(false);
    }
  }

  async function resume() {
    setHomeError('');
    if (!joinValue.trim()) { setHomeError(t.errJoinEmpty); return; }
    setBusy(true);
    try {
      const roomId = await gameStore.resumeHostRoom(joinValue);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${roomId}`);
      setCanResumeHost(false);
      setPage('room');
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : t.errResumeRoom);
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
        lang={lang}
        onChangeLang={changeLang}
      />
    );
  }

  const inviteCode = extractRoomId(joinValue);
  return (
    <main className="home-shell">
      <div className="home-noise" />
      <header className="home-header">
        <a className="brand-lockup" href="#top" onClick={event => event.preventDefault()}><span className="brand-mark">W</span><span>wia<span className="brand-period">.</span></span></a>
        <div className="home-header-badges">
          <span><ShieldCheck size={14} /> {t.noLogin}</span>
          <span><Wifi size={14} /> {t.anyNetwork}</span>
          <span><Users size={14} /> {t.upTo20}</span>
          <LanguageSwitch lang={lang} onChange={changeLang} title={t.langToggleTitle} />
        </div>
      </header>
      <div className="home-content" id="top">
        <section className="home-hero">
          <div className="hero-kicker"><span className="live-dot" /> {t.heroKicker}</div>
          <h1>{t.heroTitle1}<br /><span>{t.heroTitle2}</span></h1>
          <p>{t.heroDesc}</p>
          <div className="hero-card-fan" aria-hidden="true">
            <div className="fan-card fan-card-blue">7</div><div className="fan-card fan-card-yellow">⇄</div><div className="fan-card fan-card-red">+2</div><div className="fan-card fan-card-green">3</div>
          </div>
        </section>

        <section className="home-panel">
          <div className="home-panel-head"><span className="eyebrow">{t.getToTable}</span><span className="no-account"><CheckCircle2 size={13} /> {t.noAccount}</span></div>
          <label className="field-label" htmlFor="player-name">{t.nicknameAndAvatar}</label>
          <div className="home-identity-row">
            <button
              type="button"
              className="avatar-trigger-btn"
              onClick={() => setAvatarOpen(true)}
              title={t.setAvatarTitle}
              aria-label={t.setAvatarTitle}
            >
              <PlayerAvatar name={name || 'P'} avatar={avatar || undefined} index={0} />
              <span className="avatar-edit-dot" aria-hidden="true"><Images size={10} /></span>
            </button>
            <input id="player-name" className="large-input" maxLength={18} placeholder={t.nicknamePlaceholder} value={name} onChange={event => setName(event.target.value)} />
          </div>
          {!showJoin ? (
            <>
              <div className="panel-divider"><span>{t.newRoomSettings}</span></div>
              <div className="compact-rule-grid">
                <div><label className="field-label" htmlFor="home-stacking">{t.stacking}</label><select id="home-stacking" value={stacking} onChange={event => setStacking(event.target.value as StackingRule)}><option value="same-number-or-color">{t.stackingSame}</option><option value="none">{t.stackingNone}</option><option value="unrestricted">{t.stackingUnrestricted}</option></select></div>
                <div><label className="field-label" htmlFor="home-last-card">{t.finalCard}</label><select id="home-last-card" value={lastCard} onChange={event => setLastCard(event.target.value as LastCardRule)}><option value="number">{t.finalNumber}</option><option value="utility">{t.finalUtility}</option><option value="any">{t.finalAny}</option></select></div>
                <div><label className="field-label" htmlFor="home-draw-mode">{t.drawRule}</label><select id="home-draw-mode" value={drawMode} onChange={event => setDrawMode(event.target.value as DrawMode)}><option value="draw-1">{t.draw1}</option><option value="match-color">{t.drawMatchColorShort}</option><option value="until-playable">{t.drawPlayableShort}</option></select></div>
                <div><label className="field-label" htmlFor="home-handswap">{t.handswap}</label><select id="home-handswap" value={handSwap} onChange={event => setHandSwap(event.target.value as HandSwapRule)}><option value="off">{t.handswapOff}</option><option value="only-7">{t.handswap7}</option><option value="only-0">{t.handswap0}</option><option value="both">{t.handswapBoth}</option></select></div>
                <div className="rule-span-full"><label className="field-label" htmlFor="home-wia">{t.wiaTimer}</label><select id="home-wia" value={wiaSeconds} onChange={event => setWiaSeconds(Number(event.target.value) as GameSettings['wiaSeconds'])}><option value={2}>{t.seconds(2)}</option><option value={3}>{t.seconds(3)}</option><option value={4}>{t.seconds(4)}</option><option value={5}>{t.seconds(5)}</option></select></div>
              </div>
              <div className="special-toggles-grid" role="group" aria-label={t.specialRules}>
                <label className={`toggle-pill-card ${jumpIn ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={jumpIn} onChange={event => setJumpIn(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>{t.jumpIn}</span>
                </label>
                <label className={`toggle-pill-card ${varRule ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={varRule} onChange={event => setVarRule(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>{t.varLabel}</span>
                </label>
                <label className={`toggle-pill-card ${restockDraw ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={restockDraw} onChange={event => setRestockDraw(event.target.checked)} />
                  <span className="toggle-pill-dot" aria-hidden="true" />
                  <span>{t.restock}</span>
                </label>
              </div>
              <div className="panel-divider"><span>{t.roomBackground}</span></div>
              <div className="background-options">
                <button className={backgroundType === 'gradient' ? 'selected' : ''} onClick={() => setBackgroundType('gradient')}><span className="background-swatch swatch-gradient" />{t.gradient}</button>
                <button className={backgroundType === 'color' ? 'selected' : ''} onClick={() => setBackgroundType('color')}><span className="background-swatch swatch-color" />{t.colorShort}</button>
                <button className={backgroundType === 'image' ? 'selected' : ''} onClick={() => setBackgroundType('image')}><span className="background-swatch swatch-image" />{t.image}</button>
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
                      {loadingBgFile ? t.optimizing : t.browseLocal}
                    </button>
                    {backgroundUrl && (
                      <button type="button" className="text-button" onClick={() => setBackgroundUrl('')}>{t.clear}</button>
                    )}
                  </div>
                  {backgroundUrl && isValidImageBackground(backgroundUrl) && (
                    <div className="bg-preview-box bg-preview-compact">
                      <img src={backgroundUrl} alt="Selected background" referrerPolicy="no-referrer" />
                    </div>
                  )}
                </div>
              )}
              <button className="button-primary create-room-button" onClick={create} disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />}{busy ? t.creatingRoom : t.createRoom}<ArrowRight size={17} /></button>
              <button className="text-button join-toggle" onClick={() => { setShowJoin(true); setHomeError(''); }}>{t.joinToggle} <ArrowRight size={14} /></button>
            </>
          ) : (
            <>
              <div className="panel-divider"><span>{inviteCode ? t.invitedTo(inviteCode) : t.joinExisting}</span></div>
              {canResumeHost && (
                <button className="button-secondary create-room-button" onClick={resume} disabled={busy}>
                  {busy ? <LoaderCircle className="spin" size={17} /> : <RotateCcw size={17} />}
                  {t.resumeHost}
                </button>
              )}
              <label className="field-label" htmlFor="join-link">{t.roomCodeOrLink}</label>
              <textarea id="join-link" className="join-textarea" rows={2} placeholder={t.joinPlaceholder} value={joinValue} onChange={event => setJoinValue(event.target.value)} />
              <p className="field-hint">{t.joinHint}</p>
              <button className="button-primary create-room-button" onClick={join} disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <Link2 size={17} />}{busy ? t.joining : t.joinRoom}<ArrowRight size={17} /></button>
              <button className="text-button join-toggle" onClick={() => { setShowJoin(false); setHomeError(''); }}> <ArrowLeft size={14} /> {t.backToCreate}</button>
            </>
          )}
          {homeError && <div className="inline-error home-error"><AlertCircle size={15} />{homeError}</div>}
          <div className="home-footnote"><ShieldCheck size={15} /><span>{t.homeFootnote}</span></div>
        </section>
      </div>
      <footer className="home-footer"><span>{t.footerLeft}</span><span>{t.footerRight}</span></footer>
      {avatarOpen && (
        <AvatarEditor
          name={name}
          value={avatar}
          onApply={next => {
            setAvatar(next);
            writeSavedAvatar(next);
          }}
          onClose={() => setAvatarOpen(false)}
          t={t}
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
  t,
}: {
  side: 'left' | 'right';
  count: number;
  canHover: boolean;
  onStep: () => void;
  t: Translation;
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
        <span className="stack-sub">{side === 'left' ? t.prevStack : t.nextStack}</span>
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
  lang,
  onChangeLang,
}: {
  snapshot: ReturnType<typeof gameStore.getSnapshot>;
  onLeave: () => void;
  onOpenTheme: () => void;
  themeOpen: boolean;
  onCloseTheme: () => void;
  localAvatar: string;
  onUpdateAvatar: (next: string) => void;
  lang: Lang;
  onChangeLang: (next: Lang) => void;
}) {
  const t = translations[lang];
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

    // Guard against transient empty hand snapshots while the game still shows cards in our hand.
    const myPublicCardCount = game?.players.find(player => player.id === snapshot.userId)?.cardCount ?? 0;
    if (game?.status === 'playing' && next.length === 0 && myPublicCardCount > 0) {
      return;
    }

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
    (game.pendingDrawStackCount ?? (game.pendingDraw > 0 ? 1 : 0)) === 1 &&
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
        <button className="room-code-pill" onClick={copyInvite} title={t.copyInviteTitle}><span className="room-code-label">{t.roomLabel}</span><strong>{displayCode}</strong>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
        <div className="room-header-right">
          <LanguageSwitch lang={lang} onChange={onChangeLang} title={t.langToggleTitle} />
          <span className={`connection-status ${snapshot.connected ? 'online' : 'offline'}`}>{snapshot.connected ? <Wifi size={14} /> : <WifiOff size={14} />}{snapshot.connected ? t.connected : t.reconnecting}</span>
          <span className="header-player-count"><Users size={14} />{game.players.filter(player => player.connected).length}/{MAX_PLAYERS}</span>
          <button className="avatar-header-btn" onClick={() => setAvatarOpen(true)} title={t.changeAvatarTitle} aria-label={t.changeAvatarTitle}>
            <PlayerAvatar name={me?.name ?? snapshot.playerName} avatar={myAvatar || undefined} index={0} />
          </button>
          <button className="icon-button header-action" onClick={onOpenTheme} title={t.changeBgTitle} disabled={!isHost}><Palette size={17} /></button>
          <button className="icon-button header-action" onClick={() => setRulesOpen(!rulesOpen)} title={t.roomRulesTitle}><Settings2 size={17} /></button>
          <button className="icon-button header-action" onClick={onLeave} title={t.leaveRoomTitle}><DoorOpen size={17} /></button>
        </div>
      </header>

      {snapshot.notice && <div className="room-toast"><AlertCircle size={15} />{snapshot.notice}</div>}
      {snapshot.networkNote && !snapshot.networkNote.includes('Connected over HTTPS relay') && <div className="network-note"><InfoIcon />{snapshot.networkNote}</div>}

      {game.status === 'lobby' ? (
        <section className="lobby-screen">
          <div className="lobby-left">
            <div className="eyebrow"><span className="live-dot" /> {t.lobbyEyebrow}</div>
            <h1>{t.lobbyTitle1}<br /><span>{t.lobbyTitle2}</span></h1>
            <p className="lobby-description">{t.lobbyDesc}</p>
            <div className="invite-panel">
              <div><span className="room-code-label">{t.yourRoomCode}</span><strong>{displayCode}</strong></div>
              <button className="button-primary" onClick={copyInvite}>{copied ? <Check size={16} /> : <Link2 size={16} />}{copied ? t.copied : t.copyInviteLink}</button>
            </div>
            {showInvite && <div className="invite-fallback"><textarea readOnly value={inviteUrl} onFocus={event => event.currentTarget.select()} /><button onClick={() => setShowInvite(false)}><X size={14} /></button></div>}
            <div className="players-card">
              <div className="section-heading"><div><span className="eyebrow">{t.theTable}</span><h2>{t.playersHeading} <span className="count-bubble">{game.players.length}</span></h2></div><span className="max-cap">MAX {MAX_PLAYERS}</span></div>
              <div className="lobby-player-list">
                {game.players.map((player, index) => (
                  <div className="lobby-player-row" key={player.id}>
                    {player.id === myId ? (
                      <button type="button" className="avatar-trigger-btn avatar-trigger-sm" onClick={() => setAvatarOpen(true)} title={t.changeAvatarTitle}>
                        <PlayerAvatar name={player.name} avatar={player.avatar ?? (myAvatar || undefined)} index={index} />
                      </button>
                    ) : (
                      <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                    )}
                    <div className="player-name-stack"><strong>{player.name}{player.id === myId ? t.youSuffix : ''}</strong><span>{player.connected ? t.atTheTable : t.disconnected}</span></div>
                    {player.id === myId && (
                      <button type="button" className="lobby-avatar-btn" onClick={() => setAvatarOpen(true)}>{t.avatarBtn}</button>
                    )}
                    {isHost && player.id !== myId && player.connected && (
                      <button
                        type="button"
                        className="lobby-avatar-btn lobby-host-btn"
                        title={t.transferHostTitle}
                        onClick={() => void gameStore.transferHost(player.id)}
                      >
                        <Crown size={11} /> {t.makeHost}
                      </button>
                    )}
                    {player.isHost && <span className="host-label"><Crown size={12} /> {t.hostBadge}</span>}
                    <span className={`presence-dot ${player.connected ? 'online' : ''}`} />
                  </div>
                ))}
              </div>
            </div>
            {isHost ? (
              <button className="button-primary start-button" disabled={game.players.filter(player => player.connected).length < 2} onClick={() => gameStore.act({ type: 'START_GAME' })}>{t.dealCards} <ArrowRight size={17} /></button>
            ) : <div className="waiting-card"><span className="waiting-pulse" /> {t.waitingForHost(host?.name ?? 'host')}</div>}
            <p className="lobby-footnote"><ShieldCheck size={14} /> {t.lobbyFootnote}</p>
          </div>
          <aside className="lobby-right">
            <div className="side-card">
              <div className="side-card-title"><Settings2 size={17} /><div><h3>{t.houseRules}</h3><span>{isHost ? t.houseRulesHost : t.houseRulesGuest}</span></div></div>
              <RuleFields settings={settingsDraft ?? game.settings} disabled={!isHost} onChange={updateRules} t={t} />
              {!isHost && <div className="locked-note"><ShieldCheck size={14} /> {t.onlyHostRules(host?.name ?? 'host')}</div>}
            </div>
            <div className="side-card side-card-compact">
              <div className="side-card-title"><Paintbrush2 size={17} /><div><h3>{t.roomLook}</h3><span>{t.roomLookSub}</span></div></div>
              <button className="button-secondary full-width" onClick={onOpenTheme} disabled={!isHost}><Palette size={16} /> {t.customizeBg}</button>
              {!isHost && <p className="field-hint">{t.hostControlsBg}</p>}
            </div>
            <div className="side-card network-card"><div className="network-card-icon"><Wifi size={18} /></div><div><strong>{t.relayTitle}</strong><p>{t.relayDesc}</p></div></div>
          </aside>
        </section>
      ) : (
        <section className="game-screen">
          <div className="game-topline">
            <div className="game-mode-label"><span className={`status-dot ${finished ? 'finished' : 'playing'}`} />{finished ? t.roundComplete : t.liveTable}</div>
            <div className="game-meta"><span><Users size={14} /> {t.playersCount(game.players.length)}</span><span><Shuffle size={14} /> {t.drawCardsCount(game.drawPileCount)}</span></div>
            <button className="small-rules-button" onClick={() => setRulesOpen(!rulesOpen)}><CircleHelp size={14} /> {t.rulesBtn}</button>
          </div>

          {rulesOpen && (
            <div className="rules-popover" role="dialog" aria-label={t.activeRules}>
              <button className="popover-close" onClick={() => setRulesOpen(false)} aria-label={t.closeRules}><X size={14} /></button>
              <strong>{t.activeRules}</strong>
              <p><b>{t.stacking}:</b> {t.ruleStackingText(game.settings.stacking)}</p>
              <p><b>{t.finalCard}:</b> {t.ruleFinalText(game.settings.lastCard)}</p>
              <p><b>{t.drawRule}:</b> {t.ruleDrawText(drawMode)}</p>
              <p><b>No U (⇄):</b> {t.ruleNoUText}</p>
              <p><b>{t.handswap}:</b> {t.ruleHandswapText(game.settings.handSwap ?? 'off')}</p>
              <p><b>{t.jumpIn}:</b> {t.ruleJumpInText(Boolean(game.settings.jumpIn))}</p>
              <p><b>{t.varLabel}:</b> {t.ruleVarText(Boolean(game.settings.varRule))}</p>
              <p><b>{t.restock}:</b> {t.ruleRestockText(game.settings.restockDraw !== false)}</p>
              <p><b>{t.wiaTimer}:</b> {t.ruleWiaText(game.settings.wiaSeconds)}</p>
              {isHost && opponents.some(player => player.connected) && (
                <div className="popover-host-transfer">
                  <b>{t.transferHostTitle}</b>
                  <div className="popover-host-list">
                    {opponents.filter(player => player.connected).map(player => (
                      <button
                        key={player.id}
                        type="button"
                        className="lobby-avatar-btn lobby-host-btn"
                        onClick={() => {
                          setRulesOpen(false);
                          void gameStore.transferHost(player.id);
                        }}
                      >
                        <Crown size={11} /> {player.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!useArcSeating && opponents.length > 0 && (
            <div className="opponents-strip" aria-label={t.playersHeading}>
              {opponents.map((player, index) => (
                <div className={`opponent-chip ${player.id === game.currentPlayerId ? 'is-active' : ''} ${!player.connected ? 'is-away' : ''}`} key={player.id}>
                  <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                  <div className="opponent-info"><strong>{player.name}</strong><span>{t.cardsLabel(player.cardCount)}</span></div>
                  {player.id === game.currentPlayerId && <span className="turn-pip" />}
                  {player.cardCount === 1 && <span className="one-card-dot" title={t.cardsLabel(1)} />}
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
                <rect
                  x="16"
                  y="14"
                  width="168"
                  height="92"
                  rx="24"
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
              <span className="pile-label">{t.pileLabel}</span>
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
                  <div className="opponent-info"><strong>{player.name}</strong><span>{t.cardsLabel(player.cardCount)}</span></div>
                  {player.id === game.currentPlayerId && <span className="turn-pip" />}
                  {player.cardCount === 1 && <span className="one-card-dot" title={t.cardsLabel(1)} />}
                </div>
              );
            })}

            <div className="turn-announcement">
              {finished ? <><Trophy size={16} /> {game.players.find(player => player.id === game.winnerId)?.name ?? 'Someone'} {t.winsSuffix}</> : myTurn ? <><Sparkles size={15} /> {t.yourTurn}</> : <><Clock3 size={15} /> {t.isPlaying(game.players.find(player => player.id === game.currentPlayerId)?.name ?? '…')}</>}
            </div>

            {game.pendingDraw > 0 && <div className="stack-alert"><span className="stack-alert-value">+{game.pendingDraw}</span><span>{t.stackWaiting}</span></div>}

            {/* 1-second Jump In QTE banner (shown only when an eligible player holds a matching card) */}
            {isJumpInPhase && game.jumpIn && (
              canJumpInNow ? (
                <div className="jumpin-qte-banner" key={game.jumpIn.startedAt} aria-live="assertive">
                  <div className="jumpin-qte-copy">
                    <strong>⚡ {t.jumpInTitle}</strong>
                    <span>{t.jumpInSub}</span>
                  </div>
                  <div className="jumpin-qte-bar"><span /></div>
                </div>
              ) : (
                <div className="jumpin-wait-pill">{t.jumpInWait}</div>
              )
            )}

            {/* 2-second big center NO U bounce animation */}
            {game.phase === 'nou' && game.noUEffect && (
              <div className="nou-cinema-overlay" key={game.noUEffect.startedAt} aria-live="assertive">
                <div className="nou-cinema-burst" aria-hidden="true" />
                <div className="nou-cinema-card">
                  <CardView card={game.noUEffect.card} lang={lang} />
                </div>
                <div className="nou-cinema-caption">
                  <strong>NO U!</strong>
                  <span>{t.noUBounced(game.noUEffect.actorName, game.noUEffect.penalty, game.noUEffect.targetName)}</span>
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
                      <strong>{t.varCalled(game.varChallenge.challengerName)}</strong>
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
                      <strong>{t.varChecking(game.varChallenge.targetName)}</strong>
                      <span>
                        {game.varChallenge.againstLabel
                          ? t.varCheckingVs(game.varChallenge.againstLabel)
                          : t.varCheckingDefault}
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
                        ? t.varHadPlayable(game.varChallenge.targetName)
                        : t.varNoPlayable(game.varChallenge.targetName)}
                    </strong>
                    <span>
                      {game.varChallenge.hasPlayable
                        ? t.varPenaltyDraws(game.varChallenge.targetName, game.varChallenge.penalty)
                        : t.varPenaltyPlus2(game.varChallenge.challengerName, game.varChallenge.penalty + 2, game.varChallenge.penalty)}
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
                    {activeHype.kind === 'saved' ? t.wiaSafe : activeHype.kind === 'caught' ? t.wiaBlocked : t.wiaTooSlow}
                  </span>
                  <strong>
                    {activeHype.kind === 'saved'
                      ? 'WIA!'
                      : activeHype.kind === 'caught'
                        ? t.wiaCaughtTitle
                        : t.wiaMissedTitle}
                  </strong>
                  <span className="wia-hype-sub">
                    {activeHype.kind === 'saved'
                      ? t.wiaSavedSub(activeHype.targetName)
                      : activeHype.kind === 'caught'
                        ? t.wiaCaughtSub(activeHype.catcherName ?? '…', activeHype.targetName)
                        : t.wiaMissedSub(activeHype.targetName)}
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
                    >
                      <CardView card={game.previousCard} lang={lang} />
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
                    {game.topCard ? <CardView card={game.topCard} lang={lang} /> : <div className="empty-discard">{t.playHere}</div>}
                  </div>
                </div>
                <span className="pile-label">{game.previousCard ? t.prevActive : t.onTheTable}</span>
                {game.activeColor && <span className={`active-color-tag color-tag-${game.activeColor}`}><i /> {t.colors[game.activeColor]?.toUpperCase() ?? game.activeColor.toUpperCase()}</span>}
              </div>
            </div>

            <div className="table-bottom-info">
              <span className={`round-direction ${game.direction === -1 ? 'is-ccw' : 'is-cw'}`}>
                <RotateCcw size={14} className={game.direction === 1 ? 'spin-cw-slow' : 'spin-ccw-slow'} />
                {game.direction === 1 ? t.clockwise : t.counterClockwise}
              </span>
              <span className="last-event">{game.lastEvent}</span>
            </div>
          </div>

          {finished && (
            <div className="winner-banner"><div className="winner-cup"><Trophy size={22} /></div><div><span className="eyebrow">{t.roundWinner}</span><strong>{game.players.find(player => player.id === game.winnerId)?.name ?? 'Player'}</strong></div>{isHost && <button className="button-primary" onClick={() => gameStore.act({ type: 'RESET_ROUND' })}>{t.playAgain} <RotateCcw size={15} /></button>}</div>
          )}

          {/* Big middle-bottom action bar: Draw + Play + reserved WIA/CATCH slot + optional VAR */}
          <div className={`table-action-bar ${game.settings.varRule ? 'has-var-slot' : ''}`}>
            <button
              className={`button-secondary action-pill draw-action ${shouldHighlightDraw ? 'is-highlighted' : ''}`}
              disabled={!canDrawNow}
              onClick={() => gameStore.act({ type: 'DRAW_CARDS' })}
            >
              <ArrowDownToLine size={18} />
              <span>{drawButtonLabel(drawMode, game.pendingDraw, t)}</span>
            </button>

            <button
              className={`button-primary action-pill play-action ${canPlaySelected ? 'is-ready' : ''}`}
              disabled={!canPlaySelected}
              onClick={playSelectedCard}
            >
              <Play size={17} />
              <span>{selectedCard ? (myTurn ? t.playCard : t.jumpInTitle) : t.selectCard}</span>
            </button>

            {game.settings.varRule && (
              <button
                className={`button-secondary action-pill var-action ${canCallVar ? 'is-ready' : ''}`}
                disabled={!canCallVar}
                onClick={() => gameStore.act({ type: 'VAR_CHALLENGE' })}
                title={t.varDesc}
              >
                <span>{t.varLabel}</span>
              </button>
            )}

            <div className="wia-slot">
              {game.wia ? (
                <button
                  className={`wia-action-button ${isWiaPlayer ? 'is-own' : 'is-catch'}`}
                  onClick={() => gameStore.act({ type: isWiaPlayer ? 'WIA_PRESS' : 'WIA_CATCH' })}
                >
                  <span>{isWiaPlayer ? 'WIA! ⚡' : lang === 'vi' ? 'BẮT! ✋' : 'CATCH! ✋'}</span>
                  <small>{secondsLeft}s{!isWiaPlayer && wiaPlayer ? ` · ${wiaPlayer.name}` : ''}</small>
                </button>
              ) : canEndTurn ? (
                <button
                  className="button-secondary action-pill end-turn-action"
                  onClick={() => gameStore.act({ type: 'END_TURN' })}
                >
                  <span>{t.endTurn}</span>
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
                {totalPages > 1
                  ? t.showingRange(displayedHand.length, startIndex + 1, endIndex)
                  : t.handCount(displayedHand.length)}
              </span>
              {myTurn && !finished ? (
                <span className="your-turn-pill"><span className="live-dot" /> {t.yourTurnCaps}</span>
              ) : (
                <span className="waiting-turn-label">{t.isUp(game.players.find(player => player.id === game.currentPlayerId)?.name ?? '…')}</span>
              )}
            </div>

            <div className="hand-fan-row" aria-label={t.handCount(displayedHand.length)}>
              {leftHiddenCount > 0 && (
                <HandStackButton
                  side="left"
                  count={leftHiddenCount}
                  canHover={canHover}
                  onStep={() => setHandPage(prev => Math.max(0, prev - 1))}
                  t={t}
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
                        lang={lang}
                      />
                    </div>
                  );
                })}
                {displayedHand.length === 0 && <span className="empty-hand">{t.noCardsHand}</span>}
              </div>

              {rightHiddenCount > 0 && (
                <HandStackButton
                  side="right"
                  count={rightHiddenCount}
                  canHover={canHover}
                  onStep={() => setHandPage(prev => Math.min(totalPages - 1, prev + 1))}
                  t={t}
                />
              )}
            </div>
          </div>
        </section>
      )}

      {selectedWild && <div className="modal-backdrop"><section className="modal-card wild-modal"><div className="modal-heading"><div><span className="eyebrow">{t.wildCard}</span><h2>{t.chooseColor}</h2></div><button className="icon-button" onClick={() => setSelectedWild(null)} aria-label={t.cancel}><X size={18} /></button></div><div className="wild-colors">{(['red', 'yellow', 'green', 'blue'] as NormalColor[]).map(color => <button key={color} className={`wild-color-button ${color}`} onClick={() => chooseWild(color)}><span />{t.colors[color] ?? color}</button>)}</div></section></div>}
      {selectedSwapCard && (
        <div className="modal-backdrop">
          <section className="modal-card swap-modal" role="dialog" aria-modal="true" aria-labelledby="swap-title">
            <div className="modal-heading">
              <div><span className="eyebrow">{t.swapEyebrow}</span><h2 id="swap-title">{t.swapTitle}</h2></div>
              <button className="icon-button" onClick={() => setSelectedSwapCard(null)} aria-label={t.cancel}><X size={18} /></button>
            </div>
            <div className="swap-player-list">
              {opponents.map((player, index) => (
                <button key={player.id} className="swap-player-option" onClick={() => void confirmSwapTarget(player.id)}>
                  <PlayerAvatar name={player.name} avatar={player.avatar} index={index} />
                  <div><strong>{player.name}</strong><span>{t.cardsLabel(player.cardCount)}</span></div>
                  <ArrowRight size={15} />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      {themeOpen && <BackgroundEditor value={game.background} onApply={applyBackground} onClose={onCloseTheme} t={t} />}
      {avatarOpen && (
        <AvatarEditor
          name={me?.name ?? snapshot.playerName}
          value={myAvatar}
          onApply={next => void applyAvatar(next)}
          onClose={() => setAvatarOpen(false)}
          t={t}
        />
      )}
    </main>
  );
}

function InfoIcon() { return <CircleHelp size={15} aria-hidden="true" />; }
