import release from './release.json';

const names: Record<string, string> = { windows: 'Windows', mac: 'Mac', linux: 'Linux' };
const list = (systems: string[]) =>
  new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(systems.map((system) => names[system]));

// Whether people can install Cinder on this system. Everything the site says about it follows from here.
export const out = (system: string) => release.released && release.systems.includes(system);

const later = Object.keys(names).filter((system) => !release.systems.includes(system));
export const outFor = list(release.systems);
// Linux has releases of its own, so its number can be another one.
export const outNow =
  out('linux') && release.linuxVersion !== release.version
    ? `Cinder ${release.version} is here for ${list(release.systems.filter((system) => system !== 'linux'))}, and Cinder ${release.linuxVersion} for Linux.`
    : `Cinder ${release.version} is here for ${outFor}.`;
export const comesLater =
  later.length > 0 && `${list(later)} ${later.length > 1 ? 'come' : 'comes'} after ${release.systems.length > 1 ? 'them' : 'it'}.`;
