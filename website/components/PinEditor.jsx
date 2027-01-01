import StatusPin from './StatusPin';
import release from './release.json';
import { automaticPin, pinFor, pinIsOld, releaseNow } from '../admin/pin.mjs';
import { defaults, pinLimits, pinProblem, pinTones } from '../admin/settings.mjs';

// True while the text can't be published.
export const pinProblems = (draft) =>
  Object.entries(pinLimits).some(([field, limit]) => pinProblem(draft[field], limit));

const labels = { pinWord: 'Bold word (optional)', pinText: 'Text' };

export default function PinEditor({ draft, update }) {
  const automatic = automaticPin(release);
  const shown = draft.pinOwn ? draft : { pinWord: automatic.word, pinText: automatic.text };
  // The first change takes the automatic words over. From then on they are the owner's.
  function write(field, value) {
    const next = { pinWord: shown.pinWord, pinText: shown.pinText, [field]: value };
    for (const [key, text] of Object.entries({ ...next, pinOwn: true, pinRelease: releaseNow(release) }))
      update(key, text);
  }
  function reset() {
    for (const key of ['pinOwn', 'pinWord', 'pinText', 'pinTone', 'pinRelease']) update(key, defaults[key]);
  }
  return (
    <section className="editor-row pin-editor" aria-labelledby="pin-title">
      <h3 id="pin-title">Status pin</h3>
      <p>
        {draft.pinOwn
          ? 'Your own text. It stays until you change it, go back to automatic or a new Cinder version comes out.'
          : 'Automatic. It changes by itself when Cinder is released. Write your own text to replace it.'}
      </p>
      <label className="switch">
        <input
          type="checkbox"
          role="switch"
          checked={draft.pinEnabled}
          onChange={(e) => update('pinEnabled', e.target.checked)}
        />
        Show the pin on the home page
      </label>
      {Object.entries(labels).map(([field, label]) => {
        const problem = draft.pinOwn && pinProblem(draft[field], pinLimits[field]);
        return (
          <label className="field" key={field}>
            {label}
            <input
              value={shown[field]}
              maxLength={pinLimits[field]}
              aria-invalid={!!problem}
              aria-describedby={problem ? field + '-problem' : undefined}
              onChange={(e) => write(field, e.target.value)}
            />
            {problem && (
              <small className="problem" id={field + '-problem'}>
                {problem}
              </small>
            )}
          </label>
        );
      })}
      <label className="field">
        Pin colour
        <select value={draft.pinTone} onChange={(e) => update('pinTone', e.target.value)}>
          {Object.entries(pinTones).map(([tone, name]) => (
            <option key={tone} value={tone}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {pinIsOld(draft, release) && (
        <div className="pin-old" role="note">
          You wrote this text before Cinder {releaseNow(release)} came out. The home page shows the automatic text until
          you keep yours. Is it still true?{' '}
          <button type="button" onClick={() => update('pinRelease', releaseNow(release))}>
            Keep it
          </button>
        </div>
      )}
      <button type="button" disabled={!draft.pinOwn} onClick={reset}>
        Back to automatic
      </button>
      <h4>Preview</h4>
      {pinFor(draft, release) ? (
        <div className="pin-preview" data-accent={draft.accent}>
          <StatusPin site={draft} />
        </div>
      ) : (
        <p>{draft.pinEnabled ? 'No pin: the text is empty.' : 'Switched off. The home page shows no pin.'}</p>
      )}
    </section>
  );
}
