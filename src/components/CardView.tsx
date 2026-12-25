import type { Card } from '../types';
import { translations, type Lang } from '../lib/i18n';

type Props = {
  card: Card;
  onClick?: () => void;
  disabled?: boolean;
  small?: boolean;
  selected?: boolean;
  label?: string;
  lang?: Lang;
};

const faceLabel: Record<Card['face'], string> = {
  '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5',
  '6': '6', '7': '7', '8': '8', '9': '9',
  skip: '⊘', reverse: '⇄', draw2: '+2', wild: '✦', wild4: '+4',
};

const faceName: Record<Card['face'], string> = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five',
  '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine',
  skip: 'skip', reverse: 'No U reverse', draw2: 'draw two', wild: 'wild', wild4: 'wild draw four',
};

function NoUArrows({ small = false }: { small?: boolean }) {
  const size = small ? 22 : 38;
  return (
    <svg
      className="nou-arrows-svg"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M8 17H36M36 17L28 9M36 17L28 25"
        stroke="currentColor"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M40 31H12M12 31L20 23M12 31L20 39"
        stroke="currentColor"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CardView({ card, onClick, disabled = false, small = false, selected = false, label, lang = 'en' }: Props) {
  const utility = !/^[0-9]$/.test(card.face);
  const isNoU = card.face === 'reverse';
  const t = translations[lang];
  const aria = `${t.cardFaces[card.face] ?? faceName[card.face]} ${t.cardColors[card.color] ?? card.color}`;
  const content = (
    <>
      <span className="card-corner card-corner-top">{isNoU ? '⇄' : faceLabel[card.face]}</span>
      <span className={`card-center ${utility ? 'card-center-utility' : ''} ${isNoU ? 'card-center-nou' : ''}`}>
        {card.color === 'wild' && <span className="wild-spark">✦</span>}
        {isNoU ? <NoUArrows small={small} /> : <span>{faceLabel[card.face]}</span>}
      </span>
      {isNoU && !small && <span className="card-nou-tag">NO U</span>}
      <span className="card-corner card-corner-bottom">{isNoU ? '⇄' : faceLabel[card.face]}</span>
      {label && <span className="sr-only">{label}</span>}
    </>
  );

  const className = [
    'game-card',
    `card-${card.color}`,
    utility ? 'is-utility' : '',
    isNoU ? 'is-nou' : '',
    small ? 'card-small' : '',
    selected ? 'is-selected' : '',
    disabled ? 'is-disabled' : '',
  ].filter(Boolean).join(' ');

  if (onClick) {
    return (
      <button
        type="button"
        className={className}
        onClick={onClick}
        disabled={disabled}
        aria-label={aria}
      >
        {content}
      </button>
    );
  }
  return <div className={className} aria-label={aria}>{content}</div>;
}

export function CardBack({ small = false }: { small?: boolean }) {
  return (
    <div className={`game-card card-back ${small ? 'card-small' : ''}`} aria-hidden="true">
      <span className="card-back-mark">W</span>
      <span className="card-back-label">WIA</span>
    </div>
  );
}
