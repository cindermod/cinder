'use client';
import { useEffect, useRef, useState } from 'react';
import { checkStep, troubleText } from '../course/course.mjs';
import { getText, setText } from '../course/edit.mjs';
import engine from '../generated/course.json';
import CourseEditor from './CourseEditor';
import { Text } from './CourseText';

let runner = null;
let loading = null;
// The heavy part: Cinder's own JavaScript. It is fetched once, when the first editor comes into view.
function getRunner() {
  loading ??= (async () => {
    const [{ createRunner }, answer] = await Promise.all([import('../course/runner.mjs'), fetch(`/static/course-engine.js?v=${engine.version}`)]);
    if (!answer.ok) throw Error();
    runner = createRunner(await answer.text());
    return runner;
  })();
  loading.catch(() => (loading = null));
  return loading;
}

export default function CourseBench({ level, step, start, saved, onCode, onDone }) {
  const [code, setCode] = useState(saved ?? start);
  const [mine, keepMine] = useState(null); // the reader's code while "Show me" is in the editor
  const [state, setState] = useState('waiting');
  const [plugin, setPlugin] = useState(null);
  const [trouble, setTrouble] = useState(null);
  const [chat, setChat] = useState([]);
  const [draft, setDraft] = useState('');
  const [result, setResult] = useState(null);
  const [misses, setMisses] = useState(0);
  const [help, setHelp] = useState({});
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const loaded = useRef(null);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  function begin() {
    setState('loading');
    getRunner().then(
      () => active.current && setState('ready'),
      () => active.current && setState('failed'),
    );
  }
  useEffect(() => {
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      seen.disconnect();
      begin();
    });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  async function load(text) {
    loaded.current = text;
    const answer = await runner.load(text);
    if (!active.current || loaded.current !== text || answer.error?.kind === 'replaced') return false;
    if (answer.error) loaded.current = null;
    setTrouble(answer.error ? { say: troubleText(answer.error), number: answer.error.line } : null);
    if (answer.plugin) setPlugin(answer.plugin);
    return !answer.error;
  }
  // A moment after the last key, so that a half-written word isn't called a mistake.
  useEffect(() => {
    if (state !== 'ready' || busy) return;
    const timer = setTimeout(() => loaded.current !== code && load(code), 600);
    return () => clearTimeout(timer);
  }, [state, code, busy]);

  function change(text) {
    setCode(text);
    setResult(null);
    onCode(text);
  }

  async function send(text) {
    if (!text.trim() || busy || state !== 'ready') return chat;
    setBusy(true);
    let next = chat;
    if (loaded.current === code || (await load(code))) {
      const answer = await runner.send(text);
      if (answer.error) {
        loaded.current = null;
        setTrouble({ say: troubleText(answer.error), number: answer.error.line });
      }
      if (answer.text !== undefined) {
        const notes = answer.logs.filter(([kind]) => kind === 'log').map(([, note]) => note);
        next = [...chat, { typed: text, text: answer.text, stopped: answer.stopped, notes }].slice(-20);
        setChat(next);
        setDraft(answer.stopped ? text : '');
      }
    }
    if (active.current) setBusy(false);
    return next;
  }

  async function check(withChat = chat, text = code) {
    setBusy(true);
    const answer = await checkStep(step, runner, text, withChat);
    loaded.current = null;
    if (!active.current) return;
    setBusy(false);
    setResult(answer);
    if (answer.ok) onDone();
    else setMisses((n) => n + 1);
  }

  async function show() {
    setHelp({ ...help, shown: true });
    if (step.show.sends) return check(await send(step.show.sends));
    keepMine(mine ?? code);
    const answer = step.show.code(start);
    change(answer);
    await check(chat, answer);
  }

  const author = plugin?.authors.map(({ name }) => name).filter(Boolean).join(', ');
  const ready = state === 'ready' && !busy;
  return (
    <div className="bench-live" ref={box}>
      {step.fields && (
        <div className="course-fields">
          {step.fields.map(([name, label]) => {
            const value = getText(code, name);
            return (
              <label key={name}>
                {label}
                <input
                  value={value ?? ''}
                  disabled={value === null}
                  placeholder={value === null ? 'Change it in the code' : ''}
                  maxLength={120}
                  onChange={(event) => change(setText(code, name, event.target.value))}
                />
              </label>
            );
          })}
        </div>
      )}
      <CourseEditor step={step} code={code} wrong={trouble?.number ?? result?.number} trouble={trouble?.say} onChange={change} />
      <section className="turn">
        <h2>Your turn</h2>
        <p>
          <Text>{step.task}</Text>
        </p>
        <div className="turn-buttons">
          <button type="button" className="main" disabled={!ready} onClick={() => check()}>
            {state === 'loading' ? 'Getting ready…' : 'Check'}
          </button>
          <button type="button" aria-expanded={!!help.hint} onClick={() => setHelp({ ...help, hint: !help.hint })}>
            Hint
          </button>
          <button type="button" disabled={!ready} onClick={show}>
            Show me
          </button>
          {code !== start && (
            <button type="button" className="quiet" onClick={() => (change(start), keepMine(null))}>
              Undo my changes
            </button>
          )}
        </div>
        <div role="status">
          {state === 'failed' && (
            <p className="answer">
              The made-up Discord could not be fetched. Check your connection.{' '}
              <button type="button" className="quiet" onClick={begin}>
                Try again
              </button>
            </p>
          )}
          {result && (
            <p className={result.ok ? 'answer good' : 'answer'}>
              <strong>{result.ok ? 'That’s it.' : 'Not there yet.'}</strong> {result.say}
              {!result.ok && result.number && ` The line to look at is line ${result.number}.`}
            </p>
          )}
        </div>
        {help.hint && (
          <p className="help">
            <strong>Hint</strong> <Text>{step.hint}</Text>
          </p>
        )}
        {help.shown && (
          <p className="help">
            <strong>What we did</strong> <Text>{step.show.text}</Text>{' '}
            {mine !== null && (
              <button type="button" className="quiet" onClick={() => (change(mine), keepMine(null))}>
                Bring my code back
              </button>
            )}
          </p>
        )}
        {step.fuller && misses >= 3 && !help.fuller && (
          <p className="help">
            Would the longer explanation help?{' '}
            <button type="button" className="quiet" onClick={() => setHelp({ ...help, fuller: true })}>
              Show it
            </button>
          </p>
        )}
        {help.fuller && (
          <p className="help">
            <strong>The longer explanation</strong> <Text>{step.fuller}</Text>
          </p>
        )}
      </section>
      <section className="made-up">
        <h2>The made-up Discord</h2>
        <div className="plugin-card" aria-label="Your plugin in Cinder’s list">
          <div>
            <strong>{plugin?.name || 'Your plugin'}</strong>
            {plugin?.description && <p>{plugin.description}</p>}
            {author && <small>by {author}</small>}
          </div>
          <span className="switch" aria-hidden="true" />
        </div>
        <ol className="chat" aria-label="Chat" aria-live="polite">
          <li>
            <b>Robin</b>
            <p>Hey! Did you make something?</p>
          </li>
          {chat.map(({ typed, text, stopped, notes }, i) => (
            <li key={i} className="own">
              <b>You</b>
              {stopped ? <p className="not-sent">Not sent. Your plugin stopped “{typed}”.</p> : <p>{text}</p>}
              {!stopped && text !== typed && <small>You typed “{typed}”. Your plugin changed it.</small>}
              {notes.map((note, n) => (
                <small key={n}>Your plugin noted: {note}</small>
              ))}
            </li>
          ))}
        </ol>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send(draft);
          }}
        >
          <input
            aria-label="Message"
            placeholder="Message"
            value={draft}
            maxLength={500}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" disabled={!ready}>
            Send
          </button>
        </form>
        <small className="aside">Nothing here goes to Discord or to us. It all happens in your browser.</small>
      </section>
      <span hidden data-level={level} data-state={busy ? 'busy' : state} />
    </div>
  );
}
