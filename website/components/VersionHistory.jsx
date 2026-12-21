import { useState } from 'react';
import { channels, systems, verification, versionGroups } from './map-status.mjs';
import { reviews } from '../admin/settings.mjs';

export default function VersionHistory({ data, site, admin = false }) {
  const [picked, select] = useState('win/x64/stable');
  const [limit, show] = useState(8);
  const groups = versionGroups(data?.feed, data?.maps, site, admin);
  const keys = [...groups.keys()];
  if (!data) return <p role="status">Loading build history…</p>;
  if (!keys.length) return <p>No version history available.</p>;
  const target = groups.has(picked) ? picked : keys[0];
  const parts = target.split('/');
  const options = [systems, { x64: 'x64', arm64: 'Arm64' }, channels];
  const rows = [...groups.get(target).values()].sort(
    (a, b) =>
      Number(!!b.current) - Number(!!a.current) ||
      b.build.localeCompare(a.build, 'en', { numeric: true }),
  );
  return (
    <section className="version-history">
      <h2>Version history</h2>
      <p>
        Browse builds seen in Discord’s desktop updates and Cinder’s map index. Dates show when Cinder
        last saw a build as current.
      </p>
      <div className="version-pickers">
        {['Operating system', 'Architecture', 'Channel'].map((label, i) => {
          const matches = keys.filter((k) => parts.slice(0, i).every((v, j) => k.split('/')[j] === v));
          return (
            <label key={label}>
              {label}
              <select
                value={parts[i]}
                onChange={(event) => {
                  const next = [...parts];
                  next[i] = event.target.value;
                  const possible = matches.filter((k) => k.split('/')[i] === event.target.value);
                  select(
                    possible.includes(next.join('/'))
                      ? next.join('/')
                      : possible.find((k) => k.endsWith('/' + parts[2])) || possible[0],
                  );
                  show(8);
                }}
              >
                {Object.entries(options[i])
                  .filter(([id]) => matches.some((k) => k.split('/')[i] === id))
                  .map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
          );
        })}
      </div>
      <ul key={target}>
        {rows.slice(0, limit).map(({ build, map, checked, current, unavailable, prior, id }) => {
          const dated = Number.isFinite(Date.parse(checked));
          const latest =
            current &&
            !(data.offline || unavailable || !dated || Date.now() - Date.parse(checked) > 35 * 60000);
          const review = site.mapReviews?.[map?.hash];
          return (
            <li key={build}>
              <div>
                <code>{build}</code>
                <small className={latest ? 'latest' : ''}>
                  {current ? (latest ? 'Current' : 'Last known') : prior ? 'Previous' : 'Map index'}
                </small>
              </div>
              <div>
                {dated ? (
                  <time dateTime={checked}>
                    {new Date(checked).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                  </time>
                ) : prior ? (
                  'Update manifest'
                ) : (
                  'Date unknown'
                )}
              </div>
              <div>
                {map ? (
                  <>
                    {map.href ? (
                      <a href={map.href} target="_blank" rel="noopener">
                        {map.signed ? 'Signed map' : 'Unsigned map'} ↗
                      </a>
                    ) : map.signed ? (
                      'Signed map'
                    ) : (
                      'Unsigned map'
                    )}
                    <small>
                      {verification[map.status] || 'Not verified'}
                      {admin && site.hiddenMaps.includes(id) ? ' · Hidden' : ''}
                    </small>
                    {review && <small>Owner · {reviews[review]}</small>}
                  </>
                ) : !data.maps ? (
                  'Maps unavailable'
                ) : !admin && !site.showMapHistory ? (
                  ''
                ) : (
                  'No listed map'
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > limit && <button onClick={() => show((n) => n + 12)}>Show more versions</button>}
      {rows.length === 1 && <small>No other versions recorded for this combination yet.</small>}
    </section>
  );
}
