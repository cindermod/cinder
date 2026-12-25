'use client';
import { useSite } from './Site';
import { useState } from 'react';
import { creditsFor } from './authors.mjs';
import { spelled } from './spelled.mjs';
import names from '../generated/authors.json';

const systems = ['Windows', 'macOS', 'Linux'];
type Plugin = (string | string[])[];
type Credit = { name: string; link: string };

function Authors({ list, loading }: { list: Credit[]; loading: boolean }) {
  // Keep the line free, so the page doesn't jump when the names come.
  if (loading) return <p className="by" aria-hidden="true">&nbsp;</p>;
  if (!list.length) return null;
  return (
    <p className="by">
      By{' '}
      {list.map(({ name, link }, i) => (
        <span key={name + link}>
          {link ? (
            <a href={link} rel="noopener noreferrer nofollow">
              {name}
            </a>
          ) : (
            name
          )}
          {i < list.length - 1 && ', '}
        </span>
      ))}
    </p>
  );
}

export default function Directory({ records, date }: { records: Plugin[]; date: string }) {
  const site = useSite();
  const hidden = new Set<string>(site.hiddenPlugins);
  const notes: Record<string, string> = site.pluginNotes;
  const [query, search] = useState('');
  const [system, setSystem] = useState(0);
  const [rating, setRating] = useState('');
  const credits = (name: string, ids: string[]): Credit[] =>
    site.authors === 'ready' ? creditsFor(name, ids, names, site) : [];
  const choices = new Set(records.map((row) => row[2][system]));
  const matches = records.filter(
    ([name, description, states, authors]) =>
      !hidden.has(String(name)) &&
      (!rating || states[system] === rating) &&
      [name, spelled(String(name)), description, ...credits(String(name), authors as string[]).map((a) => a.name)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="filter">
        <label>
          Find a plugin
          <input
            type="search"
            id="query"
            placeholder="Name, description or author"
            autoComplete="off"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          Check ratings for
          <select
            id="system"
            value={system}
            onChange={(e) => {
              setSystem(Number(e.target.value));
              setRating('');
            }}
          >
            {systems.map((s, i) => (
              <option key={s} value={i}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rating
          <select id="rating" value={rating} onChange={(e) => setRating(e.target.value)}>
            <option value="">All ratings</option>
            {[...choices].sort().map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="meta">
        <span id="matches" role="status">
          {matches.length} {matches.length === 1 ? 'plugin' : 'plugins'}
        </span>
        <span>Project data · {date}</span>
      </div>
      {!matches.length && <p id="none">No matches. Try a shorter search or choose all ratings.</p>}
      <ul className="entries">
        {matches.map(([name, description, states, authors]) => (
          <li id={String(name)} key={String(name)}>
            <div>
              <h2>
                {name}
                {spelled(String(name)) !== name && <span> {spelled(String(name))}</span>}
              </h2>
              <p>{notes[String(name)] || description}</p>
              <Authors list={credits(String(name), authors as string[])} loading={site.authors === 'loading'} />
            </div>
            <dl>
              {systems.map((system, i) => (
                <div key={system}>
                  <dt>{system}</dt>
                  <dd data-state={states[i]}>{states[i]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
