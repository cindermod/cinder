'use client';
import { useEffect, useState } from 'react';
import { address, levels, startCode, stepAt } from '../course/course.mjs';
import { ownIn, withOwn } from '../course/edit.mjs';
import CourseBench from './CourseBench';
import CoursePlace from './CoursePlace';
import { ReadOnly } from './CourseEditor';
import { Text, Words } from './CourseText';
import { canSave, fromOtherTab, ownOf, progressOf, readProgress, saveProgress } from './courseProgress.mjs';

// Every step is in the page, so it can be read without JavaScript. night.css shows the one that the address names.
export default function Course() {
  const [now, setNow] = useState(null); // { level, i }, or null for the question
  const [saved, setSaved] = useState(null);
  const [round, setRound] = useState(0); // a new one after starting over, so that the old code goes
  const [keeps, setKeeps] = useState(true); // if the browser saves anything
  const [other, setOther] = useState(null); // what another tab wrote into this step

  useEffect(() => {
    setSaved(readProgress());
    setKeeps(canSave());
    function go(event) {
      const step = stepAt(location.hash);
      const { level } = readProgress();
      if (!step && !location.hash && !event && Object.hasOwn(levels, level)) {
        const { at } = progressOf(readProgress(), level);
        if (stepAt(`#${address(level, at)}`)) return location.replace(`#${address(level, at)}`);
      }
      setNow(step);
      setOther(null);
      if (!step) return;
      const { id } = levels[step.level].steps[step.i];
      setSaved(saveProgress(step.level, { at: id }));
      if (event) document.querySelector(`#${address(step.level, id)} .step-title`)?.focus({ preventScroll: true });
    }
    go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, []);
  useEffect(() => {
    function changed(event) {
      setSaved(readProgress());
      const text = now && fromOtherTab(event, now.level, levels[now.level].steps[now.i].id);
      if (typeof text === 'string') setOther(text);
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [now]);

  function startOver(level) {
    if (!window.confirm('Start this course over? Your code and your ticks for it will be gone, and also the name, the sentence and the author of your plugin.')) return;
    const { id } = levels[level].steps[0];
    setSaved(saveProgress(level, { at: id, done: [], code: {} }, {}));
    // On the first step the address stays the same, and nobody would tell us.
    setNow({ level, i: 0 });
    setRound(round + 1);
    setOther(null);
    location.hash = address(level, id);
  }

  return (
    <div className="learn">
      <Question saved={saved} />
      {Object.entries(levels).map(([level, { steps }]) =>
        steps.map((step, i) => (
          <Step
            key={`${level}-${step.id}`}
            {...{ level, i, step }}
            live={saved && now?.level === level && now.i === i}
            progress={progressOf(saved ?? {}, level)}
            own={ownOf(saved ?? {})}
            {...{ round, other, setOther, keeps }}
            save={(change, own) => setSaved(saveProgress(level, change, own))}
            startOver={() => startOver(level)}
          />
        )),
      )}
      <Words />
    </div>
  );
}

function Question({ saved }) {
  return (
    <section className="question" id="level">
      <h1>How familiar are you with programming?</h1>
      <p className="lead">
        You make your own Cinder plugin, right here in the browser. There is nothing to install and no account to make.
        Your answer decides how much we explain.
      </p>
      <ul className="level-list">
        {Object.entries(levels).map(([level, { answer, make, steps }]) => {
          const { at, done } = progressOf(saved ?? {}, level);
          const i = Math.max(0, steps.findIndex((step) => step.id === at));
          return (
            <li key={level}>
              <a href={`#${address(level, steps[i].id)}`}>
                <strong>“{answer}”</strong>
                <span>{make}</span>
                {(i > 0 || done.length > 0) && (
                  <small>
                    Continue: step {i + 1} of {steps.length}
                  </small>
                )}
              </a>
            </li>
          );
        })}
      </ul>
      <p>No answer is the wrong one. You can switch at any time, and each course keeps its own progress.</p>
    </section>
  );
}

function Step({ level, i, step, live, own, round, other, setOther, keeps, progress, save, startOver }) {
  const { steps } = levels[level];
  const first = startCode(level, i, progress.code);
  const mine = (code) => (step.aside || code === undefined ? code : withOwn(code, own));
  const start = mine(first);
  const next = steps[i + 1];
  return (
    <section className="step" id={address(level, step.id)}>
      <div className="step-bar">
        <span>
          Step {i + 1} of {steps.length}
        </span>
        <ol>
          {steps.map((other, n) => (
            <li key={other.id}>
              <a href={`#${address(level, other.id)}`} aria-current={n === i ? 'step' : undefined}>
                <span className="sr">{other.title}</span>
                <span aria-hidden="true">{progress.done.includes(other.id) ? '✓' : n + 1}</span>
                {progress.done.includes(other.id) && <span className="sr">, done</span>}
              </a>
            </li>
          ))}
        </ol>
        <a href="#level">Switch level</a>
      </div>
      {/* Only one step is shown at a time, so its title is the page's. For search engines a page has one h1: the question. */}
      <h2 className="step-title" aria-level={1} tabIndex={-1}>
        {step.title}
      </h2>
      <div className="step-body">
        <div className="step-text">
          <h2>What we do</h2>
          <p>
            <Text>{step.what}</Text>
          </p>
          <h2>Why</h2>
          <p>
            <Text>{step.why}</Text>
          </p>
          <h2>The code</h2>
          <p>
            <Text>{step.about}</Text>
          </p>
          {step.more?.map(([title, text]) => (
            <details key={title}>
              <summary>{title}</summary>
              <p>
                <Text>{text}</Text>
              </p>
            </details>
          ))}
        </div>
        <div className="step-bench">
          {live ? (
            <CourseBench
              key={round}
              level={level}
              i={i}
              step={step}
              start={start}
              saved={mine(progress.code[step.id])}
              keeps={keeps}
              words={{ from: own.from ?? step.words?.start.from, to: own.to ?? step.words?.start.to }}
              onWords={(words) => save({}, { ...own, ...words })}
              other={other}
              onOther={() => setOther(null)}
              onCode={(text) => save(({ code }) => ({ code: { ...code, [step.id]: text } }), step.aside ? undefined : ownIn(text, first, own))}
              done={progress.done.includes(step.id)}
              onDone={() => save(({ done }) => ({ done: [...new Set([...done, step.id])] }))}
            />
          ) : (
            <>
              <ReadOnly level={level} step={step} code={start} />
              <div className="turn">
                <h2>Your turn</h2>
                <p>
                  <Text>{step.task}</Text>
                </p>
                <noscript>
                  <p>To write and try code here, your browser needs JavaScript. You can read all steps without it.</p>
                </noscript>
              </div>
            </>
          )}
        </div>
      </div>
      {step.place && <CoursePlace code={mine(progress.code[step.id]) ?? start} id={level} />}
      <div className="learned">
        <h2>You just learned</h2>
        <p>{step.learned}</p>
        <div className="chapter-links">
          {i > 0 && <a href={`#${address(level, steps[i - 1].id)}`}>← {steps[i - 1].title}</a>}
          {next ? <a href={`#${address(level, next.id)}`}>Next: {next.title} →</a> : <a href="/developers">All steps →</a>}
        </div>
        {!next && (
          <p>
            You are through! If you want to go on, <a href="#level">the other two courses</a> make another plugin each.
          </p>
        )}
        {live && (
          <button type="button" className="quiet" onClick={startOver}>
            Start over
          </button>
        )}
      </div>
    </section>
  );
}
