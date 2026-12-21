'use client';
import { useSite } from './Site';
import { useState } from 'react';

const systems = ['Windows', 'macOS', 'Linux'];
type Plugin = (string | string[])[];

export default function Directory({ records, date }: { records: Plugin[]; date: string }) {
  const site = useSite();
  const hidden = new Set<string>(site.hiddenPlugins);
  const notes: Record<string, string> = site.pluginNotes;
  const [query, search] = useState('');
  const [system, setSystem] = useState(0);
  const [rating, setRating] = useState('');
  const choices = new Set(records.map((row) => row[2][system]));
  const matches = records.filter(
    ([name, description, states]) =>
      !hidden.has(String(name)) &&
      (!rating || states[system] === rating) &&
      [name, description].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="filter">
        <label>
          Find a plugin
          <input
            type="search"
            id="query"
            placeholder="Name or description"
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
        {matches.map(([name, description, states]) => (
          <li id={String(name)} key={String(name)}>
            <div>
              <h2>{name}</h2>
              <p>{notes[String(name)] || description}</p>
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
