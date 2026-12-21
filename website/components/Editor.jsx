'use client';
import { useEffect, useState } from 'react';
import { pages } from '../admin/settings.mjs';
import { channels, devices, systems, published } from './map-status.mjs';

const sections = ['Overview', 'Builds & maps', 'Pages', 'Plugins', 'History'];
function Switch({ label, checked, change }) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
      {label}
    </label>
  );
}
function Field({ label, value, onChange, limit = 100, placeholder = '', area = false }) {
  const Control = area ? 'textarea' : 'input';
  return (
    <label className="field">
      {label}
      <Control
        value={value || ''}
        maxLength={limit}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export default function Editor({ plugins }) {
  const [user, setUser] = useState(null),
    [draft, setDraft] = useState(null),
    [panel, select] = useState(sections[0]);
  const [maps, setMaps] = useState(null),
    [query, search] = useState(''),
    [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false);
  const [page, edit] = useState('home');
  const dirty = !!user && JSON.stringify(user.settings) !== JSON.stringify(draft);
  function load(value) {
    setUser(value);
    setDraft(value.settings);
  }
  useEffect(() => {
    const error = new URLSearchParams(location.search).get('error');
    if (error)
      setStatus(
        {
          denied: 'Only the site owner can sign in.',
          cancelled: 'Sign-in cancelled.',
          state: 'Sign-in expired. Please try again.',
        }[error] || 'Discord sign-in failed. Please try again.',
      );
    fetch('/api/admin', { cache: 'no-store' })
      .then(async (r) => {
        if (r.status === 401) {
          setUser(false);
          return;
        }
        if (!r.ok) throw Error();
        load(await r.json());
      })
      .catch(() => {
        setUser(false);
        setStatus('The admin service is unavailable. Try again shortly.');
      });
  }, []);
  useEffect(() => {
    if (!user) return;
    let active = true;
    async function refresh() {
      try {
        const r = await fetch('/maps/index.json', { cache: 'no-store' });
        if (!r.ok) throw Error();
        const result = published(await r.json());
        if (active) setMaps([...result]);
      } catch {
        if (active) setMaps(false);
      }
    }
    refresh();
    const timer = setInterval(refresh, 300000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [!!user]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  if (!user)
    return (
      <div className="rail admin auth">
        <img src="/static/spark.svg" width="52" height="52" alt="" />
        <h1>Cinder admin</h1>
        <p>
          {status ||
            (user === null
              ? 'Checking your session…'
              : 'Sign in with the Discord account that owns this site.')}
        </p>
        {user === false && (
          <a className="publish" href="/api/auth/login">
            Sign in with Discord →
          </a>
        )}
      </div>
    );
  async function save(restore, logout = false) {
    if (busy) return;
    if (logout && dirty && !confirm('Discard unpublished edits and sign out?')) return;
    if (
      restore !== undefined &&
      !confirm('Publish revision ' + restore + ' and discard unpublished edits?')
    )
      return;
    setBusy(true);
    setStatus('');
    try {
      const response = await fetch(logout ? '/api/auth/logout' : '/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cinder-CSRF': user.csrf },
        body: JSON.stringify({ revision: user.revision, settings: draft, restore }),
      });
      if (response.status === 401) {
        setUser(false);
        setDraft(null);
        setStatus('Session expired. Sign in again.');
        return;
      }
      if (response.status === 409) {
        setStatus('A newer revision exists. Reload before publishing.');
        return;
      }
      if (!response.ok) throw Error();
      if (logout) {
        setUser(false);
        setDraft(null);
        return;
      }
      const updated = await response.json();
      load(updated);
      setStatus('Published revision ' + updated.revision + '.');
    } catch {
      setStatus('Could not save your changes. Your edits are still here.');
    } finally {
      setBusy(false);
    }
  }
  const update = (field, value) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setStatus('');
  };
  const text = (field, label, limit = 100, area = false) => (
    <Field
      label={label}
      value={draft[field]}
      onChange={(v) => update(field, v)}
      limit={limit}
      area={area}
    />
  );
  const note = (field, id, label, placeholder = '') => (
    <Field
      label={label}
      placeholder={placeholder}
      value={draft[field][id]}
      onChange={(v) => update(field, { ...draft[field], [id]: v })}
      limit={field === 'pageNotes' ? 10000 : 180}
      area={field === 'pageNotes'}
    />
  );
  const toggle = (field, label) => (
    <Switch label={label} checked={draft[field]} change={(v) => update(field, v)} />
  );
  const visible = (field, id, label) => (
    <Switch
      label={label}
      checked={!draft[field].includes(id)}
      change={(v) => update(field, v ? draft[field].filter((x) => x !== id) : [...draft[field], id])}
    />
  );
  const includes = (value) => value.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <div className="rail inner admin">
      <div className="admin-head">
        <div>
          <p className="overline">Cinder · Revision {user.revision}</p>
          <h1>Site settings</h1>
        </div>
        <button onClick={() => save(undefined, true)}>Sign out · {user.username}</button>
      </div>
      <div className="admin-grid">
        <div className="panels">
          {sections.map((s) => (
            <button
              key={s}
              aria-pressed={s === panel}
              onClick={() => {
                select(s);
                search('');
              }}
            >
              {s}
            </button>
          ))}
        </div>
        <fieldset disabled={busy} className="editor">
          <h2>{panel}</h2>
          {panel === 'Overview' && (
            <>
              {text('announcement', 'Site-wide announcement', 500, true)}
              {draft.announcement && <div className="announcement">{draft.announcement}</div>}
              {text('homeTitle', 'Homepage tagline')}
              {text('homeButton', 'Install button')}
              <label className="field">
                Accent colour
                <select value={draft.accent} onChange={(e) => update('accent', e.target.value)}>
                  <option value="peach">Peach</option>
                  <option value="mint">Mint</option>
                  <option value="lavender">Lavender</option>
                </select>
              </label>
              {toggle('showScenery', 'Animate the landscape')}
              {toggle('showPlayground', 'Show the plugin playground')}
            </>
          )}
          {panel === 'Builds & maps' && (
            <>
              <p>
                These controls affect the website. Signed files and installer behavior stay unchanged.
                New maps appear automatically.
              </p>
              {toggle('showMapHistory', 'Show the published map list')}
              <h3>Channels</h3>
              <div className="options">
                {Object.entries(channels).map(([id, name]) => (
                  <div key={id}>{visible('hiddenChannels', id, name)}</div>
                ))}
              </div>
              <h3>Devices</h3>
              <div className="options">
                {devices.map(([id, chip]) => (
                  <div key={id}>
                    {visible('hiddenDevices', id, systems[id.split('/')[0]] + ' · ' + chip)}
                  </div>
                ))}
              </div>
              <h3>Patch maps</h3>
              <Field
                label="Find a map"
                value={query}
                onChange={search}
                placeholder="Channel, device or build"
              />
              {!maps && (
                <p>
                  {maps === null
                    ? 'Checking maps…'
                    : 'Map index unavailable. Existing settings are preserved.'}
                </p>
              )}
              {maps &&
                maps
                  .filter(([id, m]) => includes(id + ' ' + systems[m.platform]))
                  .map(([id, m]) => (
                    <div className="editor-row" key={id}>
                      {visible(
                        'hiddenMaps',
                        id,
                        systems[m.platform] +
                          ' · ' +
                          m.arch +
                          ' · ' +
                          channels[m.channel] +
                          ' · ' +
                          m.build,
                      )}
                      {note('mapNotes', id, 'Display note', 'Optional')}
                    </div>
                  ))}
            </>
          )}
          {panel === 'Pages' && (
            <>
              <label className="field">
                Page
                <select value={page} onChange={(e) => edit(e.target.value)}>
                  {Object.entries(pages).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              {page !== 'home' && visible('hiddenPages', page, 'Show page content')}
              {page !== 'home' && !page.startsWith('dev-') && (
                <>
                  {visible('hiddenNav', page, 'Show in navigation')}
                  {note('titles', page, 'Page heading', pages[page])}
                </>
              )}
              {note(
                'pageNotes',
                page,
                'Page message',
                'Write a notice, instructions or an update. Leave blank to remove.',
              )}
              <p>
                Pausing a page shows the message in place of its content. This controls presentation
                only. Exported content stays public.
              </p>
              <a target="_blank" rel="noopener" href={page === 'home' ? '/' : '/' + page}>
                Open published page ↗
              </a>
            </>
          )}
          {panel === 'Plugins' && (
            <>
              <Field label="Find a plugin" value={query} onChange={search} placeholder="Plugin name" />
              {plugins.filter(includes).map((name) => (
                <div className="editor-row" key={name}>
                  {visible('hiddenPlugins', name, name)}
                  {note('pluginNotes', name, 'Directory description', 'Use the project description')}
                </div>
              ))}
            </>
          )}
          {panel === 'History' && (
            <>
              <p>Restore any of the last 20 published versions. Each restore creates a new revision.</p>
              {!user.history.length && <p>No previous publications yet.</p>}
              {user.history.map((v) => (
                <div className="editor-row" key={v.revision}>
                  <p>
                    Revision {v.revision} ·{' '}
                    {v.at ? new Date(v.at).toLocaleString() : 'Original defaults'}
                  </p>
                  <button onClick={() => save(v.revision)}>Restore revision {v.revision}</button>
                </div>
              ))}
            </>
          )}
        </fieldset>
      </div>
      <div className="save-bar">
        <span role="status">{status || (dirty ? 'Unpublished changes' : 'Up to date')}</span>
        <button
          disabled={!dirty || busy}
          onClick={() => {
            setDraft(user.settings);
            setStatus('');
          }}
        >
          Discard
        </button>
        <button className="publish" disabled={!dirty || busy} onClick={() => save()}>
          {busy ? 'Saving…' : 'Publish changes'}
        </button>
      </div>
    </div>
  );
}
