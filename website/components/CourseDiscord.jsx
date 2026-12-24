import { useState } from 'react';

// The kinds of settings that have a field here (OptionType in Cinder). The others need the real one.
const [STRING, NUMBER, , BOOLEAN, SELECT, SLIDER] = [0, 1, 2, 3, 4, 5];

function Setting({ setting: { key, type, description, options, value }, chosen, onChange }) {
  const now = chosen ?? value;
  const id = `setting-${key}`;
  let field = <small>This kind of setting only shows in the real Discord.</small>;
  if (type === BOOLEAN) field = <input id={id} type="checkbox" checked={now === true} onChange={(event) => onChange(key, event.target.checked)} />;
  if (type === STRING) field = <input id={id} value={String(now ?? '')} maxLength={300} onChange={(event) => onChange(key, event.target.value)} />;
  if (type === NUMBER || type === SLIDER)
    field = (
      <input
        id={id}
        type="number"
        value={now ?? ''}
        onChange={({ target }) => Number.isFinite(target.valueAsNumber) && onChange(key, target.valueAsNumber)}
      />
    );
  if (type === SELECT)
    field = (
      <select id={id} value={options.findIndex((option) => option.value === now)} onChange={(event) => onChange(key, options[event.target.value].value)}>
        {options.map(({ label }, i) => (
          <option key={i} value={i}>
            {label}
          </option>
        ))}
      </select>
    );
  return (
    <div className={type === BOOLEAN ? 'setting yes-no' : 'setting'}>
      <label htmlFor={id}>{description || key}</label>
      {field}
    </div>
  );
}

function Said({ message: { from, typed, text, stopped, notes = [] }, menu, ready, onMenu, onPick }) {
  const own = from !== 'Robin';
  return (
    <li className={own ? 'own' : undefined}>
      <b>{own ? 'You' : from}</b>
      {stopped ? <p className="not-sent">Not sent. Your plugin stopped “{typed}”.</p> : <p>{text}</p>}
      {own && !stopped && text !== typed && <small>You typed “{typed}”. Your plugin changed it.</small>}
      {notes.map((note, n) => (
        <small key={n}>Your plugin noted: {note}</small>
      ))}
      {onMenu && !stopped && (
        <button type="button" className="quiet" disabled={!ready} aria-expanded={!!menu} onClick={() => onMenu(text)}>
          Menu
        </button>
      )}
      {menu && (
        <ul className="message-menu" aria-label="What your plugin adds to the menu">
          {menu.map(({ id, label, danger, disabled }) => (
            <li key={id}>
              <button type="button" className={danger ? 'danger' : undefined} disabled={!ready || disabled} onClick={() => onPick(id)}>
                {label}
              </button>
            </li>
          ))}
          {!menu.length && <li>Nothing from your plugin for this message.</li>}
        </ul>
      )}
    </li>
  );
}

function Writer({ label, button, text, ready, onText, onSend }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSend(text);
      }}
    >
      <input aria-label={label} placeholder={label} value={text} maxLength={500} onChange={(event) => onText(event.target.value)} />
      <button type="submit" disabled={!ready}>
        {button}
      </button>
    </form>
  );
}

// The made-up Discord: the plugin with its switch and settings, and a chat. Everything the plugin gives is shown as text.
export default function CourseDiscord({ plugin, on, values, chat, notes, draft, ready, act }) {
  const [robin, setRobin] = useState('');
  const [open, setOpen] = useState(null); // whose menu is open, and what is in it
  const author = plugin?.authors.map(({ name }) => name).filter(Boolean).join(', ');
  const messages = [{ from: 'Robin', text: 'Hey! Did you make something?' }, ...chat];
  async function menu(i, text) {
    if (open?.i === i) return setOpen(null);
    const items = await act.menu(text);
    setOpen(items && { i, items });
  }
  return (
    <section className="made-up">
      <h2>The made-up Discord</h2>
      <div className="plugin-card" aria-label="Your plugin in Cinder’s list">
        <div>
          <strong>{plugin?.name || 'Your plugin'}</strong>
          {plugin?.description && <p>{plugin.description}</p>}
          {author && <small>by {author}</small>}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={plugin?.name || 'Your plugin'}
          className="switch"
          disabled={!ready || !plugin}
          onClick={() => (setOpen(null), act.power(!on))}
        />
        {plugin?.settings.map((setting) => (
          <Setting key={setting.key} setting={setting} chosen={values[setting.key]} onChange={act.set} />
        ))}
      </div>
      <ol className="made-up-chat" aria-label="Chat" aria-live="polite">
        {messages.map((message, i) => (
          <Said
            key={i}
            {...{ message, ready }}
            menu={open?.i === i ? open.items : null}
            onMenu={plugin?.menu && on ? (text) => menu(i, text) : null}
            onPick={(id) => (setOpen(null), act.click(id))}
          />
        ))}
      </ol>
      <div className="toasts" role="status">
        {notes.map((note, i) => (
          <p key={i}>{note}</p>
        ))}
      </div>
      <Writer label="Message" button="Send" text={draft} ready={ready} onText={act.draft} onSend={act.send} />
      {plugin?.listens && (
        <Writer
          label="What Robin writes"
          button="Robin sends"
          text={robin}
          ready={ready}
          onText={setRobin}
          onSend={(text) => text.trim() && (act.receive(text), setRobin(''))}
        />
      )}
      <small className="made-up-note">Nothing here goes to Discord or to us. It all happens in your browser.</small>
    </section>
  );
}
