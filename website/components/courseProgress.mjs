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

// If the browser keeps anything for us. In some private windows it doesn't.
export function canSave() {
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
export const ownOf = ({ own }) =>
  Object.fromEntries(Object.entries(own && typeof own === 'object' ? own : {}).filter(([, value]) => typeof value === 'string'));

// What another tab has just written into a step, or null. `event` is the browser's storage event.
export function fromOtherTab({ key, oldValue, newValue }, level, id) {
  if (key !== KEY) return null;
  const text = progressOf(parse(newValue), level).code[id];
  return text === undefined || text === progressOf(parse(oldValue), level).code[id] ? null : text;
}

export function progressOf(saved, level) {
  const { at, done, code } = saved[level] ?? {};
  return {
    at: typeof at === 'string' ? at : null,
    done: Array.isArray(done) ? done : [],
    code: Object.fromEntries(Object.entries(code ?? {}).filter(([, text]) => typeof text === 'string')),
  };
}

// `change` gets what is saved now, so that another tab's steps stay as they are. `own` is new for all levels.
export function saveProgress(level, change, own) {
  const saved = kept ?? readProgress();
  const now = progressOf(saved, level);
  const next = { ...saved, ...(own && { own }), level, [level]: { ...now, ...(typeof change === 'function' ? change(now) : change) } };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    kept = next;
  }
  return next;
}
