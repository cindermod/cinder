// The reader's progress and code. They stay in this browser and are never sent.
const KEY = 'cinder-course';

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
  try {
    return parse(localStorage.getItem(KEY));
  } catch {
    return {}; // The browser doesn't allow it.
  }
}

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

// `change` gets what is saved now, so that another tab's steps stay as they are.
export function saveProgress(level, change) {
  const saved = readProgress();
  const now = progressOf(saved, level);
  const next = { ...saved, level, [level]: { ...now, ...(typeof change === 'function' ? change(now) : change) } };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // The course works without it.
  }
  return next;
}
