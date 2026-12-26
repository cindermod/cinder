import { useEffect, useRef, useState } from 'react';
import { titleOf } from './practice.mjs';
import { Face, Icon, Switch } from './PracticeParts';

// The kinds of settings that have a control here (OptionType in Cinder). The others need the real one.
const [STRING, NUMBER, , BOOLEAN, SELECT, SLIDER] = [0, 1, 2, 3, 4, 5];

// A number can be half typed ("2."). It counts once it is one.
function NumberField({ id, value, describedBy, onChange }) {
  const [typed, setTyped] = useState(null);
  return (
    <input
      id={id}
      inputMode="decimal"
      aria-describedby={describedBy}
      value={typed ?? String(value ?? '')}
      maxLength={30}
      onBlur={() => setTyped(null)}
      onChange={({ target }) => {
        setTyped(target.value);
        if (target.value.trim() && Number.isFinite(Number(target.value))) onChange(Number(target.value));
      }}
    />
  );
}

function Setting({ setting, chosen, onChange }) {
  const { key, type, description, options, markers } = setting;
  const value = chosen ?? setting.value;
  const [id, about] = [`pd-set-${key}`, description ? `pd-about-${key}` : undefined];
  const change = (next) => onChange(key, next);
  const words = (
    <div className="pd-set-words">
      <label htmlFor={id}>{titleOf(key)}</label>
      {description && <p id={about}>{description}</p>}
    </div>
  );
  if (type === BOOLEAN)
    return (
      <div className="pd-set pd-set-row">
        {words}
        <Switch id={id} on={value === true} describedBy={about} onChange={change} />
      </div>
    );
  let field = <p className="pd-only">This kind of setting only appears in the real Discord.</p>;
  if (type === STRING)
    field = <input id={id} aria-describedby={about} value={String(value ?? '')} maxLength={300} onChange={({ target }) => change(target.value)} />;
  if (type === NUMBER || type === SLIDER) field = <NumberField id={id} value={value} describedBy={about} onChange={change} />;
  if (type === SLIDER && markers?.length > 1) {
    const [low, high] = [Math.min(...markers), Math.max(...markers)];
    field = (
      <div className="pd-slider">
        <input
          id={id}
          type="range"
          min={low}
          max={high}
          step="any"
          aria-describedby={about}
          value={value ?? low}
          style={{ '--at': `${((value - low) / (high - low)) * 100}%` }}
          onChange={({ target }) => {
            const near = markers.reduce((best, one) => (Math.abs(one - target.value) < Math.abs(best - target.value) ? one : best));
            change(near);
          }}
        />
        <output htmlFor={id}>{value}</output>
      </div>
    );
  }
  if (type === SELECT)
    field = (
      <div className="pd-select">
        <select id={id} aria-describedby={about} value={options.findIndex((option) => option.value === value)} onChange={({ target }) => change(options[target.value].value)}>
          {options.map(({ label }, i) => (
            <option key={i} value={i}>
              {label}
            </option>
          ))}
        </select>
        <Icon name="down" />
      </div>
    );
  return (
    <div className="pd-set">
      {words}
      {field}
    </div>
  );
}

function Details({ plugin, values, onSet, onClose }) {
  const close = useRef(null);
  useEffect(() => close.current.focus({ preventScroll: true }), []);
  const authors = plugin.authors.map(({ name }) => name).filter(Boolean);
  return (
    <div className="pd-shade" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="pd-modal" role="dialog" aria-label={plugin.name}>
        <header>
          <div>
            <h4>{plugin.name}</h4>
            {plugin.description && <p>{plugin.description}</p>}
          </div>
          <button type="button" className="pd-tool" ref={close} aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="pd-modal-body">
          {authors.length > 0 && (
            <section>
              <h5>Authors</h5>
              <p>{authors.join(', ')}</p>
            </section>
          )}
          {plugin.settings.length > 0 && (
            <section>
              <h5>Settings</h5>
              {plugin.settings.map((setting) => (
                <Setting key={setting.key} setting={setting} chosen={values[setting.key]} onChange={onSet} />
              ))}
            </section>
          )}
          {!plugin.settings.length && <p className="pd-only">This plugin has no settings.</p>}
        </div>
      </div>
    </div>
  );
}

const FILTERS = ['All plugins', 'Enabled', 'Disabled', 'With settings'];

// Cinder's page in Discord's settings. `list` holds { id, name, description, authors, settings, on, power }, the reader's own with `mine`.
export default function PracticeSettings({ list, open, ready, onOpen, values, onSet, onClose }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(0);
  const close = useRef(null);
  // The focus starts on the way out, and comes back to the plugin whose settings were open.
  const from = useRef(null);
  useEffect(() => {
    if (!open) (from.current?.isConnected ? from.current : close.current).focus({ preventScroll: true });
  }, [open]);
  const word = query.trim().toLowerCase();
  const shown = list.filter(
    ({ name, description, on, settings }) =>
      `${name} ${description ?? ''}`.toLowerCase().includes(word) && [true, on, !on, settings.length > 0][filter],
  );
  const plugin = list.find(({ id }) => id === open);
  return (
    <div className="pd-settings" role="dialog" aria-label="Settings">
      <div className="pd-settings-page" inert={!!plugin}>
        <div className="pd-settings-side">
          <div className="pd-me">
            <Face who="You" size={32} />
            <b>You</b>
          </div>
          <h4>Cinder Settings</h4>
          <p className="pd-entry" aria-current="page">
            <Icon name="piece" /> Plugins
          </p>
          <small>Discord’s own settings are only available in the real Discord.</small>
        </div>
        <div className="pd-settings-main">
          <header>
            <h3>Plugins</h3>
            <button type="button" className="pd-tool" ref={close} aria-label="Close settings" onClick={onClose}>
              <Icon name="close" />
            </button>
          </header>
          <div className="pd-card">
            <b>Plugin Management</b>
            <p>Press the cog wheel or info icon to get more info on a plugin. Plugins with a cog wheel have settings you can modify!</p>
          </div>
          <h5>Filters</h5>
          <div className="pd-filters">
            <label className="pd-search">
              <Icon name="search" size={18} />
              <input type="search" aria-label="Search for a plugin" placeholder="Search for a plugin..." value={query} onChange={({ target }) => setQuery(target.value)} />
            </label>
            <div className="pd-select">
              <select aria-label="Which plugins" value={filter} onChange={({ target }) => setFilter(Number(target.value))}>
                {FILTERS.map((name, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </div>
          </div>
          <h5>Plugins</h5>
          <div className="pd-grid">
            {shown.map(({ id, name, description, settings, on, power, mine }) => (
              <article className="pd-card" key={id} data-mine={mine || undefined}>
                <div>
                  <b>{name}</b>
                  <button type="button" className="pd-tool" aria-label={`${settings.length ? 'Settings' : 'About'}: ${name}`} onClick={({ currentTarget }) => ((from.current = currentTarget), onOpen(id))}>
                    <Icon name={settings.length ? 'cog' : 'info'} />
                  </button>
                  <Switch on={on} label={name} disabled={mine && !ready} onChange={power} />
                </div>
                {description && <p>{description}</p>}
              </article>
            ))}
          </div>
          {!shown.length && <p className="pd-only">No plugins meet the search criteria.</p>}
        </div>
      </div>
      {plugin && <Details plugin={plugin} values={plugin.mine ? values : {}} onSet={onSet} onClose={() => onOpen(null)} />}
    </div>
  );
}
