import Demo from './Demo';
import Opens from './Opens';
import { PluginLink, Shown } from './Hidden';
import MenuPiece from './MenuPiece';
import Message from './Message';
import Switches from './Switches';

// Examples that need a check on Windows first. Set one to false, and its text, picture and link are gone.
const oneColour: boolean = true; // ClientTheme: one colour for Discord
const earlierVersions: boolean = true; // MessageLogger: what an edited message said before

function Deleted() {
  return (
    <Demo seconds={11} className="chat deleted-demo">
      <p className="channel-name"># kitchen</p>
      <div className="log">
        <Message who="Ada" time="17:40">
          Who left the oven on?
        </Message>
        <Message who="Sam" time="17:41">
          Me. It’s off now.
        </Message>
        <Message who="Ada" time="17:52">
          Thanks! Do we have milk?
        </Message>
        <Message who="Sam" time="17:53">
          Two bottles, and butter.
        </Message>
        <Message who="Ada" time="18:02">
          What are you two planning?
        </Message>
        <Opens className="comes-1">
          <Message who="Sam" time="18:03" className="gone">
            <span className="sr">Deleted message: </span>The cake is for Ada. Don’t tell her!
          </Message>
        </Opens>
        <Opens className="comes-2">
          <Message who="Sam" time="18:04" className="again">
            {earlierVersions && (
              <Opens className="before">
                <span className="sr">Before: </span>Nothing! Come at 7 <small>(edited)</small>
              </Opens>
            )}
            <p className="sent" aria-hidden="true">
              Nothing! Come at 7
            </p>
            <p className="now">
              Nothing! Come at 8, not earlier <small>(edited)</small>
            </p>
          </Message>
        </Opens>
      </div>
      <p className="box">Message #kitchen</p>
    </Demo>
  );
}

const switchPlugins = ['ShowMeYourName', 'CharacterCounter', 'SendTimestamps'];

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

export default function Features() {
  return (
    <section className="rail features" id="features">
      <h2>What you get</h2>
      <p className="lead">
        Features that Discord leaves out. Pick the ones you like.
        <small>The examples are recreated here, not screenshots.</small>
      </p>
      <Shown plugins={['MessageLogger']}>
        <article>
          <div>
            <h3>Deleted messages stay</h3>
            <p>
              A deleted message stays in the chat, in red.
              {earlierVersions && ' An edited one shows its earlier text in grey, above the new one.'} Cinder forgets
              all of it when you close Discord, unless you choose to save it.
            </p>
            <PluginLink name="MessageLogger" />
          </div>
          <Deleted />
        </article>
      </Shown>
      <article>
        <div>
          <h3>Themes in your colours</h3>
          <p>
            Load a theme file and Discord’s colours follow
            {oneColour && <Shown plugins={['ClientTheme']}>, or pick one colour</Shown>}. Click a colour to try it.
          </p>
          <a className="textlink" href="/install#themes">
            Theme files
          </a>
          {oneColour && <PluginLink name="ClientTheme" />}
        </div>
        <Themes />
      </article>
      <MenuPiece />
      <Shown plugins={switchPlugins}>
        <article>
          <div>
            <h3>Only what you turn on</h3>
            <p>
              Every plugin you can choose has its own switch, right inside Discord’s settings. Go ahead and try these
              switches. Three always run: Settings, Updater and NoTrack.
            </p>
            <a className="textlink" href="/library">
              All plugins
            </a>
          </div>
          <Switches />
        </article>
      </Shown>
    </section>
  );
}
