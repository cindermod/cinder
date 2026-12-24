'use client';
import { useEffect, useState } from 'react';
import { address, explain, isCloser, levels, newLines, startCode, stepAt } from '../course/course.mjs';
import CourseBench from './CourseBench';
import { Listing, Text, Words } from './CourseText';
import { fromOtherTab, progressOf, readProgress, saveProgress } from './courseProgress.mjs';

// Every step is in the page, so it can be read without JavaScript. night.css shows the one that the address names.
export default function Course() {
  const [now, setNow] = useState(null); // { level, i }, or null for the question
  const [saved, setSaved] = useState(null);
  const [round, setRound] = useState(0); // a new one after starting over, so that the old code goes
  const [other, setOther] = useState(null); // what another tab wrote into this step

  useEffect(() => {
    setSaved(readProgress());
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
      if (event) document.querySelector(`#${address(step.level, id)} h1`)?.focus({ preventScroll: true });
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
    if (!window.confirm('Start this course over? Your code and your ticks for it will be gone.')) return;
    const { id } = levels[level].steps[0];
    setSaved(saveProgress(level, { at: id, done: [], code: {} }));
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
            {...{ round, other, setOther }}
            save={(change) => setSaved(saveProgress(level, change))}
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

function Step({ level, i, step, live, round, other, setOther, progress, save, startOver }) {
  const { steps } = levels[level];
  const start = startCode(level, i, progress.code);
  const next = steps[i + 1];
  const isNew = newLines(step, start);
  const news = start.split('\n').filter((line, n) => isNew[n] && (!isCloser(line) || line === '});'));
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
      <h1 tabIndex={-1}>{step.title}</h1>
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
          {news.length > 0 && (
            <details open={!live}>
              <summary>{news.length === 1 ? 'What the new line does' : 'What each new line does'}</summary>
              <dl className="line-list">
                {news.map((line, n) => (
                  <div key={n}>
                    <dt>
                      <code>{line.trim()}</code>
                    </dt>
                    <dd>{explain(step, line)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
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
              saved={progress.code[step.id]}
              other={other}
              onOther={() => setOther(null)}
              onCode={(text) => save(({ code }) => ({ code: { ...code, [step.id]: text } }))}
              onDone={() => save(({ done }) => ({ done: [...new Set([...done, step.id])] }))}
            />
          ) : (
            <>
              <div className="course-editor">
                <pre>
                  <Listing code={start} step={step} />
                </pre>
              </div>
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
