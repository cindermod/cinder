'use client';
import { useId, useState } from 'react';
import { told } from '../course/course.mjs';
import { wants } from '../course/wants.mjs';
import { Copy, Text } from './CourseText';

// The first step: what the plugin should do. Without `onPick` it can only be read.
export function Choices({ own, onPick }) {
  const group = useId(); // the first step of each level has its own
  return (
    <fieldset className="choices" disabled={!onPick}>
      <legend>What do you want to make?</legend>
      {Object.entries(wants).map(([want, { title, text }]) => (
        <label key={want}>
          <input type="radio" name={group} value={want} checked={own.want === want} onChange={() => onPick?.(want)} />
          <span>
            <strong>{title}</strong> {text}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

// What the reader wants their plugin to do: two short texts, or one of our ideas. Their line, the check and the building
// blocks all use them.
export function Wanted({ wanted, words, onWords }) {
  return (
    <fieldset className="wanted">
      <legend>{wanted.ask}</legend>
      <div className="wanted-fields">
        {['from', 'to'].map((key) => (
          <label key={key}>
            {wanted[key]}
            <input value={words[key]} maxLength={60} onChange={(event) => onWords({ ...words, [key]: event.target.value })} />
          </label>
        ))}
      </div>
      <div className="ideas">
        <span>Or pick one of these:</span>
        {wanted.ideas.map((idea) => (
          <button key={idea.from} type="button" aria-pressed={idea.from === words.from && idea.to === words.to} onClick={() => onWords(idea)}>
            {idea.from} → {idea.to}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

// The last thing to add: one of our ideas, each with a place in the code and building blocks.
export function Ideas({ ask, ideas, picked, onPick }) {
  return (
    <div className="wanted">
      <h2>{ask}</h2>
      <div className="ideas">
        {ideas.map(({ title }, i) => (
          <button key={title} type="button" aria-pressed={picked === i} onClick={() => onPick(i)}>
            {title}
          </button>
        ))}
        <button type="button" aria-pressed={picked === null} onClick={() => onPick(null)}>
          Something else
        </button>
      </div>
      <p>
        <Text>{picked === null ? 'Write it wherever it belongs. The editor’s suggestions show you what’s available.' : ideas[picked].text}</Text>
      </p>
    </div>
  );
}

const NEXT = {
  hint: 'Help me',
  blocks: 'Show me the building blocks',
  begin: 'Start it for me',
  fuller: 'Explain it in more detail',
  show: 'Show me a solution',
};
// The help that a step has, in this order.
export const stagesOf = (step) => ['hint', step.blocks && 'blocks', step.begin && 'begin', step.fuller && 'fuller', step.show && 'show'].filter(Boolean);

// Help in stages, one after the other, so that nobody sees the solution who only wanted a tip.
export function Help({ step, words, stage, onStage, onBlock, onShow, ready }) {
  const [looked, look] = useState(null); // the building block whose explanation is shown
  const stages = stagesOf(step);
  const open = (name) => stages.indexOf(name) >= 0 && stages.indexOf(name) < stage;
  const blocks = step.blocks?.(words) ?? [];
  const next = stages[stage];
  function further() {
    if (next === 'begin') onBlock(step.begin, true);
    if (next === 'show') onShow();
    onStage(stage + 1);
  }
  return (
    <div className="stages">
      {open('hint') && (
        <p>
          <strong>Tip</strong> <Text>{told(step.hint, words)}</Text>
        </p>
      )}
      {open('blocks') && (
        <div className="blocks">
          <p>
            <strong>Building blocks</strong> These pieces are all you need. Select one to read what it does, then add
            it.
          </p>
          <div className="block-row">
            {blocks.map(([code], i) => (
              <button key={i} type="button" aria-pressed={looked === i} onClick={() => look(i)}>
                <code>{code.trim()}</code>
              </button>
            ))}
          </div>
          {blocks[looked] && (
            <p className="block-note" role="status">
              <span>{blocks[looked][1]}</span>
              <button type="button" onClick={() => onBlock(blocks[looked])}>
                Add it
              </button>
            </p>
          )}
        </div>
      )}
      {open('begin') && (
        <p>
          <strong>The beginning</strong> <code>{step.begin[0].trim()}</code> {step.begin[1]}
        </p>
      )}
      {open('fuller') && (
        <p>
          <strong>In more detail</strong> <Text>{step.fuller}</Text>
        </p>
      )}
      {open('show') && (
        <p>
          <strong>{step.show.sends ? 'What we did' : 'A solution'}</strong> <Text>{step.show.text}</Text>
        </p>
      )}
      {next && (
        <button type="button" disabled={next === 'show' && !ready} onClick={further}>
          {next === 'show' && step.show.sends ? 'Send it for me' : NEXT[next]}
        </button>
      )}
    </div>
  );
}

// The reader's code looks so different that the new lines find no place in it. Nothing is changed before they decide.
export function Lost({ part, onOurs }) {
  const [shown, show] = useState(false);
  return (
    <div className="tabs lost" role="status">
      <p>
        This step needs to add something, but we can’t find the right place in your code. We haven’t changed anything.
      </p>
      <button type="button" aria-expanded={shown} onClick={() => show(!shown)}>
        Keep mine and show me what to add
      </button>
      <button type="button" onClick={onOurs}>
        Start this step from our version
      </button>
      {shown && (
        <>
          <p>Add these lines where they belong. Our own version of this step shows you where.</p>
          <pre>{part}</pre>
        </>
      )}
    </div>
  );
}

// A block that has no place any more.
export const NoPlace = ({ text }) => (
  <p className="help" role="status">
    We can’t find the right place for this in your code. Copy it and add it yourself: <Copy text={text} />
  </p>
);
