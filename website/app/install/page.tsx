import { SiteText } from '../../components/Site';
import PlatformPicker from '../../components/PlatformPicker';
import links from '../../components/links.json';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/install');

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

export default function Install() {
  return (
    <>
      <PlatformPicker>
        <h1>
          <SiteText field="">Install Cinder</SiteText>
        </h1>
        <p className="lead">
          <strong>In testing</strong> Public installers aren’t available yet. Here’s how setup will work
          for Discord Phoenix.
        </p>

        <div className="platform-heading">
          <h2>Choose your system</h2>
          <p id="device-hint" role="status"></p>
        </div>
        <div className="platforms" role="group" aria-label="Operating system">
          <a href="#windows" id="pick-windows">
            <svg viewBox="0 0 24 24" fill="#84c9ff" aria-hidden="true">
              <path d="M2 3h9v9H2zm10 0h9v9h-9zM2 13h9v9H2zm10 0h9v9h-9z" />
            </svg>
            <span>
              Windows<small>x64</small>
            </span>
          </a>
          <a href="#mac" id="pick-mac">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#b9acdc" d="M4 3h16v18H4zM6 21h12v2H6z" />
              <path fill="#fff3db" d="M4 2h16v18H4z" />
              <path fill="#252641" d="M6 4h12v11H6zm8 13h4v1h-4z" />
              <path fill="#91ebd8" d="M7 5h10v9H7z" />
              <path fill="#252641" d="M9 7h1v2H9zm5 0h1v2h-1zm-5 3h1v1H9zm1 1h4v1h-4zm4-1h1v1h-1z" />
            </svg>
            <span>
              macOS<small>Apple silicon</small>
            </span>
          </a>
          <a href="#linux" id="pick-linux">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#080b1d" d="M9 2h6v1h2v3h1v5h2v3h1v5h-3v2H6v-2H3v-5h1v-3h2V6h1V3h2z" />
              <path fill="#fff5df" d="M8 6h3v3H8zm5 0h3v3h-3zM9 10h6v2h2v3h1v5H6v-5h1v-3h2z" />
              <path fill="#161a36" d="M10 7h1v2h-1zm3 0h1v2h-1z" />
              <path fill="#ffb157" d="M10 9h4v2h-4zm-6 9h5v2h1v2H3v-2h1zm11 0h5v2h1v2h-7v-2h1z" />
            </svg>
            <span>
              Linux<small>x86-64</small>
            </span>
          </a>
        </div>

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
                Windows installer<small>Recommended</small>
              </label>
              <input
                className="sr"
                type="radio"
                name="windows-method"
                id="windows-other"
                autoComplete="off"
              />
              <label htmlFor="windows-other">
                PowerShell<small>Command line</small>
              </label>
              <div className="method-main">
                <ol>
                  <li>
                    <h3>Open the installer</h3>
                    <p>
                      Once the release is available, open <code>CinderInstaller.exe</code>. It finds the
                      Discord apps on your PC. You won’t need administrator rights.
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
                    <h3>Install and launch</h3>
                    <p>
                      Select <strong>Install</strong> and wait for Cinder to prepare its own copy of
                      Discord. This installer adds a separate Cinder shortcut to the Start menu.
                      Use your existing Discord shortcut for regular Discord.
                    </p>
                  </li>
                </ol>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Open PowerShell</h3>
                    <p>
                      Use PowerShell 5.1 or 7. Once it’s available, start the official{' '}
                      <code>install.ps1</code> installer. It checks for Discord and can offer Phoenix if
                      it’s missing.
                    </p>
                  </li>
                  <li>
                    <h3>Choose a channel</h3>
                    <p>
                      Keep Stable for regular Discord. For a test client, use <code>-Channel ptb</code>{' '}
                      or <code>-Channel canary</code>. Channels share settings and plugins.
                    </p>
                  </li>
                  <li>
                    <h3>Choose a shortcut</h3>
                    <p>
                      A first Stable install uses <code>-Mode Replace</code> by default. Your Discord
                      shortcut opens Cinder. Choose <code>-Mode Alongside</code> to keep the shortcuts
                      separate. PTB and Canary always install alongside Stable.
                    </p>
                  </li>
                </ol>
              </div>
            </fieldset>
          </div>
          <aside>
            <h3>Is my PC supported?</h3>
            <p>
              Open <strong>Settings → System → About</strong>. Under System type, look for an x64-based
              processor.
            </p>
            <p>Windows on ARM isn’t supported yet.</p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </section>

        <section className="setup-guide" id="mac">
          <div>
            <SetupHeading system="macOS" />
            <p className="mac-access">
              <strong>Apple silicon and Discord Stable only.</strong> No public installer is available yet.
              You can review the code on GitHub and run setup from a checkout.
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
                      Once released, open <code>CinderInstaller.dmg</code> and launch{' '}
                      <strong>Cinder Installer</strong>. The app isn’t notarized.{' '}
                      <a href="/security#downloads">Review the download checks</a>.
                    </p>
                  </li>
                  <li>
                    <h3>Choose how Discord opens</h3>
                    <p>
                      Leave <strong>Open Cinder when Discord opens</strong> checked to use your
                      usual Dock icon and Discord links. Uncheck it for a separate launcher. Click{' '}
                      <strong>Install</strong>.
                    </p>
                  </li>
                </ol>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Start the shell installer</h3>
                    <p>
                      Once released, use the official <code>install.sh</code> in Terminal. It runs the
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
                    <h3>Choose how to launch</h3>
                    <p>
                      Choose <code>--mode alongside</code> for separate apps or{' '}
                      <code>--mode replace</code> to use your usual Discord icon. Confirm the install and
                      open Cinder.
                    </p>
                  </li>
                </ol>
              </div>
            </fieldset>
            <details>
              <summary>What happens on first launch?</summary>
              <p>
                Cinder installs in <code>~/Applications</code> without an administrator password. Its
                copy of Discord has separate login data, so you may need to sign in again.
              </p>
              <p>
                Hold <strong>Option</strong> while starting Cinder to open regular Discord.
              </p>
            </details>
          </div>
          <aside>
            <h3>Is my Mac supported?</h3>
            <p>
              Open the <strong>Apple menu → About This Mac</strong>. Look for an Apple M-series chip.
              Intel Macs aren’t supported.
            </p>
            <p>Some plugins are still in development for Mac. Themes aren’t available yet.</p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </section>

        <section className="setup-guide" id="linux">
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
                      Once released, run the official <code>install.sh</code> in a terminal. It checks
                      for required tools and finds Phoenix or offers a download.
                    </p>
                  </li>
                  <li>
                    <h3>Choose your launcher</h3>
                    <p>
                      The installer picks a mode based on the Discord app it finds. To choose
                      yourself, use <code>--mode alongside</code> for a separate launcher or{' '}
                      <code>--mode replace</code> to open Cinder from Discord’s usual shortcut.
                    </p>
                  </li>
                  <li>
                    <h3>Confirm and launch</h3>
                    <p>
                      Review the install location and Discord version. Confirm setup, then open
                      the app named in the final step. Your original Discord files stay in place.
                    </p>
                  </li>
                </ol>
              </div>
              <div className="method-alt">
                <ol>
                  <li>
                    <h3>Open the Debian package</h3>
                    <p>
                      Once released, open <code>cinder-setup_&lt;version&gt;_all.deb</code> in your
                      software app. Choose Install. Your package manager may ask for an administrator
                      password.
                    </p>
                  </li>
                  <li>
                    <h3>Open Cinder from the app menu</h3>
                    <p>
                      The package adds the setup tool and its dependencies. The first time you open
                      Cinder it installs the app for your user.
                    </p>
                  </li>
                  <li>
                    <h3>Confirm and launch</h3>
                    <p>
                      Check the Discord version in the setup window, confirm the install and wait for it
                      to finish. Choose Open Discord or Open Cinder.
                    </p>
                  </li>
                </ol>
              </div>
            </fieldset>
          </div>
          <aside>
            <h3>Is my system supported?</h3>
            <p>
              In Terminal, run <code>uname -m</code>. Look for <code>x86_64</code>. The installer also
              checks for Python 3.9 or later.
            </p>
            <p>
              If Phoenix says “No Access”, Discord hasn’t enabled the native app for your account yet.
            </p>
            <a className="textlink" href="/builds">
              Check Discord builds →
            </a>
          </aside>
        </section>

        <section className="setup-help" aria-labelledby="troubleshooting">
          <h2 id="troubleshooting" tabIndex={-1}>Troubleshooting</h2>
          <details id="updates">
            <summary>Check for updates or install one</summary>
            <p data-system="windows">
              <strong>Windows</strong> · Open <strong>Plugins → Updater</strong>. In the default
              notification mode, <strong>Check for Updates</strong> looks for a release. Choose{' '}
              <strong>Update now</strong> to download it. Close Discord to finish or choose{' '}
              <strong>Restart</strong> when it’s ready.
            </p>
            <p data-system="windows">
              While Cinder is paused, a separate window may ask <strong>Install Cinder [version]
              now?</strong> In the default mode, <strong>Yes</strong> approves only the Cinder release
              and Discord build shown. <strong>No</strong> leaves Cinder paused. Run the installer to
              update later.
            </p>
            <p data-system="windows">
              Cinder checks about every six hours. Turn on <strong>Automatically update</strong> to
              download releases in the background and install when Discord closes. To stop automatic
              checks, set <code>"updates": "off"</code> in <code>launcher.json</code>.
            </p>
            <p data-system="mac">
              <strong>macOS</strong> · To install a newer release, open the latest Cinder Installer
              and choose <strong>Repair / Update</strong>. This rebuilds Cinder’s copy of Discord.
            </p>
            <p data-system="linux">
              <strong>Linux</strong> · For a release install, <code>cinder --update</code> runs the
              saved installer and installs the newest release.
            </p>
            <p data-system="mac linux">
              In the shell installer, <code>--update</code> installs the latest release.{' '}
              <code>--check-update</code> checks Discord compatibility. If you see an update
              question, choose <strong>Update</strong> to install or <strong>Not now</strong> to wait.
              Press Enter in a terminal to wait. If Discord needs that release, Cinder stays paused
              until you update.
            </p>
          </details>
          <details id="repair">
            <summary>Repair a broken installation</summary>
            <p data-system="windows">
              <strong>Windows</strong> · Choose your Discord channel and select <strong>Repair</strong>
              {' '}in Cinder Installer. In PowerShell, use <code>-Repair</code> for the current
              release or <code>-Update</code> for the newest one.
            </p>
            <p data-system="mac">
              <strong>macOS</strong> · Quit Discord and choose <strong>Repair / Update</strong> in
              Cinder Installer. Use Discord Stable on an Apple silicon Mac.
            </p>
            <p data-system="mac linux">
              <strong>Linux and macOS</strong> · For a shell install, run the saved <code>install.sh</code> with <code>--repair</code>
              {' '}to reinstall the current release.
            </p>
          </details>
          <details id="backup">
            <summary>Back up or restore settings</summary>
            <p>
              Open <strong>Backup &amp; Restore</strong> in Cinder settings. Choose{' '}
              <strong>Export Settings</strong> and save the JSON file outside the Cinder folder.
              Keep it private.
            </p>
            <p>
              To restore a Cinder backup, choose <strong>Import Settings</strong> and select the file.
              Importing replaces your current settings, so export a copy first.
            </p>
          </details>
          <details id="discord">
            <summary>What if Discord updates first?</summary>
            <p data-system="windows linux">
              Windows and Linux can use a <a href="/security#maps">signed patch map</a> that matches
              your Discord files. If no map fits, Cinder can scan the new build on your computer.
              This can take longer. You don’t need to download a map yourself.
            </p>
            <p data-system="mac">
              The Mac launcher checks each new Discord build locally, even if a map is listed on
              the <a href="/builds">Builds page</a>. Allow extra time on the first launch.
            </p>
            <p>If the installer says the Discord build is unsupported, you may see three choices.</p>
            <p>
              <strong>Pause Cinder</strong> opens regular Discord while you wait for support.
            </p>
            <p>
              <strong>Skip update</strong> can keep an installer-managed copy on its current build.
              Discord can still update its own installation.
            </p>
            <p>
              <strong>Uninstall Cinder</strong> removes Cinder. Choose this if you want to return
              to regular Discord permanently.
            </p>
          </details>
          <details id="remove">
            <summary>Return to regular Discord or uninstall Cinder</summary>
            <p>
              If you installed alongside Discord, quit Cinder and open Discord from its original
              shortcut. If Cinder took over your shortcuts, uninstall it to restore them.
            </p>
            <p>
              Export a backup from Cinder settings first. Uninstalling normally keeps your settings.
              Choose to delete them only if you want to erase that data.
            </p>
            <p data-system="windows">
              <strong>Windows</strong> · Use Installed apps or select Uninstall in the installer for your
              channel. PowerShell accepts <code>-Uninstall</code> and <code>-KeepPhoenix</code>. The{' '}
              <code>-Purge</code> option deletes settings for all channels.
            </p>
            <p data-system="mac">
              <strong>macOS</strong> · Choose Uninstall in Cinder Installer. It restores the launch
              entries it changed and removes Cinder and its copies of Discord.
            </p>
            <p data-system="linux">
              <strong>Linux</strong> · Run <code>cinder --uninstall</code>. Removing the Debian package
              alone leaves the per-user install in place.
            </p>
            <p data-system="mac linux">
              The shell installer accepts <code>--uninstall</code>. Add <code>--keep-phoenix</code> to
              keep a downloaded copy of Phoenix. <code>--purge</code> deletes your settings.
            </p>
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
