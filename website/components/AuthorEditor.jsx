'use client';
import { useMemo } from 'react';
import { authorStates, linkProblem, nameProblem } from '../admin/settings.mjs';
import { creditsFor } from './authors.mjs';
import names from '../generated/authors.json';

const original = { name: '', link: '', show: 'shown' };

// True while a name or link can't be published.
export function creditProblems({ pluginAuthors, pluginCredits }) {
  return (
    Object.values(pluginAuthors).some((a) => nameProblem(a.name) || linkProblem(a.link)) ||
    Object.values(pluginCredits)
      .flat()
      .some((c) => !c.name.trim() || nameProblem(c.name) || linkProblem(c.link))
  );
}

function Input({ label, problem, limit, ...props }) {
  return (
    <label className="field">
      {label}
      <input maxLength={limit} aria-invalid={!!problem} autoComplete="off" {...props} />
      {problem && <small className="problem">{problem}</small>}
    </label>
  );
}
function Person({ value, change, placeholder, required, disabled, who }) {
  const empty = required && !value.name.trim() && 'Enter a name.';
  return (
    <>
      <Input
        label={<span>Displayed name<span className="sr"> for {who}</span></span>}
        value={value.name}
        limit={60}
        placeholder={placeholder}
        disabled={disabled}
        problem={empty || nameProblem(value.name)}
        onChange={(e) => change({ ...value, name: e.target.value })}
      />
      <Input
        label={<span>Link<span className="sr"> for {who}</span></span>}
        type="url"
        value={value.link}
        limit={300}
        placeholder="https://"
        disabled={disabled}
        problem={linkProblem(value.link)}
        onChange={(e) => change({ ...value, link: e.target.value })}
      />
    </>
  );
}

export function Authors({ plugins, draft, update, query, search }) {
  const counts = {};
  for (const [, ids] of plugins) for (const id of ids) counts[id] = (counts[id] || 0) + 1;
  const saved = draft.pluginAuthors;
  // Only a new search changes the list. Otherwise a row would vanish while its name is being edited.
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return Object.entries(names)
      .filter(([id, name]) => (name + '\n' + (saved[id]?.name || '')).toLowerCase().includes(term))
      .sort(([, a], [, b]) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  }, [query]);
  function change(id, value) {
    const next = { ...saved };
    if (value.name || value.link || value.show !== 'shown') next[id] = value;
    else delete next[id];
    update('pluginAuthors', next);
  }
  return (
    <>
      <p>
        Changes apply to the plugin directory and the author list on the About page. Leave a name empty
        to use the original.
      </p>
      <Input
        label="Find an author"
        type="search"
        value={query}
        placeholder="Original or displayed name"
        onChange={(e) => search(e.target.value)}
      />
      <p role="status">
        {matches.length} {matches.length === 1 ? 'author' : 'authors'}
      </p>
      {matches.map(([id, name]) => {
        const value = saved[id] || original;
        return (
          <div className="editor-row" key={id} data-author={id}>
            <h3>
              {name}{' '}
              <small>
                {counts[id]} {counts[id] === 1 ? 'plugin' : 'plugins'}
              </small>
            </h3>
            <div className="person">
              <Person
                who={name}
                value={value}
                placeholder={name}
                disabled={value.show !== 'shown'}
                change={(v) => change(id, v)}
              />
              <label className="field">
                <span>Show as<span className="sr"> for {name}</span></span>
                <select
                  value={value.show}
                  onChange={(e) => change(id, { ...value, show: e.target.value })}
                >
                  {Object.entries(authorStates).map(([state, label]) => (
                    <option key={state} value={state}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {value.show !== 'shown' && (
              <small className="hint">
                This changes only what the website shows. The name stays in the public source code, in the
                app and in the website’s script files.
              </small>
            )}
          </div>
        );
      })}
    </>
  );
}

export function PluginCredits({ plugin, ids, draft, update }) {
  const own = Object.hasOwn(draft.pluginCredits, plugin) ? draft.pluginCredits[plugin] : null;
  const shown = creditsFor(plugin, ids, names, draft);
  const set = (list) => {
    const next = { ...draft.pluginCredits };
    if (list) next[plugin] = list;
    else delete next[plugin];
    update('pluginCredits', next);
  };
  const replace = (at, value) => set(own.map((old, i) => (i === at ? value : old)));
  if (!own)
    return (
      <div className="credits">
        <p>Authors: {shown.map((a) => a.name).join(', ') || 'none shown'}</p>
        <button type="button" onClick={() => set(shown)}>
          Use a different list<span className="sr"> for {plugin}</span>
        </button>
      </div>
    );
  return (
    <div className="credits own" role="group" aria-label={'Authors of ' + plugin}>
      <p>
        {own.length
          ? 'Own author list. It doesn’t follow changes under Authors.'
          : 'Own author list, empty. The plugin shows no authors.'}
      </p>
      {own.map((value, i) => (
        <div className="person" key={i}>
          <Person
            who={plugin + ', author ' + (i + 1)}
            value={value}
            required
            change={(v) => replace(i, v)}
          />
          <button type="button" onClick={() => set(own.filter((_, at) => at !== i))}>
            Remove<span className="sr"> author {i + 1}</span>
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={own.length >= 20}
        onClick={() => set([...own, { name: '', link: '' }])}
      >
        Add an author
      </button>{' '}
      <button type="button" onClick={() => set(null)}>
        Back to the normal list
      </button>
    </div>
  );
}
