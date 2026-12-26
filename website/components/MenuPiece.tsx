'use client';
import Demo from './Demo';
import { PluginLink, useShown } from './Hidden';
import Message from './Message';
import Opens from './Opens';
import Pointer from './Pointer';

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
  // The first menu belongs to the message that gets translated, and is only there while the example moves.
  const menu = (picked = '') => (
    <ul className={'menu' + (picked && ' used')} aria-hidden={picked ? true : undefined}>
      <li>Reply</li>
      <li>Copy Text</li>
      {list.map(([name, label]) => (
        <li key={name} className={'from-cinder' + (name === picked ? ' picked' : '')}>
          {label}
        </li>
      ))}
    </ul>
  );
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
      <Demo seconds={10} className="chat menu-demo">
        <p className="channel-name"># plans</p>
        <div className="log">
          <Message who="Sam" time="09:28">
            Good morning!
          </Message>
          <Message who="Ada" time="09:30">
            Morning! Did you sleep well?
          </Message>
          <Message who="Sam" time="09:31">
            Like a log. What’s the plan?
          </Message>
          <Message who="Ada" time="09:41">
            {translate ? (
              <>
                <span lang="de">Treffen wir uns am See?</span>
                <i className="spot"></i>
                <Opens className="translated">
                  Shall we meet at the lake? <small>translated from German</small>
                </Opens>
                {menu('Translate')}
              </>
            ) : (
              'Shall we meet at the lake?'
            )}
          </Message>
          <Message who="Sam" time="09:42" className="asked">
            Yes! I’ll bring the tea.
            <i className="spot"></i>
            {menu()}
          </Message>
          <Message who="Ada" time="09:43">
            Perfect!
          </Message>
        </div>
        <p className="box">Message #plans</p>
        {translate && <Pointer targets={['.spot', '.picked', '.asked .spot']} />}
      </Demo>
    </article>
  );
}
