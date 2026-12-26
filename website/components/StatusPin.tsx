'use client';
import { useSite } from './Site';
import { pinFor } from './pin.mjs';
import release from './release.json';

// The page is built with the automatic pin. It stays invisible until the settings are there, so that nobody sees it turn
// into the owner's text. Without scripts or settings it shows up by itself (night.css). `site` is the editor's draft.
export default function StatusPin({ site }: { site?: object }) {
  const settings = useSite();
  const pin = pinFor(site || settings, release);
  // An empty line keeps the buttons below where they are when the owner switched the pin off.
  if (!pin) return <span className="status-pin none" aria-hidden="true" />;
  return (
    <span className={!site && settings.authors === 'loading' ? 'status-pin waiting' : 'status-pin'} data-notice={pin.tone}>
      {pin.word && <strong>{pin.word}</strong>} {pin.text}
    </span>
  );
}
