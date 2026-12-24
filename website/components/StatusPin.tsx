'use client';
import { useSite } from './Site';
import { pinFor } from './pin.mjs';
import release from './release.json';

// Without scripts and until the settings are there, this is the automatic pin. `site` is the editor's draft.
export default function StatusPin({ site }: { site?: object }) {
  const settings = useSite();
  const pin = pinFor(site || settings, release);
  // An empty line keeps the buttons below where they are when the owner switched the pin off.
  if (!pin) return <span className="status-pin none" aria-hidden="true" />;
  return (
    <span className="status-pin" data-notice={pin.tone}>
      {pin.word && <strong>{pin.word}</strong>} {pin.text}
    </span>
  );
}
