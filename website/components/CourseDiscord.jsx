'use client';
import { Fragment, useEffect, useRef, useState } from 'react';
import { answers, emoji, isBig, LONGEST, menuGroups, robinSays, together } from './practice.mjs';
import { Face, Icon, iconOf, MessageText } from './PracticeParts';
import PracticeSettings from './PracticeSettings';
import './practice.css';

const TOAST = 3000; // how long a short message stays, as Vencord's
const HOLD = 500; // how long a finger has to stay for the menu
const MARK = 2500; // how long something that the plugin did is marked
const HANDLES = { You: 'you', Robin: 'robin', Ada: 'ada.l', Sam: 'sam.makes.tea' };
const PLACES = {
  general: { name: 'general', icon: 'hash', hint: 'Message #general' },
  rules: { name: 'rules', icon: 'book' },
  robin: { name: 'Robin', hint: 'Message @Robin' },
};
const MINUTE = 60000;
// What was said before the reader came. The numbers are minutes ago.
const BEFORE = [
  ['general', 'Ada', 34, 'Morning! Did somebody water the plants?'],
  ['general', 'Sam', 33, 'I did. The big one has a new leaf 🌱'],
  ['general', 'Sam', 33, 'It also got a name now: `Fern`'],
  ['general', 'Ada', 31, 'That is the *best* news today'],
  ['general', 'Robin', 2, 'Hey @You! Did you make something?'],
  ['rules', 'Ada', 90, '**1.** Be kind.\n**2.** Try things out. Nothing can break here.'],
  ['robin', 'Robin', 3, 'Hey! Did you make something?'],
];
// Two of Cinder's own plugins, so that the list isn't empty. They do what they do in Discord.
const OTHERS = [
  { id: 'CharacterCounter', name: 'CharacterCounter', description: 'Adds a character counter to the chat input', authors: [], settings: [] },
  { id: 'ShowMeYourName', name: 'ShowMeYourName', description: 'Display usernames next to nicks, or no nicks at all', authors: [], settings: [] },
];
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const nameOf = (entry) => (entry.from === 'Robin' ? 'Robin' : 'You');

export default function CourseDiscord({ plugin, on, values, chat, notes, draft, ready, act }) {
  const [began] = useState(() => Date.now());
  const [known] = useState(() => new WeakMap()); // when and where each message of the course was written
  const going = useRef({ You: { place: 'general' }, Robin: { place: 'general' } }); // the same for the next one
  const [place, setPlace] = useState('general');
  const [changes, setChanges] = useState({}); // by message: what was edited, deleted or put below it
  const [menu, setMenu] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [reply, setReply] = useState(null);
  const [picker, setPicker] = useState(false);
  const [drawer, setDrawer] = useState(null); // 'places' or 'people', where there is no room for them
  const [settings, setSettings] = useState(null); // null: closed, '': the list, else a plugin
  const [others, setOthers] = useState({});
  const [toasts, setToasts] = useState([]);
  const [typing, setTyping] = useState(null);
  const [did, setDid] = useState([]);
  const [robin, setRobin] = useState('');
  const [marked, setMarked] = useState([]); // messages that the plugin has just changed, and 'box' for one that it held back
  const root = useRef(null);
  const log = useRef(null);
  const box = useRef(null);
  const cog = useRef(null);
  const latest = useRef({});
  latest.current = { act, ready };
  const count = useRef(0);

  // ---- the messages
  function about(entry) {
    if (!known.has(entry)) known.set(entry, { id: entry.id || `m${++count.current}`, at: Date.now(), ...going.current[nameOf(entry)] });
    return known.get(entry);
  }
  const messages = [
    ...BEFORE.map(([where, who, ago, text], i) => ({ id: `90000000000000000${i}`, place: where, who, at: began - ago * MINUTE, text })),
    ...chat.filter(({ stopped }) => !stopped).map((entry) => ({ ...about(entry), who: nameOf(entry), text: entry.text })),
  ]
    .map((message) => ({ ...message, ...changes[message.id] }))
    .filter((message) => message.place === place && !message.gone);
  const change = (id, more) => setChanges((old) => ({ ...old, [id]: { ...old[id], ...more } }));
  const dm = place === 'robin';

  // ---- what the plugin did: short messages here, everything below the window
  const toast = (text, mine, look) => {
    const id = ++count.current;
    setToasts((old) => [...old, { id, text, mine, look }].slice(-3));
    setTimeout(() => setToasts((old) => old.filter((one) => one.id !== id)), TOAST);
  };
  const mark = (what) => {
    setMarked((old) => [...old, what]);
    setTimeout(() => setMarked((old) => old.toSpliced(old.indexOf(what), 1)), MARK);
  };
  const tell = (...lines) => setDid((old) => [...old, ...lines.map((line) => ({ ...line, id: ++count.current }))].slice(-30));
  const seen = useRef({ notes: new WeakSet(notes), chat: new WeakSet(chat) });
  const sent = useRef(0);
  useEffect(() => {
    const fresh = chat.filter((entry) => !seen.current.chat.has(entry));
    for (const entry of fresh) {
      seen.current.chat.add(entry);
      if (nameOf(entry) === 'Robin') continue;
      const { typed, text, stopped, notes = [] } = entry;
      if (stopped || text !== typed) mark(stopped ? 'box' : about(entry).id);
      if (stopped) tell({ what: 'Held back', text: typed });
      else if (text !== typed) tell({ what: 'Changed', text: typed, to: text });
      if (notes.length) tell(...notes.map((note) => ({ what: 'Noted', text: note })));
      if (!stopped && answers(++sent.current)) answer(going.current.You.place);
    }
  }, [chat]);
  useEffect(() => {
    for (const note of notes.filter((one) => !seen.current.notes.has(one))) {
      const { kind, text, look } = note;
      seen.current.notes.add(note);
      if (kind === 'toast') toast(text, true, look);
      tell({ what: kind === 'toast' ? 'Showed' : 'Copied', text });
    }
  }, [notes]);

  // ---- Robin
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  function answer(where) {
    clearTimeout(timer.current);
    let tries = 0;
    const say = () => {
      // The plugin may be busy, or the reader is in the middle of a word of code.
      if (!latest.current.ready && ++tries < 20) return void (timer.current = setTimeout(say, 300));
      setTyping(null);
      if (latest.current.ready) robinWrites(robinSays((sent.current - 1) / 2), where);
    };
    timer.current = setTimeout(() => {
      setTyping(where);
      timer.current = setTimeout(say, 1800);
    }, 900);
  }
  function robinWrites(text, where) {
    going.current.Robin = { place: where };
    latest.current.act.receive(text, where !== 'robin');
  }

  // ---- what the reader does
  function send() {
    if (!draft.trim() || !ready) return;
    going.current.You = { place, reply };
    setReply(null);
    act.send(draft, !dm);
  }
  async function edited(message, text) {
    setEditing(null);
    box.current?.focus({ preventScroll: true });
    if (!text.trim()) return setDeleting(message);
    if (text === message.text) return;
    const answer = await act.edit(message.id, text, !dm);
    if (answer.notes.length) tell(...answer.notes.map((note) => ({ what: 'Noted', text: note })));
    if (answer.stopped) return tell({ what: 'Held back', text });
    change(message.id, { text: answer.text, edited: true });
    if (answer.text === text) return;
    mark(message.id);
    tell({ what: 'Changed', text, to: answer.text });
  }
  function remove(message) {
    setDeleting(null);
    change(message.id, { gone: true });
    act.remove(message.id, !dm);
    box.current?.focus({ preventScroll: true });
  }
  function react(message, sign) {
    const now = message.signs ?? [];
    change(message.id, { signs: now.includes(sign) ? now.filter((one) => one !== sign) : [...now, sign] });
  }
  function startReply({ id, who, text }) {
    setReply({ id, who, text });
    box.current?.focus({ preventScroll: true });
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to clipboard');
    } catch {
      toast('Your browser did not let us copy');
    }
  }
  // Discord's menu waits a moment for the plugin's own entries.
  const asked = useRef(0);
  async function openMenu(message, x, y, from) {
    const mine = ++asked.current;
    const { left, top } = root.current.getBoundingClientRect();
    const row = from.closest('li').getBoundingClientRect();
    const spot = { message, x: x - left, y: y - top, above: row.top - top, from };
    const slow = setTimeout(() => mine === asked.current && setMenu(spot), 300);
    const added = plugin && on && ready ? await act.menu(message.text, !dm, message.who, message.id) : {};
    clearTimeout(slow);
    if (mine === asked.current) setMenu({ ...spot, ...added });
  }
  function closeMenu() {
    asked.current++;
    menu?.from?.focus({ preventScroll: true });
    setMenu(null);
  }
  function escape(event) {
    if (event.key !== 'Escape') return;
    const steps = [
      [menu, closeMenu],
      [deleting, () => setDeleting(null)],
      [settings, () => setSettings('')],
      [settings === '', closeSettings],
      [picker, () => (setPicker(false), box.current.focus())],
      [editing, () => (setEditing(null), box.current.focus())],
      [drawer, () => setDrawer(null)],
      [reply, () => setReply(null)],
    ];
    const step = steps.find(([is]) => is);
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    step[1]();
  }
  function closeSettings() {
    setSettings(null);
    setTimeout(() => cog.current?.focus({ preventScroll: true }));
  }

  // The newest message is in view, as long as nobody has scrolled up.
  const atEnd = useRef(true);
  const newest = messages.at(-1)?.id;
  useEffect(() => {
    if (atEnd.current) log.current.scrollTop = log.current.scrollHeight;
  }, [newest, typing, reply, changes]);
  useEffect(() => {
    atEnd.current = true;
    log.current.scrollTop = log.current.scrollHeight;
  }, [place]);

  const go = (where) => (setPlace(where), setDrawer(null), setReply(null), setEditing(null), setMenu(null));
  const here = PLACES[place];
  const list = [
    ...(plugin ? [{ ...plugin, id: 'mine', name: plugin.name || 'Your plugin', on, power: act.power, mine: true }] : []),
    ...OTHERS.map((one) => ({ ...one, on: !!others[one.name], power: (next) => setOthers((old) => ({ ...old, [one.name]: next })) })),
  ];
  const over = settings !== null || !!deleting;
  return (
    <section className="pd-all">
      <h2>The practice Discord</h2>
      <div className="pd" ref={root} role="group" aria-label="The practice Discord" onKeyDown={escape} data-drawer={drawer ?? undefined}>
        <p className="pd-title">Practice Discord</p>
        <div className="pd-inside" inert={over}>
          <nav className="pd-servers" aria-label="Servers">
            <button type="button" aria-label="Direct Messages" aria-current={dm || undefined} onClick={() => go('robin')}>
              <Icon name="chats" size={24} />
            </button>
            <hr />
            <button type="button" aria-label="Plant Club" aria-current={!dm || undefined} onClick={() => dm && go('general')}>
              PC
            </button>
          </nav>
          <div className="pd-side">
            <h3>{dm ? 'Direct Messages' : 'Plant Club'}</h3>
            <nav aria-label={dm ? 'Direct Messages' : 'Channels'}>
              {!dm && <h4>Text Channels</h4>}
              {(dm ? ['robin'] : ['rules', 'general']).map((one) => (
                <button key={one} type="button" className="pd-entry" aria-current={one === place ? 'page' : undefined} onClick={() => go(one)}>
                  {one === 'robin' ? <Face who="Robin" size={32} here /> : <Icon name={PLACES[one].icon} />} {PLACES[one].name}
                </button>
              ))}
            </nav>
          </div>
          <div className="pd-account">
            <Face who="You" size={32} here />
            <p>
              <b>You</b>
              <small>Online</small>
            </p>
            <button type="button" className="pd-tool" ref={cog} aria-label="User Settings" onClick={() => (setDrawer(null), setMenu(null), setSettings(''))}>
              <Icon name="cog" />
            </button>
          </div>
          <div className="pd-main">
            <header>
              <button type="button" className="pd-tool pd-narrow" aria-label="Channels and settings" aria-expanded={drawer === 'places'} onClick={() => setDrawer(drawer === 'places' ? null : 'places')}>
                <Icon name="list" />
              </button>
              {dm ? <Face who="Robin" size={24} here /> : <Icon name={here.icon} size={24} />}
              <h3>{here.name}</h3>
              {!dm && (
                <button type="button" className="pd-tool pd-people-button" aria-label="Member List" aria-expanded={drawer === 'people'} onClick={() => setDrawer(drawer === 'people' ? null : 'people')}>
                  <Icon name="people" />
                </button>
              )}
            </header>
            <Log
              {...{ messages, editing, menu, others, place, began, marked }}
              log={log}
              onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => (atEnd.current = scrollHeight - scrollTop - clientHeight < 60)}
              onLink={() => toast('Links only open in the real Discord')}
              onMenu={openMenu}
              onEdit={setEditing}
              {...{ edited, react, startReply }}
              onStop={() => (setEditing(null), box.current.focus())}
            />
            <div className="pd-foot">
              {reply && (
                <p className="pd-replying">
                  <span>
                    Replying to <b data-who={reply.who}>{reply.who}</b>
                  </span>
                  <button type="button" className="pd-tool" aria-label="Don’t reply" onClick={() => setReply(null)}>
                    <Icon name="close" size={16} />
                  </button>
                </p>
              )}
              {here.hint ? (
                <Composer
                  {...{ box, draft, act, send, picker, setPicker }}
                  hint={here.hint}
                  replying={!!reply}
                  held={marked.includes('box')}
                  ready={ready}
                  counter={others.CharacterCounter}
                  onUp={() => {
                    const last = messages.findLast(({ who }) => who === 'You');
                    if (last) setEditing(last.id);
                    return !!last;
                  }}
                />
              ) : (
                <p className="pd-locked">You do not have permission to send messages in this channel.</p>
              )}
              <p className="pd-typing" role="status">
                {typing === place && (
                  <>
                    <i className="pd-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </i>
                    <b>Robin</b> is typing…
                  </>
                )}
              </p>
            </div>
          </div>
          {!dm && (
            <div className="pd-people" aria-label="Members" role="group">
              <h4>Online — 4</h4>
              <ul>
                {['Ada', 'Robin', 'Sam', 'You'].map((who) => (
                  <li key={who}>
                    <Face who={who} size={32} here />
                    <b data-who={who}>{who}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {drawer && <div className="pd-behind" onClick={() => setDrawer(null)} />}
        </div>
        {menu && (
          <Menu
            {...menu}
            root={root}
            ready={ready}
            onClose={closeMenu}
            does={{
              react: (sign) => react(menu.message, sign),
              reply: () => startReply(menu.message),
              edit: () => setEditing(menu.message.id),
              copy: () => copy(menu.message.text),
              remove: () => setDeleting(menu.message),
              plugin: ({ id, label }) => (tell({ what: 'Clicked', text: label }), act.click(id)),
            }}
          />
        )}
        {settings !== null && (
          <PracticeSettings {...{ list, ready, values }} open={settings} onOpen={(name) => setSettings(name ?? '')} onSet={act.set} onClose={closeSettings} />
        )}
        {deleting && <Deleting message={deleting} onNo={() => setDeleting(null)} onYes={() => remove(deleting)} />}
        <div className="pd-toasts" role="status">
          {toasts.map(({ id, text, mine, look }) => (
            <p key={id} data-mine={mine} data-look={look}>
              {(look === 'good' || look === 'bad') && <Icon name={look === 'good' ? 'tick' : 'alert'} />}
              {text}
            </p>
          ))}
        </div>
      </div>
      <p className="pd-promise">Nothing here goes to Discord or to us. It all happens in your browser.</p>
      <div className="pd-tools">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!robin.trim() || !ready) return;
            robinWrites(robin, place === 'rules' ? 'general' : place);
            if (place === 'rules') go('general');
            setRobin('');
          }}
        >
          <label htmlFor="pd-robin">Let Robin write something</label>
          <div>
            <input id="pd-robin" value={robin} maxLength={500} placeholder="What Robin writes" onChange={({ target }) => setRobin(target.value)} />
            <button type="submit" disabled={!ready}>
              Robin sends
            </button>
          </div>
        </form>
        <div>
          <h3 id="pd-did">What your plugin did</h3>
          <ol aria-labelledby="pd-did" aria-live="polite">
            {did.slice(-6).map(({ id, what, text, to }) => (
              <li key={id}>
                <b>{what}</b> <q>{text}</q>
                {to !== undefined && (
                  <>
                    {' '}
                    to <q>{to}</q>
                  </>
                )}
              </li>
            ))}
          </ol>
          {!did.length && <p>Nothing yet. Send a message, or open the menu of one with a right-click.</p>}
        </div>
      </div>
    </section>
  );
}

// ---- the chat
function Log({ messages, log, editing, menu, others, place, began, marked, onScroll, onLink, onMenu, onEdit, onStop, edited, react, startReply }) {
  // The arrow keys go from message to message, as in Discord. Tab goes to the newest one.
  function walk(event) {
    if (event.target.tagName !== 'LI') return;
    const next = { ArrowUp: event.target.previousElementSibling, ArrowDown: event.target.nextElementSibling }[event.key];
    if (!next?.dataset.id) return;
    event.preventDefault();
    next.focus();
  }
  // On a phone the scroll bar only shows while the chat moves.
  const resting = useRef(null);
  function moved(event) {
    const { currentTarget } = event;
    currentTarget.dataset.moving = '';
    clearTimeout(resting.current);
    resting.current = setTimeout(() => delete currentTarget.dataset.moving, 700);
    onScroll(event);
  }
  return (
    <div className="pd-log" ref={log} role="log" aria-label={`Chat in ${PLACES[place].name}`} onScroll={moved}>
      <ol aria-label="Messages" onKeyDown={walk}>
        <li className="pd-start">
          {place === 'robin' ? (
            <>
              <Face who="Robin" size={64} />
              <h4>Robin</h4>
              <p>This is the beginning of your direct message history with Robin.</p>
            </>
          ) : (
            <>
              <h4>Welcome to #{place}!</h4>
              <p>This is the start of the #{place} channel.</p>
            </>
          )}
        </li>
        <li className="pd-day">
          <span>{new Date(began).toLocaleDateString([], { dateStyle: 'long' })}</span>
        </li>
        {messages.map((message, i) => (
          <Message
            key={message.id}
            {...{ message, others, onLink, onMenu, edited, react, startReply, onStop, onEdit }}
            close={together(messages[i - 1], message)}
            last={i === messages.length - 1}
            editing={editing === message.id}
            chosen={menu?.message.id === message.id}
            marked={marked.includes(message.id)}
          />
        ))}
      </ol>
    </div>
  );
}

function Message({ message, close, last, editing, chosen, marked, others, onLink, onMenu, edited, react, startReply, onEdit, onStop }) {
  const { id, who, at, text, signs = [], reply } = message;
  const own = who === 'You';
  const finger = useRef(null);
  const row = useRef(null);
  const drop = () => clearTimeout(finger.current);
  useEffect(() => drop, []);
  const toMe = /@(you|everyone|here)\b/i.test(text) && !own;
  function keys(event) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const { left, bottom } = event.target.getBoundingClientRect();
    const does = { Enter: () => onMenu(message, left + 72, bottom - 8, row.current), r: () => startReply(message), e: () => own && onEdit(id) }[event.key];
    if (!does) return;
    event.preventDefault();
    does();
  }
  const tools = [
    ...(own ? [['pen', 'Edit', () => onEdit(id)]] : []),
    ['reply', 'Reply', () => startReply(message)],
    ['more', 'More', (event) => {
      const { left, bottom } = event.currentTarget.getBoundingClientRect();
      onMenu(message, left, bottom + 4, event.currentTarget);
    }],
  ];
  return (
    <li
      ref={row}
      data-id={id}
      data-own={own || undefined}
      tabIndex={last ? 0 : -1}
      className={`pd-message${close ? ' close' : ''}${toMe ? ' to-me' : ''}${chosen ? ' chosen' : ''}${marked ? ' pd-marked' : ''}`}
      onKeyDown={keys}
      onContextMenu={(event) => {
        if (event.target.closest('textarea')) return;
        event.preventDefault();
        drop();
        const box = event.currentTarget.getBoundingClientRect();
        onMenu(message, event.clientX || box.left + 72, event.clientY || box.bottom - 8, row.current);
      }}
      onPointerDown={({ pointerType, clientX, clientY }) => {
        drop();
        if (pointerType === 'touch') finger.current = setTimeout(() => onMenu(message, clientX, clientY, row.current), HOLD);
      }}
      onPointerUp={drop}
      onPointerCancel={drop}
      onPointerMove={({ movementX, movementY }) => Math.abs(movementX) + Math.abs(movementY) > 4 && drop()}
    >
      {marked && <small className="pd-by">Changed by your plugin</small>}
      {reply && (
        <p className="pd-reply">
          <Face who={reply.who} size={16} />
          <b data-who={reply.who}>{reply.who}</b>
          <span>{reply.text}</span>
        </p>
      )}
      {close ? <time>{clock(at)}</time> : <Face who={who} />}
      <div className="pd-body">
        <p className={close ? 'pd-head sr' : 'pd-head'}>
          <b data-who={who}>{who}</b>
          {others.ShowMeYourName && <span> {HANDLES[who]}</span>}
          <time>{clock(at)}</time>
        </p>
        {editing ? (
          <Edit text={text} onDone={(next) => edited(message, next)} onStop={onStop} />
        ) : (
          <div className={isBig(text) ? 'pd-text big' : 'pd-text'}>
            <MessageText text={text} onLink={onLink} />
            {message.edited && <small> (edited)</small>}
          </div>
        )}
        {signs.length > 0 && (
          <p className="pd-signs">
            {signs.map((sign) => (
              <button key={sign} type="button" aria-label={`${sign}, 1 reaction, yours. Take it back`} onClick={() => react(message, sign)}>
                {sign} <span>1</span>
              </button>
            ))}
          </p>
        )}
      </div>
      {!editing && (
        <div className="pd-bar" role="group" aria-label="Message actions">
          {['👍', '❤️', '😂'].map((sign) => (
            <button key={sign} type="button" className="pd-tool" aria-label={`React with ${sign}`} onClick={() => react(message, sign)}>
              {sign}
            </button>
          ))}
          {tools.map(([icon, name, does]) => (
            <button key={name} type="button" className="pd-tool" aria-label={name} title={name} onClick={does}>
              <Icon name={icon} />
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

// A text field that is as high as its text.
function grow(field) {
  if (!field) return;
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight}px`;
}
const isDone = (event) => event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing;

function Edit({ text, onDone, onStop }) {
  const [now, setNow] = useState(text);
  const field = useRef(null);
  useEffect(() => {
    field.current.focus({ preventScroll: true });
    field.current.setSelectionRange(text.length, text.length);
    field.current.closest('li').scrollIntoView({ block: 'nearest' });
  }, []);
  useEffect(() => grow(field.current), [now]);
  return (
    <div className="pd-edit">
      <textarea
        ref={field}
        rows={1}
        aria-label="Edit message"
        value={now}
        maxLength={LONGEST}
        onChange={({ target }) => setNow(target.value)}
        onKeyDown={(event) => {
          if (!isDone(event)) return;
          event.preventDefault();
          onDone(now);
        }}
      />
      <small>
        escape to{' '}
        <button type="button" className="pd-link" onClick={onStop}>
          cancel
        </button>{' '}
        • enter to{' '}
        <button type="button" className="pd-link" onClick={() => onDone(now)}>
          save
        </button>
      </small>
    </div>
  );
}

function Composer({ box, draft, hint, act, send, replying, held, ready, counter, picker, setPicker, onUp }) {
  useEffect(() => grow(box.current), [draft]);
  function add(sign) {
    const { selectionStart: from, selectionEnd: to } = box.current;
    act.draft(draft.slice(0, from) + sign + draft.slice(to));
    setPicker(false);
    box.current.focus({ preventScroll: true });
  }
  return (
    <div className={`pd-box${replying ? ' replying' : ''}${held ? ' pd-marked' : ''}`}>
      {held && <small className="pd-by">Held back by your plugin</small>}
      <textarea
        ref={box}
        rows={1}
        aria-label={hint}
        placeholder={hint}
        value={draft}
        maxLength={LONGEST}
        enterKeyHint="send"
        onChange={({ target }) => act.draft(target.value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' && !draft && onUp()) return event.preventDefault();
          if (!isDone(event)) return;
          event.preventDefault();
          send();
        }}
      />
      {counter && (
        <span className="pd-count">
          {draft.length}/{LONGEST}
        </span>
      )}
      <button type="button" className="pd-tool" aria-label="Emoji" aria-expanded={picker} onClick={() => setPicker(!picker)}>
        <Icon name="face" size={24} />
      </button>
      <button type="button" className="pd-tool" aria-label="Send" title="Send" disabled={!ready || !draft.trim()} onClick={() => (send(), box.current.focus({ preventScroll: true }))}>
        <Icon name="send" size={22} />
      </button>
      {picker && (
        <div className="pd-emoji" role="group" aria-label="Emoji">
          {emoji.map(([name, sign]) => (
            <button key={name} type="button" aria-label={name.replaceAll('_', ' ')} title={`:${name}:`} onClick={() => add(sign)}>
              {sign}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- the menu of a message
const NOTHING = [];
function Menu({ message, x, y, above, items = NOTHING, hide = NOTHING, root, ready, does, onClose }) {
  const list = useRef(null);
  const [at, setAt] = useState(null);
  useEffect(() => {
    const { offsetWidth: width, offsetHeight: height } = list.current;
    const { clientWidth, clientHeight } = root.current;
    // Below the pointer if the message box stays free, else above the message, else wherever it fits.
    const free = root.current.querySelector('.pd-foot').offsetTop + root.current.querySelector('.pd-inside').offsetTop;
    const top = y + height <= free ? y : above - height - 4 >= 8 ? above - height - 4 : Math.max(8, clientHeight - height - 8);
    setAt({ left: Math.max(8, Math.min(x, clientWidth - width - 8)), top });
  }, [x, y, items]);
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFresh(false), MARK);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (at && !list.current.contains(document.activeElement)) list.current.querySelector('[role=menuitem]').focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    const away = (event) => !list.current?.contains(event.target) && onClose();
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  });
  function walk(event) {
    const all = [...list.current.querySelectorAll('[role=menuitem]:not(:disabled)')];
    const now = all.indexOf(document.activeElement);
    const next = { ArrowDown: all[(now + 1) % all.length], ArrowUp: all.at(now - 1), Home: all[0], End: all.at(-1) }[event.key];
    if (event.key === 'Tab') onClose();
    if (!next) return;
    event.preventDefault();
    next.focus();
  }
  const own = message.who === 'You';
  const entry = (key, label, run, { icon, danger, disabled, mine } = {}) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`${danger ? 'danger' : ''}${mine && fresh ? ' pd-marked' : ''}` || undefined}
      data-mine={mine}
      title={mine && 'From your plugin'}
      disabled={disabled}
      onPointerMove={({ currentTarget }) => currentTarget.focus({ preventScroll: true })}
      onClick={() => (onClose(), run())}
    >
      <span>{label}</span>
      {icon && <Icon name={icon} size={18} />}
    </button>
  );
  const stock = {
    edit: entry('edit', 'Edit Message', does.edit, { icon: 'pen' }),
    reply: entry('reply', 'Reply', does.reply, { icon: 'reply' }),
    'copy-text': entry('copy', 'Copy Text', does.copy, { icon: 'copy' }),
    delete: entry('delete', 'Delete Message', does.remove, { icon: 'bin', danger: true }),
  };
  return (
    <div className="pd-menu" role="menu" aria-label="Message menu" ref={list} style={at ?? { left: 0, top: 0, visibility: 'hidden' }} onKeyDown={walk} onContextMenu={(event) => event.preventDefault()}>
      <div className="pd-menu-signs">
        {['👍', '❤️', '😂', '🎉'].map((sign) => (
          <button key={sign} type="button" role="menuitem" tabIndex={-1} aria-label={`React with ${sign}`} onClick={() => (onClose(), does.react(sign))}>
            {sign}
          </button>
        ))}
      </div>
      <hr />
      {menuGroups(own, items, hide).map((group, i) => (
        <Fragment key={i}>
          {i > 0 && <hr />}
          {group.map(({ id, item }) =>
            item
              ? entry(`mine-${item.id}`, item.label, () => does.plugin(item), { icon: iconOf(item.icon), danger: item.danger, disabled: item.disabled || !ready, mine: true })
              : stock[id],
          )}
        </Fragment>
      ))}
    </div>
  );
}

function Deleting({ message, onNo, onYes }) {
  const yes = useRef(null);
  useEffect(() => yes.current.focus({ preventScroll: true }), []);
  return (
    <div className="pd-shade" onPointerDown={(event) => event.target === event.currentTarget && onNo()}>
      <div className="pd-modal pd-sure" role="dialog" aria-label="Delete Message">
        <h4>Delete Message</h4>
        <p>Are you sure you want to delete this message?</p>
        <div className="pd-quote">
          <Face who="You" />
          <div>
            <b data-who="You">You</b>
            <p>{message.text}</p>
          </div>
        </div>
        <div className="pd-sure-buttons">
          <button type="button" onClick={onNo}>
            Cancel
          </button>
          <button type="button" className="danger" ref={yes} onClick={onYes}>
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
