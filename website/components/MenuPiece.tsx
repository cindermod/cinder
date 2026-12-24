'use client';
import Demo from './Demo';
import { PluginLink, useShown } from './Hidden';
import Message from './Message';

const entries = [
  ['Translate', 'Translate', 'translate it'],
  ['HideMedia', 'Hide Media', 'hide its pictures'],
  ['ViewRaw', 'View Raw', 'copy its raw text'],
];

export default function MenuPiece() {
  const shown = useShown();
  const list = entries.filter(([name]) => shown(name));
  if (!list.length) return null;
  const translate = shown('Translate');
  const things = list.map(([, , text]) => text);
  const last = things.pop();
  return (
    <article>
      <div>
        <h3>More in every menu</h3>
        <p>
          Right-click a message to {things.length ? things.join(', ') + ' or ' + last : last}.
          {translate &&
            ' To translate, the plugin sends that one message to Google, DeepL or Kagi. You choose which, but when your DeepL limit is reached, Google translates it.'}
        </p>
        {list.map(([name]) => (
          <PluginLink key={name} name={name} />
        ))}
      </div>
      <Demo seconds={6} className="chat menu-demo">
        <Message who="Ada" time="09:41">
          {translate ? (
            <>
              <span lang="de">Treffen wir uns am See?</span>
              <p className="translated">
                Shall we meet at the lake? <small>translated from German</small>
              </p>
            </>
          ) : (
            'Shall we meet at the lake?'
          )}
        </Message>
        <ul className="menu">
          <li>Reply</li>
          <li>Copy Text</li>
          {list.map(([name, label]) => (
            <li key={name} className={'from-cinder' + (name === 'Translate' ? ' picked' : '')}>
              {label}
            </li>
          ))}
        </ul>
        <Message who="Sam" time="09:42">
          Yes! I bring the tea.
        </Message>
      </Demo>
    </article>
  );
}
