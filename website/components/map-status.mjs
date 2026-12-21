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

export function published(index) {
  if (index?.format !== 1 || !Array.isArray(index.maps)) throw Error('Bad map index');
  const results = new Map();
  for (const entry of index.maps) {
    if (entry.signed !== true || !['verified-static', 'verified', 'supported'].includes(entry.status))
      continue;
    const { channel, platform, arch, build } = entry.discord ?? {};
    if (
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
      status: entry.status,
    });
  }
  return results;
}

export function match(key, feed, maps, compat, now = Date.now()) {
  const row = feed?.targets?.[key];
  const device = key.slice(0, key.lastIndexOf('/'));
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
