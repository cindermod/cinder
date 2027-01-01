'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ShownPage } from './Hidden';
import { nameIn } from './themeEdit.mjs';
import { coloursOf, Picture, VIEWS } from './ThemePicture';
import { Ask, Bases, Examples, Field, Picked, ThemeText } from './ThemeParts';
import { data, groups, LABELS, useTheme } from './themeState';

// The older names of a colour help to find it as well.
const older = (name) => Object.keys(data.aliases).filter((one) => data.aliases[one].includes(name));
const WORDS = Object.fromEntries(groups.flatMap(({ title, names }) => names.map(({ name, label, what }) => [name, [title, name, label, what, ...older(name)].join(' ').toLowerCase()])));

function Add({ lab }) {
  const [words, setWords] = useState('');
  const [hex, setHex] = useState('#ffb078');
  const [wrong, setWrong] = useState(false);
  function add(event) {
    event.preventDefault();
    const name = nameIn(words);
    setWrong(!name);
    if (name && lab.add(name, hex)) setWords('');
  }
  return (
    <form className="lab-add" onSubmit={add}>
      <h3>Add another colour</h3>
      <p>Discord has more names than this page shows. Type or paste one, and choose its colour.</p>
      <div>
        <input
          type="text"
          value={words}
          onChange={(event) => (setWords(event.target.value), setWrong(false))}
          aria-label="Name of the colour"
          aria-invalid={wrong}
          aria-describedby="lab-add-help"
          placeholder="Discord’s name for it"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
        />
        <input type="color" value={hex} onChange={(event) => setHex(event.target.value)} aria-label="Its colour" />
        <button type="submit" disabled={!lab.works || !words.trim()}>
          Add
        </button>
      </div>
      <p id="lab-add-help" role="status">
        {wrong && 'A name only has letters, numbers and hyphens, such as text-link.'}
      </p>
    </form>
  );
}

export default function ThemeBuilder() {
  const lab = useTheme();
  const box = useRef(null);
  const file = useRef(null);
  const [view, setView] = useState(VIEWS[0]);
  const [tab, setTab] = useState('colours');
  const [search, setSearch] = useState('');
  const [wanted, setWanted] = useState(null); // the field that a click on the picture has to bring into view
  const colours = useMemo(() => coloursOf(lab.shown, lab.base), [lab.shown, lab.base]);
  const asked = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = groups.map(({ title, names }) => ({ title, names: names.filter(({ name }) => asked.every((word) => WORDS[name].includes(word))) })).filter(({ names }) => names.length);
  const count = found.reduce((sum, { names }) => sum + names.length, 0);
  function pick(name) {
    lab.choose(name);
    setTab('colours');
    if (!asked.every((word) => WORDS[name].includes(word))) setSearch('');
    setWanted({ name });
  }
  useEffect(() => {
    if (wanted) box.current.querySelector(`[data-name="${wanted.name}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [wanted]);
  return (
    <div className="theme-lab lab-builder" ref={box}>
      <div className="lab-tools">
        <Examples lab={lab} />
        <div className="lab-row">
          <button type="button" onClick={() => file.current.click()}>
            Open a file
          </button>
          <input
            ref={file}
            type="file"
            accept=".json,.css"
            hidden
            onChange={(event) => {
              const [one] = event.target.files;
              if (one) lab.open(one);
              event.target.value = '';
            }}
          />
          <button type="button" disabled={!lab.undo} onClick={lab.undo}>
            Undo
          </button>
          <button type="button" disabled={!lab.redo} onClick={lab.redo}>
            Redo
          </button>
          <button type="button" onClick={() => lab.copy()}>
            Copy
          </button>
          <button type="button" className="lab-main" onClick={lab.download}>
            Download
          </button>
        </div>
      </div>
      <Ask lab={lab} />
      <p className="lab-said" role="status">
        {lab.said}
      </p>
      <div className="lab-sides">
        <div className="lab-look">
          {VIEWS.length > 1 && (
            <div className="lab-row small" role="group" aria-label="Preview">
              {VIEWS.map((one) => (
                <button key={one.id} type="button" aria-pressed={one === view} onClick={() => setView(one)}>
                  {one.label}
                </button>
              ))}
            </div>
          )}
          <Picture view={view} colours={colours} base={lab.base} picked={lab.picked} onPick={pick} />
          <Picked lab={lab} box={box} />
        </div>
        <div className="lab-panel">
          <Bases lab={lab}>The colours and the preview are for this one of Discord’s own themes.</Bases>
          <div className="lab-row small lab-tabs" role="group" aria-label="What to edit">
            <button type="button" aria-pressed={tab === 'colours'} onClick={() => setTab('colours')}>
              Colours
            </button>
            <button type="button" aria-pressed={tab === 'text'} onClick={() => setTab('text')}>
              Text
            </button>
          </div>
          <div hidden={tab !== 'colours'}>
            {!lab.works && <p className="lab-stop">There’s a mistake in the text. The colours work again when it’s fixed.</p>}
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search the colours" placeholder="Search, such as menu or text" autoComplete="off" />
            <p className="sr" role="status">
              {asked.length > 0 && `${count} ${count === 1 ? 'colour' : 'colours'} found`}
            </p>
            {found.map(({ title, names }) => (
              <section key={title}>
                <h3>{title}</h3>
                <div className="lab-fields" role="group" aria-label={`${title}, colours for ${LABELS[lab.base]}`}>
                  {names.map((one) => (
                    <Field key={one.name} one={one} lab={lab} hex={colours[one.name]} more />
                  ))}
                </div>
              </section>
            ))}
            {!count && <p>No colour here matches that. If you know Discord’s name for it, you can add it below.</p>}
            <Add lab={lab} />
          </div>
          <div hidden={tab !== 'text'}>
            <ThemeText lab={lab} buttons={false} />
          </div>
        </div>
      </div>
      <p className="lab-promise">
        Everything stays in your browser. Your theme will be lost when you close this tab, so download it first.{' '}
        <ShownPage page="docs-themes">
          <a href="/docs-themes#use-your-theme-in-discord">How to use it in Discord</a>
        </ShownPage>
      </p>
    </div>
  );
}
