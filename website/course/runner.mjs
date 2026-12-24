// The page's side of the frame: ask, and get one answer. Only plain data comes back, and it is only ever shown as text.
import { LIMIT, page } from './frame.mjs';

// The reader's code could send something of its own instead of the answer. So only what we know is taken, in the form we expect.
const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');
const list = (value) => (Array.isArray(value) ? value.slice(0, 20) : []);
const value = (one) => (typeof one === 'number' || typeof one === 'boolean' ? one : text(one, 1000));
export function plain(data) {
  const { error, plugin, items } = data;
  const out = {
    logs: list(data.logs).map((entry) => list(entry).map((part) => text(part, 300))),
    toasts: list(data.toasts).map((one) => text(one, 300)),
    copies: list(data.copies).map((one) => text(one, 4000)),
  };
  if (error)
    out.error = { kind: text(error.kind, 20), text: text(error.text, 300), line: Number.isSafeInteger(error.line) ? error.line : null };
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
      })),
      menu: plugin.menu === true,
      listens: plugin.listens === true,
    };
  if (items)
    out.items = list(items).map((item) => ({
      id: text(item?.id, 100),
      label: text(item?.label, 200),
      danger: item?.danger === true,
      disabled: item?.disabled === true,
    }));
  if (typeof data.text === 'string') Object.assign(out, { text: text(data.text, 4000), stopped: data.stopped === true });
  return out;
}

// What a page or a check can ask. The runner of the tests has the same.
export const asks = (ask) => ({
  load: (code, values = {}) => ask('load', { code, values }),
  send: (text) => ask('send', { text }),
  set: (key, value) => ask('set', { key, value }),
  receive: (text) => ask('receive', { text }),
  menu: (text, inServer = false) => ask('menu', { text, inServer }),
  click: (item) => ask('click', { item }),
  power: (on) => ask('power', { on }),
  wait: (ms) => ask('wait', { ms }),
});

export function createRunner(engine, { onStopped = () => {}, onLater = () => {} } = {}) {
  let frame, port, up;
  let count = 0;
  const waiting = new Map();
  function open() {
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    frame.title = 'The made-up Discord';
    frame.srcdoc = page();
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = ({ data }) => {
      if (data.id === undefined) return data.later ? onLater(plain(data)) : onStopped();
      waiting.get(data.id)?.(plain(data));
    };
    up = new Promise((resolve) => {
      // It has no origin that could be named here. What goes in is our own file and what the reader typed.
      frame.onload = () => {
        frame.contentWindow.postMessage(engine, '*', [channel.port2]);
        resolve();
      };
    });
    document.body.append(frame);
  }
  function close() {
    frame?.remove();
    port?.close();
    frame = null;
    for (const resolve of waiting.values()) resolve({ error: { kind: 'replaced' } });
  }
  async function ask(type, more) {
    if (!frame) open();
    const id = ++count;
    await up;
    return new Promise((resolve) => {
      // The frame ends a worker that takes too long. This is for one that keeps the frame too busy for that.
      const timer = setTimeout(
        () => {
          resolve({ error: { kind: 'stopped' } });
          close();
        },
        type === 'load' ? 20000 : LIMIT + 500,
      );
      waiting.set(id, (data) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(data);
      });
      port.postMessage({ id, type, ...more });
    });
  }
  return { ...asks(ask), close };
}
