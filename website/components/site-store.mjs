// The owner's settings, for all parts of the page. nginx sends them inside the page, so they are there from the start.
import { defaults, publishedSettings } from '../admin/settings.mjs';
import { paint } from './paint.mjs';

// `authors` says if the owner's choices about plugin authors are known: loading, ready or failed.
export const initial = { ...defaults, authors: 'loading' };
export const place = 'site-settings';
let value;
let sent = false;
let revision = -1;
const listeners = new Set();

function known({ settings, revision: incoming }) {
  // A visibility change can start a second request before the first one finishes.
  const next = Number.isSafeInteger(incoming) && incoming >= 0 ? incoming : -1;
  if (next < revision) return value;
  // An older service doesn't know about authors. Then nobody can tell who wants to be left out.
  const authors = settings.pluginAuthors && settings.pluginCredits ? 'ready' : 'failed';
  const snapshot = { ...publishedSettings(settings), authors };
  revision = next;
  return snapshot;
}

/** Changes only when new settings come, so React can compare it. */
export function get() {
  if (!value) {
    try {
      value = known(JSON.parse(document.getElementById(place).textContent));
      sent = true;
    } catch {
      value = initial; // no nginx, or the service didn't answer it
    }
  }
  return value;
}

/** Whether the settings came with the page. */
export const cameWithPage = () => (get(), sent);

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function change(next) {
  value = next;
  paint(value);
  // What comes in later moves into place. What was there from the start doesn't.
  document.documentElement.classList.add('later');
  for (const listener of [...listeners]) listener();
}

export async function refresh() {
  get(); // Read the revision delivered with the page before accepting any response.
  let next;
  try {
    const r = await fetch('/api/site', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw Error();
    next = known(await r.json());
  } catch {
    // Keep the last published settings if the service is unreachable.
    next = { ...get(), authors: get().authors === 'ready' ? 'ready' : 'failed' };
  }
  if (JSON.stringify(next) !== JSON.stringify(get())) change(next);
}
