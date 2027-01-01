import { data, LABELS, LIST } from './themeState';
import { Face, Icon } from './PracticeParts';
import { BASES, toHex } from './themeFile.mjs';
import './practice.css';
import './themeLab.css';

// The colours of the preview. Only numbers from the parser and our own colours get here, never what somebody has typed.
export function coloursOf(theme, base) {
  const over = theme.over[BASES.indexOf(base)];
  const own = LIST.filter(({ dark }) => dark).map(({ name, dark, light }) => [name, over.has(name) ? toHex(over.get(name)) : base === 'light' ? light : dark]);
  return Object.fromEntries([...own, ['brand', own.find(([name]) => name === 'background-brand')[1]]]);
}

// brand stands for every name that is blurple in Discord's dark theme.
const BLURPLE = LIST.filter(({ dark }) => dark && data.shades.includes(dark.slice(0, 7))).map(({ name }) => name);
const covers = (name) => (name === 'brand' ? BLURPLE : [name]);
const kindOf = (name) => (/^border-/.test(name) ? 'line' : /(^|-)(text|icon|foreground|link)(-|$)/.test(name) && !/background/.test(name) ? 'words' : 'area');
// White shows on a dark colour and black on a light one.
function flashOn(hex, base) {
  const [r, g, b, a] = [1, 3, 5, 7].map((at) => parseInt(hex.slice(at, at + 2) || 'ff', 16));
  return a < 128 ? (base === 'light' ? 'black' : 'white') : r * 0.299 + g * 0.587 + b * 0.114 > 140 ? 'black' : 'white';
}

// The practice Discord from the course, with something in it for each of the main colours. Every part says which names colour it:
// a click takes the first one, and the parts of the chosen name blink.
function Channel({ mark }) {
  const Message = ({ who, at, children, className = '', back }) => (
    <li className={`pd-message ${className}`} {...(back && mark(back))}>
      <Face who={who} />
      <div>
        <p className="pd-head">
          <b {...mark('text-strong')}>{who}</b>
          <time {...mark('text-muted')}>{at}</time>
        </p>
        <p className="pd-text">
          <span {...mark('text-default')}>{children}</span>
        </p>
      </div>
    </li>
  );
  return (
    <>
      <p className="pd-title" {...mark('app-frame-background', 'text-subtle')}>
        Practice Discord
      </p>
      <div className="pd-inside">
        <div className="pd-servers" {...mark('app-frame-background')}>
          <span className="on" {...mark('background-brand')}>
            CK
          </span>
          <hr {...mark('border-normal')} />
          <span {...mark('background-surface-high', 'text-default')}>B</span>
          <span {...mark('background-surface-high', 'text-default')}>M</span>
        </div>
        <div className="pd-side" {...mark('background-base-lowest', 'border-normal')}>
          <h3 {...mark('text-strong', 'border-normal')}>Cinder Kitchen</h3>
          <nav>
            <h4 {...mark('text-muted')}>Channels</h4>
            {[
              ['general', 'active', 'on', 'interactive-background-selected'],
              ['recipes', 'hover', 'over', 'interactive-background-hover'],
              ['pictures', 'default', ''],
            ].map(([name, state, className, back]) => (
              <span key={name} className={`pd-entry ${className}`} {...(back && mark(back))}>
                <span className={`lab-icon ${state}`} {...mark(`interactive-icon-${state}`)}>
                  <Icon name="hash" />
                </span>
                <span className={`lab-name ${state}`} {...mark(`interactive-text-${state}`)}>
                  {name}
                </span>
              </span>
            ))}
          </nav>
        </div>
        <div className="pd-account" {...mark('background-surface-high', 'border-normal')}>
          <Face who="You" size={32} here />
          <p>
            <b {...mark('text-strong')}>You</b>
            <small {...mark('text-muted')}>Online</small>
          </p>
        </div>
        <div className="pd-main" {...mark('chat-background', 'border-normal')}>
          <header {...mark('background-base-lower', 'border-normal')}>
            <span className="lab-icon" {...mark('text-muted')}>
              <Icon name="hash" size={24} />
            </span>
            <h3 {...mark('text-strong')}>general</h3>
          </header>
          <div className="pd-log">
            <ol>
              {Message({ who: 'Ada', at: '18:02', children: (
                <>
                  The soup is ready! The recipe is at{' '}
                  <span className="pd-link" {...mark('text-link')}>
                    example.com/soup
                  </span>
                </>
              ) })}
              {Message({ who: 'Robin', at: '18:04', className: 'to-me', back: 'message-mentioned-background-default', children: (
                <>
                  <span className="pd-mention" {...mark('mention-foreground', 'background-brand')}>
                    @You
                  </span>{' '}
                  are you coming too?
                </>
              ) })}
              {Message({ who: 'You', at: '18:05', className: 'over', back: 'message-background-hover', children: (
                <>
                  On my way.
                  <span className="lab-sign" {...mark('background-brand', 'text-default')}>
                    🍲 2
                  </span>
                </>
              ) })}
            </ol>
            <div className="lab-menu" {...mark('background-surface-higher', 'border-normal')}>
              <span className="over" {...mark('interactive-background-hover', 'text-default')}>
                Reply
              </span>
              <span {...mark('text-default')}>Copy Text</span>
            </div>
          </div>
          <div className="lab-foot">
            <p className="lab-box" {...mark('channeltextarea-background', 'text-muted', 'border-normal')}>
              Message #general
            </p>
            <span className="lab-button" {...mark('background-brand')}>
              Send
            </span>
          </div>
        </div>
      </div>
    </>
  );
}

// The previews to go through. With more than one, the builder shows a row to choose from.
export const VIEWS = [{ id: 'channel', label: 'Server channel', View: Channel }];

export function Picture({ view = VIEWS[0], colours, base, picked, onPick }) {
  const chosen = picked.name && Object.hasOwn(colours, picked.name) ? covers(picked.name) : [];
  const mark = (...names) => {
    const hit = names.find((name) => chosen.includes(name));
    return { 'data-token': names[0], 'data-uses': names.join(' '), ...(hit && { 'data-blink': kindOf(hit) }) };
  };
  return (
    <div
      className="pd"
      style={Object.fromEntries(Object.entries(colours).map(([name, hex]) => [`--${name}`, hex]))}
      data-turn={picked.turn % 2}
      data-flash={chosen.length ? flashOn(colours[picked.name], base) : undefined}
      onClick={(event) => {
        const name = event.target.closest('[data-token]')?.dataset.token;
        if (name) onPick(name === 'background-brand' ? 'brand' : name);
      }}
      role="img"
      aria-label={`${view.label} in our practice Discord, in the colours of your theme, ${LABELS[base]}`}
    >
      {view.View({ mark })}
    </div>
  );
}
