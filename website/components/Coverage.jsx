'use client';
import VersionHistory from './VersionHistory';
import { useSite } from './Site';
import { useEffect, useState } from 'react';
import { channels, devices, systems, match, published, verification } from './map-status.mjs';

import { reviews } from '../admin/settings.mjs';

function OwnerReview({ map, site }) {
  const review = map?.hash && site.mapReviews?.[map.hash];
  return review ? <small>Owner review · {reviews[review]}</small> : null;
}

const interval = 5 * 60_000;
const stamp = (iso) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function read(path, signal) {
  const response = await fetch(path, { cache: 'no-store', signal });
  if (!response.ok) throw Error('Feed unavailable');
  return response.json();
}

function useCoverage() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let active,
      last = 0;
    async function update() {
      if (document.hidden || active) return;
      const controller = new AbortController();
      active = controller;
      const timeout = setTimeout(() => controller.abort(), 12000);
      const load = (path) => read(path, controller.signal);
      const [feed, maps, compat] = await Promise.all([
        load('/builds.json').catch(() => null),
        load('/maps/index.json')
          .then(published)
          .catch(() => null),
        load('/static/compat.json').catch(() => null),
      ]);
      clearTimeout(timeout);
      if (!active) return;
      active = null;
      last = Date.now();
      setData((previous) => ({
        feed: feed?.targets && Number.isFinite(Date.parse(feed.checked)) ? feed : previous?.feed,
        offline: !feed?.targets || !Number.isFinite(Date.parse(feed.checked)),
        maps,
        compat,
        now: last,
      }));
    }
    const resume = () => {
      if (Date.now() - last >= interval) update();
    };
    update();
    const timer = setInterval(update, interval);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', update);
    return () => {
      clearInterval(timer);
      active?.abort();
      active = null;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', update);
    };
  }, []);
  return data;
}

function Cell({ target, channel, data }) {
  const site = useSite();
  const result = data
    ? match(target, data.feed, data.maps, data.compat, data.offline ? Infinity : data.now)
    : { label: 'Checking…', state: '' };
  const key = target + '/' + result.build;
  const hidden = site.hiddenMaps.includes(key);
  return (
    <td data-target={target}>
      <span className="channel">{channels[channel]}</span>
      <div key={[result.build, result.label, result.rating].join()} className="updated">
        <code>{result.build || '–'}</code>
        {!hidden && <span className={'badge ' + result.state}>{result.label}</span>}
        {!hidden && <OwnerReview map={data?.maps?.get(key)} site={site} />}
        {!hidden && site.mapNotes[key] && <small>{site.mapNotes[key]}</small>}
        {result.rating && <small>Compatibility · {result.rating}</small>}
        {result.last && <small>{stamp(result.last)}</small>}
      </div>
    </td>
  );
}

export default function Coverage() {
  const data = useCoverage();
  const maps = data?.maps;
  const site = useSite();
  const visibleChannels = Object.keys(channels).filter((id) => !site.hiddenChannels.includes(id));
  const visibleDevices = devices.filter(([id]) => !site.hiddenDevices.includes(id));
  const stale = data?.offline || (data && data.now - Date.parse(data.feed?.checked) > 35 * 60_000);
  const versions =
    maps &&
    [...maps.entries()]
      .filter(
        ([id, m]) =>
          !site.hiddenMaps.includes(id) &&
          visibleChannels.includes(m.channel) &&
          !site.hiddenDevices.includes(m.platform + '/' + m.arch),
      )
      .map(([, m]) => m)
      .sort(
        (a, b) =>
          a.platform.localeCompare(b.platform) ||
          a.channel.localeCompare(b.channel) ||
          b.build.localeCompare(a.build, 'en', { numeric: true }),
      );
  return (
    <>
      <div className="meta">
        <span id="feed-status" role="status">
          {!data
            ? 'Checking Discord builds…'
            : data.feed
              ? 'Discord checked · ' + stamp(data.feed.checked)
              : 'Discord feeds unavailable'}
        </span>
        <a href="#key">How to read this table</a>
      </div>
      <noscript>Enable JavaScript for current build and patch map data.</noscript>
      {data && (
        <div role="status" id="feed-warning" className="unknown">
          {stale && <p>Discord versions could not be refreshed. Older results are marked below.</p>}
          {!maps && <p>The map index is unavailable. We’ll retry automatically.</p>}
          {!data.compat && <p>Installer compatibility could not be refreshed.</p>}
        </div>
      )}
      <table>
        <caption className="sr">
          Desktop devices, latest Discord versions, patch maps and Cinder compatibility
        </caption>
        <thead>
          <tr>
            <th scope="col">Device</th>
            {visibleChannels
              .map((id) => channels[id])
              .map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
          </tr>
        </thead>
        <tbody>
          {visibleDevices.map(([device, chip, port]) => (
            <tr key={device}>
              <th scope="row">
                {systems[device.split('/')[0]]}
                <span>{chip}</span>
                <small>{port}</small>
              </th>
              {visibleChannels.map((channel) => (
                <Cell key={channel} target={device + '/' + channel} channel={channel} data={data} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <VersionHistory data={data} site={site} />
      {site.showMapHistory && versions && (
        <details className="map-list">
          <summary>
            {versions.length} published {versions.length === 1 ? 'map' : 'maps'}
          </summary>
          <p>
            Includes older releases and mobile builds. A static check verifies the file layout. It
            doesn’t test a running app.
          </p>
          <ul>
            {versions.map(({ platform, arch, channel, build, status, hash }) => (
              <li key={[platform, arch, channel, build].join('/')}>
                <span>
                  {systems[platform]} · {arch} · {channels[channel]}
                  <small>{site.mapNotes[[platform, arch, channel, build].join('/')]}</small>
                </span>
                <code>{build}</code>
                <span>
                  {verification[status]}
                  <OwnerReview map={{ hash }} site={site} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
