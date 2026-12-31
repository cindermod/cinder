import Copy from './Copy';
import Demo from './Demo';
import DiscordIcon from './DiscordIcon';
import GetPicker from './GetPicker';
import HaveApp from './HaveApp';
import Installer from './Installer';
import NotOut, { State } from './NotOut';
import Platforms from './Platforms';
import Pointer from './Pointer';
import PowerShellCommand from './PowerShellCommand';
import links from './links.json';
import release from './release.json';
import { out } from './systems';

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
        Get updates on our Discord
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
        <div className="modes">
          <p>
            <i></i>
            <span>Replace (suggested): Use Cinder for standard Discord shortcuts and Windows startup if enabled.</span>
          </p>
          <p>
            <i></i>
            <span>Alongside: Cinder gets its own icon, and Discord's shortcuts stay as they are.</span>
          </p>
        </div>
        <div className="installer-buttons">
          <span>Install</span>
          <span>Uninstall</span>
          <span>Start Cinder</span>
        </div>
        <p className="tick">
          <svg viewBox="0 0 16 16">
            <path d="m4 8 3 3 5-6" fill="none" stroke="#fff" strokeWidth="2" />
          </svg>
          Let me in where Discord shows "No Access" (if this version allows it)
        </p>
        <div className="installer-status">
          <p>Client mods are against Discord's Terms of Service and can put your account at risk.</p>
          <p>
            <span className="track">
              <i></i>
            </span>
            Setting up Cinder for Discord…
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
          Read <a href="#access">Do I need access to Discord’s new app?</a>
        </p>
        <Platforms prefix="get-" />

        <Demo seconds={10} className="get-panel" id="get-windows" stage=".installer">
          <div className="get-now">
            <h3>Cinder for Windows</h3>
            {out('windows') ? (
              <>
                <p className="get-text">For Windows on a 64-bit PC (x64). No administrator rights needed.</p>
                <HaveApp name="get-app" yes="get-app-yes" no="get-app-no">
                  <div>
                    <Installer />
                    <a className="textlink" href="/install#windows-other">
                      Installer guide, step by step
                    </a>
                  </div>
                  <div>
                    <p>Paste this into PowerShell:</p>
                    <PowerShellCommand />
                    <a className="textlink" href="/install#windows-primary">
                      PowerShell guide, step by step
                    </a>
                  </div>
                </HaveApp>
                <Risk />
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
                Open the installer, or paste the command into PowerShell. The window shown here is the installer.
              </p>
            </li>
            <li>
              <h4>Wait a moment</h4>
              <p>Cinder prepares its own copy. Discord’s own files stay as they are.</p>
            </li>
            <li>
              <h4>Open Discord</h4>
              <p>
                Use your usual icon, unless you gave Cinder its own. Then choose your plugins in Discord’s settings.
              </p>
            </li>
          </ol>
        </Demo>

        <div className="get-panel" id="get-mac">
          {out('mac') ? (
            <>
              <div className="get-now">
                <h3>Cinder for Mac</h3>
                <p className="get-text">For Macs with Apple silicon.</p>
                <a className="big-button" href="/install#mac-primary">
                  Install Cinder
                </a>
                <Risk />
              </div>
              <State system="mac" />
            </>
          ) : (
            <NotOut system="mac" />
          )}
        </div>

        <div className="get-panel" id="get-linux">
          {out('linux') ? (
            <>
              <div className="get-now">
                <h3>Cinder for Linux</h3>
                <p className="get-text">For 64-bit x86. Paste this into a terminal:</p>
                <Copy text={release.shell} label="Copy the terminal command" />
                <Risk />
              </div>
              <State system="linux" />
            </>
          ) : (
            <NotOut system="linux" />
          )}
        </div>
        <p className="get-more">
          <a className="textlink" data-install-guide href="/install">
            Full install guide
          </a>
          <a className="textlink" href="/builds">
            Supported Discord versions
          </a>
        </p>
      </GetPicker>
    </section>
  );
}
