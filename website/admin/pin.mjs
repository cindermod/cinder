// The pin in the hero of the home page. Without a text of the owner's it follows release.json by itself.
export function automaticPin(release) {
  return release.released
    ? { word: 'NEW RELEASE', text: `Cinder v${release.version}` }
    : { word: 'In testing', text: 'No public download yet.' };
}

// What release.json said when the owner wrote a text: '' before the first release.
export const releaseNow = (release) => (release.released ? release.version : '');

/** {word, text, tone} of the pin to show, or null for none. */
export function pinFor(site, release) {
  if (!site.pinEnabled) return null;
  const { word, text } = site.pinOwn && !pinIsOld(site, release) ? { word: site.pinWord, text: site.pinText } : automaticPin(release);
  return text.trim() ? { word: word.trim(), text: text.trim(), tone: site.pinTone } : null;
}

// A text written before the current release may say something that is no longer true. So the home page shows the
// automatic text until the owner keeps the own one in the editor.
export const pinIsOld = (site, release) =>
  site.pinOwn && !!site.pinText.trim() && release.released && site.pinRelease !== release.version;
