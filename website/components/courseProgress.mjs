// The reader's progress and code. They stay in this browser and are never sent.
const KEY = 'cinder-course';

export function readProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
  } catch {
    // Nothing saved, or the browser doesn't allow it. Then the course starts from the beginning.
  }
  return {};
}

export function progressOf(saved, level) {
  const { at, done, code } = saved[level] ?? {};
  return {
    at: typeof at === 'string' ? at : null,
    done: Array.isArray(done) ? done : [],
    code: Object.fromEntries(Object.entries(code ?? {}).filter(([, text]) => typeof text === 'string')),
  };
}

export function saveProgress(level, change) {
  const saved = readProgress();
  const next = { ...saved, level, [level]: { ...progressOf(saved, level), ...change } };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // The course works without it.
  }
  return next;
}
