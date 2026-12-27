import { isOut } from './planned.mjs';

// The pin follows the highest published version. Windows plans still follow the Windows release.
export function releaseNow(release) {
  if (!release.released) return '';
  const linux = release.linuxVersion;
  if (release.systems?.includes('linux') && typeof linux === 'string' && /^[0-9]+[.][0-9]+[.][0-9]+$/.test(linux)
      && !isOut(linux, release)) return linux;
  return release.version;
}

// The pin in the hero of the home page. Without a text of the owner's it follows release.json by itself.
export function automaticPin(release) {
  return release.released
    ? { word: 'NEW RELEASE', text: `Cinder v${releaseNow(release)}` }
    : { word: 'In testing', text: 'No public download yet.' };
}

/** {word, text, tone} of the pin to show, or null for none. */
export function pinFor(site, release) {
  if (!site.pinEnabled) return null;
  const { word, text } = site.pinOwn && !pinIsOld(site, release) ? { word: site.pinWord, text: site.pinText } : automaticPin(release);
  return text.trim() ? { word: word.trim(), text: text.trim(), tone: site.pinTone } : null;
}

// A text written before the current release may say something that is no longer true. So the home page shows the
// automatic text until the owner keeps the own one in the editor.
export const pinIsOld = (site, release) =>
  site.pinOwn && !!site.pinText.trim() && release.released && site.pinRelease !== releaseNow(release);
