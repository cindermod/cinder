// The reader's progress and code. They stay in this browser and are never sent.
const KEY = 'cinder-course';

// Progress for a browser that keeps nothing: it lasts as long as the page is open.
let kept = null;

function parse(text) {
  try {
    const saved = JSON.parse(text);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
  } catch {
    // Not ours. Then the course starts from the beginning.
  }
  return {};
}

export function readProgress() {
  if (kept) return kept;
  try {
    return parse(localStorage.getItem(KEY));
  } catch {
    return {}; // The browser doesn't allow it.
  }
}

// If the browser keeps what we give it. In some private windows it doesn't, and later on its storage can be full.
export function canSave() {
  if (kept) return false;
  try {
    localStorage.setItem(`${KEY}-test`, '1');
    localStorage.removeItem(`${KEY}-test`);
    return true;
  } catch {
    return false;
  }
}

// What the reader decided about their plugin: its name, its sentence, the author, and what it should do. Every step of
// every level uses it.
const texts = (all) => Object.fromEntries(Object.entries(all && typeof all === 'object' ? all : {}).filter(([, value]) => typeof value === 'string'));
export const ownOf = ({ own }) => texts(own);

// What another tab has just written into the code of a step, or null. `event` is the browser's storage event.
export function fromOtherTab({ key, oldValue, newValue }, level, { id, aside }) {
  if (key !== KEY) return null;
  const codeOf = (text) => {
    const { project, code } = progressOf(parse(text), level);
    return aside ? code[id] : project;
  };
  const text = codeOf(newValue);
  return text === undefined || text === codeOf(oldValue) ? null : text;
}

// One level: where the reader is, what is done, and their code. `project` is the plugin that grows through the steps,
// `reached` names the steps whose lines are in it, and `code` has the plugins of the steps beside it. `before` is what a step
// opened with, and `kept` is what the reader had before our version took its place, for each step.
// `placed` is the code that we put there last. As long as nobody has changed it, it isn't the reader's.
export function progressOf(saved, level) {
  const { at, done, code, project, reached, before, kept, placed } = saved[level] ?? {};
  const list = (value) => (Array.isArray(value) ? value.filter((one) => typeof one === 'string') : undefined);
  return {
    at: typeof at === 'string' ? at : null,
    done: list(done) ?? [],
    code: texts(code),
    ...(typeof project === 'string' && { project, reached: list(reached) ?? [] }),
    before: texts(before),
    kept: texts(kept),
    placed: texts(placed),
  };
}

// `change` gets what is saved now, so that another tab's steps stay as they are. `own` does the same for what all levels share.
export function saveProgress(level, change, own) {
  const saved = kept ?? readProgress();
  const now = progressOf(saved, level);
  const next = { ...saved, ...(own && { own: own(ownOf(saved)) }), level, [level]: { ...now, ...(typeof change === 'function' ? change(now) : change) } };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    kept = null;
  } catch {
    kept = next;
  }
  return next;
}
