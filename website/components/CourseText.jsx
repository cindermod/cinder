import { words } from '../course/course.mjs';

const PARTS = /``\s(.+?)\s``|`([^`]+)`|\[\[([^\]]+)\]\]/g;

// The texts of the course: `code`, and [[word]] for a word that can be tapped. Everything else is shown as it is.
export function Text({ children }) {
  const out = [];
  let last = 0;
  for (const match of children.matchAll(PARTS)) {
    out.push(children.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[3]) {
      const [shown, word = shown] = match[3].split('|');
      out.push(
        <button key={last} type="button" className="word" popoverTarget={`word-${word.replaceAll(' ', '-')}`}>
          {shown}
        </button>,
      );
    } else out.push(<code key={last}>{match[1] ?? match[2]}</code>);
  }
  return [...out, children.slice(last)];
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

function Coloured({ line }) {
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
export function Listing({ code, isNew, chosen, wrong }) {
  return code.split('\n').map((line, i) => (
    <span
      key={i}
      className={['line', line.trim() && isNew(line.trim()) && 'new', i === chosen && 'chosen', i + 1 === wrong && 'wrong']
        .filter(Boolean)
        .join(' ')}
    >
      <Coloured line={line} />
      {'\n'}
    </span>
  ));
}
