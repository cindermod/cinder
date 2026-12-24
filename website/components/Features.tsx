import Demo from './Demo';
import Switches from './Switches';

function Message({
  who,
  time,
  className = '',
  children,
}: {
  who: 'Ada' | 'Sam';
  time: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={'message ' + className}>
      <i data-who={who}>{who[0]}</i>
      <p>
        <b>{who}</b>
        <time>{time}</time>
      </p>
      <div>{children}</div>
    </div>
  );
}

function Deleted() {
  return (
    <Demo seconds={8} className="chat deleted-demo">
      <p className="channel-name"># kitchen</p>
      <Message who="Ada" time="18:02">
        What are you two planning?
      </Message>
      <Message who="Sam" time="18:03" className="gone">
        The cake is for Ada. Don’t tell her!
      </Message>
      <Message who="Sam" time="18:04" className="edited">
        <p className="before">
          Nothing! Come at 7 <small>(edited)</small>
        </p>
        Nothing! Come at 8, not earlier <small>(edited)</small>
      </Message>
    </Demo>
  );
}

const looks = [
  ['dark', 'Discord’s own'],
  ['ember', 'Ember'],
  ['lake', 'Lake'],
  ['pine', 'Pine'],
  ['day', 'Day'],
];

function Themes() {
  return (
    <fieldset className="chat theme-demo">
      <legend className="sr">Try a colour</legend>
      <div className="swatches">
        {looks.map(([id, name]) => (
          <label key={id} data-look={id}>
            <input className="sr" type="radio" name="look" value={id} defaultChecked={id === 'ember'} />
            <span>{name}</span>
          </label>
        ))}
      </div>
      <div className="tiny">
        <ul aria-hidden="true">
          <li># lobby</li>
          <li># kitchen</li>
          <li># garden</li>
        </ul>
        <div>
          <Message who="Sam" time="21:10">
            Who turned the lights down?
          </Message>
          <Message who="Ada" time="21:11">
            Me. Much better at night.
          </Message>
          <p className="box">Message #garden</p>
        </div>
      </div>
    </fieldset>
  );
}

function MenuExample() {
  return (
    <Demo seconds={6} className="chat menu-demo">
      <Message who="Ada" time="09:41">
        <span lang="de">Treffen wir uns am See?</span>
        <p className="translated">
          Shall we meet at the lake? <small>translated from German</small>
        </p>
      </Message>
      <ul className="menu">
        <li>Reply</li>
        <li>Copy Text</li>
        <li className="from-cinder">Translate</li>
        <li className="from-cinder">Hide Media</li>
        <li className="from-cinder">View Raw</li>
      </ul>
      <Message who="Sam" time="09:42">
        Yes! I bring the tea.
      </Message>
    </Demo>
  );
}

export { Message };

export default function Features() {
  return (
    <section className="rail features" id="features">
      <h2>What you get</h2>
      <p className="lead">
        The things Discord leaves out. Take the ones you like.
        <small>The examples are recreated here, not screenshots.</small>
      </p>
      <article>
        <div>
          <h3>Deleted messages stay</h3>
          <p>
            Somebody deletes a message? It stays in the chat, in red. Edited ones show what they said before.
            Cinder forgets all of it when you close Discord, unless you choose to save it.
          </p>
          <a className="textlink" href="/library#MessageLogger">
            MessageLogger
          </a>
        </div>
        <Deleted />
      </article>
      <article>
        <div>
          <h3>Your colours</h3>
          <p>
            Load a theme file and Discord’s colours follow, or pick one colour. Try it: click a colour.
          </p>
          <a className="textlink" href="/guide#themes">
            Theme files
          </a>
          <a className="textlink" href="/library#ClientTheme">
            ClientTheme
          </a>
        </div>
        <Themes />
      </article>
      <article>
        <div>
          <h3>More in every menu</h3>
          <p>
            Right-click a message to translate it, hide its pictures or copy its raw text. To translate, the
            plugin sends that one message to Google, DeepL or Kagi, whichever you choose.
          </p>
          <a className="textlink" href="/library#Translate">
            Translate
          </a>
          <a className="textlink" href="/library#HideMedia">
            HideMedia
          </a>
          <a className="textlink" href="/library#ViewRaw">
            ViewRaw
          </a>
        </div>
        <MenuExample />
      </article>
      <article>
        <div>
          <h3>Only what you switch on</h3>
          <p>
            Every plugin has its own switch and its own settings, right inside Discord’s settings. Go ahead,
            these switches work.
          </p>
          <a className="textlink" href="/library">
            All plugins
          </a>
        </div>
        <Switches />
      </article>
    </section>
  );
}
