'use client';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { newLines } from '../course/course.mjs';
import { about, walkOf } from '../course/explain.mjs';
import { close, enter, indent } from '../course/typing.mjs';
import { Coloured, Listing } from './CourseText';

// The real editor (codeField.mjs). It is fetched once, when the first editor comes into view.
let loading = null;
function getEditor() {
  loading ??= import('./codeField.mjs');
  loading.catch(() => (loading = null));
  return loading;
}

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

// Puts a change into the field as if it had been typed, so that the browser's own "undo" knows it.
function type(field, { from, to, put, start, end }) {
  field.setSelectionRange(from, to);
  const done = put ? document.execCommand('insertText', false, put) : document.execCommand('delete');
  if (!done || field.value.slice(from, from + put.length) !== put) {
    field.setRangeText(put, from, to, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  field.setSelectionRange(start, end);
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

// The code with its explanations: press a line, and what it does stands beside it. On a wide screen the code is an editor.
// Until that is loaded, and if it can't be, it is a text field with the coloured lines behind it. On a narrow screen it is a
// list of lines to press, with the explanation right below, and “Change this line” opens the editor.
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
  const composing = useRef(false);
  const leaving = useRef(false); // after Escape, Tab goes on to the next button
  const [left, setLeft] = useState(false);
  const [Editor, setEditor] = useState(null); // codeField.mjs, once it is there
  const editor = useRef(null); // what it made for this step
  const plain = useRef(null); // where the cursor was in the text field when the editor took its place
  const goal = useRef(null); // where the cursor goes when the editor is there
  const [shape, setShape] = useState(0);
  const [word, setWord] = useState(null); // the known name at the cursor
  const id = useId();
  const { text, own, opens } = about(level, step, lines, chosen);
  const list = narrow && !writing;
  const live = !!Editor && !list;

  const lineOf = (target) => target.value.slice(0, target.selectionStart).split('\n').length - 1;
  function follow({ target }) {
    pick(lineOf(target));
    reveal(box.current, target);
  }
  function keys(event) {
    const { key, target, shiftKey, ctrlKey, altKey, metaKey, nativeEvent } = event;
    if (nativeEvent.isComposing || key === 'Shift') return;
    if (key === 'Tab' && !leaving.current && !ctrlKey && !altKey && !metaKey) {
      event.preventDefault();
      const change = indent(target.value, target.selectionStart, target.selectionEnd, shiftKey);
      if (change) type(target, change);
    }
    leave(key === 'Escape' || (key === 'Tab' && leaving.current));
  }
  function leave(now) {
    leaving.current = now;
    setLeft(now);
  }
  // The editor comes when the code is in view. Somebody who is writing just now isn't interrupted in the middle of a letter.
  useEffect(() => {
    if (Editor || list) return;
    let gone = false;
    const seen = new IntersectionObserver((news) => {
      if (!news.some((one) => one.isIntersecting)) return;
      seen.disconnect();
      getEditor().then(
        (made) => {
          const swap = () => {
            if (gone) return;
            const target = field.current;
            if (composing.current) return void target.addEventListener('compositionend', () => setTimeout(swap), { once: true });
            const writes = target && document.activeElement === target;
            if (writes) plain.current = [target.selectionStart, target.selectionEnd];
            // At once: a letter typed before the next drawing would be in the text, but behind the cursor.
            flushSync(() => {
              if (writes) pick(lineOf(target)); // the field is gone before it can say that the cursor has moved
              setEditor(made);
            });
          };
          swap();
        },
        () => {}, // the text field stays
      );
    });
    seen.observe(box.current);
    return () => {
      gone = true;
      seen.disconnect();
    };
  }, [Editor, list]);
  const now = useRef({});
  now.current = { onChange, code };
  useLayoutEffect(() => {
    if (!live) return;
    const made = Editor.makeField(box.current, {
      key: `${level}-${step.id}`,
      code: now.current.code,
      label: 'The code of your plugin',
      describedBy: id,
      selection: plain.current,
      focus: !!plain.current,
      hooks: {
        onChange: (text) => now.current.onChange(text),
        onCaret(line, at, text) {
          pick(line);
          setWord(Editor.meaning(text, at));
        },
        onOver: setOver,
        onLeaving: setLeft,
        onShape: () => setShape((n) => n + 1),
      },
    });
    plain.current = null;
    editor.current = made;
    if (goal.current !== null) made.goTo(goal.current);
    goal.current = null;
    return () => {
      editor.current = null;
      setWord(null);
      made.destroy();
    };
  }, [live, Editor, level, step, id]);
  useLayoutEffect(() => editor.current?.setCode(code), [code]);
  useLayoutEffect(() => {
    editor.current?.setMarks({ new: news.flatMap((one, i) => (one ? [i] : [])), chosen: [chosen], opens: [opens ?? -1], over: [over], wrong: [(wrong ?? 0) - 1] });
  }, [live, code, news, chosen, opens, over, wrong]);
  useLayoutEffect(() => editor.current?.setTrouble((wrong ?? 0) - 1, trouble), [live, wrong, trouble]);

  // A phone's keyboard names no keys. What it wants to put in is the same everywhere.
  useEffect(() => {
    const target = field.current;
    if (!target) return;
    const before = (event) => {
      if (event.isComposing) return;
      const { value, selectionStart, selectionEnd } = target;
      let change = null;
      if (event.inputType === 'insertLineBreak') change = enter(value, selectionStart, selectionEnd);
      else if (event.inputType === 'insertText' && event.data?.length === 1) change = close(value, selectionStart, selectionEnd, event.data);
      if (!change) return;
      event.preventDefault();
      type(target, change);
    };
    target.addEventListener('beforeinput', before);
    return () => target.removeEventListener('beforeinput', before);
  }, [list, live]);
  useLayoutEffect(() => {
    if (field.current && document.activeElement === field.current) reveal(box.current, field.current);
  }, [code]);
  // Beside its line, but never lower than the end of the code.
  useLayoutEffect(() => {
    if (list || !note.current) return;
    const line = box.current.querySelectorAll('.line')[chosen];
    const { top: from, height } = editor.current?.placeOf(chosen) ?? { top: line.offsetTop, height: line.offsetHeight };
    const top = Math.max(0, Math.min(from - 14, box.current.offsetHeight - note.current.offsetHeight));
    const arrow = from + height / 2 - top - 8;
    setPlace((old) => (old.top === top && old.arrow === arrow ? old : { top, arrow }));
  }, [chosen, code, text, word, list, live, shape]);

  function write() {
    setWriting(true);
    const end = lines.slice(0, chosen + 1).join('\n').length;
    if (Editor) goal.current = end;
    else
      requestAnimationFrame(() => {
        // The field is there after the next drawing.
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
      {word && live && (
        <p className="code-word" aria-live="polite">
          <code>{word.form}</code> {word.text}
        </p>
      )}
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
        <span>
          {list ? 'Select a line to read what it does.' : 'Select a line to read what it does. You can edit any of them.'}
          {!list && !narrow && (
            <>
              {' '}
              {live && (
                <>
                  <kbd>Ctrl</kbd> <kbd>Space</kbd> shows suggestions.{' '}
                </>
              )}
              <kbd>Tab</kbd> indents the line, and <kbd>Shift</kbd> <kbd>Tab</kbd> moves it back. To leave the code with
              the keyboard, press <kbd>Escape</kbd>, then <kbd>Tab</kbd>.
            </>
          )}
        </span>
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
          {live ? (
            <div key="live" className="code-box live" ref={box} />
          ) : (
            <div key="plain" className="code-box" ref={box}>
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
                onKeyDown={keys}
                onCompositionStart={() => (composing.current = true)}
                onCompositionEnd={() => (composing.current = false)}
                onBlur={() => leave(false)}
                onSelect={follow}
                onClick={follow}
                onMouseMove={({ nativeEvent, target }) => {
                  const { paddingTop, lineHeight } = getComputedStyle(target);
                  setOver(Math.floor((nativeEvent.offsetY - parseFloat(paddingTop)) / parseFloat(lineHeight)));
                }}
                onMouseLeave={() => setOver(-1)}
              />
            </div>
          )}
          {words}
          <p className="sr" role="status">
            {left ? 'Tab leaves the code now.' : ''}
          </p>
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
