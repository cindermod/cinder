import { SiteText } from '../../components/Site';
import PlatformPicker from '../../components/PlatformPicker';
import PowerShellCommand from '../../components/PowerShellCommand';
import Platforms from '../../components/Platforms';
import Copy from '../../components/Copy';
import HaveApp from '../../components/HaveApp';
import Installer from '../../components/Installer';
import NotOut, { type Later } from '../../components/NotOut';
import links from '../../components/links.json';
import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';
import { comesLater, out, outNow } from '../../components/systems';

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
  const here = systems.split(' ').filter((system) => release.systems.includes(system));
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

const shellWithOptions = release.shell + ' -s --';
const deb = `cinder-setup_${release.linuxVersion}_all.deb`;
// The full path, because many terminals only find `cinder` after the next login.
const cinder = '~/.local/bin/cinder';

function Option({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="option">
      <p>{children}</p>
      <Copy text={text} label={'Copy ' + text} />
    </div>
  );
}

// Both ways to install on Linux say this.
function LinuxAccess() {
  return (
    <>
      <p className="note">
        <strong>Discord opens its new app to some accounts only.</strong> The others see “No Access” after they log in, and
        on Linux Cinder doesn’t change that. <a href="/#access">What that means</a>.
      </p>
      <p className="note">
        <strong>Discord’s Terms of Service don’t allow client mods.</strong> Using Cinder puts your account at risk.{' '}
        <a href="/security">What Cinder and its plugins can do</a>.
      </p>
    </>
  );
}

function LinuxDownload() {
  return (
    <p>
      Discord stops each version of its new app 14 days after it was made. If Cinder downloads Discord for you, it also
      gets the newer ones by itself: about 340 MB each, usually every one to two weeks.{' '}
      <a href="#updates">How to be asked first</a>.
    </p>
  );
}

function LinuxDiscord() {
  return (
    <p className="note">
      <strong>You have Discord already?</strong> The regular app stays as it is, from a package, Flatpak or Snap, and
      you open <strong>Cinder</strong> instead. If your Discord package opens the new app already, Cinder uses that one,
      and <strong>Discord</strong> opens it with Cinder.
    </p>
  );
}

export default function Install() {
  return (
    <>
      <PlatformPicker>
        <h1>
          <SiteText field="">Install Cinder for Discord</SiteText>
        </h1>
        <p className="lead">
          {release.released ? (
            <>
              <strong>Out now</strong> {outNow} {comesLater} <a href="/changelog">What’s new</a>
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
            <HaveApp name="windows-method" yes="windows-other" no="windows-primary">
              <div>
                <ol>
                  <li>
                    <h3>Open Discord’s new app once</h3>
                    <p>
                      Make sure you’ve opened it at least once. The installer looks for the Discord apps on your PC.
                    </p>
                    <p className="note">
                      <strong>Don’t have it?</strong> <a href="#windows-primary">Install Cinder with PowerShell</a> instead.
                      The command also downloads the app for you.
                    </p>
                  </li>
                  <li>
                    <h3>Open the installer</h3>
                    <p>
                      {windows ? (
                        'Download the installer and open it.'
                      ) : (
                        <>
                          Once the release is available, open <code>CinderInstaller.exe</code>.
                        </>
                      )}{' '}
                      You won’t need administrator rights.
                    </p>
                    {windows && <Installer />}
                    <details className="keep-file">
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
                    <p>
                      Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can’t see
                      your login. Your regular Discord stays signed in.
                    </p>
                    <p className="note">
                      <strong>No icon there?</strong> Open <strong>Discord</strong> in the Start menu. If you chose
                      Alongside, open <strong>Cinder</strong> there instead.
                    </p>
                    <p className="note">
                      <strong>What happens when I sign in to Windows?</strong> If Discord uses its standard Windows startup entry,
                      Replace opens it with Cinder. Alongside opens regular Discord and leaves Cinder closed.
                      If Discord startup is off, Cinder leaves it off. If Discord changes the entry later, run Repair.
                    </p>
                    <p className="note">
                      <strong>The box about “No Access” is ticked.</strong> With it, Cinder changes that check in
                      its own copy of Discord. Untick it first if you don’t want that.{' '}
                      <a href="/#access">What Cinder does with “No Access”</a>.
                    </p>
                  </li>
                </ol>
              </div>
              <div>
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
                        <PowerShellCommand />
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
                      <a href="/#access">What Cinder does with “No Access”</a>.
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
                      <strong>What happens when I sign in to Windows?</strong> If Discord uses its standard Windows startup entry,
                      Replace opens it with Cinder. Alongside opens regular Discord and leaves Cinder closed.
                      If Discord startup is off, Cinder leaves it off. If Discord changes the entry later, run Repair.
                    </p>
                  </li>
                </ol>
                <details>
                  <summary>To give Cinder its own icon, or for PTB and Canary</summary>
                  <p>
                    Use PowerShell 5.1 or 7. Keep Stable for regular Discord. Channels share settings and plugins.
                  </p>
                  {windows && <Option text={withOptions}>Start with this longer command and add the options after it.</Option>}
                  <Option text="-Channel ptb">For Discord PTB. Cinder always gets its own icon there.</Option>
                  <Option text="-Channel canary">For Discord Canary. Cinder always gets its own icon there, too.</Option>
                  <Option text="-Mode Replace">
                    Recognized Discord shortcuts open with Cinder. If Discord uses its standard Windows startup entry,
                    it opens with Cinder too. Replace is the default for a new Stable installation.
                  </Option>
                  <Option text="-Mode Alongside">
                    Cinder gets its own icon, and Discord’s shortcuts stay as they are.
                  </Option>
                </details>
              </div>
            </HaveApp>
          </div>
          <aside>
            <h3>Is my PC supported?</h3>
            <ol>
              <li>
                Open <strong>Settings → System → About</strong>.
              </li>
              <li>Under System type, look for an x64-based processor.</li>
            </ol>
            <p>Cinder is made for Windows 11, 64-bit (x64). Windows on ARM isn’t supported yet.</p>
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
                Terminal<small>One command, for every supported system.</small>
              </label>
              <input
                className="sr"
                type="radio"
                name="linux-method"
                id="linux-other"
                autoComplete="off"
              />
              <label htmlFor="linux-other">
                Debian or Ubuntu package<small>You click through it, no terminal.</small>
              </label>
              <div className="method-main">
                <ol>
                  <li>
                    <h3>Open a terminal</h3>
                    <p>
                      It’s in your app menu. Use your own account, without <code>sudo</code>.
                    </p>
                  </li>
                  <li>
                    <h3>Paste the command</h3>
                    <p>
                      Copy this, paste it with <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>V</kbd> and press <kbd>Enter</kbd>.
                    </p>
                    <Copy text={release.shell} label="Copy the terminal command" />
                    <details>
                      <summary>The terminal can’t find curl?</summary>
                      <Option text={release.shell.replace('curl -fsSL', 'wget -qO-')}>Use this command instead.</Option>
                    </details>
                  </li>
                  <li>
                    <h3>Answer the questions</h3>
                    <p>
                      <kbd>Enter</kbd> takes the suggested answer. If you don’t have Discord’s new app, the installer
                      downloads it from Discord: about 340 MB. That needs 1.4 GB of free space.
                    </p>
                    <LinuxDownload />
                    <details>
                      <summary>What it can ask</summary>
                      <p>Most people see two or three of these, in this order:</p>
                      <ol>
                        <li>
                          <strong>Use the Discord it found?</strong> Only if the new app is in one of your folders.{' '}
                          <kbd>Enter</kbd> means yes.
                        </li>
                        <li>
                          <strong>Show privacy notes?</strong> Plugins then say what they send or keep. <kbd>Enter</kbd>{' '}
                          means yes.
                        </li>
                        <li>
                          <strong>Open Discord links with Cinder?</strong> Only next to a regular Discord.{' '}
                          <kbd>Enter</kbd> means no.
                        </li>
                        <li>
                          <strong>Install missing packages?</strong> It shows the command first. <kbd>Enter</kbd> means
                          yes, and <code>sudo</code> asks for your password.
                        </li>
                        <li>
                          <strong>Install Cinder?</strong> It says what will happen. <kbd>Enter</kbd> means yes.
                        </li>
                      </ol>
                    </details>
                    <LinuxAccess />
                  </li>
                  <li>
                    <h3>Open Discord</h3>
                    <p>
                      The installer ends with the app to open from your app menu: <strong>Discord</strong> or{' '}
                      <strong>Cinder</strong>. If Discord’s new app is new to you, log in there once.
                    </p>
                    <LinuxDiscord />
                  </li>
                </ol>
                <details>
                  <summary>To choose the icon or folder, or for PTB and Canary</summary>
                  <p>On Linux, Cinder works with one Discord at a time.</p>
                  <Option text={shellWithOptions}>Start with this longer command. Put the options behind it.</Option>
                  <Option text="--mode alongside">Cinder gets its own icon, and your Discord icon stays as it is.</Option>
                  <Option text="--mode replace">
                    Cinder’s icon is called Discord, and Discord links open with Cinder. A regular Discord keeps its own
                    icon, too.
                  </Option>
                  <Option text="--channel ptb">
                    Downloads Discord PTB for Cinder. It asks which version first. <kbd>Enter</kbd> takes PTB.
                  </Option>
                  <Option text="--channel canary">The same for Discord Canary.</Option>
                  <Option text="--dir ~/apps/discord">Puts the Discord it downloads into this folder.</Option>
                </details>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Install the package</h3>
                    <p>
                      <a href={'https://cinder.inimi.dev/dl/linux/' + deb}>Download the package</a> and double-click it. Choose
                      Install in the software app that opens. It asks for your password.
                    </p>
                    <details>
                      <summary>The double click doesn’t open it?</summary>
                      <Option text={'sudo apt install ./' + deb}>Run this in the folder with the package.</Option>
                    </details>
                  </li>
                  <li>
                    <h3>Open Cinder from the app menu</h3>
                    <p>
                      The first time, it says what it will do. Choose <strong>Install</strong> and answer what else it
                      asks. If you don’t have Discord’s new app, it downloads it from Discord: about 340 MB. That needs
                      1.4 GB of free space.
                    </p>
                    <LinuxDownload />
                    <LinuxAccess />
                  </li>
                  <li>
                    <h3>Open Discord</h3>
                    <p>
                      Choose <strong>Open Discord</strong> or <strong>Open Cinder</strong> in the last window. Later, the
                      app of that name in your app menu does the same. If Discord’s new app is new to you, log in there
                      once.
                    </p>
                    <LinuxDiscord />
                  </li>
                </ol>
              </div>
            </fieldset>
          </div>
          <aside>
            <h3>Is my PC supported?</h3>
            <p>Run this in a terminal:</p>
            <Copy text="uname -m; ldd --version | head -n 1" label="Copy the check" />
            <p>
              You need <code>x86_64</code>, and 2.35 or higher at the end of the second line.
            </p>
            <p>Ubuntu 22.04, Debian 12 and Fedora 36 fit, and so do newer ones and an up-to-date Arch.</p>
            <p>ARM and systems with musl, such as Alpine, aren’t supported.</p>
            <p>
              Slash commands, keyboard shortcuts of plugins and what plugins show next to names are still missing on Linux.{' '}
              <a href="https://github.com/cindermod/cinder/blob/main/docs/linux-plugins.md">What each plugin can do there</a>.
            </p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </Guide>

        <section className="setup-help" aria-labelledby="after" data-system={release.systems.join(' ')}>
          <h2 id="after">After installing</h2>
          <p>
            Open <strong>User Settings → Cinder Settings → Plugins</strong> in Discord and turn on the plugins you want.
            The <a href="/library">plugin list</a> explains what each one does.
          </p>
          <details id="from-vencord">
            <summary>Bring your settings from Vencord</summary>
            <ol>
              <li>Export your settings in Vencord to a file.</li>
              <li>
                Open <strong>Backup &amp; Restore</strong> in Cinder settings.
              </li>
              <li>
                Choose <strong>Import Settings</strong> and select that file.
              </li>
            </ol>
            <p>
              Cinder only imports settings for plugins it also has. There’s no cloud sync.{' '}
              <a href="/vencord">What else is different from Vencord</a>.
            </p>
          </details>
          <details id="themes" data-system="windows linux">
            <summary>Change Discord’s colours with a theme</summary>
            <ol>
              <li>
                Open <strong>Themes</strong> in Cinder settings and choose <strong>Open Themes Folder</strong>.
              </li>
              <li>Put the theme file in that folder.</li>
              <li>
                Choose <strong>Reload Themes</strong> and turn on the theme.
              </li>
            </ol>
            <p>
              Files for Discord Phoenix (<code>.json</code>) work, and so do Vencord themes (<code>.css</code>). Only
              the colours of a Vencord theme are used, because Discord’s new app has no layout that a theme could
              change.
            </p>
          </details>
        </section>

        <section className="setup-help" aria-labelledby="troubleshooting" data-system={release.systems.join(' ')}>
          <h2 id="troubleshooting" tabIndex={-1}>Troubleshooting</h2>
          <details id="updates">
            <summary>Check for updates or install one</summary>
            <On systems="windows">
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
                  When “Cinder [version] is ready” appears, choose <strong>Restart now</strong>. You can also keep
                  going, and the update will be installed when you close Discord.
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
                <summary>If your PC shut down before or during an update</summary>
                <p>
                  Open Discord as usual. If the power went out during an update, Cinder will finish it or go back to the
                  version you had before.
                </p>
                <p>
                  If you shut down Windows while Discord is open, a waiting update will be installed the next time you
                  open Discord. A small window will tell you, and Discord will open when it’s done.
                </p>
              </details>
            </On>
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
              <p>
                Cinder updates itself: it downloads a new release while you use Discord and puts it in the next time
                Discord starts. To get one now:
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
                  Choose <strong>Restart</strong>. Discord closes and opens again with the new Cinder.
                </li>
              </ol>
              <Option text={cinder + ' --update'}>Or quit Discord and run this in a terminal.</Option>
              <details>
                <summary>To be asked first, or never update</summary>
                <p>
                  Cinder looks for a new release about every six hours while you use Discord. What you choose here also
                  counts for new versions of Discord, if Cinder downloaded yours (about 340 MB each).
                </p>
                <Option text={cinder + ' --updates notify'}>
                  Ask first: Cinder tells you about a new release and waits for you.
                </Option>
                <Option text={cinder + ' --updates off'}>
                  Never: Cinder stops looking, and the Updater can’t update either.
                </Option>
                <Option text={cinder + ' --updates auto'}>Back to updating by itself.</Option>
              </details>
            </On>
            <On systems="mac" as="details">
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
            <On systems="windows">
              <h3>Windows, with PowerShell</h3>
              {windows && <Option text={withOptions}>Start with this command and add one of the options after it.</Option>}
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
            </On>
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
            <On systems="mac">
              <h3>Shell install</h3>
              <Option text="--repair">
                Run the saved <code>install.sh</code> with this option. It reinstalls the current release.
              </Option>
            </On>
            <On systems="linux">
              <h3>Linux</h3>
              <Option text="sh ~/.local/share/cinder/install.sh --repair">
                Quit Discord and run this in a terminal. It reinstalls the current release and keeps your settings.
              </Option>
              <Option text={cinder + ' --doctor'}>Still broken? This shows what is missing on your system.</Option>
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
                Choose <strong>Import Settings</strong> and select your Cinder backup file.
              </li>
            </ol>
          </details>
          <details id="discord">
            <summary>What if Discord updates first?</summary>
            <p>You usually don’t need to do anything. The first start can take longer.</p>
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
            <On systems="windows" as="details">
              <summary>A window says “This version of Discord is too old”</summary>
              <p>
                You may see this if you haven’t opened Cinder for a few weeks. Cinder is getting the new version of
                Discord, which can take a few minutes. Discord will open when it’s done.
              </p>
            </On>
            <On systems="windows" as="details">
              <summary>Your Discord icon opens Discord without Cinder again</summary>
              <p>
                Discord’s own installer can change its icons back. The desktop icon, the one under “Discord Inc” in the
                Start menu and Discord links will then open regular Discord. To open Discord with Cinder again,{' '}
                <a href="#repair">repair Cinder</a>.
              </p>
              <p>
                With Replace, <strong>Discord</strong> in the Start menu keeps opening Cinder. Cinder makes that icon
                read-only, so regular Discord can’t change it back when it starts. You can still rename or delete it.
              </p>
            </On>
            <On systems="linux" as="details">
              <summary>A message says that Discord stops connecting</summary>
              <p>
                Discord stops every version of its new app 14 days after it was made. If Cinder downloaded yours, it
                gets the new one before that by itself. That goes in the next time you start Discord, and you stay
                logged in. The message comes when Cinder couldn’t get it yet, or when you turned updates off.
              </p>
              <p>
                Discord’s own package updates itself. If you unpacked the app yourself, get a newer one from the same
                place.
              </p>
            </On>
            <details>
              <summary>How Cinder checks a new version</summary>
              <On systems="windows linux" as="p">
                Cinder can use a <a href="/security#maps">signed patch map</a> that matches your Discord
                files. If there’s no matching map, Cinder can scan the new build on your computer, which can take
                longer. You don’t need to download a map yourself.
              </On>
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
            <On systems="windows">
              <h3>Uninstall on Windows</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Use Installed apps, or select Uninstall in the installer for your channel.</li>
              </ol>
              <p>
                <strong>If you want to remove Discord too,</strong> uninstall Cinder first. Otherwise, you’ll be left
                with icons that don’t open anything.
              </p>
            </On>
            <On systems="mac">
              <h3>Uninstall on macOS</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Choose Uninstall in Cinder Installer.</li>
              </ol>
              <p>It restores the launch entries it changed and removes Cinder and its copies of Discord.</p>
            </On>
            <On systems="linux">
              <h3>Regular Discord on Linux</h3>
              <Option text={cinder + ' --stock'}>Opens Discord once without Cinder. Quit Discord first.</Option>
              <h3>Uninstall on Linux</h3>
              <ol>
                <li>Export a backup from Cinder settings.</li>
                <li>Quit Discord.</li>
                <li>Run this in a terminal:</li>
              </ol>
              <Copy text={cinder + ' --uninstall'} label="Copy the terminal command" />
              <p>
                Your menu entries come back. If Cinder downloaded Discord, it asks if that goes, too. <kbd>Enter</kbd>{' '}
                removes it.
              </p>
              <Option text={cinder + ' --purge'}>
                This one also <strong>deletes your settings, plugins, themes, plugin data and logs</strong>.
              </Option>
              <p>If you used the package, remove <code>cinder-setup</code> in your software app, too.</p>
            </On>
            <On systems="windows" as="p">
              <strong>
                <code>-Purge</code> deletes the settings of all channels.
              </strong>
            </On>
            <On systems="mac" as="p">
              <strong>
                <code>--purge</code> deletes your settings.
              </strong>
            </On>
            <On systems="windows" as="details">
              <summary>With PowerShell: also delete settings, or keep Phoenix</summary>
              {windows && <Option text={withOptions}>Start with this command and add the options after it.</Option>}
              <Option text="-Uninstall">Removes Cinder.</Option>
              <Option text="-KeepPhoenix">Use it with -Uninstall to keep a downloaded copy of Phoenix.</Option>
              <Option text="-Purge">
                If you add this to -Uninstall, it also <strong>deletes the settings of all channels</strong>.
              </Option>
            </On>
            <On systems="mac" as="details">
              <summary>With the shell installer: also delete settings, or keep Phoenix</summary>
              <Option text="--uninstall">Removes Cinder.</Option>
              <Option text="--keep-phoenix">Use it with --uninstall to keep a downloaded copy of Phoenix.</Option>
              <Option text="--purge">
                If you add this to --uninstall, it also <strong>deletes your settings</strong>.
              </Option>
            </On>
          </details>
          <p className="ask">
            Still stuck? <a href={links.discord}>Ask in our Discord server</a>. Tell us your operating
            system and what you see. For a security problem,{' '}
            <a href="/security#report">send a private report</a> instead.
          </p>
          <a className="textlink" href="/security">
            What changes on your computer →
          </a>
        </section>
      </PlatformPicker>
    </>
  );
}
