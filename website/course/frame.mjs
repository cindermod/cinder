// The page of the sandboxed frame. It has no origin of its own (sandbox without allow-same-origin), so it can't reach our
// cookies, our storage or our pages, and its rules allow no connection at all. A worker inherits those rules. The code
// of the reader only ever runs in that worker, never in this page.
const RULES = "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:";

export const LIMIT = 2000; // how long one answer may take
export const START = 15000; // how long a slow phone may take to read Cinder's own code

function script(LIMIT) {
  const NOTES = { open: undefined, later: undefined, within: undefined };
  let port, engine, worker, clock, beat, now, pinged;
  const blob = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  function reply(result) {
    clearTimeout(clock);
    const id = now?.id;
    now = null;
    // The answer can come from the reader's code. It must not look like one of our own notes to the page.
    if (id !== undefined) port.postMessage({ ...result, id, ...NOTES });
  }
  function stop(kind) {
    clearInterval(beat);
    worker?.terminate();
    worker = null;
    reply({ error: { kind } });
  }
  function limit(ms) {
    clearTimeout(clock);
    clock = setTimeout(() => {
      const quiet = now?.type === 'ping';
      if (quiet) now = null;
      stop(now?.type === 'load' && !now.sent ? 'slow' : 'stopped');
      if (quiet) port.postMessage({ stopped: true });
    }, ms);
  }
  // Says in which line a typing mistake is: a browser tells that only for a file. The file is one function that nobody calls.
  function findLine(source, done) {
    const url = blob('function yours(__use, __out) { "use strict"; ' + source + '\n}');
    const reader = new Worker(url);
    const end = (line) => {
      clearTimeout(timer);
      reader.terminate();
      URL.revokeObjectURL(url);
      done(line);
    };
    const timer = setTimeout(end, 1000, null);
    reader.onerror = (event) => {
      event.preventDefault();
      end(event.lineno || null);
    };
  }
  function start(request) {
    stop('replaced');
    now = request;
    const mine = (worker = new Worker(engine));
    limit(request.start);
    mine.onerror = (event) => event.preventDefault();
    mine.onmessage = ({ data }) => {
      if (mine !== worker || !data) return;
      if (data.up && now && !now.sent) {
        now.sent = true;
        limit(LIMIT);
        port.postMessage({ id: now.id, within: LIMIT + 2000, kind: 'stopped' });
        mine.postMessage(now);
        beat = setInterval(() => {
          if (now) return;
          now = { type: 'ping', id: -1 };
          pinged = true;
          limit(LIMIT);
          mine.postMessage(now);
        }, 1500);
        return;
      }
      if (data.id === -1) {
        if (!pinged) return;
        pinged = false;
        if (now?.type === 'ping') {
          clearTimeout(clock);
          now = null;
        }
        // A timer of the plugin did something while nobody asked.
        if (data.toasts?.length || data.copies?.length || data.error) port.postMessage({ ...data, ...NOTES, id: undefined, later: true });
        return;
      }
      if (data.id !== now?.id) return;
      if (data.source) {
        clearTimeout(clock);
        const asked = now;
        findLine(String(data.source), (line) => {
          if (asked === now) reply({ error: { ...data.error, line } });
        });
      } else reply(data);
    };
  }
  onmessage = (event) => {
    if (port || event.source !== parent) return;
    port = event.ports[0];
    engine = blob(event.data);
    port.postMessage({ open: true });
    port.onmessage = ({ data }) => {
      const loads = data.type === 'load';
      port.postMessage({ id: data.id, within: (loads ? data.start : LIMIT) + 1000, kind: loads ? 'slow' : 'stopped' });
      if (loads) return start(data);
      if (!worker) return port.postMessage({ id: data.id, error: { kind: 'stopped' } });
      if (now && now.type !== 'ping') reply({ error: { kind: 'replaced' } });
      now = data;
      limit(LIMIT);
      worker.postMessage(data);
    };
  };
}

// Built by hand, so that a build step that renames things can't break it.
export const page = () =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${RULES}"><script>(${script})(${LIMIT})</script>`;
