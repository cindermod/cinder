// The made-up Discord. This runs in a worker without our origin (frame.mjs): first this file, then Cinder's own
// JavaScript, then the code of the reader. The page asks with { id, type, ... } and gets one answer { id, ... } for each.
import { places } from './source.mjs';

const answer = globalThis.postMessage.bind(globalThis);
const later = globalThis.setTimeout.bind(globalThis);
const settings = new Map(); // the plugin's own, by their key
const waiting = new Map(); // answers that Cinder gives later, for async hooks
let logs = [];
let toasts = [];
let copies = [];
let on = true;
let ids = 900000000000000000n;
let failure = null; // what the reader's code threw last
let modules = {};
let plugin = null;

const NAMED = new Set(globalThis.NATIVE_NAMES);
const features = ['core', 'message.send', 'message.cancel', 'http.request', 'http.response', 'gateway.events', 'toast', 'clipboard', 'menu.message'];
const discord = {
  hostInfo: () =>
    JSON.stringify({ platform: 'windows', features: Object.fromEntries(features.map((name) => [name, 'yes'])) }),
  log: (level, text) => {
    if (logs.length < 20) logs.push([String(level), String(text).slice(0, 300)]);
  },
  now: () => performance.now(),
  pluginEnabled: () => on,
  settingGet: (name, key) => (name === plugin?.name ? settings.get(key) : undefined),
  settingSet: (name, key, value) => name === plugin?.name && !!settings.set(key, value),
  toast: (text) => toasts.length < 20 && !!toasts.push(String(text).slice(0, 300)),
  copy: (text) => copies.length < 20 && !!copies.push(String(text).slice(0, 4000)),
  httpDone: (n, body) => {
    waiting.get(n)?.(body);
    waiting.delete(n);
  },
};
for (const name of NAMED) discord[name] ??= () => undefined;
globalThis.__native = discord;

// The code of the reader is one function. How far its lines are from those in the editor depends on the browser.
const FILE = 'your-plugin.js';
const compile = (code) => new Function('__use', '__out', 'console', `"use strict"; ${code}\n//# sourceURL=${FILE}`);
function lineOf(error) {
  const spot = String(error?.stack).match(/your-plugin\.js:(\d+)/) ?? String(error?.stack).match(/Function:(\d+)/);
  return spot && Number(spot[1]);
}
let shift = 0;
try {
  compile('throw Error()')();
} catch (error) {
  shift = (lineOf(error) ?? 1) - 1;
}
function described(error) {
  const line = lineOf(error);
  const kind = error instanceof SyntaxError && !line ? 'syntax' : 'threw';
  const text = typeof error?.message === 'string' ? error.message : String(error);
  return { kind, name: String(error?.name ?? ''), text: text.slice(0, 300), line: line && line > shift ? line - shift : null };
}

// Cinder reports a mistake in a hook with the error, but keeps its text out of the log. Here it is the reader's own.
let noted; // the console that the reader's code gets
function listen() {
  const { console } = globalThis;
  globalThis.console = {
    ...console,
    error(where, error) {
      if (error instanceof Error) failure ??= described(error);
      return console.error(where, error);
    },
  };
  return console;
}

function use(name, wanted) {
  const found = modules[name];
  if (!found) throw Error(`There is no module called "${name}".`);
  const missing = wanted.find((key) => !(key in found));
  if (missing) throw Error(missing === 'default' ? `"${name}" needs { } around what you import.` : `"${name}" has nothing called ${missing}.`);
  if (name !== '@utils/types') return found;
  const define = (definition) => (plugin = found.default(definition));
  return { ...found, default: define, definePlugin: define };
}

function load({ code, values = {} }) {
  for (const [key, value] of Object.entries(values)) settings.set(key, JSON.stringify(value));
  const text = places(code);
  let run;
  try {
    run = compile(text);
  } catch (error) {
    // Browsers don't say where a typing mistake is. The frame finds out with this text.
    return { error: described(error), source: text };
  }
  const out = {};
  try {
    run(use, out, noted);
  } catch (error) {
    return { error: described(error) };
  }
  if (!plugin) return { error: { kind: 'empty' } };
  if (!('default' in out)) return { error: { kind: 'kept' } };
  globalThis.__cinder.sync();
  if (failure) return { error: failure };
  const authors = [plugin.authors ?? []].flat().slice(0, 20);
  return {
    plugin: {
      name: String(plugin.name).slice(0, 200),
      description: plugin.description == null ? null : String(plugin.description).slice(0, 500),
      authors: authors.map((author) => ({
        name: String(author?.name ?? '').slice(0, 100),
        id: author?.id == null ? null : String(author.id).slice(0, 40),
        idKind: typeof author?.id,
      })),
      settings: options(),
      menu: !!plugin.contextMenus?.message,
      listens: !!plugin.flux || globalThis.__cinder.fluxListeners.get('MESSAGE_CREATE')?.size > booted,
    },
  };
}

// The plugin's settings as Cinder's own page gets them, with what is chosen now.
let booted = 0;
function options() {
  const [about] = JSON.parse(globalThis.__cinder.describe());
  return about.options.slice(0, 20).map(({ key, type, description, options }) => {
    const value = plugin.settings.store[key];
    return { key, type, description, value: typeof value === 'object' ? null : value, options: options ?? [] };
  });
}

function set({ key, value }) {
  settings.set(key, JSON.stringify(value));
  globalThis.__cinder.settingChanged(plugin.name, key);
}

const you = { id: '100000000000000001', username: 'you', global_name: 'You' };
const robin = { id: '100000000000000002', username: 'robin', global_name: 'Robin' };
const happens = (type, d) => globalThis.__cinder.flux(type, JSON.stringify({ op: 0, t: type, d }));
// Channel 1 is a direct message, channel 2 is in server 3. Like messages from the history, none says its server.
const server = { id: '3', name: 'Server', channels: [{ id: '2', type: 0, name: 'general' }], members: [], roles: [] };
const messageOf = (author, content, channel = '1') => ({ id: String(++ids), channel_id: channel, author, content, timestamp: new Date().toISOString() });

function receive({ text }) {
  happens('MESSAGE_CREATE', messageOf(robin, text));
}

function menu({ text, inServer }) {
  const made = plugin && globalThis.__cinder.messageMenu(plugin.name, JSON.stringify(messageOf(robin, text, inServer ? '2' : '1')));
  const items = (made ? JSON.parse(made).add : []).slice(0, 20);
  return { items: items.map(({ id, label, danger, disabled }) => ({ id, label, danger, disabled })) };
}

const click = ({ item }) => globalThis.__cinder.menuAction(plugin.name, item);

function power(request) {
  on = request.on;
  globalThis.__cinder.sync();
}

async function send({ text }) {
  const body = JSON.stringify({ content: text });
  let result = globalThis.__cinder.http('req:POST /channels/:id/messages', '/channels/1/messages', 0, body);
  const pending = result.startsWith('{"pending"') && JSON.parse(result).pending;
  if (pending) result = await new Promise((resolve) => waiting.set(pending, resolve));
  const stopped = result === 'CANCEL';
  const sent = stopped || !result ? text : String(JSON.parse(result).content).slice(0, 4000);
  // Discord tells everybody about a new message, also the one who wrote it.
  if (!stopped) happens('MESSAGE_CREATE', messageOf(you, sent));
  return { text: sent, stopped };
}

const wait = ({ ms }) => new Promise((resolve) => later(resolve, Math.min(ms, 1000)));
const ways = { load, send, set, receive, menu, click, power, wait, ping: () => ({}) };
async function asked({ data }) {
  let result;
  try {
    result = { ...(await ways[data.type](data)) };
    // What is done a moment later, after an await, still belongs to this answer.
    if (data.type !== 'ping') await new Promise((resolve) => later(resolve, 5));
    if (failure && !result.error) result.error = failure;
  } catch (error) {
    result = { error: described(error) };
  }
  failure = null;
  answer({ id: data.id, ...result, logs: logs.splice(0), toasts: toasts.splice(0), copies: copies.splice(0) });
}

globalThis.__course = {
  ready(loaded) {
    modules = loaded;
    // The frame's rules already keep all of this in. Here it only gets a clear answer instead of a strange one.
    const none = () => {
      throw Error('There is no internet in this made-up Discord.');
    };
    globalThis.fetch = async () => none();
    for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts', 'Worker'])
      if (name in globalThis) Object.defineProperty(globalThis, name, { value: none });
    // Cinder's engine has less than a browser (runtime/test/quickjs_env.mjs): a plugin that works here works there.
    globalThis.Intl = { Collator: Intl.Collator };
    for (const name of ['navigator', 'location', 'indexedDB', 'caches']) Object.defineProperty(globalThis, name, { value: undefined });
    noted = listen();
    happens('READY', { user: you, users: [robin], guilds: [server], private_channels: [], session_id: '1' });
    booted = globalThis.__cinder.fluxListeners.get('MESSAGE_CREATE')?.size ?? 0;
    logs = [];
    toasts = [];
    globalThis.onmessage = asked;
    (function tick() {
      globalThis.__cinder.tick();
      later(tick, 50);
    })();
    answer({ up: true });
  },
};
