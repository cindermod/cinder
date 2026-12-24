// What Cinder's plugins say about security and privacy, and the switch for the privacy notes. As in Cinder: security
// first, and always there.
const key = 'cinder_privacy_notes';

// [['Security', [text]], ['Privacy', [text]]], without the empty ones.
export function notesFor(said, privacy) {
  const { security = [], privacy: own = [] } = said || {};
  return [
    ['Security', security],
    ['Privacy', privacy ? own : []],
  ].filter(([, list]) => list.length);
}

// Kept in this browser, and only when it is off. A browser that keeps nothing shows the notes again next time.
export function privacyShown(storage) {
  try {
    return storage().getItem(key) !== 'off';
  } catch {
    return true;
  }
}
export function showPrivacy(storage, on) {
  try {
    if (on) storage().removeItem(key);
    else storage().setItem(key, 'off');
  } catch {
    // It still counts until the page is closed.
  }
}
