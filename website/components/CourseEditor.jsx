'use client';
import { useState } from 'react';
import { explain } from '../course/course.mjs';
import { Listing } from './CourseText';

// A plain text field with the coloured code behind it. Both wrap the same way, so they always cover each other.
export default function CourseEditor({ step, code, wrong, trouble, onChange }) {
  const [chosen, choose] = useState(null);
  const lines = code.split('\n');
  function follow({ target }) {
    choose(target.value.slice(0, target.selectionStart).split('\n').length - 1);
  }
  const line = chosen === null ? null : lines[chosen];
  let about = 'Click a line, or go to it with the arrow keys, to read what it does.';
  if (line !== null && line !== undefined)
    about = !line.trim() ? 'An empty line. It only makes the code nicer to read.' : (explain(step, line) ?? 'This line is yours. Cinder reads it from left to right.');
  return (
    <div className="course-editor">
      <div className="code-box">
        <pre aria-hidden="true">
          <Listing code={code} isNew={step.isNew} chosen={chosen} wrong={wrong} />
        </pre>
        <textarea
          aria-label="The code of your plugin"
          value={code}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          onChange={(event) => {
            onChange(event.target.value);
            follow(event);
          }}
          onSelect={follow}
          onClick={follow}
        />
      </div>
      <p className="line-note" aria-live="polite">
        {chosen !== null && <strong>Line {chosen + 1}</strong>} {about}
      </p>
      {trouble && <p className="trouble">{trouble}</p>}
    </div>
  );
}
