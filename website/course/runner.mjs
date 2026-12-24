// The page's side of the frame: ask, and get one answer. Only plain data comes back, and it is only ever shown as text.
import { page } from './frame.mjs';

// The reader's code could send something of its own instead of the answer. So only what we know is taken, in the form we expect.
const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');
const list = (value) => (Array.isArray(value) ? value.slice(0, 20) : []);
export function plain(data) {
  const { error, plugin } = data;
  const out = { logs: list(data.logs).map((entry) => list(entry).map((part) => text(part, 300))) };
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
    };
  if (typeof data.text === 'string') Object.assign(out, { text: text(data.text, 4000), stopped: data.stopped === true });
  return out;
}

export function createRunner(engine, onStopped = () => {}) {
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
      if (data.stopped) return onStopped();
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
      const timer = setTimeout(() => {
        close();
        resolve({ error: { kind: 'stopped' } });
      }, 20000);
      waiting.set(id, (data) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(data);
      });
      port.postMessage({ id, type, ...more });
    });
  }
  return { load: (code) => ask('load', { code }), send: (text) => ask('send', { text }), close };
}
