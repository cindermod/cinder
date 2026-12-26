import Planned from './Planned';
import release from './release.json';
import { isOut, pointsOf } from '../admin/planned.mjs';
import { plannedChoices, plannedIsWrong, plannedLimits, plannedVersionProblem, pointProblem } from '../admin/settings.mjs';

const empty = { start: '', text: '' };

export default function PlanEditor({ built, draft, update }) {
  const { planned } = draft;
  const { show, version, points } = planned;
  const change = (values) => update('planned', { ...planned, ...values });
  function choose(next) {
    // The first own list starts with the words that are on the page now.
    const fresh = next === 'own' && !version && !points.length;
    change({ show: next, ...(fresh && { version: built?.version ?? '', points: built ? pointsOf(built.items) : [empty] }) });
  }
  const write = (at, values) => change({ points: points.map((point, i) => (i === at ? { ...point, ...values } : point)) });
  function move(at, to) {
    const next = [...points];
    next.splice(to, 0, ...next.splice(at, 1));
    change({ points: next });
  }
  const wrongVersion = plannedVersionProblem(version);
  return (
    <>
      <p>The box on top of the changelog. It goes away by itself when its version is out.</p>
      <label className="field">
        What people see
        <select value={show} onChange={(e) => choose(e.target.value)}>
          {Object.entries(plannedChoices).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {(show === 'own' || plannedIsWrong(planned)) && (
        <>
          <label className="field">
            Version
            <input
              value={version}
              maxLength={14}
              placeholder="1.0.2"
              aria-invalid={!!wrongVersion}
              aria-describedby={wrongVersion ? 'planned-version-problem' : undefined}
              onChange={(e) => change({ version: e.target.value.trim() })}
            />
            {wrongVersion && (
              <small className="problem" id="planned-version-problem">
                {wrongVersion}
              </small>
            )}
          </label>
          <p>
            You can use **bold**, `code` and [links](https://example.org) in the text.
          </p>
          {points.map((point, i) => {
            const problem = pointProblem(point);
            const described = problem ? `point-${i}-problem` : undefined;
            const name = `point ${i + 1}`;
            return (
              <div className="editor-row plan-point" role="group" aria-label={`Point ${i + 1}`} key={i}>
                <label className="field">
                  Bold start
                  <input
                    value={point.start}
                    maxLength={plannedLimits.text}
                    aria-invalid={!!problem}
                    aria-describedby={described}
                    onChange={(e) => write(i, { start: e.target.value })}
                  />
                </label>
                <label className="field">
                  Text
                  <textarea
                    value={point.text}
                    maxLength={plannedLimits.text}
                    aria-invalid={!!problem}
                    aria-describedby={described}
                    onChange={(e) => write(i, { text: e.target.value.replace(/\s*\n\s*/g, ' ') })}
                  />
                </label>
                {problem && (
                  <small className="problem" id={described}>
                    {problem}
                  </small>
                )}
                <div className="notice-tools">
                  <small>
                    {point.start.length + point.text.length} / {plannedLimits.text}
                  </small>
                  <button type="button" disabled={!i} aria-label={`Move ${name} up`} onClick={() => move(i, i - 1)}>
                    Up
                  </button>
                  <button
                    type="button"
                    disabled={i === points.length - 1}
                    aria-label={`Move ${name} down`}
                    onClick={() => move(i, i + 1)}
                  >
                    Down
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${name}`}
                    onClick={() => change({ points: points.filter((_, other) => other !== i) })}
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })}
          {!points.length && <small className="problem">Add a point, or choose “{plannedChoices.none}”.</small>}
          <button
            type="button"
            disabled={points.length >= plannedLimits.points}
            onClick={() => change({ points: [...points, empty] })}
          >
            Add a point
          </button>
        </>
      )}
      <h3>Preview</h3>
      {show === 'none' || (show === 'built' && !built) ? (
        <p>The changelog shows no plans.</p>
      ) : show === 'own' && !wrongVersion && isOut(version, release) ? (
        <p>Cinder {version} is out, so the changelog shows no plans. Change the version for new ones.</p>
      ) : (
        <div className="changelog">
          <Planned built={built} site={draft} />
        </div>
      )}
    </>
  );
}
