'use client';
import { useEffect, useRef, useState } from 'react';
import { examples, kindOf, LABELS, NAMED } from './themeState';
import { BASES } from './themeFile.mjs';

export function Examples({ lab }) {
  return (
    <div className="lab-row" role="group" aria-label="Start with an example">
      {examples.map((example) => (
        <button key={example.file} type="button" aria-pressed={example.text === lab.text} onClick={() => lab.offer({ ...example, kind: kindOf(example.file) })}>
          {example.name}
          <small>{kindOf(example.file) === 'css' ? '.css' : ''}</small>
        </button>
      ))}
    </div>
  );
}

export function Ask({ lab }) {
  return (
    lab.asked && (
      <div className="lab-ask" role="alert">
        <p>{lab.asked.name} will replace the text you’ve changed.</p>
        <button type="button" onClick={() => lab.use(lab.asked)}>
          Replace it
        </button>
        <button type="button" onClick={() => lab.setAsked(null)}>
          Keep mine
        </button>
      </div>
    )
  );
}

export function Bases({ lab, children }) {
  const count = lab.shown.over[BASES.indexOf(lab.base)].size;
  return (
    <div className="lab-under">
      <div className="lab-row small" role="group" aria-label="Discord’s own theme under yours">
        {BASES.map((one) => (
          <button key={one} type="button" aria-pressed={one === lab.base} onClick={() => lab.setBase(one)}>
            {LABELS[one]}
          </button>
        ))}
      </div>
      <p>{count ? children : `Your theme has no colours for ${LABELS[lab.base]}.`}</p>
    </div>
  );
}

// The chosen name, what it colours and how many places in the picture blink. `box` holds the picture.
export function Picked({ lab, box }) {
  const { name, turn } = lab.picked;
  const [places, setPlaces] = useState(0);
  useEffect(() => {
    const picture = box.current?.querySelector('.pd');
    if (!picture) return;
    const seen = [...picture.querySelectorAll('[data-blink]')].filter((one) => {
      const frame = (one.closest('.pd-log') ?? picture).getBoundingClientRect();
      const { top, bottom, width, height } = one.getBoundingClientRect();
      return width && height && top < frame.bottom && bottom > frame.top;
    });
    setPlaces(seen.length);
  }, [box, name, turn]);
  return (
    <p className="lab-picked" role="status">
      {name ? (
        <>
          <code>{name}</code> {NAMED[name].what.replaceAll('`', '')} <b>{places ? `${places} ${places === 1 ? 'place' : 'places'} in this preview.` : 'Not visible in this preview.'}</b>
        </>
      ) : (
        'Choose a colour to see where it’s used, or click any part of the preview to find its colour.'
      )}
    </p>
  );
}

// One colour field. It is chosen with the keyboard, with a tap or click, or when the mouse stays on it for a moment.
export function Field({ one, lab, hex, more }) {
  const { name, label } = one;
  const wait = useRef(0);
  useEffect(() => () => clearTimeout(wait.current), []);
  const chosen = lab.picked.name === name;
  return (
    <label
      className="lab-colour"
      data-name={name}
      data-picked={chosen}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse' && !event.buttons) wait.current = setTimeout(() => lab.choose(name), 450);
      }}
      onPointerLeave={() => clearTimeout(wait.current)}
    >
      <input
        type="color"
        value={hex.slice(0, 7)}
        disabled={!lab.works}
        aria-current={chosen || undefined}
        onChange={(event) => lab.colour(name, event.target.value)}
        onFocus={() => lab.choose(name)}
        onClick={() => lab.choose(name)}
      />
      <span>
        {label}
        {more && <code>{name}</code>}
      </span>
    </label>
  );
}

export function ThemeText({ lab, buttons = true }) {
  const field = useRef(null);
  return (
    <div className="lab-text">
      <div className="lab-head">
        <label htmlFor="lab-field">Your theme</label>
        <div className="lab-row small" role="group" aria-label="Kind of file">
          {['json', 'css'].map((one) => (
            <button key={one} type="button" aria-pressed={one === lab.kind} disabled={one !== lab.kind && !lab.works} onClick={() => lab.change(one)}>
              .{one}
            </button>
          ))}
        </div>
        {buttons && (
          <>
            <button type="button" onClick={() => lab.copy(field.current)}>
              Copy
            </button>
            <button type="button" onClick={lab.download}>
              Download
            </button>
          </>
        )}
      </div>
      <textarea
        ref={field}
        id="lab-field"
        value={lab.text}
        onChange={(event) => lab.type(event.target.value)}
        aria-describedby="lab-notes"
        aria-invalid={!lab.works}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="off"
      />
      <Notes lab={lab} />
    </div>
  );
}

function Notes({ lab }) {
  const { notes, theme, works } = lab;
  return (
    <div id="lab-notes" className="lab-notes" role="status" data-bad={notes.length > 0}>
      {notes.length ? notes.map((note) => <p key={note}>{note}</p>) : <p>Cinder can read this. It sets {theme.colours === 1 ? '1 colour' : `${theme.colours} colours`}.</p>}
      {!works && <p>The preview still shows the last version that worked.</p>}
    </div>
  );
}
