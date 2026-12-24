'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { explain } from '../course/course.mjs';
import { Listing } from './CourseText';

// Scrolls the box so that the cursor can be seen. The field is as wide as the longest line, so it never scrolls itself,
// and the browser would look for the cursor before the box has grown with the new text.
function reveal(box, field) {
  const before = field.value.slice(0, field.selectionStart).split('\n');
  const line = box.querySelectorAll('.line')[before.length - 1];
  if (!line) return;
  const range = document.createRange();
  range.selectNodeContents(line);
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let left = before.at(-1).length; texts.nextNode(); left -= texts.currentNode.length) {
    range.setEnd(texts.currentNode, Math.min(left, texts.currentNode.length));
    if (left <= texts.currentNode.length) break;
  }
  const cursor = range.getBoundingClientRect().right;
  const { left, right } = box.getBoundingClientRect();
  field.scrollLeft = 0;
  if (cursor > right - 30) box.scrollLeft += cursor - right + 60;
  else if (cursor < left + 60) box.scrollLeft -= left + 90 - cursor;
}

// A plain text field with the coloured code behind it, in one box that scrolls both.
export default function CourseEditor({ step, code, wrong, trouble, onChange }) {
  const [chosen, choose] = useState(null);
  const box = useRef(null);
  const field = useRef(null);
  const lines = code.split('\n');
  function follow({ target }) {
    choose(target.value.slice(0, target.selectionStart).split('\n').length - 1);
    reveal(box.current, target);
  }
  useLayoutEffect(() => {
    if (document.activeElement === field.current) reveal(box.current, field.current);
  }, [code]);
  const line = chosen === null ? null : lines[chosen];
  let about = 'Click a line, or go to it with the arrow keys, to read what it does.';
  if (line !== null && line !== undefined)
    about = !line.trim() ? 'An empty line. It only makes the code nicer to read.' : (explain(step, line) ?? 'This line is yours. Cinder reads it from left to right.');
  return (
    <div className="course-editor">
      <div className="code-box" ref={box}>
        <pre aria-hidden="true">
          <Listing code={code} step={step} chosen={chosen} wrong={wrong} />
        </pre>
        <textarea
          ref={field}
          aria-label="The code of your plugin"
          value={code}
          wrap="off"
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
