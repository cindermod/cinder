const version = /^[0-9]{1,10}(?:\.[0-9]{1,10}){0,4}$/;

export const channels = { stable: 'Stable', ptb: 'PTB', canary: 'Canary' };
export const systems = { win: 'Windows', linux: 'Linux', osx: 'macOS', android: 'Android', ios: 'iOS' };
export const devices = [
  ['win/x64', 'x64', 'Primary platform'],
  ['win/arm64', 'Arm64', 'In progress'],
  ['osx/arm64', 'Apple silicon · Arm64', 'Partial support'],
  ['osx/x64', 'Intel · x64', 'Not supported yet'],
  ['linux/x64', 'x86-64', 'Partial support'],
  ['linux/arm64', 'Arm64', 'Not supported yet'],
];

export const verification = {
  'verified-static': 'Static checks only',
  verified: 'Launch verified',
  supported: 'Supported',
  experimental: 'Experimental',
};
export function eligible(map) {
  return map.signed && ['verified-static', 'verified', 'supported'].includes(map.status);
}

export function inventory(index) {
  if (index?.format !== 1 || !Array.isArray(index.maps)) throw Error('Bad map index');
  const results = new Map();
  for (const entry of index.maps) {
    if (!entry) continue;
    const { channel, platform, arch, build } = entry.discord ?? {};
    if (
      typeof platform !== 'string' ||
      typeof channel !== 'string' ||
      !Object.hasOwn(systems, platform) ||
      !Object.hasOwn(channels, channel) ||
      !['x64', 'arm64'].includes(arch) ||
      typeof build !== 'string' ||
      !version.test(build)
    )
      continue;
    results.set([platform, arch, channel, build].join('/'), {
      platform,
      arch,
      channel,
      build,
      status:
        typeof entry.status === 'string' && Object.hasOwn(verification, entry.status)
          ? entry.status
          : 'unknown',
      signed: entry.signed === true,
      hash:
        typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256) ? entry.sha256 : null,
      href:
        entry.name === [channel, platform, arch, build].join('-') + '.json'
          ? '/maps/' + entry.name
          : null,
    });
  }
  return results;
}

export function published(index) {
  return new Map([...inventory(index)].filter(([, map]) => eligible(map)));
}

export function listing(id, map, site, feed) {
  if (!eligible(map)) return 'Ineligible';
  if (site.hiddenMaps.includes(id)) return 'Hidden';
  if (site.hiddenPages.includes('builds')) return 'Builds page hidden';
  if (site.hiddenChannels.includes(map.channel)) return 'Channel hidden';
  const device = map.platform + '/' + map.arch;
  if (site.hiddenDevices.includes(device)) return 'Device hidden';
  if (!site.showMapHistory) {
    if (!devices.some(([name]) => name === device)) return 'List hidden';
    const current = feed?.targets?.[device + '/' + map.channel]?.build;
    if (!current) return 'Feed unavailable';
    if (current !== map.build) return 'List hidden';
  }
  return 'Published';
}

export function match(key, feed, maps, compat, now = Date.now()) {
  const row = feed?.targets?.[key];
  const device = key.slice(0, key.lastIndexOf('/'));
  // Discord has no Linux app for Arm in any of these channels, so its feed has nothing to give.
  if (feed?.targets && !row?.build && device === 'linux/arm64') return { state: 'progress', label: 'Not released by Discord yet' };
  if (
    !row ||
    typeof row.build !== 'string' ||
    !version.test(row.build) ||
    !Number.isFinite(Date.parse(row.checked))
  )
    return { state: 'unknown', label: 'Feed unavailable' };
  const build = row.build;
  if (row.unavailable || now - Date.parse(row.checked) > 35 * 60_000)
    return { build, state: 'unknown', label: 'Last known build', last: row.checked };
  const port = devices.find(([id]) => id === device)?.[2];
  const fallback = ['In progress', 'Not supported yet'].includes(port) ? port : 'No matching map';
  const ratings = compat?.[device];
  const rating = ratings && ({ ok: 'Supported', partial: 'Partial' }[ratings[build]] || 'Unlisted');
  if (!maps) return { build, rating, state: 'unknown', label: 'Maps unavailable' };
  if (maps.has(key + '/' + build)) return { build, rating, state: 'signed', label: '✓ Signed map' };
  return { build, rating, state: fallback === 'No matching map' ? 'scan' : 'progress', label: fallback };
}

// A hint from a delta is evidence of a version, not its release date.
export function versionGroups(feed, maps, site, admin = false) {
  const groups = new Map();
  function add(target, build, fields) {
    if (typeof build !== 'string' || !version.test(build)) return;
    const [platform, arch, channel, ...extra] = target.split('/');
    const device = platform + '/' + arch;
    if (
      extra.length ||
      !Object.hasOwn(systems, platform) ||
      !['x64', 'arm64'].includes(arch) ||
      !Object.hasOwn(channels, channel)
    )
      return;
    if (!admin && (site.hiddenChannels.includes(channel) || site.hiddenDevices.includes(device))) return;
    if (!groups.has(target)) groups.set(target, new Map());
    const rows = groups.get(target);
    rows.set(build, { build, ...rows.get(build), ...fields });
  }
  for (const [target, row] of Object.entries(feed?.targets || {})) {
    if (Array.isArray(row?.history))
      for (const past of row.history) {
        add(target, past?.build, { checked: past?.checked, prior: true });
      }
    add(target, row?.build, { current: true, checked: row?.checked, unavailable: !!row?.unavailable });
  }
  if (admin || site.showMapHistory)
    for (const [id, map] of maps || []) {
      if (!admin && site.hiddenMaps.includes(id)) continue;
      add([map.platform, map.arch, map.channel].join('/'), map.build, { map, id });
    }
  return groups;
}
