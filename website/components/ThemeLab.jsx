'use client';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import data from '../generated/themes.json';
import { Face, Icon } from './PracticeParts';
import { withColour } from './themeEdit.mjs';
import { BASES, convert, jsonTrouble, readTheme, toHex } from './themeFile.mjs';
import './practice.css';
import './themeLab.css';

const { groups, examples } = data;
const LIST = groups.flatMap(({ names }) => names);
const LABELS = { dark: 'Dark', light: 'Light', midnight: 'Midnight', darker: 'Darker' };
const LIMIT = 4 * 1024 * 1024; // what Cinder reads at most
const FIRST = examples.find(({ file }) => file === 'night-harbour.json');
const WHAT = Object.fromEntries(LIST.map(({ name, what }) => [name, what]));
// The colours that most themes change, for people who don't want to write.
const FIELDS = [
  ['brand', 'Buttons'],
  ['app-frame-background', 'Servers'],
  ['background-base-lowest', 'Channels'],
  ['chat-background', 'Chat'],
  ['channeltextarea-background', 'Message box'],
  ['text-default', 'Text'],
  ['text-strong', 'Names'],
  ['text-muted', 'Faint text'],
  ['text-link', 'Links'],
  ['mention-foreground', 'Mentions'],
];
const kindOf = (file) => file.split('.').at(-1);
const baseOf = (theme, base) => (theme.over[BASES.indexOf(base)].size ? base : (BASES.find((one, i) => theme.over[i].size) ?? base));
const read = (text, kind) => (text.length > LIMIT ? null : readTheme(text, kind, data));

// The colours of the preview. Only numbers from the parser and our own colours get here, never what somebody has typed.
function colours(theme, base) {
  const over = theme.over[BASES.indexOf(base)];
  return Object.fromEntries(LIST.map(({ name, dark, light }) => [`--${name}`, over.has(name) ? toHex(over.get(name)) : base === 'light' ? light : dark]));
}

const some = (all) => (all.length > 4 ? `${all.slice(0, 4).join(', ')} and ${all.length - 4} more` : all.join(', '));

// What is wrong, in words. The first part is what Cinder's Themes page would say.
function notesOf(theme, text, kind) {
  if (!theme) return ['This text is larger than 4 MB, and Cinder can’t read files that big.'];
  const notes = [];
  if (kind === 'json') {
    const trouble = jsonTrouble(text);
    if (trouble) return [trouble];
  }
  const { wrong, unknown } = theme;
  if (wrong.length) {
    const [name, value] = wrong[0];
    notes.push(`${name}: ${typeof value === 'string' ? `“${value.slice(0, 40)}”` : 'this'} isn’t a colour Cinder can read.${wrong.length > 1 ? ` The same goes for ${some(wrong.slice(1).map(([one]) => one))}.` : ''}`);
  }
  const strange = [...new Set(unknown)];
  if (strange.length) notes.push(`This page doesn’t know ${some(strange)}. Discord has many more names, and Cinder’s Themes page will tell you if it knows ${strange.length > 1 ? 'them' : 'it'}.`);
  const rules = theme.notes.find((note) => note.includes('CSS rule'));
  if (rules) notes.push(`${rules}. Cinder only uses the colours.`);
  if (theme.notes.includes('@import is not supported')) notes.push('@import does nothing. Copy the variables you need into your own file.');
  return notes;
}

function Message({ who, at, children, className = '', token }) {
  return (
    <li className={`pd-message ${className}`} data-token={token}>
      <Face who={who} />
      <div>
        <p className="pd-head">
          <b data-token="text-strong">{who}</b>
          <time data-token="text-muted">{at}</time>
        </p>
        <p className="pd-text">
          <span data-token="text-default">{children}</span>
        </p>
      </div>
    </li>
  );
}

// A picture of the practice Discord from the course, with something in it for each of the main colours.
function Picture({ style, base, onPick }) {
  return (
    <div className="pd" style={style} onClick={(event) => onPick(event.target.closest('[data-token]')?.dataset.token)} role="img" aria-label={`Practice Discord in the colours of your theme, ${LABELS[base]}`}>
      <p className="pd-title">Practice Discord</p>
      <div className="pd-inside">
        <div className="pd-servers" data-token="app-frame-background">
          <span className="on" data-token="background-brand">CK</span>
          <hr />
          <span>B</span>
          <span>M</span>
        </div>
        <div className="pd-side" data-token="background-base-lowest">
          <h3 data-token="text-strong">Cinder Kitchen</h3>
          <nav>
            <h4>Channels</h4>
            {['general', 'recipes', 'pictures'].map((name, i) => (
              <span key={name} className={`pd-entry ${['on', 'over'][i] ?? ''}`} data-token={['interactive-background-selected', 'interactive-background-hover'][i] ?? 'interactive-text-default'}>
                <Icon name="hash" /> {name}
              </span>
            ))}
          </nav>
        </div>
        <div className="pd-account" data-token="background-surface-high">
          <Face who="You" size={32} here />
          <p>
            <b>You</b>
            <small>Online</small>
          </p>
        </div>
        <div className="pd-main" data-token="chat-background">
          <header data-token="background-base-lower">
            <Icon name="hash" size={24} />
            <h3>general</h3>
          </header>
          <div className="pd-log">
            <ol>
              <Message who="Ada" at="18:02">
                The soup is ready! The recipe is at <span className="pd-link" data-token="text-link">example.com/soup</span>
              </Message>
              <Message who="Robin" at="18:04" className="to-me" token="message-mentioned-background-default">
                <span className="pd-mention" data-token="mention-foreground">@You</span> are you coming too?
              </Message>
              <Message who="You" at="18:05" className="over" token="message-background-hover">
                On my way.
                <span className="lab-sign" data-token="background-brand">🍲 2</span>
              </Message>
            </ol>
            <div className="lab-menu" data-token="background-surface-higher">
              <span className="over">Reply</span>
              <span>Copy Text</span>
            </div>
          </div>
          <div className="lab-foot">
            <p className="lab-box" data-token="channeltextarea-background">Message #general</p>
            <span className="lab-button" data-token="background-brand">Send</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ThemeLab() {
  const [kind, setKind] = useState('json');
  const [text, setText] = useState(FIRST.text);
  const [base, setBase] = useState('dark');
  const [asked, setAsked] = useState(null); // the example that would replace the reader's own text
  const [before, setBefore] = useState(null); // what the last example or change of file replaced: { kind, text }
  const [said, setSaid] = useState('');
  const [picked, setPicked] = useState(null); // the name of the part that was clicked in the picture
  const good = useRef(null);
  const field = useRef(null);

  const late = useDeferredValue(text);
  const theme = useMemo(() => read(late, kind), [late, kind]);
  const works = !!theme && !theme.notes.includes('not valid JSON');
  if (works || !good.current) good.current = theme;
  const shown = good.current;
  const notes = useMemo(() => notesOf(theme, late, kind), [theme, late, kind]);
  const style = colours(shown, base);
  const count = shown.over[BASES.indexOf(base)].size;
  const own = !examples.some((one) => one.text === text);
  const fileName = `${(works && theme.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)) || 'my-theme'}.${kind}`;

  function put(next, words) {
    setBefore({ kind, text });
    setKind(next.kind);
    setText(next.text);
    setAsked(null);
    setSaid(words);
    const now = read(next.text, next.kind);
    if (now && !now.notes.includes('not valid JSON')) setBase(baseOf(now, base));
  }
  const use = (example) => put({ kind: kindOf(example.file), text: example.text }, `${example.name} is now in the text box.`);
  function change(to) {
    if (to === kind) return;
    // Back to the text that was there, if nothing has changed since.
    if (before?.kind === to && before.made === text) return put(before, `Your earlier .${to} text is back.`);
    const { text: made, whole } = convert(theme, to, data);
    put({ kind: to, text: made }, whole ? `This is the same theme as a .${to} file.` : `This is your theme as a .${to} file, but some of it couldn’t be converted. Please check it.`);
    setBefore({ kind, text, made });
  }
  function colour(name, hex) {
    const next = withColour(text, kind, BASES.indexOf(base), name, parseInt(`${hex.slice(1)}ff`, 16), data);
    if (next === null) return setSaid(`Please change ${name} in the text yourself. The colour field can’t find it there.`);
    setText(next);
    setSaid('');
  }
  // The file is made here in the browser. Nothing is fetched or sent.
  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/css' }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    setSaid(`${fileName} is in your downloads.`);
  }
  const copy = () =>
    (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
      () => setSaid('Copied.'),
      () => (field.current.select(), setSaid('Your browser didn’t allow copying. The text is selected, so you can copy it yourself.')),
    );

  return (
    <>
      <div className="lab-row" role="group" aria-label="Start with an example">
        {examples.map((example) => (
          <button key={example.file} type="button" aria-pressed={example.text === text} onClick={() => (own ? setAsked(example) : use(example))}>
            {example.name}
            <small>{kindOf(example.file) === 'css' ? '.css' : ''}</small>
          </button>
        ))}
      </div>
      {asked && (
        <div className="lab-ask" role="alert">
          <p>{asked.name} will replace the text you’ve changed.</p>
          <button type="button" onClick={() => use(asked)}>
            Replace it
          </button>
          <button type="button" onClick={() => setAsked(null)}>
            Keep mine
          </button>
        </div>
      )}
      <Picture style={style} base={base} onPick={setPicked} />
      <div className="lab-under">
        <div className="lab-row small" role="group" aria-label="Discord’s own theme under yours">
          {BASES.map((one) => (
            <button key={one} type="button" aria-pressed={one === base} onClick={() => setBase(one)}>
              {LABELS[one]}
            </button>
          ))}
        </div>
        <p>{count ? 'This is close to Discord, but not exactly the same. Midnight and Darker start from our dark colours here.' : `Your theme has no colours for ${LABELS[base]}.`}</p>
      </div>
      <p className="lab-picked" role="status">
        {picked ? (
          <>
            <code>{picked}</code> {WHAT[picked].replaceAll('`', '')}
          </>
        ) : (
          'Click any part of the preview to see which name colours it.'
        )}
      </p>
      <div className="lab-fields" role="group" aria-label={`Colours for ${LABELS[base]}`}>
        {FIELDS.map(([name, label]) => (
          <label key={name} data-picked={name === picked || (name === 'brand' && picked === 'background-brand')}>
            <input
              type="color"
              value={style[name === 'brand' ? '--background-brand' : `--${name}`].slice(0, 7)}
              disabled={!works}
              onChange={(event) => colour(name, event.target.value)}
              onFocus={() => setPicked(name === 'brand' ? 'background-brand' : name)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div className="lab-text">
        <div className="lab-head">
          <label htmlFor="lab-field">Your theme</label>
          <div className="lab-row small" role="group" aria-label="Kind of file">
            {['json', 'css'].map((one) => (
              <button key={one} type="button" aria-pressed={one === kind} disabled={one !== kind && !works} onClick={() => change(one)}>
                .{one}
              </button>
            ))}
          </div>
          <button type="button" onClick={copy}>
            Copy
          </button>
          <button type="button" onClick={download}>
            Download
          </button>
        </div>
        <textarea
          ref={field}
          id="lab-field"
          value={text}
          onChange={(event) => (setText(event.target.value), setSaid(''))}
          aria-describedby="lab-notes"
          aria-invalid={!works}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          wrap="off"
        />
        <div id="lab-notes" className="lab-notes" role="status" data-bad={notes.length > 0}>
          {notes.length ? notes.map((note) => <p key={note}>{note}</p>) : <p>Cinder can read this. It sets {theme.colours === 1 ? '1 colour' : `${theme.colours} colours`}.</p>}
          {!works && <p>The preview still shows the last version that worked.</p>}
        </div>
      </div>
      <p className="lab-said" role="status">
        {said}{' '}
        {before && (
          <button type="button" onClick={() => put(before, 'Your earlier text is back.')}>
            Bring the earlier text back
          </button>
        )}
      </p>
      <p className="lab-promise">
        Everything stays in your browser. Your theme will be lost when you close the page, so copy or download it first.
      </p>
    </>
  );
}
