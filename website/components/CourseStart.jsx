'use client';
import { useEffect, useState } from 'react';
import { address, levels } from '../course/course.mjs';
import { progressOf, readProgress } from './courseProgress.mjs';

// The big button and the list of steps on the start page.
export default function CourseStart() {
  const [saved, setSaved] = useState({});
  useEffect(() => setSaved(readProgress()), []);
  const level = Object.hasOwn(levels, saved.level) ? saved.level : null;
  const { steps, answer } = levels[level ?? 'first'];
  const { at, done } = progressOf(saved, level);
  const i = steps.findIndex((step) => step.id === at);
  return (
    <>
      <div className="course-start">
        {i < 0 ? (
          <a href="/learn">Start building</a>
        ) : (
          <a href={`/learn#${address(level, at)}`}>
            Continue: step {i + 1} of {steps.length}
          </a>
        )}
        {i >= 0 && <a href="/learn#level">Switch level</a>}
      </div>
      <section id="steps">
        <h2>What you’ll do</h2>
        <p>{level ? `Your course: “${answer}”.` : 'These are the steps for people who’ve barely written any code. The other two courses are shorter.'}</p>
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
    </>
  );
}
