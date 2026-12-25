'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { checkStep, fits, leavesRoom, levels, newPart, ours, shownCode, told, troubleText, wordsFor } from '../course/course.mjs';
import { getText, putBlock, setText, withOwn } from '../course/edit.mjs';
import { reword } from '../course/steps/setting.mjs';
import { nameProblem, wants, wish } from '../course/wants.mjs';
import engine from '../generated/course.json';
import CourseDiscord from './CourseDiscord';
import CourseEditor from './CourseEditor';
import { fileNameOf } from './CoursePlace';
import { Choices, Help, Ideas, Lost, NoPlace, Wanted } from './CourseHelp';
import { Texts } from './CourseText';
import { adapted, nextOf, replaced, roundOf, written } from './courseProgress.mjs';

let runner = null;
let loading = null;
let tell = () => {}; // the bench that is shown now
// The heavy part: Cinder's own JavaScript. It is fetched once, when the first editor comes into view.
function getRunner() {
  loading ??= (async () => {
    const [{ createRunner }, answer] = await Promise.all([import('../course/runner.mjs'), fetch(`/static/course-engine.js?v=${engine.version}`)]);
    if (!answer.ok) throw Error();
    runner = createRunner(await answer.text(), { onStopped: () => tell({ error: { kind: 'stopped' } }), onLater: (answer) => tell(answer) });
    return runner;
  })();
  loading.catch(() => (loading = null));
  return loading;
}

// `opened` is the code that the step opens with, `before` the one without what was written in this step. If our version takes
// the place of the reader's, it goes into their list in `progress`.
export default function CourseBench({ level, i, step, opened, before, lost, progress, onSave, keeps, own, onOwn, other, onOther, onCode, done, onDone }) {
  const [code, setCode] = useState(opened);
  const [opening] = useState(opened);
  const raw = { ...levels[level].words, ...own }; // what stands in the two fields, also if it isn't complete
  const words = step.words ? { from: raw.from, to: raw.to } : wordsFor(level, own);
  const usable = wordsFor(level, own);
  const theirs = (text) => (step.aside ? text : withOwn(text, own)); // a plugin of somebody else keeps its own name and author
  const [idea, setIdea] = useState(null); // which one of our ideas is being built
  const [noPlace, setNoPlace] = useState(null); // the block that didn't find its place
  const kit = step.ideas ? { ...step, ...(idea === null ? { show: null } : step.ideas[idea]) } : step;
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
  const [stage, setStage] = useState(0); // how much help is open
  const roomy = useRef(opened); // the last code that still had the empty place, for our solution
  const current = useRef(opened); // the same as `code`, for what is still waiting for an answer
  const [spot, setSpot] = useState(null); // the line that is being built from blocks, until something is typed
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const latest = useRef({}); // what belongs to the present state, for what is still waiting for an answer
  const loaded = useRef(null);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    tell = (answer) => active.current && hear(answer);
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
    // One call can bring several news, the oldest first: out of view, and in view a moment later.
    const seen = new IntersectionObserver((news) => {
      if (!news.some((one) => one.isIntersecting)) return;
      seen.disconnect();
      begin();
    });
    if (!step.quiet) seen.observe(box.current);
    return () => seen.disconnect();
  }, [step]);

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
    current.current = text;
    if (text.includes(step.gap)) roomy.current = text;
    setSpot(at);
    setCopied(false);
    setResult(null);
    setNoPlace(null);
    onCode(text, opening);
  }
  // What we put there last, also with a new name in it, or what the step opened with if nothing of the reader's is in it.
  const placed = progress.placed[step.id];
  const untouched = (text) => (placed !== undefined && text === theirs(placed)) || (text === before && theirs(text) === theirs(step.aside ? step.code() : ours(level, i, words)));
  // The reader writes: from now on it is their code.
  function write(text, at) {
    if (text !== current.current && current.current === progress.placed[step.id]) onSave(written(step.id, current.current));
    change(text, at);
  }
  // Another text takes the place of the code. What the reader had is one click away.
  function replace(text, mark = true) {
    onSave(replaced(step.id, current.current, untouched(current.current), text, mark));
    change(text);
  }
  const mine = progress.kept[step.id] ?? [];
  const round = roundOf(progress, step.id);
  function bringBack() {
    let next;
    onSave((now) => (next = nextOf(now, step.id, current.current, untouched(current.current))).change);
    change(next.text);
  }
  // What we change in code that is ours leaves it ours.
  function adapt(text, at) {
    onSave(adapted(step.id, current.current, untouched(current.current), text));
    change(text, at);
  }

  // Our words go into the line, so new ones change what we put there. A line that the reader wrote stays as it is.
  function want(next) {
    onOwn(next);
    setResult(null);
    const text = reword(code, usable, wordsFor(level, { ...own, ...next }));
    if (text !== code) adapt(text);
  }
  // `first`: only if the place is still empty, so that the beginning doesn't come on top of what is there.
  function put(block, first = false) {
    if (first && !code.includes(kit.gap)) return;
    const next = putBlock(kit, code, spot, block);
    if (next) (first ? adapt : write)(next.code, next.at);
    else setNoPlace(block[0]);
  }
  function pick(choice) {
    const next = wish(own, choice);
    onOwn(next);
    if (step.quiet) return check();
    const text = withOwn(code, next);
    if (text !== code) adapt(text);
    setResult(null);
  }
  // An empty place for the idea. The one of another idea goes, if nothing was written there yet.
  function pickIdea(n) {
    setStage(0);
    setIdea(n);
    const free = code.split('\n').filter((line) => line.trim() !== step.gap).join('\n');
    const text = n === null ? free : step.ideas[n].into(free);
    if (text === null) return setNoPlace(step.ideas[n].answer);
    if (text !== code) adapt(text);
    else setNoPlace(null);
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

  const test = (text, withChat = chat, kept = file) =>
    checkStep(step, runner, text, { chat: withChat, start: before, saved: kept === text, words, want: own.want, taken: engine.plugins });
  async function check(withChat = chat, text = code, kept = file) {
    if (step.quiet) {
      setResult(await step.check({ want: true }));
      return onDone();
    }
    setBusy(true);
    const answer = await test(text, withChat, kept);
    if (!active.current) return;
    setResult(answer);
    if (answer.ok) onDone();
    await load(text); // afresh, without what the check has done to it
    if (active.current) setBusy(false);
  }

  async function show() {
    if (step.show?.sends) return check(await send(step.show.sends, true));
    setBusy(true);
    let first, answer;
    // The reader can go on while we try it. Then we try again with what is there now.
    for (let n = 0; n < 5 && first !== (first = latest.current.solve()); n++) {
      answer = first;
      // In the reader's code our line may not be enough. Then all of it is ours.
      if (!(await latest.current.test(answer)).ok) answer = latest.current.solve(true);
      if (!active.current) return;
    }
    latest.current.replace(answer);
    await latest.current.check(undefined, answer);
  }
  const solve = (whole) => theirs(shownCode(level, i, whole ? ours(level, i, words) : [current.current, roomy.current, before], words, step.ideas?.[idea]));
  latest.current = { solve, test, replace, check };

  // The explanations stand beside the code if our own lines leave room for them. A long line of the reader's scrolls.
  const beside = useMemo(() => {
    const text = ours(level, i);
    return leavesRoom(`${text}\n${step.show?.code ? shownCode(level, i, text) : ''}`);
  }, [level, i, step]);
  // Only true if the browser saves it.
  const honest = (say) => (keeps ? say : say.replace('Reload the page, your code is saved.', 'Copy your code first and then reload the page: it isn’t saved.'));
  const fileName = fileNameOf(code);
  const ready = state === 'ready' && !busy;
  const empty = (step.gaps ?? [step.gap]).some((gap) => gap && code.includes(gap));
  const main = wants[own.want]?.step[level];
  const unsaved = !keeps && (
    <p className="help" role="alert">
      Your browser can’t save your code now, maybe because its storage is full. What you write lasts until you close this page, so copy it before you go.
    </p>
  );
  const choices = step.plan && (
    <>
      <Choices own={own} onPick={pick} />
      {main && (
        <p className="main-part">
          Its main part comes in step {levels[level].steps.findIndex(({ id }) => id === main) + 1}. On the way you build the other parts too.
        </p>
      )}
    </>
  );
  if (step.quiet)
    return (
      <div className="bench-live" ref={box}>
        {unsaved}
        {choices}
        <div className="turn" role="status">
          {result && (
            <p className="answer good">
              <strong>That’s it.</strong> {result.say}
            </p>
          )}
        </div>
        <span hidden data-level={level} data-state="ready" />
      </div>
    );
  return (
    <div className="bench-live" ref={box}>
      {unsaved}
      {choices}
      {step.words && <Wanted wanted={step.words} words={words} onWords={want} />}
      {step.ideas && <Ideas ask={step.ask} ideas={step.ideas} picked={idea} onPick={pickIdea} />}
      {step.fields && (
        <div className="course-fields">
          {step.fields.map(([name, label]) => {
            const value = getText(code, name);
            const problem = name === 'name' && value !== null && nameProblem(value, engine.plugins);
            return (
              <label key={name}>
                {label}
                <input
                  value={value ?? ''}
                  disabled={value === null}
                  placeholder={value === null ? 'Change it in the code' : ''}
                  maxLength={120}
                  aria-describedby={problem ? `${level}-name-note` : undefined}
                  onChange={(event) => write(setText(code, name, event.target.value))}
                />
                {problem && (
                  <small id={`${level}-name-note`} className={problem.bad ? 'bad' : undefined}>
                    {problem.say}
                  </small>
                )}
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
          <button type="button" onClick={() => (replace(other, false), onOther())}>
            Take the other one
          </button>
        </div>
      )}
      {lost && !fits(step, code, words) && <Lost part={newPart(level, i, words)} onOurs={() => replace(theirs(ours(level, i, words)))} />}
      <CourseEditor
        {...{ level, step, beside, code }}
        wrong={spot === null ? (trouble?.number ?? result?.number) : null}
        trouble={spot === null && trouble ? honest(trouble.say) : null}
        onChange={(text) => write(text)}
      />
      <section className="turn">
        <h2>Your turn</h2>
        {done && !empty ? (
          <>
            <p>This step is done. You can still change your code and press Check again.</p>
            <details>
              <summary>What was there to do?</summary>
              <Texts>{told(step.task, words)}</Texts>
            </details>
          </>
        ) : (
          <Texts>{told(step.task, words)}</Texts>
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
          {step.reference && (
            <a className="reference" href={`https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md#${step.reference[1]}`}>
              {step.reference[0]}
            </a>
          )}
          {mine.length > 0 && round.some((text) => text !== code) && (
            <button type="button" className="quiet" onClick={bringBack}>
              Bring my code back
            </button>
          )}
          {before && code !== before && (
            <button type="button" className="quiet" onClick={() => replace(before, untouched(before))}>
              Undo my changes
            </button>
          )}
          {!lost && !step.aside && code !== theirs(ours(level, i, words)) && (
            <button type="button" className="quiet" onClick={() => replace(theirs(ours(level, i, words)))}>
              Start this step from our version
            </button>
          )}
          <button type="button" className="quiet" onClick={() => navigator.clipboard?.writeText(code).then(() => setCopied(true), () => {})}>
            {copied ? 'Copied' : 'Copy the whole file'}
          </button>
        </div>
        {mine.length > 1 && (
          <p className="help">
            {mine.includes(code) ? `This is number ${mine.indexOf(code) + 1} of the ${mine.length} versions of your code that we saved here.` : `We saved ${mine.length} versions of your code here.`} “Bring my code back” shows the next one.
          </p>
        )}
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
              <strong>{result.ok ? 'That’s it.' : 'Not there yet.'}</strong> {honest(result.say)}
              {!result.ok && result.number && ` The line to look at is line ${result.number}.`}
            </p>
          )}
        </div>
        {noPlace && <NoPlace text={noPlace} />}
        <Help key={idea} {...{ step: kit, words, stage, ready }} onStage={setStage} onBlock={put} onShow={show} />
      </section>
      <CourseDiscord {...{ plugin, on, values, chat, notes, draft, ready }} act={{ send, draft: setDraft, set, receive, menu, click, power, edit, remove }} />
      <span hidden data-level={level} data-state={busy ? 'busy' : state} />
    </div>
  );
}
