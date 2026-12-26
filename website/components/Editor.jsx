'use client';
import homeButton from './homeButton.mjs';
import { useEffect, useState } from 'react';
import Announcement from './Announcement';
import { pages, notices, publishedSettings, knowsPin, knowsPlanned, plannedIsWrong, settingsFor } from '../admin/settings.mjs';
import VersionHistory from './VersionHistory';
import { Authors, PluginCredits, creditProblems } from './AuthorEditor';
import Statistics from './Statistics';
import MapManager, { useIndex } from './MapManager';
import { channels, devices, systems } from './map-status.mjs';
import PinEditor, { pinProblems } from './PinEditor';
import PlanEditor from './PlanEditor';

const sections = ['Patch maps', 'Builds', 'Announcements', 'Planned', 'Overview', 'Pages', 'Plugins', 'Authors', 'Statistics', 'History'];
function AdminHistory({ draft }) {
  const [data] = useIndex();
  return <VersionHistory data={data} site={draft} admin />;
}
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

export default function Editor({ plugins, planned }) {
  const [user, setUser] = useState(null),
    [draft, setDraft] = useState(null),
    [panel, select] = useState(sections[0]);
  const [query, search] = useState(''),
    [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false);
  const [page, edit] = useState('home');
  const dirty = !!user && JSON.stringify(user.settings) !== JSON.stringify(draft);
  function load(value) {
    const settings = publishedSettings(value.settings);
    setUser({ ...value, settings, saved: value.settings });
    setDraft(settings);
    setStatus('');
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
        body: JSON.stringify({ revision: user.revision, settings: settingsFor(user.saved, draft), restore }),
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
  const text = (field, label, limit = 100, area = false, placeholder = '') => (
    <Field
      label={label}
      value={draft[field]}
      onChange={(v) => update(field, v)}
      limit={limit}
      area={area}
      placeholder={placeholder}
    />
  );
  const note = (field, id, label, placeholder = '') => (
    <Field
      label={label}
      placeholder={placeholder}
      value={draft[field][id]}
      onChange={(v) => {
        const notes = { ...draft[field] };
        if (v) notes[id] = v;
        else delete notes[id];
        update(field, notes);
      }}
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
  const badPin = pinProblems(draft);
  const badPlans = plannedIsWrong(draft.planned);
  const invalid = creditProblems(draft) || badPin || badPlans;
  const includes = (value) => value.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <div className="rail inner admin">
      <div className="admin-head">
        <div>
          <p className="overline">Cinder · Revision {user.revision}</p>
          <h1>Site settings</h1>
        </div>
        <div className="account">
          <div>
            <strong>{user.username}</strong> · Only admin<small>Discord ID {user.ownerId}</small>
          </div>
          <button onClick={() => save(undefined, true)}>Sign out</button>
        </div>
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
          {panel === 'Patch maps' ? (
            <MapManager {...{ draft, update, visible, note }} saved={user.settings} />
          ) : (
            <h2>{panel}</h2>
          )}
          {panel === 'Statistics' && <Statistics />}
          {panel === 'Announcements' && (
            <>
              {toggle('announcementEnabled', 'Show announcement across the site')}
              <div className="notice-types" role="group" aria-label="Announcement type">
                {Object.entries(notices).map(([id, label]) => (
                  <button
                    key={id}
                    data-notice={id}
                    aria-pressed={draft.announcementType === id}
                    onClick={() => update('announcementType', id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {text('announcementTitle', 'Title (optional)')}
              {text('announcement', 'Site-wide announcement', 500, true)}
              <div className="notice-tools">
                <small>{draft.announcement.length} / 500</small>
                <button
                  disabled={!draft.announcement && !draft.announcementTitle}
                  onClick={() => {
                    update('announcement', '');
                    update('announcementTitle', '');
                  }}
                >
                  Clear message
                </button>
              </div>
              <h3>Preview</h3>
              {!draft.announcement.trim() ? (
                <p>Enter a message to show a banner.</p>
              ) : (
                <>
                  {!draft.announcementEnabled && (
                    <p>Paused. Your message will stay saved until you switch it on.</p>
                  )}
                  <Announcement draft={draft} />
                </>
              )}
            </>
          )}
          {panel === 'Planned' &&
            (knowsPlanned(user.saved) ? (
              <PlanEditor built={planned} {...{ draft, update }} />
            ) : (
              <p>The planned list can be changed here once the admin service on the server is updated.</p>
            ))}
          {panel === 'Overview' && (
            <>
              {text('homeTitle', 'Homepage tagline')}
              {text('homeButton', 'Install button', 100, false, homeButton)}
              {knowsPin(user.saved) ? (
                <PinEditor {...{ draft, update }} />
              ) : (
                <p>The status pin can be changed here once the admin service on the server is updated.</p>
              )}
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
          {panel === 'Builds' && (
            <>
              <p>
                These controls affect the website. Signed files and installer behavior stay unchanged.
                New maps appear automatically.
              </p>
              <AdminHistory draft={draft} />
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
              {plugins.filter(([name]) => includes(name)).map(([name, ids]) => (
                <div className="editor-row" key={name}>
                  {visible('hiddenPlugins', name, name)}
                  {note('pluginNotes', name, 'Directory description', 'Use the project description')}
                  <PluginCredits plugin={name} {...{ ids, draft, update }} />
                </div>
              ))}
            </>
          )}
          {panel === 'Authors' && <Authors {...{ plugins, draft, update, query, search }} />}
          {panel === 'History' && (
            <>
              <p>
                Restore any of the last 50 published versions. Each restore creates a new revision. It
                also brings back the author settings of that time, so a hidden name can show again.
              </p>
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
      <div className={dirty || busy || status ? 'save-bar' : 'save-bar idle'}>
        <span role="status">{status || (badPin ? 'Correct the marked pin text first.' : badPlans ? 'Correct the planned list first.' : invalid ? 'Correct the marked names or links first.' : dirty ? 'Unpublished changes' : 'Up to date')}</span>
        <button
          disabled={!dirty || busy}
          onClick={() => {
            setDraft(user.settings);
            setStatus('');
          }}
        >
          Discard
        </button>
        <button className="publish" disabled={!dirty || busy || invalid} onClick={() => save()}>
          {busy ? 'Saving…' : 'Publish changes'}
        </button>
      </div>
    </div>
  );
}
