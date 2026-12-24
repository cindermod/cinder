// The server's totals are { "2026-12-24": { "visit windows": 3, "script-windows windows": 1 } }.
const names = {
  visit: 'Website visits',
  'script-windows': 'Install script, Windows',
  'script-linux-mac': 'Install script, Linux and macOS',
};
const systems = { windows: 'Windows', mac: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', other: 'Unknown' };

// { counts: [[label, number]], visits: [[system, number]], first } of the newest `days` days, the most first.
export function summary(totals, days = Infinity) {
  const used = Object.keys(totals).sort().slice(-days);
  const counts = new Map(),
    visits = new Map();
  const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
  for (const day of used)
    for (const [line, n] of Object.entries(totals[day])) {
      const [what, os] = line.split(' ');
      add(counts, names[what] || what.replace(/^file:/, ''), n);
      if (what === 'visit') add(visits, systems[os] || systems.other, n);
    }
  const sorted = (map) => [...map].sort((a, b) => b[1] - a[1]);
  return { counts: sorted(counts), visits: sorted(visits), first: used[0] };
}
