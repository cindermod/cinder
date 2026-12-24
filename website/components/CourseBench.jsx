'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { checkStep, leavesRoom, shownCode, startCode, troubleText } from '../course/course.mjs';
import { getText, putBlock, setText } from '../course/edit.mjs';
import engine from '../generated/course.json';
import CourseDiscord from './CourseDiscord';
import CourseEditor from './CourseEditor';
import { fileNameOf } from './CoursePlace';
import { Help, Wanted } from './CourseHelp';
import { Text } from './CourseText';

let runner = null;
let loading = null;
let told = () => {}; // the bench that is shown now
// The heavy part: Cinder's own JavaScript. It is fetched once, when the first editor comes into view.
function getRunner() {
  loading ??= (async () => {
    const [{ createRunner }, answer] = await Promise.all([import('../course/runner.mjs'), fetch(`/static/course-engine.js?v=${engine.version}`)]);
    if (!answer.ok) throw Error();
    runner = createRunner(await answer.text(), { onStopped: () => told({ error: { kind: 'stopped' } }), onLater: (answer) => told(answer) });
    return runner;
  })();
  loading.catch(() => (loading = null));
  return loading;
}

export default function CourseBench({ level, i, step, start, saved, keeps, words, onWords, other, onOther, onCode, done, onDone }) {
  const [code, setCode] = useState(saved ?? start);
  const [mine, keepMine] = useState(null); // the reader's code while "Show me" is in the editor
  const [state, setState] = useState('waiting');
  const [plugin, setPlugin] = useState(null);
  const [trouble, setTrouble] = useState(null);
  const [chat, setChat] = useState([]);
  const [values, setValues] = useState({}); // what is chosen in the plugin's settings
  const chosen = useRef(values); // the same for a load that was planned before the last change
  const [on, setOn] = useState(true);
  const [notes, setNotes] = useState([]); // what the plugin has shown or copied: { kind, text, look }
  const [file, setFile] = useState(null); // the code that was downloaded
  const [draft, setDraft] = useState('');
  const [result, setResult] = useState(null);
  const [misses, setMisses] = useState(0);
  const [help, setHelp] = useState({});
  const [stage, setStage] = useState(0); // how much help is open
  const [spot, setSpot] = useState(null); // the line that is being built from blocks, until something is typed
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const loaded = useRef(null);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    told = (answer) => active.current && hear(answer);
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

  // What every answer can bring: a mistake, short messages and copied text.
  function hear({ error, toasts = [], looks = [], copies = [] }) {
    if (error && error.kind !== 'replaced') {
      loaded.current = null;
      setTrouble({ say: troubleText(error), number: error.line });
    }
    const news = [...toasts.map((text, n) => ({ kind: 'toast', text, look: looks[n] })), ...copies.map((text) => ({ kind: 'copy', text }))];
    if (news.length) setNotes((old) => [...old, ...news].slice(-20));
  }

  async function load(text) {
    loaded.current = text;
    const answer = await runner.load(text, chosen.current);
    if (!active.current || loaded.current !== text || answer.error?.kind === 'replaced') return false;
    setTrouble(null);
    setNotes([]);
    hear(answer);
    setOn(true);
    if (answer.plugin) setPlugin(answer.plugin);
    return !answer.error;
  }
  // A moment after the last key, so that a half-written word isn't called a mistake.
  useEffect(() => {
    if (state !== 'ready' || busy) return;
    const timer = setTimeout(() => loaded.current !== code && load(code), 600);
    return () => clearTimeout(timer);
  }, [state, code, busy]);

  function change(text, at = null) {
    setCode(text);
    setSpot(at);
    setCopied(false);
    setResult(null);
    onCode(text);
  }

  // Our words go into the line, so new ones change what we put there. A line that the reader wrote stays as it is.
  function want(next) {
    onWords(next);
    setResult(null);
  }
  function put(block) {
    const next = putBlock(code, step.gap, spot, block) ?? putBlock(...freshLine(), block);
    change(next.code, next.at);
  }
  // No empty place left: a new line right below the first line of what is new.
  function freshLine() {
    const lines = code.split('\n');
    const at = lines.findIndex((line) => step.isNew(line.trim())) + 1;
    lines.splice(at, 0, `        ${step.gap}`);
    return [lines.join('\n'), step.gap, at];
  }

  // One question to the plugin, with the code as it is now.
  async function ask(way, ...args) {
    if (loaded.current !== code && !(await load(code))) return {};
    const answer = await runner[way](...args);
    if (active.current) hear(answer);
    return answer;
  }

  // A plugin that is broken changes nothing, and Discord goes on without it.
  const leaves = async (typed, asked) => {
    const { text = typed, stopped = false, id, logs = [] } = await asked;
    return { id, typed, text, stopped, notes: logs.filter(([kind]) => kind === 'log').map(([, note]) => note) };
  };
  async function send(text, inServer = false) {
    if (!text.trim() || busy || state !== 'ready') return chat;
    setBusy(true);
    const sent = await leaves(text, ask('send', text, inServer));
    const next = [...chat, sent].slice(-20);
    if (!active.current) return next;
    setChat(next);
    setDraft(sent.stopped ? text : '');
    setBusy(false);
    return next;
  }
  const edit = (id, text, inServer) => leaves(text, ask('edit', id, text, inServer));
  const remove = (id, inServer) => ask('remove', id, inServer);

  async function receive(text, inServer = false) {
    const { id } = await ask('receive', text, inServer);
    if (active.current) setChat((old) => [...old, { id, from: 'Robin', text }].slice(-20));
  }
  const menu = async (...message) => {
    const { items = [], hide = [] } = await ask('menu', ...message);
    return { items, hide };
  };
  const click = (id) => ask('click', id);
  async function power(next) {
    await ask('power', next);
    if (active.current) setOn(next);
  }
  function set(key, value) {
    chosen.current = { ...chosen.current, [key]: value };
    setValues(chosen.current);
    if (state === 'ready' && loaded.current === code) runner.set(key, value).then((answer) => active.current && hear(answer));
  }

  // The file is made here in the browser. Nothing is fetched.
  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    setFile(code);
    check(chat, code, code);
  }

  async function check(withChat = chat, text = code, kept = file) {
    setBusy(true);
    const answer = await checkStep(step, runner, text, { chat: withChat, start, saved: kept === text, words: step.words && words });
    if (!active.current) return;
    setResult(answer);
    if (answer.ok) onDone();
    else setMisses((n) => n + 1);
    await load(text); // afresh, without what the check has done to it
    if (active.current) setBusy(false);
  }

  async function show() {
    setHelp({ ...help, shown: true });
    if (step.show.sends) return check(await send(step.show.sends, true));
    keepMine(mine ?? code);
    const answer = shownCode(level, i, start, step.words && words);
    change(answer);
    await check(chat, answer);
  }

  // The explanations stand beside the code if our own lines leave room for them. A long line of the reader's scrolls.
  const beside = useMemo(() => {
    const ours = startCode(level, i);
    return leavesRoom(`${ours}\n${step.show?.code ? shownCode(level, i, ours) : ''}`);
  }, [level, i, step]);
  const fileName = fileNameOf(code);
  const ready = state === 'ready' && !busy;
  return (
    <div className="bench-live" ref={box}>
      {!keeps && (
        <p className="help">
          Your browser saves nothing for this page. Your code lasts until you close it, so copy it before you go.
        </p>
      )}
      {step.words && <Wanted wanted={step.words} words={words} onWords={want} />}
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
      {other !== null && other !== code && (
        <div className="tabs" role="status">
          <p>This step is open in another tab too, and the code there is different. Only one of the two can be saved.</p>
          <button type="button" onClick={() => (change(code), onOther())}>
            Keep the code here
          </button>
          <button type="button" onClick={() => (change(other), onOther())}>
            Take the other one
          </button>
        </div>
      )}
      <CourseEditor
        {...{ level, step, beside, code }}
        wrong={spot === null ? (trouble?.number ?? result?.number) : null}
        trouble={spot === null ? trouble?.say : null}
        onChange={(text) => change(text)}
      />
      <section className="turn">
        <h2>Your turn</h2>
        {done && !code.includes(step.gap ?? null) ? (
          <>
            <p>This step is done. You can still change your code and press Check again.</p>
            <details>
              <summary>What was there to do?</summary>
              <p>
                <Text>{step.task}</Text>
              </p>
            </details>
          </>
        ) : (
          <p>
            <Text>{step.task}</Text>
          </p>
        )}
        <div className="turn-buttons">
          {step.take && (
            <button type="button" className="main" disabled={!ready} onClick={download}>
              Download {fileName}
            </button>
          )}
          <button type="button" className={step.take ? undefined : 'main'} disabled={!ready} onClick={() => check()}>
            {state === 'loading' ? 'Getting ready…' : 'Check'}
          </button>
          {!step.blocks && (
            <button type="button" aria-expanded={!!help.hint} onClick={() => setHelp({ ...help, hint: !help.hint })}>
              Hint
            </button>
          )}
          {step.show && !step.blocks && (
            <button type="button" disabled={!ready} onClick={show}>
              Show me
            </button>
          )}
          {code !== start && (
            <button type="button" className="quiet" onClick={() => (change(start), keepMine(null))}>
              Undo my changes
            </button>
          )}
          <button type="button" className="quiet" onClick={() => navigator.clipboard?.writeText(code).then(() => setCopied(true), () => {})}>
            {copied ? 'Copied' : 'Copy the whole file'}
          </button>
        </div>
        <div role="status">
          {state === 'failed' && (
            <p className="answer">
              The practice Discord could not be fetched. Check your connection.{' '}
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
        {step.blocks && (
          <Help
            {...{ step, words, stage, ready }}
            onStage={setStage}
            onBlock={put}
            onBegin={(begin) => code.includes(step.gap) && put(begin)}
            onShow={show}
            onBack={mine === null ? null : () => (change(mine), keepMine(null))}
          />
        )}
        {help.hint && (
          <p className="help">
            <strong>Hint</strong> <Text>{step.hint}</Text>
          </p>
        )}
        {help.shown && !step.blocks && (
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
      <CourseDiscord {...{ plugin, on, values, chat, notes, draft, ready }} act={{ send, draft: setDraft, set, receive, menu, click, power, edit, remove }} />
      <span hidden data-level={level} data-state={busy ? 'busy' : state} />
    </div>
  );
}
