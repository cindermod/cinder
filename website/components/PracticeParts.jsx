import { readMessage } from './practice.mjs';

// Our own drawings, all on a grid of 24.
const DRAWINGS = {
  cog: 'M10.3 5.6L10.4 2.9L13.6 2.9L13.7 5.6L15.3 6.3L17.3 4.5L19.5 6.7L17.7 8.7L18.4 10.3L21.1 10.4L21.1 13.6L18.4 13.7L17.7 15.3L19.5 17.3L17.3 19.5L15.3 17.7L13.7 18.4L13.6 21.1L10.4 21.1L10.3 18.4L8.7 17.7L6.7 19.5L4.5 17.3L6.3 15.3L5.6 13.7L2.9 13.6L2.9 10.4L5.6 10.3L6.3 8.7L4.5 6.7L6.7 4.5L8.7 6.3ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 11v5.5M12 7.5v.2',
  close: 'M6 6l12 12M18 6 6 18',
  people: 'M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 19.5c.4-3.6 3-5.5 6.5-5.5s6.1 1.9 6.5 5.5M16 5a3.3 3.3 0 0 1 0 6.2M18 14.3c2 .7 3.2 2.5 3.5 5.2',
  list: 'M4 6.5h16M4 12h16M4 17.5h16',
  hash: 'M9.5 4 7.5 20M16.5 4l-2 16M4.5 9h16M3.5 15h16',
  book: 'M5 4.5h12a2 2 0 0 1 2 2V20H7a2 2 0 0 1-2-2V4.5ZM5 17.5a2 2 0 0 1 2-2h12M9 8.5h6',
  chats: 'M4 5h11v8H9l-3 3v-3H4V5ZM18 9h2.5v8H18v3l-3-3h-4',
  face: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM8.5 14c1.8 2.5 5.2 2.5 7 0M9 9.5v.3M15 9.5v.3',
  reply: 'M9.5 6 4 11.5 9.5 17M4.5 11.5H14c3.5 0 6 2 6 6',
  send: 'M4 4.5 20.5 12 4 19.5 6.5 12 4 4.5ZM6.5 12H13',
  pen: 'M4 20l1-4.5L16 4.5l3.5 3.5-11 11L4 20ZM13.5 7l3.5 3.5',
  copy: 'M9 8.5h10.5V20H9V8.5ZM15 5.5V4H4.5v11.5H6',
  bin: 'M4.5 6.5h15M9.5 6V4h5v2M6.5 6.5 7.5 20h9l1-13.5M10.5 10.5v5.5M13.5 10.5v5.5',
  more: 'M5.5 12h.1M12 12h.1M18.5 12h.1',
  piece: 'M4.5 8.5H9a2.3 2.3 0 1 1 4.5 0H18V13a2.3 2.3 0 1 1 0 4.5V20.5H4.5v-12Z',
  search: 'M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12ZM15 15l5 5',
  down: 'M6.5 9.5 12 15l5.5-5.5',
  tick: 'M4.5 12.5 9.5 17.5 19.5 6.5',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7.5v5.5M12 16.3v.2',
  eye: 'M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12ZM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2',
  link: 'M10 14l4-4M11 7.5l2-2a4 4 0 0 1 5.6 5.6l-2 2M13 16.5l-2 2a4 4 0 0 1-5.6-5.6l2-2',
};
// The names of Discord's icons that we have a drawing for. Any other one shows as a piece of a puzzle: it is there in Discord.
const LIKE = { Copy: 'copy', Trash: 'bin', Eye: 'eye', Clock: 'clock', Link: 'link', Pencil: 'pen', MagnifyingGlass: 'search', Settings: 'cog', Group: 'people', CircleInformation: 'info' };
export const iconOf = (name) => name && (LIKE[name] ?? 'piece');
export function Icon({ name, size = 20 }) {
  return (
    <svg className="pd-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d={DRAWINGS[name]} />
    </svg>
  );
}

// Everybody has a small picture of their own: a colour, and something they like.
const PICTURES = {
  You: ['#ffb467', '#5b2f3d', 'M12 5c2 3.5 4.5 5 4.5 8.5a4.5 4.5 0 0 1-9 0C7.5 11.5 9 11 9.5 9c1 .7 1.5 1.3 1.7 2C12.3 9 12.5 7 12 5Z'],
  Robin: ['#2f8f86', '#ffe9d2', 'M6 14c0-4 2.5-7 6-7 2 0 3 1 3.5 2.3L19 10.5l-3 1c0 4-2.5 6-5.5 6H5l2-2c-.7-.4-1-1-1-1.5Z'],
  Ada: ['#b85c8c', '#ffe3f0', 'M12 6.5c1.5-2.3 4.5-1 4 1.5 2.5.5 2.5 3.5 0 4 .5 2.5-2.5 3.8-4 1.5V18h-.8v-4.5c-1.4 2.3-4.2 1-3.7-1.5-2.5-.5-2.5-3.5 0-4-.5-2.5 3-3.8 4.5-1.5Z'],
  Sam: ['#4a6fc4', '#eaf1ff', 'M6 9.5h9.5v1h1.5a2 2 0 0 1 0 5h-1.7A4.5 4.5 0 0 1 11 18.5h-.5A4.5 4.5 0 0 1 6 14V9.5Zm9.5 2.3v2.4h1.2a1.2 1.2 0 0 0 0-2.4h-1.2ZM8.5 5.5v2.2h1V5.5h-1Zm3 0v2.2h1V5.5h-1Z'],
};
export function Face({ who, size = 40, here }) {
  const [back, front, shape] = PICTURES[who];
  return (
    <span className="pd-face" style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <circle cx="12" cy="12" r="12" fill={back} />
        <path d={shape} fill={front} />
      </svg>
      {here && <i className="pd-here" />}
    </span>
  );
}

function Piece({ piece, onLink }) {
  if (typeof piece === 'string') return piece;
  const { kind, text, inside } = piece;
  if (kind === 'block') return <pre className="pd-block">{text}</pre>;
  if (kind === 'code') return <code className="pd-code">{text}</code>;
  if (kind === 'mention') return <span className="pd-mention">@{text}</span>;
  if (kind === 'channel') return <span className="pd-mention">#{text}</span>;
  if (kind === 'link')
    return (
      <button type="button" className="pd-link" onClick={onLink}>
        {text}
      </button>
    );
  const Tag = { bold: 'strong', italic: 'em', under: 'u', gone: 's' }[kind];
  return (
    <Tag>
      <Pieces list={inside} onLink={onLink} />
    </Tag>
  );
}
const Pieces = ({ list, onLink }) => list.map((piece, i) => <Piece key={i} piece={piece} onLink={onLink} />);
export const MessageText = ({ text, onLink }) => <Pieces list={readMessage(text)} onLink={onLink} />;

export function Switch({ on, label, id, describedBy, disabled, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      className="pd-switch"
      aria-checked={!!on}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <i />
    </button>
  );
}
