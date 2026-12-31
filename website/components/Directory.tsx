'use client';
import { useSite } from './Site';
import { useEffect, useState } from 'react';
import { creditsFor } from './authors.mjs';
import { notesFor, privacyShown, showPrivacy } from './plugin-notes.mjs';
import { spelled } from './spelled.mjs';
import names from '../generated/authors.json';

const systems = ['Windows', 'macOS', 'Linux'];
type Plugin = (string | string[])[];
type Said = Record<string, { privacy: string[]; security: string[] }>;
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

// The plugin's own sentences about security and privacy, as on Cinder's Plugins page.
function Notes({ list }: { list: [string, string[]][] }) {
  return list.map(([kind, texts]) => (
    <div className="plugin-notes" key={kind}>
      <strong>{kind}</strong>
      <div>
        {texts.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </div>
    </div>
  ));
}

const storage = () => localStorage;

export default function Directory({ records, said, date }: { records: Plugin[]; said: Said; date: string }) {
  const site = useSite();
  const hidden = new Set<string>(site.hiddenPlugins);
  const notes: Record<string, string> = site.pluginNotes;
  const describe = (name: Plugin[number], fallback: Plugin[number]) => notes[String(name)] || fallback;
  const [query, search] = useState('');
  const [system, setSystem] = useState(0);
  const [rating, setRating] = useState('');
  const [privacy, setPrivacy] = useState(true);
  useEffect(() => setPrivacy(privacyShown(storage)), []);
  const credits = (name: string, ids: string[]): Credit[] =>
    site.authors === 'ready' ? creditsFor(name, ids, names, site) : [];
  const choices = new Set(records.map((row) => row[2][system]));
  const matches = records.filter(
    ([name, description, states, authors]) =>
      !hidden.has(String(name)) &&
      (!rating || states[system] === rating) &&
      [
        name,
        spelled(String(name)),
        describe(name, description),
        ...credits(String(name), authors as string[]).map((a) => a.name),
      ]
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
      <label className="stats-switch notes-switch">
        <input
          type="checkbox"
          role="switch"
          aria-describedby="notes-help"
          checked={privacy}
          onChange={(e) => {
            showPrivacy(storage, e.target.checked);
            setPrivacy(e.target.checked);
          }}
        />
        Show privacy notes
      </label>
      <p id="notes-help">
        These notes tell you what a plugin sends to others and what it keeps about people and messages. Security notes
        are always shown.
      </p>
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
              <p>{describe(name, description)}</p>
              <Authors list={credits(String(name), authors as string[])} loading={site.authors === 'loading'} />
              <Notes list={notesFor(said[String(name)], privacy) as [string, string[]][]} />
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
