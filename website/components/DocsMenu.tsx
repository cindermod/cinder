'use client';
import { useEffect, useRef, useState } from 'react';
import index from '../generated/docs-search.json';
import { find } from './docsSearch.mjs';

type Props = { pages: string[][]; current: string; sections: string[][] };

export default function DocsMenu({ pages, current, sections }: Props) {
  const [words, setWords] = useState('');
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const found: string[][] = words.trim() ? find(index, words) : [];

  useEffect(() => {
    // As on many reference pages: / goes to the search.
    function key(event: KeyboardEvent) {
      const inField = (event.target as Element).closest('input,textarea,select,[contenteditable]');
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || inField) return;
      event.preventDefault();
      input.current?.focus();
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  function leave() {
    setWords('');
    setOpen(false);
  }

  return (
    <aside className="docs-side">
      <a className="docs-back" href="/developers">
        ← Developers
      </a>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!found.length) return;
          leave();
          location.assign(found[0][2]);
        }}
      >
        <label className="sr" htmlFor="docs-search">
          Search the plugin reference
        </label>
        <input
          ref={input}
          id="docs-search"
          type="search"
          placeholder="Search, for example toast"
          autoComplete="off"
          spellCheck={false}
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && setWords('')}
        />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          Menu<span className="sr"> of the plugin reference</span>
        </button>
      </form>
      <p className="sr" role="status">
        {words.trim() && (found.length ? `${found.length} found` : 'Nothing found')}
      </p>
      {words.trim() ? (
        <ul className="docs-found">
          {found.map(([name, from, address, text]) => (
            <li key={address + name}>
              <a href={address} onClick={leave}>
                <strong>{name}</strong>
                <small>{from}</small>
                {text && <span>{text}</span>}
              </a>
            </li>
          ))}
          {!found.length && <li>Nothing found. Try a shorter word.</li>}
        </ul>
      ) : (
        <div role="navigation" className={open ? 'docs-menu open' : 'docs-menu'} aria-label="Plugin reference">
          {pages.map(([address, title]) => (
            <div key={address}>
              <a href={address} aria-current={address === current ? 'page' : undefined}>
                {title}
              </a>
              {address === current && (
                <ul>
                  {sections.map(([id, name]) => (
                    <li key={id}>
                      <a href={`#${id}`} onClick={() => setOpen(false)}>
                        {name}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
