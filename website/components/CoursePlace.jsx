'use client';
import { useEffect, useRef } from 'react';
import { getText } from '../course/edit.mjs';
import { Copy } from './CourseText';

export const fileNameOf = (code) => `${getText(code, 'name')?.replace(/[^\w-]/g, '') || 'my-plugin'}.js`;

const SYSTEMS = {
  windows: {
    label: 'Windows',
    folder: '%LOCALAPPDATA%\\Cinder',
    open: ['Press the Windows key and R together.', 'Paste this and press Enter:'],
    quit: 'Close Discord completely: right-click its icon near the clock and choose Quit Discord.',
  },
  mac: {
    label: 'macOS',
    folder: '~/Library/Application Support/Cinder',
    open: ['Open the Finder and choose Go, then Go to Folder.', 'Paste this and press Enter:'],
    quit: 'Close Discord completely: press Command and Q together while it is in front.',
  },
  linux: {
    label: 'Linux',
    folder: '~/.local/share/cinder',
    open: ['Open your file manager and go to its address bar (often Ctrl and L).', 'Paste this and press Enter:'],
    quit: 'Close Discord completely, also its icon in the panel.',
  },
};

// Where the file goes and how it is switched on: only for the reader's own system. The choice also works without JavaScript.
export default function CoursePlace({ code, id }) {
  const file = fileNameOf(code);
  const box = useRef(null);
  useEffect(() => {
    const here = navigator.userAgent;
    const system = /Android|iPhone|iPad/.test(here) ? 'windows' : /Mac/.test(here) ? 'mac' : /Linux|X11/.test(here) ? 'linux' : 'windows';
    box.current.querySelector(`input[value=${system}]`).checked = true;
  }, []);
  return (
    <section className="place" ref={box}>
      <h2>Put it into Discord</h2>
      <p>
        You need <a href="/install">Cinder</a> in your Discord first. Then it takes about two minutes.
      </p>
      <fieldset>
        <legend className="sr">Your system</legend>
        {Object.entries(SYSTEMS).map(([system, { label }]) => (
          <label key={system}>
            <input type="radio" name={`system-${id}`} value={system} defaultChecked={system === 'windows'} />
            {label}
          </label>
        ))}
      </fieldset>
      {Object.entries(SYSTEMS).map(([system, { folder, open, quit }]) => (
        <div key={system} data-system={system}>
          <ol>
            <li>{open[0]}</li>
            <li>
              {open[1]} <Copy text={folder} />
              <small>This is Cinder’s own folder.</small>
            </li>
            <li>
              Open the folder <code>userplugins</code>. If there is none, make a new folder with that name.
            </li>
            <li>
              Put your file <code>{file}</code> in there.
            </li>
            <li>{quit}</li>
            <li>
              Open Discord. Cinder asks “Run {file}?”. Choose <strong>Allow</strong>.
            </li>
            <li>
              Close Discord completely once more and open it. Your plugin is on now.
              <small>You find it on Cinder’s Plugins page in Discord’s settings, with its switch.</small>
            </li>
          </ol>
          <details>
            <summary>If you use Discord PTB or Canary</summary>
            <p>
              They have a folder of their own. In step 3, open <code>ptb</code> or <code>canary</code> first, and then{' '}
              <code>userplugins</code> in there.
            </p>
          </details>
          {system !== 'windows' && (
            <details>
              <summary>If the question looks different</summary>
              <p>It can come as a bar at the top or as a notification. Press Decide there, and then Allow.</p>
            </details>
          )}
        </div>
      ))}
      <details>
        <summary>If you wonder why Cinder asks</summary>
        <p>
          A plugin can read your messages and write in your name, and anybody could have put a file there. This one is yours, so you can
          allow it. “Keep it off” leaves it off.
        </p>
      </details>
      <details>
        <summary>When you change the file later</summary>
        <ol className="todo">
          <li>Cinder asks again, because you only allowed the file as it was. Choose Allow.</li>
          <li>Close Discord completely and open it again.</li>
        </ol>
      </details>
    </section>
  );
}
