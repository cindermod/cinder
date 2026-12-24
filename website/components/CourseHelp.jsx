'use client';
import { useState } from 'react';
import { Text } from './CourseText';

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
        <span>Or take one of these:</span>
        {wanted.ideas.map((idea) => (
          <button key={idea.from} type="button" aria-pressed={idea.from === words.from && idea.to === words.to} onClick={() => onWords(idea)}>
            {idea.from} → {idea.to}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const NEXT = ['Help me', 'Show me the building blocks', 'Write the beginning for me', 'Show me a solution'];

// Help in four stages, one after the other, so that nobody sees the solution who only wanted a tip.
export function Help({ step, words, stage, onStage, onBlock, onBegin, onShow, ready, onBack }) {
  const [looked, look] = useState(null); // the building block whose explanation is shown
  const blocks = step.blocks(words);
  const [begin, meaning] = step.begin;
  function further() {
    if (stage === 2) onBegin(begin);
    if (stage === 3) onShow();
    onStage(stage + 1);
  }
  return (
    <div className="stages">
      {stage >= 1 && (
        <p>
          <strong>Tip</strong> <Text>{step.hint}</Text>
        </p>
      )}
      {stage >= 2 && (
        <div className="blocks">
          <p>
            <strong>Building blocks</strong> These pieces are enough. Press one to read what it does, then put it in.
          </p>
          <div className="block-row">
            {blocks.map(([code], i) => (
              <button key={i} type="button" aria-pressed={looked === i} onClick={() => look(i)}>
                <code>{code.trim()}</code>
              </button>
            ))}
          </div>
          {looked !== null && (
            <p className="block-note" role="status">
              <span>{blocks[looked][1]}</span>
              <button type="button" onClick={() => onBlock(blocks[looked][0])}>
                Put it in
              </button>
            </p>
          )}
        </div>
      )}
      {stage >= 3 && (
        <p>
          <strong>The beginning</strong> <code>{begin.trim()}</code> {meaning}
        </p>
      )}
      {stage >= 4 && (
        <p>
          <strong>A solution</strong> <Text>{step.show.text}</Text>{' '}
          {onBack && (
            <button type="button" className="quiet" onClick={onBack}>
              Bring my code back
            </button>
          )}
        </p>
      )}
      {stage < 4 && (
        <button type="button" disabled={stage === 3 && !ready} onClick={further}>
          {NEXT[stage]}
        </button>
      )}
    </div>
  );
}
