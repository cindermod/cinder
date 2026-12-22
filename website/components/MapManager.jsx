import { useState, useEffect } from 'react';
import { reviews } from '../admin/settings.mjs';
import { channels, systems, eligible, inventory, listing, verification } from './map-status.mjs';

async function read(path, signal) {
  const response = await fetch(path, { cache: 'no-store', signal });
  if (!response.ok) throw Error();
  return response.json();
}

export function useIndex() {
  const [data, set] = useState(null);
  const [reload, refresh] = useState(0);
  useEffect(() => {
    let current;
    async function load() {
      current?.abort();
      const request = new AbortController();
      current = request;
      const timer = setTimeout(() => request.abort(), 12000);
      const [maps, feed] = await Promise.all([
        read('/maps/index.json', request.signal)
          .then(inventory)
          .catch(() => null),
        read('/builds.json', request.signal).catch(() => null),
      ]);
      clearTimeout(timer);
      if (current === request)
        set({
          maps,
          feed,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
    }
    load();
    const timer = setInterval(load, 300000);
    return () => {
      clearInterval(timer);
      current?.abort();
      current = null;
    };
  }, [reload]);
  return [data, () => refresh((n) => n + 1)];
}

export default function MapManager({ draft, saved, update, visible, note }) {
  const [data, refresh] = useIndex();
  const [query, search] = useState('');
  const [filter, select] = useState('All');
  const [channel, setChannel] = useState('');
  const [expanded, expand] = useState(null);
  const rows = [...(data?.maps || [])]
    .map(([id, map]) => {
      const live = listing(id, map, saved, data.feed);
      const next = listing(id, map, draft, data.feed);
      const review = saved.mapReviews?.[map.hash];
      const pending = draft.mapReviews?.[map.hash];
      const name = [systems[map.platform], map.arch, channels[map.channel]].join(' · ');
      const changed = pending !== review || draft.mapNotes[id] !== saved.mapNotes[id] || next !== live;
      return { id, map, name, live, next, review, pending, changed };
    })
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) || b.map.build.localeCompare(a.map.build, 'en', { numeric: true }),
    );
  // Use the last published state for filters so a row doesn't disappear mid-edit.
  const filters = {
    All: () => true,
    Published: (row) => row.live === 'Published',
    Hidden: (row) => row.live.toLowerCase().includes('hidden'),
    'Needs review': ({ review, map }) =>
      review ? review !== 'verified' : !eligible(map) || map.status === 'verified-static',
  };
  const filtered = rows.filter(
    (row) =>
      filters[filter](row) &&
      (!channel || channel === row.map.channel) &&
      [row.name, row.id, row.map.href, row.map.hash, verification[row.map.status], reviews[row.review]]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  function reviewMap(hash, value) {
    const next = { ...draft.mapReviews };
    if (value) next[hash] = value;
    else delete next[hash];
    update('mapReviews', next);
  }
  return (
    <div className="manager">
      <div className="map-heading">
        <h2>Patch maps</h2>
        <a href="/builds" target="_blank" rel="noopener">
          View Builds ↗
        </a>
        <button onClick={refresh}>Refresh</button>
      </div>
      <p>
        Manage what appears on Builds. The original files stay available in the{' '}
        <a href="/maps/index.json" target="_blank" rel="noopener">
          map index ↗
        </a>
        .
      </p>
      {!data?.maps ? (
        <p role="status">
          {data ? 'Couldn’t load the index. Your changes are preserved. Try Refresh.' : 'Loading maps…'}
        </p>
      ) : (
        <>
          <div className="map-filters">
            {Object.entries(filters).map(([label, fn]) => (
              <button key={label} aria-pressed={filter === label} onClick={() => select(label)}>
                {label} <b>{rows.filter(fn).length}</b>
              </button>
            ))}
          </div>
          <div className="map-search">
            <label className="field">
              <span className="sr">Find a map</span>
              <input
                type="search"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder="Search maps…"
              />
            </label>
            <select
              aria-label="Filter by channel"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="">All channels</option>
              {Object.entries(channels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="map-count" role="status">
            {filtered.length} of {rows.length} maps · Checked {data.time}
          </div>
          {!filtered.length && (
            <p>
              No matching maps.{' '}
              <button
                onClick={() => {
                  search('');
                  select('All');
                  setChannel('');
                }}
              >
                Clear filters
              </button>
            </p>
          )}
          {filtered.map(({ id, map, name, live, next, review, pending, changed }) => {
            const open = expanded === id;
            const target = map.platform + '/' + map.arch + '/' + map.channel;
            const latest = data.feed?.targets?.[target];
            const current =
              latest &&
              !latest.unavailable &&
              Date.now() - Date.parse(latest.checked) < 35 * 60000 &&
              latest.build === map.build;
            return (
              <article className="map-row" key={id} aria-label={name + ' ' + map.build}>
                <div className="map-summary">
                  <div className="map-build">
                    <strong>{name}</strong>
                    <div>
                      <code>{map.build}</code>
                      {current && <small>Latest</small>}
                    </div>
                  </div>
                  <div className="map-status">
                    <span className={live === 'Published' ? 'listed' : ''}>{live}</span>
                    <span>
                      {map.signed ? 'Signed' : 'Unsigned'} · {verification[map.status] || 'Not verified'}
                    </span>
                    {review && <span>Owner · {reviews[review]}</span>}
                    {changed && <span className="pending">Unsaved</span>}
                  </div>
                  <div className="map-actions">
                    {map.href && (
                      <a target="_blank" rel="noopener" href={map.href}>
                        View JSON ↗
                      </a>
                    )}
                    <button
                      aria-expanded={open}
                      aria-controls={'edit-' + id}
                      onClick={() => expand(open ? null : id)}
                    >
                      {open ? 'Close' : 'Manage'}
                    </button>
                  </div>
                </div>
                <div className="map-edit" id={'edit-' + id} hidden={!open}>
                  {eligible(map) ? (
                    <>
                      {visible('hiddenMaps', id, 'Show on Builds')}
                      {next !== live && <small>After publishing · {next}</small>}
                      {!['Hidden', 'Published'].includes(next) && (
                        <small>Check the visibility settings in Builds and Pages.</small>
                      )}
                    </>
                  ) : (
                    <p>Only signed maps that pass the publication checks can appear on Builds.</p>
                  )}
                  <label className="field">
                    Owner review
                    <select
                      value={pending || ''}
                      disabled={!map.hash}
                      onChange={(e) => reviewMap(map.hash, e.target.value)}
                    >
                      <option value="">Automatic · Use index status</option>
                      {Object.entries(reviews).map(([key, label]) => (
                        <option value={key} key={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <small>
                    {map.hash
                      ? 'Your review appears alongside the index status and resets when the file changes.'
                      : 'Review unavailable until the index includes a file hash.'}
                  </small>
                  {note(
                    'mapNotes',
                    id,
                    'Public note for this build',
                    'Optional release or compatibility note',
                  )}
                  {map.hash && <small className="fingerprint">SHA-256 · {map.hash}</small>}
                </div>
              </article>
            );
          })}
        </>
      )}
    </div>
  );
}
