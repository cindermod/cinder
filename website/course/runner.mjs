// The page's side of the frame: ask, and get one answer. Only plain data comes back, and it is only ever shown as text.
import { LIMIT, START, page } from './frame.mjs';

// The reader's code could send something of its own instead of the answer. So only what we know is taken, in the form we expect.
const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');
const list = (value) => (Array.isArray(value) ? value.slice(0, 20) : []);
const value = (one) => (typeof one === 'number' || typeof one === 'boolean' ? one : text(one, 1000));
const KINDS = ['stopped', 'slow', 'memory', 'replaced', 'empty', 'kept', 'syntax', 'threw'];
export function plain(data) {
  const { error, plugin, items } = data;
  const out = {
    logs: list(data.logs).map((entry) => list(entry).map((part) => text(part, 300))),
    toasts: list(data.toasts).map((one) => text(one, 300)),
    looks: list(data.looks).map((one) => ['plain', 'good', 'bad'][one] ?? 'plain'),
    copies: list(data.copies).map((one) => text(one, 4000)),
  };
  if (error)
    out.error = { kind: KINDS.includes(error.kind) ? error.kind : 'threw', text: text(error.text, 300), line: Number.isSafeInteger(error.line) ? error.line : null };
  if (plugin)
    out.plugin = {
      name: text(plugin.name, 200),
      description: text(plugin.description, 500),
      authors: list(plugin.authors).map((author) => ({
        name: text(author?.name, 100),
        id: author?.id == null ? null : text(author.id, 40),
        idKind: text(author?.idKind, 20),
      })),
      settings: list(plugin.settings).map((one) => ({
        key: text(one?.key, 100),
        type: Number.isSafeInteger(one?.type) ? one.type : -1,
        description: text(one?.description, 300),
        value: value(one?.value),
        options: list(one?.options).map((option) => ({ label: text(option?.label, 100), value: value(option?.value) })),
        markers: list(one?.markers).filter(Number.isFinite),
      })),
      menu: plugin.menu === true,
      listens: plugin.listens === true,
    };
  if (items)
    out.items = list(items).map((item) => ({
      id: text(item?.id, 100),
      label: text(item?.label, 200),
      icon: text(item?.icon, 40),
      after: text(item?.after, 40),
      danger: item?.danger === true,
      disabled: item?.disabled === true,
    }));
  if (items) out.hide = list(data.hide).map((id) => text(id, 40));
  if (typeof data.message === 'string') out.id = text(data.message, 40);
  if (typeof data.text === 'string') Object.assign(out, { text: text(data.text, 4000), stopped: data.stopped === true });
  return out;
}

// What a page or a check can ask. The runner of the tests has the same.
export const asks = (ask) => ({
  load: (code, values = {}) => ask('load', { code, values }),
  send: (text, inServer = false) => ask('send', { text, inServer }),
  edit: (message, text, inServer = false) => ask('edit', { message, text, inServer }),
  remove: (message, inServer = false) => ask('remove', { message, inServer }),
  set: (key, value) => ask('set', { key, value }),
  receive: (text, inServer = false) => ask('receive', { text, inServer }),
  menu: (text, inServer = false, who = 'Robin', message) => ask('menu', { text, inServer, who, message }),
  click: (item) => ask('click', { item }),
  power: (on) => ask('power', { on }),
  wait: (ms) => ask('wait', { ms }),
});

const OPENING = 5000; // how long a new frame may take to open
const SECOND = 10000; // and the one after it, for an old phone
const QUICK = 4000; // the first wait after code that was ended: the browser may be stuck, and a new frame helps
const LONGEST = START + 5000;

export function createRunner(engine, { onStopped = () => {}, onLater = () => {} } = {}) {
  let frame, port, opening, opened;
  let ended = false; // code was ended, and none has started since
  let count = 0;
  const waiting = new Map();
  // Makes a frame. Says whether it got as far as running our page: a browser without memory may never do that.
  function open(ms) {
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    frame.title = 'The practice Discord';
    frame.srcdoc = page();
    const channel = new MessageChannel();
    port = channel.port1;
    const up = new Promise((resolve) => {
      opened = resolve;
      setTimeout(resolve, ms, false);
    });
    port.onmessage = ({ data }) => {
      if (data.open) return opened(true);
      if (data.later) return onLater(plain(data));
      waiting.get(data.id)?.(data.within ? data : plain(data));
      const alone = data.id === undefined; // ended while nobody asked; in an answer, "stopped" is about a message
      // Code that was ended can leave a browser process behind that is full or stuck. The next code gets a new frame.
      if (alone || ['stopped', 'slow'].includes(data.error?.kind)) {
        ended = true;
        close();
      }
      if (alone) onStopped();
    };
    // It has no origin that could be named here. What goes in is our own file and what the reader typed.
    frame.onload = ({ target }) => target.contentWindow.postMessage(engine, '*', [channel.port2]);
    document.body.append(frame);
    return up;
  }
  // The frame that is there, or a new one. If a new one doesn't open, there is one more try.
  function ready() {
    if (frame) return opening;
    const tried = open(OPENING);
    const first = frame;
    return (opening = tried.then((ok) => {
      if (ok || frame !== first) return ok;
      frame.remove();
      port.close();
      const second = open(SECOND);
      const mine = frame;
      return second.then((ok) => {
        if (!ok && frame === mine) close();
        return ok;
      });
    }));
  }
  function close() {
    frame?.remove();
    port?.close();
    opened?.(false);
    frame = null;
    for (const resolve of waiting.values()) resolve({ error: { kind: 'replaced' } });
  }
  // Asks a frame that is open. It says that it got the question, and how long its answer can take. If it says nothing,
  // it is gone: the browser ends one that used too much memory, and tells nobody.
  function askNow(type, more) {
    const id = ++count;
    const mine = frame;
    return new Promise((resolve) => {
      let timer;
      const limit = (ms, kind) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          resolve({ error: { kind } });
          ended = true;
          if (frame === mine) close();
        }, ms);
      };
      waiting.set(id, (data) => {
        if (data.within !== undefined) {
          if (Number.isFinite(data.within) && data.within > 0 && data.within <= LONGEST) limit(data.within, data.kind === 'slow' ? 'slow' : 'stopped');
          return;
        }
        clearTimeout(timer);
        waiting.delete(id);
        resolve(data);
      });
      limit(LIMIT + 500, 'memory');
      port.postMessage({ id, type, ...more });
    });
  }
  async function ask(type, more) {
    for (let last = type !== 'load'; ; last = true) {
      if (!(await ready())) return { error: { kind: 'slow' } };
      if (!frame) return { error: { kind: 'replaced' } };
      const start = ended && !last ? QUICK : START;
      const answer = await askNow(type, type === 'load' ? { ...more, start } : more);
      if (type === 'load' && !['stopped', 'slow', 'memory'].includes(answer.error?.kind)) ended = false;
      // New code can go into a new frame. For anything else the code would have to be loaded first.
      if (last || !['memory', 'slow'].includes(answer.error?.kind)) return answer;
    }
  }
  return { ...asks(ask), close };
}
