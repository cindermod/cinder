'use client';
import { useState } from 'react';
import { useSite } from './Site';
import { anonymous, authorList } from './authors.mjs';
import names from '../generated/authors.json';

export default function AuthorList({ plugins }) {
  const site = useSite();
  const [query, search] = useState('');
  // Never the names from the source while it isn't known who wants to be left out.
  if (site.authors !== 'ready')
    return (
      <p role="status">
        {site.authors === 'failed'
          ? 'The author list isn’t available right now. Try again later.'
          : 'Loading the author list…'}
      </p>
    );
  const people = authorList(plugins, names, site);
  const count = people.filter((p) => p.name !== anonymous).length;
  const term = query.trim().toLowerCase();
  const matches = people.filter((p) => [p.name, ...p.plugins].join('\n').toLowerCase().includes(term));
  if (!people.length) return null;
  return (
    <>
      {count > 0 && (
        <p>
          The plugins credit {count} {count === 1 ? 'name' : 'names'}. Open a name to find their plugins.
        </p>
      )}
      <details className="author-list">
        <summary>{count > 1 ? `Browse ${count} plugin authors` : 'Browse plugin authors'}</summary>
        <label id="find-author">
          Find an author or plugin
          <input
            type="search"
            autoComplete="off"
            placeholder="Name or plugin"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <span role="status">
            {matches.length} {matches.length === 1 ? 'match' : 'matches'}
          </span>
        </label>
        <div className="authors">
          {matches.map((person) => (
            <details key={person.key}>
              <summary>
                {person.name} <span>({person.plugins.length})</span>
              </summary>
              {person.link && (
                <a className="author-link" href={person.link} rel="noopener noreferrer nofollow">
                  Open their link ↗
                </a>
              )}
              {person.plugins.map((plugin) => (
                <a key={plugin} href={'/library#' + plugin}>
                  {plugin}
                </a>
              ))}
            </details>
          ))}
        </div>
      </details>
    </>
  );
}
