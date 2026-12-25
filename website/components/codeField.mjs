// The course's code editor: CodeMirror with our colours, our list of names and our explanations. It is loaded on its own, when
// an editor comes into view. Until then, and if that fails, CourseEditor shows a plain text field.
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics } from '@codemirror/lint';
import { Annotation, Compartment, EditorSelection, EditorState, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, gutterLineClass, hoverTooltip, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { addImport } from '../course/edit.mjs';
import { meaning as meaningIn, offers } from '../course/offers.mjs';
import { STEP } from '../course/typing.mjs';
import names from '../generated/course-names.json';

export const meaning = (code, at) => meaningIn(code, at, names);

const colours = HighlightStyle.define([
  { tag: [tags.string, tags.regexp], class: 'tok-string' },
  { tag: tags.comment, class: 'tok-comment' },
  { tag: [tags.keyword, tags.bool, tags.null], class: 'tok-keyword' },
  { tag: tags.number, class: 'tok-number' },
  { tag: tags.function(tags.propertyName), class: 'tok-call' },
  { tag: tags.function(tags.variableName), class: 'tok-call' },
]);

// The marks of whole lines: { new: [3, 4], chosen: [3], ... } with lines counted from 0.
const setMarks = StateEffect.define();
class LineClass extends GutterMarker {
  constructor(name) {
    super();
    this.elementClass = name;
  }
  eq(other) {
    return other.elementClass === this.elementClass;
  }
}
const marks = StateField.define({
  create: () => ({ lines: Decoration.none, numbers: RangeSet.empty }),
  update(value, { changes, effects, state }) {
    const news = effects.find((effect) => effect.is(setMarks));
    if (!news) return changes.empty ? value : { lines: value.lines.map(changes), numbers: value.numbers.map(changes) };
    const classes = {};
    for (const [name, all] of Object.entries(news.value)) for (const n of all) if (n >= 0 && n < state.doc.lines) (classes[n] ??= []).push(name);
    const each = Object.entries(classes).map(([n, list]) => [state.doc.line(Number(n) + 1).from, list.join(' ')]);
    return {
      lines: Decoration.set(each.map(([from, name]) => Decoration.line({ class: name }).range(from))),
      numbers: RangeSet.of(each.map(([from, name]) => new LineClass(name).range(from))),
    };
  },
  provide: (field) => [EditorView.decorations.from(field, ({ lines }) => lines), gutterLineClass.from(field, ({ numbers }) => numbers)],
});

// What changed between two texts, as one piece.
function difference(before, after) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let end = 0;
  while (end < before.length - from && end < after.length - from && before.at(-1 - end) === after.at(-1 - end)) end++;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

// Puts a name from the list into the code, with what belongs around it, and imports it if it has to be.
function take(item) {
  return (view, _, from, to) => {
    const { state } = view;
    const code = state.doc.toString();
    const rest = code.slice(to);
    const line = state.doc.lineAt(from);
    let [before, after] = item.put.split('|');
    const whole = item.put.replace('|', '');
    if (whole !== item.name && /^\s*[:(]/.test(rest)) [before, after] = [item.name, ''];
    else if (rest.startsWith(',') && after.endsWith(',')) after = after.slice(0, -1);
    else if (rest.startsWith(',') && !after && before.endsWith(',')) before = before.slice(0, -1);
    const space = `\n${line.text.match(/^\s*/)[0]}`;
    [before, after] = [before, after].map((text) => text.replaceAll('\n', space));
    const changes = [{ from, to, insert: before + after }];
    if (item.module && !/^\s*import\b/.test(line.text) && !new RegExp(`^import\\b[^\\n]*\\b${item.name}\\b`, 'm').test(code)) {
      const added = item.main ? null : addImport(code, item.module, item.name);
      if (added) changes.unshift(difference(code, added));
    }
    const set = state.changes(changes);
    const at = set.mapPos(from, -1) + before.length;
    view.dispatch({ changes: set, selection: EditorSelection.cursor(at), scrollIntoView: true, userEvent: 'input.complete' });
    if (before.endsWith('.')) startCompletion(view);
  };
}
function list(context) {
  const found = offers(context.state.doc.toString(), context.pos, names, context.explicit);
  if (!found) return null;
  return {
    from: found.from,
    filter: false,
    options: found.items.map((item) => ({ label: item.name, displayLabel: item.form, said: item.text, apply: take(item) })),
    getMatch({ displayLabel }) {
      const typed = context.state.sliceDoc(found.from, context.pos);
      const at = displayLabel.toLowerCase().indexOf(typed.toLowerCase());
      return typed && at >= 0 ? [at, at + typed.length] : [];
    },
  };
}
function element(tag, className, ...inside) {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...inside);
  return made;
}
const hover = hoverTooltip((view, pos) => {
  const found = meaning(view.state.doc.toString(), pos);
  return found && { pos: found.from, end: found.to, above: true, create: () => ({ dom: element('div', 'code-word', element('code', '', found.form), element('p', '', found.text)) }) };
});

const hooksOf = new WeakMap();
const outside = Annotation.define(); // the text comes from the page, which knows it already
const about = new Compartment();
const states = new Map(); // what was undone and can be undone, for each step, as long as the page is open

const extensions = [
  marks,
  lineNumbers(),
  history(),
  indentUnit.of(STEP),
  EditorState.tabSize.of(STEP.length),
  javascriptLanguage,
  syntaxHighlighting(colours),
  indentOnInput(),
  bracketMatching(),
  closeBrackets(),
  autocompletion({
    override: [list],
    icons: false,
    addToOptions: [{ position: 90, render: ({ said }) => element('span', 'code-said', said) }],
  }),
  hover,
  // Escape lets Tab go on to the next button, until something else is pressed. With the list open it only closes the list, and
  // this isn't called.
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key === 'Shift' || (event.key === 'Tab' && !event.ctrlKey)) return false;
      const leaving = event.key === 'Escape';
      view.setTabFocusMode(leaving);
      hooksOf.get(view)?.onLeaving(leaving);
      return false;
    },
    blur(_, view) {
      view.setTabFocusMode(false);
      hooksOf.get(view)?.onLeaving(false);
    },
    mousemove({ clientX, clientY }, view) {
      const at = view.posAtCoords({ x: clientX, y: clientY }, false);
      hooksOf.get(view)?.onOver(view.state.doc.lineAt(at).number - 1);
    },
    mouseleave: (_, view) => hooksOf.get(view)?.onOver(-1),
  }),
  // A list that has only just opened takes nothing yet, but it isn't the time to move the line either.
  keymap.of([{ key: 'Tab', run: (view) => acceptCompletion(view) || completionStatus(view.state) === 'active' }, ...closeBracketsKeymap, indentWithTab, ...historyKeymap, ...defaultKeymap]),
  EditorView.theme({}, { dark: true }),
  EditorView.updateListener.of(({ view, state, docChanged, selectionSet, geometryChanged, transactions }) => {
    const hooks = hooksOf.get(view);
    if (hooks && geometryChanged) hooks.onShape();
    if (!hooks || (!docChanged && !selectionSet) || transactions.some((one) => one.annotation(outside))) return;
    const at = state.selection.main.head;
    if (docChanged) hooks.onChange(state.doc.toString());
    hooks.onCaret(state.doc.lineAt(at).number - 1, at, state.doc.toString());
  }),
];

// One editor in `parent`. `key` is the step: its "undo" goes on where it was when the reader comes back.
export function makeField(parent, { key, code, label, describedBy, selection, focus, hooks }) {
  const attributes = EditorView.contentAttributes.of({
    'aria-label': label, 'aria-describedby': describedBy, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', translate: 'no',
  });
  const old = states.get(key);
  const view = new EditorView({ parent, state: old ?? EditorState.create({ doc: code, extensions: [extensions, about.of(attributes)] }) });
  if (old) view.dispatch({ effects: about.reconfigure(attributes) });
  const field = {
    // Text from outside: a building block, our solution, another name. It is one step for "undo".
    setCode(text) {
      const now = view.state.doc.toString();
      if (now !== text) view.dispatch({ changes: difference(now, text), annotations: [isolateHistory.of('full'), outside.of(true)], scrollIntoView: view.hasFocus });
    },
    setMarks: (value) => view.dispatch({ effects: setMarks.of(value) }),
    // A mistake that the course knows, below the words of its line.
    setTrouble(line, message) {
      const all = [];
      if (message && line >= 0 && line < view.state.doc.lines) {
        const { from, to, text } = view.state.doc.line(line + 1);
        const start = from + text.length - text.trimStart().length;
        if (start < to) all.push({ from: start, to: from + text.trimEnd().length, severity: 'error', message });
      }
      view.dispatch(setDiagnostics(view.state, all));
    },
    // Where a line stands, from the upper edge of the editor.
    placeOf(line) {
      const { top, height } = view.lineBlockAt(view.state.doc.line(Math.min(line + 1, view.state.doc.lines)).from);
      return { top: top + view.documentPadding.top, height };
    },
    goTo(at) {
      view.focus();
      view.dispatch({ selection: EditorSelection.cursor(Math.min(at, view.state.doc.length)), scrollIntoView: true });
    },
    destroy() {
      states.set(key, view.state);
      hooksOf.delete(view);
      view.destroy();
    },
  };
  field.setCode(code);
  if (selection) view.dispatch({ selection: EditorSelection.range(...selection) });
  if (focus) view.focus();
  hooksOf.set(view, hooks);
  return field;
}
