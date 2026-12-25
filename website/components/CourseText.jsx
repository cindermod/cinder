import { useState } from 'react';
import { HIDDEN } from '../course/hidden.mjs';
import { newLines, words } from '../course/course.mjs';
import links from './links.json';

const PARTS = /``\s(.+?)\s``|`([^`]+)`|\[\[([^\]]+)\]\]|\[([^\]]+)\]\(([^)\s]+)\)/g;

// Puts the explanation under the tapped word, or above it if there is no room. Without JavaScript it is at the bottom.
function place({ currentTarget: button }) {
  const card = document.getElementById(button.getAttribute('popovertarget'));
  const word = button.getBoundingClientRect();
  const column = (button.closest('.step-text, .turn') ?? document.body).getBoundingClientRect();
  const page = document.documentElement;
  const width = Math.min(column.width, 430);
  const left = Math.max(column.left, Math.min(word.left, column.right - width));
  const below = word.bottom + 260 < page.clientHeight || word.top < 260;
  Object.assign(card.style, {
    position: 'absolute',
    margin: 0,
    width: `${width}px`,
    left: `${left + scrollX}px`,
    right: 'auto',
    top: below ? `${word.bottom + scrollY + 8}px` : 'auto',
    bottom: below ? 'auto' : `${page.clientHeight - word.top - scrollY + 8}px`,
  });
}

// The texts of the course: `code`, [text](address), and [[word]] for a word that can be tapped. Everything else is shown as it is.
export function Text({ children }) {
  const out = [];
  let last = 0;
  for (const match of children.matchAll(PARTS)) {
    out.push(children.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[3]) {
      const [shown, word = shown] = match[3].split('|');
      out.push(
        <button key={last} type="button" className="word" onClick={place} popoverTarget={`word-${word.replaceAll(' ', '-')}`}>
          {shown}
        </button>,
      );
    } else if (match[4])
      out.push(
        <a key={last} href={links[match[5]] ?? match[5]}>
          {match[4]}
        </a>,
      );
    else out.push(<code key={last}>{(match[1] ?? match[2]).replaceAll(HIDDEN, '`')}</code>);
  }
  return [...out, children.slice(last)];
}

// A path or a command, with a button that copies it.
export function Copy({ text }) {
  const [done, setDone] = useState(false);
  return (
    <span className="copy">
      <code>{text}</code>
      <button type="button" onClick={() => navigator.clipboard?.writeText(text).then(() => setDone(true), () => {})}>
        {done ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

// One text, or a list of them with numbers: things to do, one at a time.
export function Texts({ children }) {
  if (!Array.isArray(children))
    return (
      <p>
        <Text>{children}</Text>
      </p>
    );
  return (
    <ol className="todo">
      {children.map((item, i) => (
        <li key={i}>
          <Text>{item.say ?? item}</Text>
          {item.copy && <Copy text={item.copy} />}
        </li>
      ))}
    </ol>
  );
}
// One explanation for each word. The browser opens and closes them, also without JavaScript.
export function Words() {
  return Object.entries(words).map(([word, meaning]) => (
    <div key={word} id={`word-${word.replaceAll(' ', '-')}`} popover="auto" className="word-card" role="dialog" aria-label={word}>
      <strong>{word}</strong>
      <p>{meaning}</p>
      <button type="button" popoverTarget={`word-${word.replaceAll(' ', '-')}`} popoverTargetAction="hide">
        Got it
      </button>
    </div>
  ));
}

const TOKEN = /("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?)|(\/\/.*)|\b(import|from|const|export|default|if|else|return|function|let|await|async|true|false|for|of|new)\b/g;

export function Coloured({ line }) {
  const out = [];
  let last = 0;
  for (const match of line.matchAll(TOKEN)) {
    out.push(line.slice(last, match.index));
    last = match.index + match[0].length;
    const kind = match[1] ? 'string' : match[2] ? 'comment' : 'keyword';
    out.push(
      <span key={last} className={`tok-${kind}`}>
        {match[0]}
      </span>,
    );
  }
  return [...out, line.slice(last)];
}

// The code in colours, each line a block of its own: marked if it is new, chosen or the one to look at.
export function Listing({ code, step, chosen, opens, over, wrong }) {
  const news = newLines(step, code);
  return code.split('\n').map((line, i) => (
    <span
      key={i}
      className={['line', news[i] && 'new', i === chosen && 'chosen', i === opens && 'opens', i === over && 'over', i + 1 === wrong && 'wrong']
        .filter(Boolean)
        .join(' ')}
    >
      <Coloured line={line} />
      {'\n'}
    </span>
  ));
}
