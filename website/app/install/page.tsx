import { SiteText } from '../../components/Site';
import PlatformPicker from '../../components/PlatformPicker';
import Platforms from '../../components/Platforms';
import Copy from '../../components/Copy';
import NotOut, { type Later } from '../../components/NotOut';
import links from '../../components/links.json';
import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';
import { comesLater, out, outFor } from '../../components/systems';

export const metadata = pageMetadata('/install');

const windows = out('windows');

// The steps for a system show up by themselves as soon as release.json lists it.
function Guide({ system, children }: { system: Later; children: React.ReactNode }) {
  return out(system) ? (
    <section className="setup-guide" id={system}>
      {children}
    </section>
  ) : (
    <section className="get-panel" id={system}>
      <NotOut system={system} />
    </section>
  );
}

function On({ systems, as: Tag = 'div', children }: { systems: string; as?: 'div' | 'details' | 'p'; children: React.ReactNode }) {
  const here = systems.split(' ').filter(out);
  return here.length > 0 && <Tag data-system={here.join(' ')}>{children}</Tag>;
}

function SetupHeading({ system }: { system: string }) {
  return (
    <div className="setup-heading">
      <h2>Install on {system}</h2>
      <a className="textlink" href="#troubleshooting">
        Troubleshooting <span aria-hidden="true">↓</span>
      </a>
    </div>
  );
}

// The options go behind this form. The short command can't take any.
const withOptions = '& ([scriptblock]::Create((' + release.powershell.split(' |')[0] + ')))';

function Option({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="option">
      <p>{children}</p>
      <Copy text={text} label={'Copy ' + text} />
    </div>
  );
}

export default function Install() {
  return (
    <>
      <PlatformPicker>
        <h1>
          <SiteText field="">Install Cinder</SiteText>
        </h1>
        <p className="lead">
          {windows ? (
            <>
              <strong>Out now</strong> Cinder {release.version} is here for {outFor}. {comesLater}
            </>
          ) : (
            <>
              <strong>In testing</strong> Public installers aren’t available yet. Here’s how setup will work for
              Discord Phoenix.
            </>
          )}
        </p>

        <div className="platform-heading">
          <h2>Choose your system</h2>
          <p id="device-hint" role="status"></p>
        </div>
        <Platforms />

        <section className="setup-guide" id="windows">
          <div>
            <SetupHeading system="Windows" />
            <fieldset className="methods">
              <legend>Installation method</legend>
              <input
                className="sr"
                type="radio"
                name="windows-method"
                id="windows-primary"
                defaultChecked
                autoComplete="off"
              />
              <label htmlFor="windows-primary">
                PowerShell
                <small>Works for everyone. It also gets Discord’s new app if you don’t have it.</small>
              </label>
              <input
                className="sr"
                type="radio"
                name="windows-method"
                id="windows-other"
                autoComplete="off"
              />
              <label htmlFor="windows-other">
                Windows installer<small>Only if you already have Discord’s new app.</small>
              </label>
              <div className="method-main">
                <ol>
                  <li>
                    <h3>Open PowerShell</h3>
                    <p>
                      Open the Start menu, type <strong>PowerShell</strong> and press <kbd>Enter</kbd>. You won’t need
                      administrator rights.
                    </p>
                  </li>
                  <li>
                    <h3>Paste the command</h3>
                    {windows ? (
                      <>
                        <p>
                          Copy this, paste it into the PowerShell window with <kbd>Ctrl</kbd> <kbd>V</kbd> and press{' '}
                          <kbd>Enter</kbd>.
                        </p>
                        <Copy text={release.powershell} label="Copy the PowerShell command" />
                      </>
                    ) : (
                      <p>
                        Once it’s available, start the official <code>install.ps1</code> installer.
                      </p>
                    )}
                  </li>
                  <li>
                    <h3>Answer the questions</h3>
                    <p>
                      If you don’t have Discord’s new app, the installer downloads it from Discord. <kbd>Enter</kbd>{' '}
                      takes the suggested answer.
                    </p>
                    <p className="note">
                      <strong>It also asks about “No Access”.</strong> The suggested answer is yes: Cinder then changes
                      that check in its own copy of Discord. Choose no if you don’t want that.{' '}
                      <a href="/#access">What that means</a>.
                    </p>
                  </li>
                  <li>
                    <h3>Open Discord</h3>
                    <p>
                      Your usual Discord icon opens it with Cinder. No icon there? Open <strong>Discord</strong> in the
                      Start menu.
                    </p>
                    <p>
                      Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can’t see
                      your login. Your regular Discord stays signed in.
                    </p>
                    <p className="note">
                      <strong>Discord opens by itself with Windows?</strong> That’s your regular Discord, without
                      Cinder. Click its icon, and Cinder asks to switch.
                    </p>
                  </li>
                </ol>
                <details>
                  <summary>To give Cinder its own icon, or for PTB and Canary</summary>
                  <p>
                    Use PowerShell 5.1 or 7. Keep Stable for regular Discord. Channels share settings and plugins.
                  </p>
                  {windows && <Option text={withOptions}>Start with this longer command. Put the options behind it.</Option>}
                  <Option text="-Channel ptb">For Discord PTB. Cinder always gets its own icon there.</Option>
                  <Option text="-Channel canary">For Discord Canary. Cinder always gets its own icon there, too.</Option>
                  <Option text="-Mode Replace">
                    Your usual Discord icon opens Discord with Cinder. A first Stable install does this by default.
                  </Option>
                  <Option text="-Mode Alongside">
                    Cinder gets its own icon, and Discord’s shortcuts stay as they are.
                  </Option>
                </details>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Open Discord’s new app once</h3>
                    <p>
                      Have it installed and opened once before. The installer finds the Discord apps on your PC.
                    </p>
                    <p className="note">
                      <strong>Don’t have it?</strong> <a href="#windows-primary">Use the PowerShell way</a>. It gets the
                      app for you.
                    </p>
                  </li>
                  <li>
                    <h3>Open the installer</h3>
                    <p>
                      {windows ? (
                        <>
                          <a href={release.installer}>Download the installer</a> and open it. It’s on{' '}
                          <a href={release.github}>GitHub’s release page</a>, too.
                        </>
                      ) : (
                        <>
                          Once the release is available, open <code>CinderInstaller.exe</code>.
                        </>
                      )}{' '}
                      You won’t need administrator rights.
                    </p>
                    <details>
                      <summary>Edge doesn’t want to keep the file?</summary>
                      <p>
                        Edge may say the installer “isn’t commonly downloaded”. That’s because it’s new and we have no
                        certificate that Windows knows. If you got it from this page, you can keep it.
                      </p>
                      <ol>
                        <li>
                          In Edge’s Downloads list, move the mouse over the file. Click the three dots on its line, then{' '}
                          <strong>Keep</strong>.
                        </li>
                        <li>
                          In the next window, click the small arrow at the right end of the blue Delete button, not the
                          word Delete. Then click <strong>Keep anyway</strong>.
                        </li>
                      </ol>
                    </details>
                    <p className="note">
                      <strong>Windows may say “Unknown publisher”.</strong> The installer has no Windows
                      certificate. <a href="/security#downloads">Review the download checks</a>.
                    </p>
                  </li>
                  <li>
                    <h3>Pick your Discord app</h3>
                    <p>
                      Choose <strong>Stable</strong> for regular Discord. Choose PTB or Canary only if
                      you already use that test version.
                    </p>
                  </li>
                  <li>
                    <h3>Choose how to open it</h3>
                    <p>For Discord Stable, there are two ways:</p>
                    <p className="note">
                      <strong>Replace</strong> (suggested): your usual Discord icon opens Discord with Cinder.
                    </p>
                    <p className="note">
                      <strong>Alongside:</strong> Cinder gets its own icon, and Discord’s shortcuts stay as they are.
                    </p>
                    <p>With PTB and Canary, Cinder always gets its own icon.</p>
                  </li>
                  <li>
                    <h3>Install and open Discord</h3>
                    <p>
                      Select <strong>Install</strong> and leave the window open until it says that Cinder is ready.
                      Then open Discord as usual.
                    </p>
                    <p className="note">
                      <strong>No icon there?</strong> Open <strong>Discord</strong> in the Start menu. If you chose
                      Alongside, open <strong>Cinder</strong> there instead.
                    </p>
                    <p className="note">
                      <strong>Discord opens by itself with Windows?</strong> That’s your regular Discord, without
                      Cinder. If you chose Replace, click its icon, and Cinder asks to switch.
                    </p>
                    <p className="note">
                      <strong>The box about “No Access” is ticked.</strong> With it, Cinder changes that check in
                      its own copy of Discord. Untick it first if you don’t want that.{' '}
                      <a href="/#access">What that means</a>.
                    </p>
                  </li>
                </ol>
              </div>
            </fieldset>
          </div>
          <aside>
            <h3>Is my PC supported?</h3>
            <ol>
              <li>
                Open <strong>Settings → System → About</strong>.
              </li>
              <li>Under System type, look for an x64-based processor.</li>
            </ol>
            <p>Windows on ARM isn’t supported yet.</p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </section>

        <Guide system="mac">
          <div>
            <SetupHeading system="macOS" />
            <p className="mac-access">
              <strong>Apple silicon and Discord Stable only.</strong>
            </p>
            <fieldset className="methods">
              <legend>Installation method</legend>
              <input
                className="sr"
                type="radio"
                name="mac-method"
                id="mac-primary"
                defaultChecked
                autoComplete="off"
              />
              <label htmlFor="mac-primary">
                Disk image<small>Recommended</small>
              </label>
              <input className="sr" type="radio" name="mac-method" id="mac-other" autoComplete="off" />
              <label htmlFor="mac-other">
                Terminal<small>Command line</small>
              </label>
              <div className="method-main">
                <ol>
                  <li>
                    <h3>Open Discord once, then quit</h3>
                    <p>
                      This lets Discord set up Phoenix for your account. Press <kbd>⌘</kbd> <kbd>Q</kbd>{' '}
                      to quit the app completely.
                    </p>
                  </li>
                  <li>
                    <h3>Open Cinder Installer</h3>
                    <p>
                      Open <code>CinderInstaller.dmg</code> and launch{' '}
                      <strong>Cinder Installer</strong>. The app isn’t notarized.{' '}
                      <a href="/security#downloads">Review the download checks</a>.
                    </p>
                  </li>
                  <li>
                    <h3>Choose how Discord opens</h3>
                    <p>
                      Leave <strong>Open Cinder when Discord opens</strong> checked to use your usual Dock icon and
                      Discord links. Click <strong>Install</strong>.
                    </p>
                  </li>
                </ol>
                <details>
                  <summary>For a separate launcher</summary>
                  <p>
                    Uncheck <strong>Open Cinder when Discord opens</strong> before you click Install.
                  </p>
                </details>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Start the shell installer</h3>
                    <p>
                      Use the official <code>install.sh</code> in Terminal. It runs the
                      command-line version of Cinder Installer for Apple silicon.
                    </p>
                  </li>
                  <li>
                    <h3>Confirm your Discord version</h3>
                    <p>
                      Check which copy of Phoenix the script found. If you don’t have one yet, the
                      installer can offer a download.
                    </p>
                  </li>
                  <li>
                    <h3>Install and open Cinder</h3>
                    <p>Confirm the install and open Cinder.</p>
                  </li>
                </ol>
                <details>
                  <summary>For a separate launcher</summary>
                  <Option text="--mode alongside">For separate apps.</Option>
                  <Option text="--mode replace">To use your usual Discord icon.</Option>
                </details>
              </div>
            </fieldset>
            <details>
              <summary>What happens on first launch?</summary>
              <p>
                Cinder installs in <code>~/Applications</code> without an administrator password.
              </p>
              <p>
                Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can’t see your
                login. Your regular Discord stays signed in.
              </p>
              <p>
                Hold <strong>Option</strong> while starting Cinder to open regular Discord.
              </p>
            </details>
          </div>
          <aside>
            <h3>Is my Mac supported?</h3>
            <ol>
              <li>
                Open the <strong>Apple menu → About This Mac</strong>.
              </li>
              <li>Look for an Apple M-series chip.</li>
            </ol>
            <p>Intel Macs aren’t supported.</p>
            <p>Some plugins are still in development for Mac. Themes aren’t available yet.</p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </Guide>

        <Guide system="linux">
          <div>
            <SetupHeading system="Linux" />
            <fieldset className="methods">
              <legend>Installation method</legend>
              <input
                className="sr"
                type="radio"
                name="linux-method"
                id="linux-primary"
                defaultChecked
                autoComplete="off"
              />
              <label htmlFor="linux-primary">
                Terminal<small>Recommended</small>
              </label>
              <input
                className="sr"
                type="radio"
                name="linux-method"
                id="linux-other"
                autoComplete="off"
              />
              <label htmlFor="linux-other">
                Debian / Ubuntu<small>Graphical installer</small>
              </label>
              <div className="method-main">
                <ol>
                  <li>
                    <h3>Start the shell installer</h3>
                    <p>
                      Run the official <code>install.sh</code> in a terminal. It checks
                      for required tools and finds Phoenix or offers a download.
                    </p>
                  </li>
                  <li>
                    <h3>Confirm and launch</h3>
                    <p>
                      Review the install location and Discord version, then confirm. Open the app named in the final
                      step. Your original Discord files stay in place.
                    </p>
                  </li>
                </ol>
                <details>
                  <summary>For a separate launcher</summary>
                  <p>The installer picks a mode based on the Discord app it finds. You can choose yourself:</p>
                  <Option text="--mode alongside">For a separate launcher.</Option>
                  <Option text="--mode replace">To open Cinder from Discord’s usual shortcut.</Option>
                </details>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Open the Debian package</h3>
                    <p>
                      Open <code>cinder-setup_&lt;version&gt;_all.deb</code> in your software app and
                      choose Install.
                    </p>
                    <p className="note">Your package manager may ask for an administrator password.</p>
                  </li>
                  <li>
                    <h3>Open Cinder from the app menu</h3>
                    <p>The first time you open Cinder, it installs the app for your user.</p>
                    <p className="note">The package adds the setup tool and its dependencies.</p>
                  </li>
                  <li>
                    <h3>Confirm and launch</h3>
                    <p>
                      Check the Discord version in the setup window and confirm the install. When it’s finished,
                      choose Open Discord or Open Cinder.
                    </p>
                  </li>
                </ol>
              </div>
            </fieldset>
          </div>
          <aside>
            <h3>Is my system supported?</h3>
            <p>Run this in Terminal:</p>
            <Copy text="uname -m" label="Copy the terminal command" />
            <p>
              Look for <code>x86_64</code>. The installer also checks for Python 3.9 or later.
            </p>
            <p>
              If Phoenix says “No Access”, Discord hasn’t enabled the native app for your account yet.
            </p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </Guide>

        <section className="setup-help" aria-labelledby="after" data-system={release.systems.join(' ')}>
          <h2 id="after">After installing</h2>
          <p>
            Open <strong>User Settings → Cinder Settings → Plugins</strong> in Discord, and switch on what you like. The{' '}
            <a href="/library">list of plugins</a> says what each one does.
          </p>
          <details id="from-vencord">
            <summary>Bring your settings from Vencord</summary>
            <ol>
              <li>Export your settings in Vencord. You get a file.</li>
              <li>
                Open <strong>Backup &amp; Restore</strong> in Cinder settings.
              </li>
              <li>
                Choose <strong>Import Settings</strong> and select that file.
              </li>
            </ol>
            <p>Only plugins that Cinder has too are taken over. There’s no cloud sync.</p>
          </details>
          <details id="themes" data-system="windows linux">
            <summary>Change Discord’s colours with a theme</summary>
            <ol>
              <li>
                Open <strong>Themes</strong> in Cinder settings and choose <strong>Open Themes Folder</strong>.
              </li>
              <li>Put the theme file into that folder.</li>
              <li>
                Choose <strong>Reload Themes</strong> and switch the theme on.
              </li>
            </ol>
            <p>
              Files for Discord Phoenix (<code>.json</code>) work, and so do Vencord themes (<code>.css</code>). Of
              those, only the colours count: Discord’s new app has no layout that a theme could change.
            </p>
          </details>
        </section>

        <section className="setup-help" aria-labelledby="troubleshooting" data-system={release.systems.join(' ')}>
          <h2 id="troubleshooting" tabIndex={-1}>Troubleshooting</h2>
          <details id="updates">
            <summary>Check for updates or install one</summary>
            <div data-system="windows">
              <h3>Windows</h3>
              <p>Cinder downloads new versions while Discord is open and installs them when you close it.</p>
              <p>
                <strong>Still on Cinder 1.0.0?</strong> This one time, you have to click <strong>Update now</strong>{' '}
                yourself.
              </p>
              <p>
                These steps are for 1.0.0, and for later versions if you turned <strong>Automatically update</strong> off:
              </p>
              <ol>
                <li>
                  Open <strong>Plugins → Updater</strong>.
                </li>
                <li>
                  Choose <strong>Check for Updates</strong>.
                </li>
                <li>
                  Choose <strong>Update now</strong> to download the release.
                </li>
                <li>
                  When “Cinder [version] is ready” appears, choose <strong>Restart now</strong>. Or keep going: the
                  update goes in when you close Discord.
                </li>
              </ol>
              <details>
                <summary>If a window asks about an update</summary>
                <p>
                  While Cinder is paused, a separate window may ask <strong>Install Cinder [version] now?</strong> It
                  doesn’t ask if you turned on <strong>Automatically update</strong> yourself.
                </p>
                <ul>
                  <li>
                    <strong>Yes</strong> approves only the Cinder release and Discord build shown.
                  </li>
                  <li>
                    <strong>No</strong> leaves Cinder paused. Run the installer to update later.
                  </li>
                </ul>
              </details>
              <details>
                <summary>To be asked first, or never update</summary>
                <p>Cinder looks for a new version about every six hours while Discord is open.</p>
                <ul>
                  <li>
                    <strong>Ask first:</strong> turn off <strong>Automatically update</strong> in{' '}
                    <strong>Plugins → Updater</strong>. Cinder then tells you about a new version and waits for you.
                  </li>
                  <li>
                    <strong>Never:</strong> to stop automatic checks, set this in <code>launcher.json</code>:
                  </li>
                </ul>
                <Copy text={'"updates": "off"'} label="Copy the setting" />
              </details>
              <details>
                <summary>If your PC went off before or during an update</summary>
                <p>
                  Open Discord as usual. If the power went during an update, Cinder finishes it, or goes back to the
                  version you had before.
                </p>
                <p>
                  If you shut Windows down while Discord is open, a waiting update goes in the next time you open
                  Discord. A small window says so, and Discord opens when it is done.
                </p>
              </details>
            </div>
            <On systems="mac">
              <h3>macOS</h3>
              <ol>
                <li>Open the latest Cinder Installer.</li>
                <li>
                  Choose <strong>Repair / Update</strong>. This rebuilds Cinder’s copy of Discord.
                </li>
              </ol>
            </On>
            <On systems="linux">
              <h3>Linux</h3>
              <Option text="cinder --update">
                For a release install, this runs the saved installer and installs the newest release.
              </Option>
            </On>
            <On systems="mac linux" as="details">
              <summary>For the shell installer</summary>
              <Option text="--update">Installs the latest release.</Option>
              <Option text="--check-update">Checks Discord compatibility.</Option>
              <p>
                If you see an update question, choose <strong>Update</strong> to install or <strong>Not now</strong>{' '}
                to wait. In a terminal, press Enter to wait. If Discord needs that release, Cinder stays paused until
                you update.
              </p>
            </On>
          </details>
          <details id="repair">
            <summary>Repair a broken installation</summary>
            <div data-system="windows">
              <h3>Windows, with PowerShell</h3>
              {windows && <Option text={withOptions}>Start with this command. Put one of the options behind it.</Option>}
              <Option text="-Repair">Reinstalls the current release.</Option>
              <Option text="-Update">Installs the newest one.</Option>
              <details>
                <summary>With the installer window</summary>
                <ol>
                  <li>Open Cinder Installer and choose your Discord channel.</li>
                  <li>
                    Select <strong>Repair</strong>.
                  </li>
                </ol>
              </details>
            </div>
            <On systems="mac">
              <h3>macOS</h3>
              <ol>
                <li>Quit Discord.</li>
                <li>
                  Choose <strong>Repair / Update</strong> in Cinder Installer.
                </li>
              </ol>
              <p>Use Discord Stable on an Apple silicon Mac.</p>
            </On>
            <On systems="mac linux">
              <h3>Shell install</h3>
              <Option text="--repair">
                Run the saved <code>install.sh</code> with this option. It reinstalls the current release.
              </Option>
            </On>
          </details>
          <details id="backup">
            <summary>Back up or restore settings</summary>
            <h3>Back up</h3>
            <ol>
              <li>
                Open <strong>Backup &amp; Restore</strong> in Cinder settings.
              </li>
              <li>
                Choose <strong>Export Settings</strong>.
              </li>
              <li>Save the JSON file outside the Cinder folder. Keep it private.</li>
            </ol>
            <h3>Restore</h3>
            <p>
              <strong>Importing replaces your current settings.</strong>
            </p>
            <ol>
              <li>Export a copy of your current settings first.</li>
              <li>
                Choose <strong>Import Settings</strong> and select the file of your Cinder backup.
              </li>
            </ol>
          </details>
          <details id="discord">
            <summary>What if Discord updates first?</summary>
            <p>Usually there’s nothing to do. The first start can take longer.</p>
            <p>If the installer says the Discord build is unsupported, you may see three choices:</p>
            <ul>
              <li>
                <strong>Pause Cinder</strong> opens regular Discord while you wait for support.
              </li>
              <li>
                <strong>Skip update</strong> can keep an installer-managed copy on its current build. Discord can
                still update its own installation.
              </li>
              <li>
                <strong>Uninstall Cinder</strong> removes Cinder. Choose this if you want to return to regular
                Discord permanently.
              </li>
            </ul>
            <details data-system="windows">
              <summary>A window says “This version of Discord is too old”</summary>
              <p>
                You can see this when you haven’t opened Cinder for a few weeks. Cinder is getting the new Discord,
                which can take a few minutes. Discord opens when it is done.
              </p>
            </details>
            <details data-system="windows">
              <summary>Your Discord icon opens Discord without Cinder again</summary>
              <p>
                Discord’s own installer can change its icons back. The desktop icon, the one under “Discord Inc” in the
                Start menu and Discord links then open regular Discord. <a href="#repair">Repair Cinder</a>, and they
                open Discord with Cinder again.
              </p>
              <p>
                With Replace, <strong>Discord</strong> in the Start menu keeps opening Cinder. Cinder makes that icon
                read-only, so regular Discord doesn’t take it back when it starts. You can still rename or delete it.
              </p>
            </details>
            <details>
              <summary>How Cinder checks a new version</summary>
              <p data-system="windows linux">
                Cinder can use a <a href="/security#maps">signed patch map</a> that matches your Discord
                files. If no map fits, Cinder can scan the new build on your computer, which can take longer. You
                don’t need to download a map yourself.
              </p>
              <On systems="mac" as="p">
                The Mac launcher checks each new Discord build locally, even if a map is listed on
                the <a href="/builds">Builds page</a>. Allow extra time on the first launch.
              </On>
            </details>
          </details>
          <details id="remove">
            <summary>Return to regular Discord or uninstall Cinder</summary>
            <p>
              If you installed alongside Discord, you can quit Cinder and open Discord from its original shortcut. If
              Cinder took over your shortcuts, uninstall it to restore them.
            </p>
            <p>
              <strong>Uninstalling normally keeps your settings.</strong> Choose to delete them only if you want to
              erase that data.
            </p>
            <div data-system="windows">
              <h3>Uninstall on Windows</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Use Installed apps, or select Uninstall in the installer for your channel.</li>
              </ol>
              <p>
                <strong>Removing Discord too?</strong> Uninstall Cinder first. The other way round leaves icons that open
                nothing.
              </p>
            </div>
            <On systems="mac">
              <h3>Uninstall on macOS</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Choose Uninstall in Cinder Installer.</li>
              </ol>
              <p>It restores the launch entries it changed and removes Cinder and its copies of Discord.</p>
            </On>
            <On systems="linux">
              <h3>Uninstall on Linux</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Run this in a terminal:</li>
              </ol>
              <Copy text="cinder --uninstall" label="Copy the terminal command" />
              <p>Removing the Debian package alone leaves the per-user install in place.</p>
            </On>
            <p data-system="windows">
              <strong>
                <code>-Purge</code> deletes the settings of all channels.
              </strong>
            </p>
            <On systems="mac linux" as="p">
              <strong>
                <code>--purge</code> deletes your settings.
              </strong>
            </On>
            <details data-system="windows">
              <summary>With PowerShell: also delete settings, or keep Phoenix</summary>
              {windows && <Option text={withOptions}>Start with this command. Put the options behind it.</Option>}
              <Option text="-Uninstall">Removes Cinder.</Option>
              <Option text="-KeepPhoenix">Together with it: keeps a downloaded copy of Phoenix.</Option>
              <Option text="-Purge">
                Together with it: <strong>deletes the settings of all channels</strong>.
              </Option>
            </details>
            <On systems="mac linux" as="details">
              <summary>With the shell installer: also delete settings, or keep Phoenix</summary>
              <Option text="--uninstall">Removes Cinder.</Option>
              <Option text="--keep-phoenix">Together with it: keeps a downloaded copy of Phoenix.</Option>
              <Option text="--purge">
                Together with it: <strong>deletes your settings</strong>.
              </Option>
            </On>
          </details>
          <p className="ask">
            Still stuck? <a href={links.discord}>Ask in our Discord server</a>. Tell us your operating
            system and what you see. For a security problem,{' '}
            <a href="/security#report">send a private report</a> instead.
          </p>
          <a className="textlink" href="/security">
            What changes on your computer? →
          </a>
        </section>
      </PlatformPicker>
    </>
  );
}
