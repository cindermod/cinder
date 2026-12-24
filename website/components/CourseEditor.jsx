'use client';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { newLines } from '../course/course.mjs';
import { about, walkOf } from '../course/explain.mjs';
import { Coloured, Listing } from './CourseText';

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

// An explanation, with the names from its line shown as code.
function Said({ text, line }) {
  return text.split(/([A-Za-z_][\w.]*\w)/).map((part, i) =>
    i % 2 && /[a-z][A-Z]|_|\w\.\w/.test(part) && line.includes(part) ? <code key={i}>{part}</code> : part,
  );
}

function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 860px)');
    const look = () => setNarrow(query.matches);
    look();
    query.addEventListener('change', look);
    return () => query.removeEventListener('change', look);
  }, []);
  return narrow;
}

// The code with its explanations: press a line, and what it does stands beside it. On a wide screen the code is a text
// field with the coloured lines behind it. On a narrow one it is a list of lines to press, with the explanation right
// below, and “Change this line” opens the field.
export default function CourseEditor({ level, step, beside, code, wrong, trouble, onChange }) {
  const lines = code.split('\n');
  const news = useMemo(() => newLines(step, code), [step, code]);
  const walk = walkOf(lines, news);
  const [picked, pick] = useState(walk[0] ?? 0);
  const chosen = Math.min(picked, lines.length - 1);
  const [over, setOver] = useState(-1);
  const [writing, setWriting] = useState(false);
  const [place, setPlace] = useState({ top: 0, arrow: 0 });
  const narrow = useNarrow();
  const box = useRef(null);
  const field = useRef(null);
  const note = useRef(null);
  const id = useId();
  const { text, own, opens } = about(level, step, lines, chosen);
  const list = narrow && !writing;

  function follow({ target }) {
    pick(target.value.slice(0, target.selectionStart).split('\n').length - 1);
    reveal(box.current, target);
  }
  useLayoutEffect(() => {
    if (field.current && document.activeElement === field.current) reveal(box.current, field.current);
  }, [code]);
  // Beside its line, but never lower than the end of the code.
  useLayoutEffect(() => {
    const line = box.current?.querySelectorAll('.line')[chosen];
    if (!line || !note.current) return;
    const top = Math.max(0, Math.min(line.offsetTop - 14, box.current.offsetHeight - note.current.offsetHeight));
    setPlace({ top, arrow: line.offsetTop + line.offsetHeight / 2 - top - 8 });
  }, [chosen, code, text, list]);

  function write() {
    setWriting(true);
    const end = lines.slice(0, chosen + 1).join('\n').length;
    // The field is there after the next drawing.
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(end, end);
    });
  }

  const at = walk.indexOf(chosen);
  const before = walk.findLast((i) => i < chosen);
  const after = walk.find((i) => i > chosen);
  const words = (
    <div className="line-note" ref={note} style={list || !beside ? undefined : { '--top': `${place.top}px`, '--arrow': `${place.arrow}px` }}>
      <p className="line-name">
        <strong>Line {chosen + 1}</strong>
        {own ? ' · written by you' : news[chosen] ? ' · new' : ''}
      </p>
      <p aria-live="polite">
        <Said text={text} line={lines[chosen]} />
      </p>
      <div className="line-steps">
        <button type="button" disabled={before === undefined} onClick={() => pick(before)}>
          <span aria-hidden="true">↑ </span>Previous line
        </button>
        <button type="button" disabled={after === undefined} onClick={() => pick(after)}>
          <span aria-hidden="true">↓ </span>Next line
        </button>
        {at >= 0 && (
          <span>
            {at + 1} of {walk.length}
          </span>
        )}
        {list && (
          <button type="button" onClick={write}>
            Change this line
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className={['course-editor', beside && 'beside', list && 'pressing'].filter(Boolean).join(' ')}>
      <p className="editor-tip" id={id}>
        {list ? 'Press a line to read what it does.' : 'Press a line to read what it does. You can write in all of them.'}
        {narrow && writing && (
          <button type="button" className="quiet" onClick={() => setWriting(false)}>
            Back to the explanations
          </button>
        )}
      </p>
      {list ? (
        <ol className="code-list" aria-describedby={id}>
          {lines.map((line, i) => (
            <li key={i}>
              <button
                type="button"
                className={['line', news[i] && 'new', i === chosen && 'chosen', i === opens && 'opens', i + 1 === wrong && 'wrong'].filter(Boolean).join(' ')}
                aria-expanded={i === chosen}
                onClick={() => pick(i)}
              >
                <code>{line ? <Coloured line={line} /> : <span className="sr">Empty line</span>}</code>
              </button>
              {i === chosen && words}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <div className="code-box" ref={box}>
            <pre aria-hidden="true">
              <Listing {...{ code, step, chosen, opens, over, wrong }} />
            </pre>
            <textarea
              ref={field}
              aria-label="The code of your plugin"
              aria-describedby={id}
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
              onMouseMove={({ nativeEvent, target }) => {
                const { paddingTop, lineHeight } = getComputedStyle(target);
                setOver(Math.floor((nativeEvent.offsetY - parseFloat(paddingTop)) / parseFloat(lineHeight)));
              }}
              onMouseLeave={() => setOver(-1)}
            />
          </div>
          {words}
        </>
      )}
      {trouble && <p className="trouble">{trouble}</p>}
    </div>
  );
}

// The same without JavaScript, and for the steps that aren't open: the code, with an explanation under each new line.
export function ReadOnly({ level, step, code }) {
  const lines = code.split('\n');
  const news = newLines(step, code);
  const walk = walkOf(lines, news);
  return (
    <ol className="code-list course-editor">
      {lines.map((line, i) => (
        <li key={i}>
          <span className={news[i] ? 'line new' : 'line'}>
            <code>{line ? <Coloured line={line} /> : ' '}</code>
          </span>
          {walk.includes(i) && <p className="line-note">{about(level, step, lines, i).text}</p>}
        </li>
      ))}
    </ol>
  );
}
