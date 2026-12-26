'use client';
// What the preview on /docs-themes and the theme builder share: the reader's theme, and everything that can happen to it.
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import data from '../generated/themes.json';
import { withColour, withName } from './themeEdit.mjs';
import { BASES, convert, jsonTrouble, readTheme } from './themeFile.mjs';

export { data };
export const { groups, examples } = data;
export const LIST = groups.flatMap(({ names }) => names);
export const NAMED = Object.fromEntries(LIST.map((one) => [one.name, one]));
export const LABELS = { dark: 'Dark', light: 'Light', midnight: 'Midnight', darker: 'Darker' };
const LIMIT = 4 * 1024 * 1024; // what Cinder reads at most
const FIRST = examples.find(({ file }) => file === 'night-harbour.json');
export const kindOf = (file) => file.split('.').at(-1);
const baseOf = (theme, base) => (theme.over[BASES.indexOf(base)].size ? base : (BASES.find((one, i) => theme.over[i].size) ?? base));
const read = (text, kind) => (text.length > LIMIT ? null : readTheme(text, kind, data));
const works = (theme) => !!theme && !theme.notes.includes('not valid JSON');
const some = (all) => (all.length > 4 ? `${all.slice(0, 4).join(', ')} and ${all.length - 4} more` : all.join(', '));

// What is wrong, in words. The first part is what Cinder's Themes page would say.
function notesOf(theme, text, kind) {
  if (!theme) return ['This text is larger than 4 MB, and Cinder can’t read files that big.'];
  const notes = [];
  if (kind === 'json') {
    const trouble = jsonTrouble(text);
    if (trouble) return [trouble];
  }
  const { wrong, unknown } = theme;
  if (wrong.length) {
    const [name, value] = wrong[0];
    notes.push(`${name}: ${typeof value === 'string' ? `“${value.slice(0, 40)}”` : 'this'} isn’t a colour Cinder can read.${wrong.length > 1 ? ` The same goes for ${some(wrong.slice(1).map(([one]) => one))}.` : ''}`);
  }
  const strange = [...new Set(unknown)];
  if (strange.length) notes.push(`This page doesn’t know ${some(strange)}. Discord has many more names, and Cinder’s Themes page will tell you if it knows ${strange.length > 1 ? 'them' : 'it'}.`);
  const rules = theme.notes.find((note) => note.includes('CSS rule'));
  if (rules) notes.push(`${rules}. Cinder only uses the colours.`);
  if (theme.notes.includes('@import is not supported')) notes.push('@import does nothing. Copy the variables you need into your own file.');
  return notes;
}

// The theme goes from /docs-themes to the builder and back in the storage of this one tab. It isn't in the address, and nothing is
// sent. The browser empties it when the tab is closed.
const PLACE = 'cinder-theme';
function stored() {
  try {
    const { kind, text, base } = JSON.parse(sessionStorage.getItem(PLACE));
    if (['json', 'css'].includes(kind) && typeof text === 'string' && text.length <= LIMIT && BASES.includes(base)) return { kind, text, base };
  } catch {
    // Nothing there, or the browser doesn't allow it.
  }
  return { kind: 'json', text: FIRST.text, base: 'dark' };
}
function store(one) {
  try {
    sessionStorage.setItem(PLACE, JSON.stringify(one));
    return true;
  } catch {
    return false;
  }
}

export function useTheme() {
  const [start] = useState(stored);
  const [now, setNow] = useState({ kind: start.kind, text: start.text });
  const [base, setBase] = useState(start.base);
  const [asked, setAsked] = useState(null); // what would replace the reader's own text: { name, kind, text }
  const [before, setBefore] = useState(null); // what the last example, file or change of the kind replaced
  const [said, setSaid] = useState('');
  const [picked, setPicked] = useState({ name: null, turn: 0 }); // the chosen name. turn counts, so that it can blink again
  const [saved, setSaved] = useState(null); // the text that was copied or downloaded last
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const last = useRef({ tag: null, at: 0 });
  const good = useRef(null);
  const { kind, text } = now;

  const late = useDeferredValue(now);
  const theme = useMemo(() => read(late.text, late.kind), [late]);
  const ok = works(theme);
  if (ok || !good.current) good.current = theme ?? read(FIRST.text, 'json');
  const notes = useMemo(() => notesOf(theme, late.text, late.kind), [theme, late]);
  const own = !examples.some((one) => one.text === text);
  const fileName = `${(ok && theme.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)) || 'my-theme'}.${kind}`;

  // Changes with the same tag that follow each other closely, such as typing, are one step back.
  function step(next, tag = null) {
    if (next.kind === kind && next.text === text) return;
    const again = tag && last.current.tag === tag && Date.now() - last.current.at < 1200;
    last.current = { tag, at: Date.now() };
    if (!again) {
      const all = [...past, now].slice(-100);
      for (let size = all.reduce((sum, one) => sum + one.text.length, 0); size > 2e7 && all.length > 1; ) size -= all.shift().text.length;
      setPast(all);
    }
    setFuture([]);
    setNow({ kind: next.kind, text: next.text });
  }
  function move(from, setFrom, setTo, words) {
    if (!from.length) return;
    last.current = { tag: null, at: 0 };
    setTo((all) => [...all, now]);
    setNow(from.at(-1));
    setFrom(from.slice(0, -1));
    setBefore(null);
    setAsked(null);
    setSaid(words);
  }
  function put(next, words) {
    setBefore(now);
    step(next);
    setAsked(null);
    setSaid(words);
    const found = read(next.text, next.kind);
    if (works(found)) setBase(baseOf(found, base));
  }
  // An example or a file never replaces the reader's own text without a question.
  const offer = (one) => (own && one.text !== text ? setAsked(one) : put(one, `${one.name} is now in the text box.`));
  function change(to) {
    if (to === kind) return;
    // Back to the text that was there, if nothing has changed since.
    if (before?.kind === to && before.made === text) return put(before, `Your earlier .${to} text is back.`);
    const { text: made, whole } = convert(theme, to, data);
    put({ kind: to, text: made }, whole ? `This is the same theme as a .${to} file.` : `This is your theme as a .${to} file, but some of it couldn’t be converted. Please check it.`);
    setBefore({ ...now, made });
  }
  function colour(name, hex) {
    const next = withColour(text, kind, BASES.indexOf(base), name, parseInt(`${hex.slice(1)}ff`, 16), data);
    if (next === null) return setSaid(`Please change ${name} in the text yourself. The colour field can’t find it there.`);
    step({ kind, text: next }, `colour ${name}`);
    setSaid('');
  }
  function add(name, hex) {
    const next = withName(text, kind, BASES.indexOf(base), name, parseInt(`${hex.slice(1)}ff`, 16), data);
    if (next === null) return setSaid(`Please write ${name} into the text yourself. It couldn’t be added there.`), false;
    step({ kind, text: next });
    const shows = Object.hasOwn(NAMED, name);
    if (shows) choose(name);
    const older = !shows && Object.hasOwn(data.aliases, name) && !Object.hasOwn(data.tokens, name);
    setSaid(`${name} is in your theme. ${shows ? 'It has a field of its own, too.' : older ? `It’s an older name for ${data.aliases[name].join(', ')}.` : 'The preview can’t show it, because this page doesn’t know that name.'}`);
    return true;
  }
  async function open(file) {
    const end = /\.(json|css)$/i.exec(file.name)?.[1].toLowerCase();
    if (!end) return setSaid('Please choose a .json or .css file.');
    if (file.size > LIMIT) return setSaid('This file is larger than 4 MB, and Cinder can’t read files that big.');
    try {
      offer({ name: file.name, kind: end, text: (await file.text()).replace(/\r\n?/g, '\n') });
    } catch {
      setSaid('Your browser couldn’t read this file. Please try again.');
    }
  }
  // The blinking takes 2.4 seconds and never starts again before its end.
  const since = useRef({ name: null, at: 0 });
  const choose = useCallback((name) => {
    if (since.current.name === name && performance.now() - since.current.at < 2500) return;
    since.current = { name, at: performance.now() };
    setPicked(({ turn }) => ({ name, turn: turn + 1 }));
  }, []);
  // The file is made here in the browser. Nothing is fetched or sent.
  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/css' }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    setSaved(text);
    setSaid(`${fileName} is in your downloads.`);
  }
  const copy = (field) =>
    (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
      () => (setSaved(text), setSaid('Copied.')),
      () => {
        field?.select();
        setSaid(field ? 'Your browser didn’t allow copying. The text is selected, so you can copy it yourself.' : 'Your browser didn’t allow copying. Open the text and copy it there.');
      },
    );

  // The browser asks before the reader's own text is lost. Another page of this site doesn't lose it: the tab still has it.
  const risk = own && saved !== text;
  const state = useRef({});
  useEffect(() => {
    const wait = setTimeout(() => (state.current.kept = store({ kind, text, base })), 300);
    state.current = { risk, kept: false, one: { kind, text, base }, inside: false };
    return () => clearTimeout(wait);
  }, [kind, text, base, risk]);
  useEffect(() => {
    const keep = () => (state.current.kept = store(state.current.one));
    const click = (event) => {
      const link = event.target.closest?.('a[href]');
      if (!link || link.origin !== location.origin || link.hasAttribute('download')) return;
      state.current.inside = true;
      setTimeout(() => (state.current.inside = false), 1000);
    };
    const leave = (event) => {
      if (keep() && state.current.inside) return;
      if (state.current.risk) event.preventDefault();
    };
    document.addEventListener('click', click);
    window.addEventListener('beforeunload', leave);
    return () => {
      keep();
      document.removeEventListener('click', click);
      window.removeEventListener('beforeunload', leave);
    };
  }, []);

  return {
    kind, text, base, setBase, asked, setAsked, before, said, picked, choose, theme, shown: good.current, notes, works: ok, own, fileName,
    type: (value) => (step({ kind, text: value }, 'typing'), setSaid('')),
    offer, use: (one) => put(one, `${one.name} is now in the text box.`), restore: () => put(before, 'Your earlier text is back.'),
    change, colour, add, open, download, copy,
    undo: past.length ? () => move(past, setPast, setFuture, 'Undone.') : null,
    redo: future.length ? () => move(future, setFuture, setPast, 'Done again.') : null,
  };
}
