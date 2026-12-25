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
// Up to five different texts for each step. It was one text before, so that is a list of one.
const MOST = 5;
const lists = (all) =>
  Object.fromEntries(
    Object.entries(all && typeof all === 'object' ? all : {})
      .map(([id, some]) => [id, [...new Set([some].flat().filter((one) => typeof one === 'string'))].slice(0, MOST)])
      .filter(([, some]) => some.length),
  );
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
// opened with, and `kept` has, for each step, the last texts of the reader that something else took the place of, the newest first.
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
    kept: lists(kept),
    placed: texts(placed),
  };
}

// The three changes to `kept` and `placed`, for saveProgress. `code` is what stands in the editor now, and `ours` says that
// nobody has written anything in it. Only the reader's texts go into the list, so ours can't push them out.
const isOurs = (now, id, code, ours) => ours || now.placed[id] === code;
// Another text takes its place. `mark`: that text is ours.
export const replaced = (id, code, ours, next, mark) => (now) => ({
  ...(!isOurs(now, id, code, ours) && { kept: { ...now.kept, [id]: [code, ...(now.kept[id] ?? []).filter((one) => one !== code)].slice(0, MOST) } }),
  ...(mark && { placed: { ...now.placed, [id]: next } }),
});
// We change something in it. If it was ours, it stays ours.
export const adapted = (id, code, ours, next) => (now) => (isOurs(now, id, code, ours) ? { placed: { ...now.placed, [id]: next } } : {});
// The reader writes in it, so it is theirs from now on.
export const written = (id, code) => ({ placed }) => (placed[id] === code ? { placed: Object.fromEntries(Object.entries(placed).filter(([one]) => one !== id)) } : {});

// What “Bring my code back” goes through: the reader's texts, and at the end what we put there last.
export function roundOf({ kept, placed }, id) {
  const list = kept[id] ?? [];
  return list.length && placed[id] !== undefined && !list.includes(placed[id]) ? [...list, placed[id]] : list;
}
// The next one of them, and the change that goes with it. Going through them leaves their order alone.
export function nextOf(now, id, code, ours) {
  const change = now.kept[id]?.includes(code) ? {} : replaced(id, code, ours)(now);
  const round = roundOf({ ...now, ...change }, id);
  return { change, text: round[(round.indexOf(code) + 1) % round.length] };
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
