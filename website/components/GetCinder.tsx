import Copy from './Copy';
import Demo from './Demo';
import DiscordIcon from './DiscordIcon';
import GetPicker from './GetPicker';
import Platforms from './Platforms';
import Pointer from './Pointer';
import links from './links.json';
import release from './release.json';

const out = (system: string) => release.released && release.systems.includes(system);

function Risk() {
  return (
    <p className="fine">
      Client mods are against Discord’s Terms of Service and can put your account at risk.
    </p>
  );
}

function Waiting({ children }: { children: React.ReactNode }) {
  return (
    <>
      <p className="soon">Coming with {release.version}</p>
      <div className="get-text">{children}</div>
      <a className="big-button" href={links.discord}>
        <DiscordIcon />
        Hear about it on our Discord
      </a>
    </>
  );
}

function InstallerWindow() {
  return (
    <div className="installer" aria-hidden="true">
      <p className="titlebar">
        Cinder<span>×</span>
      </p>
      <div className="installer-body">
        <div className="installer-name">
          <img src="/static/spark.svg" alt="" width="24" height="24" />
          <p>
            <b>Cinder</b>Plugins for Discord’s new desktop app
          </p>
        </div>
        <p className="channels">
          Discord<span>Stable</span>
        </p>
        <dl>
          <dt>Discord’s new app</dt>
          <dd>found</dd>
          <dt>Cinder on this PC</dt>
          <dd>
            <span>not installed</span>
            <span>{release.version}</span>
          </dd>
        </dl>
        <div className="installer-buttons">
          <span>Install</span>
          <span>Uninstall</span>
          <span>Start Cinder</span>
        </div>
        <div className="modes">
          <p>
            <i></i>
            <span>
              <b>Replace (suggested):</b> Your usual Discord icon opens Discord with Cinder.
            </span>
          </p>
          <p>
            <i></i>
            <span>
              <b>Alongside:</b> Cinder gets its own icon, and Discord's shortcuts stay as they are.
            </span>
          </p>
        </div>
        <p className="tick">
          <svg viewBox="0 0 16 16">
            <path d="m4 8 3 3 5-6" fill="none" stroke="#fff" strokeWidth="2" />
          </svg>
          Let me in where Discord shows "No Access" (if this version allows it)
        </p>
        <div className="installer-status">
          <p>Cinder needs Discord’s new desktop app. Only some accounts have access.</p>
          <p>
            <span className="track">
              <i></i>
            </span>
            Getting Cinder ready for your Discord…
          </p>
          <p>Cinder is ready. Open Discord as usual.</p>
        </div>
      </div>
      <Pointer
        targets={[
          '.channels span',
          '.installer-buttons span:first-child',
          '.installer-status',
          '.installer-buttons span:last-child',
        ]}
      />
    </div>
  );
}

function State({ works, missing }: { works: string[]; missing: string[] }) {
  return (
    <div className="state">
      <h4>Works today</h4>
      <ul>
        {works.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      <h4>Still missing</h4>
      <ul className="missing">
        {missing.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

export default function GetCinder() {
  return (
    <section className="rail get" id="get" data-released={release.released}>
      <GetPicker>
        <div className="get-heading">
          <h2>Get Cinder</h2>
          <p id="get-hint" role="status"></p>
        </div>
        <p className="needs">
          Cinder needs Discord’s new app, and only some accounts have access to it.{' '}
          <a href="#access">What that means for you</a>
        </p>
        <Platforms prefix="get-" />

        <Demo seconds={10} className="get-panel" id="get-windows" stage=".installer">
          <div className="get-now">
            <h3>Cinder for Windows</h3>
            {out('windows') ? (
              <>
                <p className="get-text">For Windows on a 64-bit PC (x64). No administrator rights needed.</p>
                <a className="big-button" href="/install#windows-primary">
                  Install Cinder
                </a>
                <p className="fine">The guide shows every step. Discord’s new app comes along if you don’t have it.</p>
                <Risk />
                <p className="or">Know PowerShell? Paste this:</p>
                <Copy text={release.powershell} label="Copy the PowerShell command" />
                <p className="fine">
                  Your usual Discord icon opens Discord with Cinder afterwards. If you already have Discord’s new app, there’s
                  also <a href="/install#windows-other">an installer window</a>.
                </p>
              </>
            ) : (
              <Waiting>
                The first public version is for Windows on a 64-bit PC (x64). It isn’t out yet, so there is
                nothing to download today.
              </Waiting>
            )}
          </div>
          <InstallerWindow />
          <ol className="steps">
            <li>
              <h4>Start the install</h4>
              <p>
                The PowerShell command gets Discord’s new app, too. The window shown here is for people who already
                have that app.
              </p>
            </li>
            <li>
              <h4>Wait a moment</h4>
              <p>Cinder prepares its own copy. Discord’s own files stay as they are.</p>
            </li>
            <li>
              <h4>Open Discord</h4>
              <p>Use your usual icon, unless you gave Cinder its own. Pick your plugins in Discord’s settings.</p>
            </li>
          </ol>
        </Demo>

        <div className="get-panel" id="get-mac">
          <div className="get-now">
            <h3>Cinder for Mac</h3>
            <p className="soon">After Windows</p>
            <p className="get-text">
              Cinder already starts on Macs with Apple silicon, but it isn’t ready for everybody yet.
              Intel Macs aren’t supported.
            </p>
            <a className="big-button" href={links.discord}>
              <DiscordIcon />
              Follow along on our Discord
            </a>
          </div>
          <State
            works={['Cinder’s settings', 'Message menus', 'Buttons in the message box']}
            missing={['Themes', 'Plugins that open a window', 'Plugins that change your draft']}
          />
        </div>

        <div className="get-panel" id="get-linux">
          <div className="get-now">
            <h3>Cinder for Linux</h3>
            {out('linux') ? (
              <>
                <p className="get-text">For 64-bit x86. Paste this into a terminal:</p>
                <Copy text={release.shell} label="Copy the terminal command" />
                <Risk />
              </>
            ) : (
              <>
                <p className="soon">After Windows</p>
                <p className="get-text">
                  Cinder already starts on 64-bit Linux (x86-64), but it isn’t ready for everybody yet.
                </p>
                <a className="big-button" href={links.discord}>
                  <DiscordIcon />
                  Follow along on our Discord
                </a>
              </>
            )}
          </div>
          <State
            works={['Cinder’s settings', 'Many plugins', 'Themes']}
            missing={['Plugin entries in menus', 'Slash commands', 'Extras next to messages']}
          />
        </div>
        <p className="get-more">
          <a className="textlink" href="/install">
            The whole install guide
          </a>
          <a className="textlink" href="/builds">
            Which Discord versions fit
          </a>
        </p>
      </GetPicker>
    </section>
  );
}
