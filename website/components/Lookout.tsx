'use client';
import { useState } from 'react';

export function Scene({ children }: { children: React.ReactNode }) {
  const [paused, setPaused] = useState(false);
  return (
    <section className={paused ? 'scene still' : 'scene'} aria-labelledby="name">
      {children}
      <button
        type="button"
        className="motion"
        onClick={() => setPaused(!paused)}
        aria-label={paused ? 'Play scenery' : 'Pause scenery'}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
          <path d="M5 4h5v16H5zM14 4h5v16h-5z" />
          <path d="M6 3l15 9-15 9z" />
        </svg>
      </button>
    </section>
  );
}

export function Playground() {
  const [short, setShort] = useState('Getting snacks, /brb');
  const [draft, setDraft] = useState('Meet me at the lookout.');
  return (
    <fieldset className="play">
      <legend className="sr">Choose a plugin example</legend>
      <input className="sr" type="radio" name="tool" id="replace" checked />
      <label htmlFor="replace">
        <span aria-hidden="true">Aa</span>TextReplace
      </label>
      <input className="sr" type="radio" name="tool" id="clear" />
      <label htmlFor="clear">
        <span aria-hidden="true">↗</span>ClearURLs
      </label>
      <input className="sr" type="radio" name="tool" id="count" />
      <label htmlFor="count">
        <span aria-hidden="true">#</span>CharacterCounter
      </label>
      <div className="bench">
        <section data-demo="replace">
          <h3>Give a phrase a shortcut.</h3>
          <p>
            In this example, <code>/brb</code> expands to <b>be right back</b>.
          </p>
          <label htmlFor="short">Your draft</label>
          <input
            id="short"
            value={short}
            onChange={(event) => setShort(event.target.value)}
            maxLength={160}
            autoComplete="off"
          />
          <p className="result">After replacement</p>
          <output htmlFor="short">{short.replaceAll('/brb', 'be right back')}</output>
        </section>
        <section data-demo="clear">
          <h3>Share the link without the tracking.</h3>
          <p>This example removes campaign tags while keeping the page and its search term.</p>
          <p className="result">Original link</p>
          <div className="sample">
            example.org/maps?q=lookout<del>&amp;utm_source=camp</del>
          </div>
          <p className="result">Clean link</p>
          <output>example.org/maps?q=lookout</output>
        </section>
        <section data-demo="count">
          <h3>See how much room you have.</h3>
          <p>CharacterCounter puts the current length and limit beside your draft.</p>
          <label htmlFor="draft">Your draft</label>
          <input
            id="draft"
            maxLength={2000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            autoComplete="off"
          />
          <p className="result">Character count</p>
          <output htmlFor="draft">{draft.length.toLocaleString('en-US')} / 2,000</output>
        </section>
        <noscript>These are fixed examples. JavaScript enables live editing.</noscript>
      </div>
    </fieldset>
  );
}
