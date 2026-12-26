'use client';
import { useEffect, useState } from 'react';
import { address, levels } from '../course/course.mjs';
import { progressOf, readProgress } from './courseProgress.mjs';

// Where the reader is in the course. Nowhere until the browser has looked.
function usePlace() {
  const [saved, setSaved] = useState({});
  useEffect(() => setSaved(readProgress()), []);
  const level = Object.hasOwn(levels, saved.level) ? saved.level : null;
  const { steps, answer } = levels[level ?? 'first'];
  const { at, done } = progressOf(saved, level);
  return { level, steps, answer, at, done, i: steps.findIndex((step) => step.id === at) };
}

// The card that starts the course, or goes on with it.
export function CourseCard() {
  const { level, steps, at, i } = usePlace();
  return (
    <a href={i < 0 ? '/learn' : `/learn#${address(level, at)}`}>
      <h2>Make a plugin</h2>
      <p>Learn it step by step in your browser with a practice Discord. You don’t need to know how to code.</p>
      <strong>{i < 0 ? 'Start building' : `Continue: step ${i + 1} of ${steps.length}`}</strong>
    </a>
  );
}

// The list of steps.
export function CourseSteps() {
  const { level, steps, answer, done } = usePlace();
  return (
    <section id="steps">
      <h2>The plugin course, step by step</h2>
      <p>
        {level ? (
          <>
            Your course: “{answer}”. <a href="/learn#level">Switch level</a>
          </>
        ) : (
          'These are the steps for people who’ve barely written any code. The other two courses are shorter.'
        )}
      </p>
      <ol className="course-steps">
        {steps.map((step) => (
          <li key={step.id} className={done.includes(step.id) ? 'done' : undefined}>
            <a href={`/learn#${address(level ?? 'first', step.id)}`}>
              <strong>{step.title}</strong>
              {done.includes(step.id) && <span className="sr"> (done)</span>}
              <span>{step.what}</span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
