/* global NATIVE_NAMES */
// The made-up Discord. This runs in a worker without our origin (frame.mjs): first this file, then Cinder's own
// JavaScript, then the code of the reader. The page asks with { id, type, ... } and gets one answer { id, ... } for each.
import { places } from './source.mjs';

const answer = globalThis.postMessage.bind(globalThis);
const later = globalThis.setTimeout.bind(globalThis);
const settings = new Map();
const waiting = new Map(); // answers that Cinder gives later, for async hooks
let logs = [];
let failure = null; // what the reader's code threw last
let modules = {};
let plugin = null;

const NAMED = new Set(NATIVE_NAMES);
const features = ['core', 'message.send', 'message.cancel', 'http.request', 'http.response', 'gateway.events', 'toast'];
const discord = {
  hostInfo: () =>
    JSON.stringify({ platform: 'windows', features: Object.fromEntries(features.map((name) => [name, 'yes'])) }),
  log: (level, text) => {
    if (logs.length < 20) logs.push([String(level), String(text).slice(0, 300)]);
  },
  now: () => performance.now(),
  pluginEnabled: () => true,
  settingGet: (name, key) => settings.get(`${name}.${key}`),
  settingSet: (name, key, value) => !!settings.set(`${name}.${key}`, value),
  httpDone: (n, body) => {
    waiting.get(n)?.(body);
    waiting.delete(n);
  },
};
for (const name of NAMED) discord[name] ??= () => undefined;
globalThis.__native = discord;

// The code of the reader is one function. How far its lines are from those in the editor depends on the browser.
const FILE = 'your-plugin.js';
const compile = (code) => new Function('__use', '__out', `"use strict"; ${code}\n//# sourceURL=${FILE}`);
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

// Cinder logs a mistake in a hook without its text. Here it is the reader's own, so it is kept on its way.
function watched(definition) {
  for (const [key, value] of Object.entries(definition ?? {})) {
    if (typeof value !== 'function') continue;
    definition[key] = function (...args) {
      try {
        const result = value.apply(this, args);
        result?.catch?.((error) => (failure = described(error)));
        return result;
      } catch (error) {
        failure = described(error);
        throw error;
      }
    };
  }
  return definition;
}

function use(name, wanted) {
  const found = modules[name];
  if (!found) throw Error(`There is no module called "${name}".`);
  const missing = wanted.find((key) => !(key in found));
  if (missing) throw Error(missing === 'default' ? `"${name}" needs { } around what you import.` : `"${name}" has nothing called ${missing}.`);
  if (name !== '@utils/types') return found;
  const define = (definition) => (plugin = found.default(watched(definition)));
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
    run(use, out);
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
    },
  };
}

async function send({ text }) {
  const body = JSON.stringify({ content: text });
  let result = globalThis.__cinder.http('req:POST /channels/:id/messages', '/channels/1/messages', 0, body);
  const pending = result.startsWith('{"pending"') && JSON.parse(result).pending;
  if (pending) result = await new Promise((resolve) => waiting.set(pending, resolve));
  const stopped = result === 'CANCEL';
  return { text: stopped || !result ? text : String(JSON.parse(result).content).slice(0, 4000), stopped };
}

const ways = { load, send, ping: () => ({}) };
async function asked({ data }) {
  let result;
  failure = null;
  try {
    result = await ways[data.type](data);
    if (failure && !result.error) result.error = failure;
  } catch (error) {
    result = { error: described(error) };
  }
  answer({ id: data.id, ...result, logs: logs.splice(0) });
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
    logs = [];
    globalThis.onmessage = asked;
    (function tick() {
      globalThis.__cinder.tick();
      later(tick, 50);
    })();
    answer({ up: true });
  },
};
