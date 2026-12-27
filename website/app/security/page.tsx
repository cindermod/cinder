import { SiteText } from '../../components/Site';
import Enhancements from '../../components/Enhancements';
import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';
import { out } from '../../components/systems';

export const metadata = pageMetadata('/security');

export default function Security() {
  return (
    <>
      <Enhancements />
      <article className="inner rail handbook">
        <h1>
          <SiteText field="">Is Cinder safe?</SiteText>
        </h1>
        <p className="lead">
          Cinder runs inside Discord alongside your signed-in account. Read what changes on your
          computer, what Cinder checks and what access you give plugins.
        </p>
        <p>
          No client mod is without risk. Discord’s terms don’t allow them, so Discord can ban your account for using one.
        </p>
        <div className="notice">
          <strong>Found a problem?</strong> <a href="#report">Report it privately</a> before sharing
          details in public.
        </div>
        <div className="reader">
          <aside aria-label="Security topics">
            <a href="#changes">Your computer</a>
            <a href="#plugins">Account and plugins</a>
            <a href="#downloads">Downloads</a>
            <a href="#maps">Patch maps</a>
            <a href="#support">Supported versions</a>
            <a href="#scope">What to report</a>
            <a href="#report">Send a report</a>
          </aside>
          <div>
            <section id="changes">
              <h2>What changes on your computer</h2>
              <p>
                Cinder reads your local Phoenix installation to identify its build. It keeps its own
                program files, settings, plugin data, logs and build information. It leaves the original
                Discord application files in place.
              </p>
              <ul>
                <li>
                  <strong>Windows.</strong> Cinder prepares a patched copy under{' '}
                  <code>%LOCALAPPDATA%\Cinder</code>. The copy loses Discord’s original signing
                  certificate. Cinder also adds shortcuts and an entry in Windows’ list of installed apps.
                </li>
                <li>
                  <strong>Windows, in the background.</strong> Replace opens Discord with Cinder through its standard Windows startup entry when enabled.
                  Alongside leaves Discord startup unchanged and keeps Cinder closed by default.
                  The updater runs while Discord with Cinder is open and stops about two minutes after you quit.
                </li>
                <li>
                  <strong>macOS.</strong> The launcher makes a separate copy of Discord, signs it locally
                  and loads the Cinder runtime. The copy lacks the official app’s hardened runtime and
                  entitlements. Cinder stores its settings under{' '}
                  <code>~/Library/Application Support/Cinder</code>. The separate Discord session uses{' '}
                  <code>~/Library/Application Support/libdiscord</code>.
                </li>
                <li>
                  <strong>Linux.</strong> The launcher loads a shared library into the running client. It
                  doesn’t rewrite the Discord executable. The default Cinder data folder is{' '}
                  <code>~/.local/share/cinder</code>.
                </li>
              </ul>
              <p>
                Choosing to open Cinder in place of Discord redirects shortcuts and <code>discord://</code>{' '}
                links, and on a Mac also Discord’s login item. The installer records changes so it can undo
                them.
              </p>
              <p>
                A Phoenix copy downloaded by the scripts is managed separately and may be removed during
                uninstall. To see what you can keep, read <a href="/install#remove">Return to regular Discord or
                uninstall Cinder</a>.
              </p>
            </section>
            <section id="plugins">
              <h2>Your account and plugins</h2>
              <p>
                Cinder doesn’t read your login token. The most it does is hide it from plugins and pass it on to
                Discord unread. Discord’s client signs in with that token, so some of the messages Cinder handles
                contain it. On Windows, Linux and macOS, Cinder’s JavaScript and the plugins get these messages
                without it. None of Cinder’s code writes the token to a log or file on purpose, or sends it to anyone
                but Discord.{' '}
                <a href="https://github.com/cindermod/cinder/blob/main/SECURITY.md">SECURITY.md</a> has the
                details.
              </p>
              <p>
                Cinder’s Discord API requests go through the client, which handles authentication. That still
                lets plugins make requests as your account.
              </p>
              <h3>Where the sandbox ends</h3>
              <p>
                Cinder runs JavaScript in QuickJS. The runtime has memory and stack limits and an
                interrupt handler. Its module loader provides Cinder modules and local user plugin files.
                These limits don’t isolate one plugin from your account or create a separate operating
                system sandbox.
              </p>
              <p>
                Plugin APIs can read client data, react to messages, change outgoing text and make
                network requests. A plugin using an external service can send data to that service. Check
                what it sends before turning it on.
              </p>
              <p>
                Code you place in <code>userplugins</code> has the same access as Cinder. Only add
                plugins you trust. A valid Cinder download doesn’t vouch for a plugin you install later.
              </p>
            </section>
            <section id="downloads">
              <h2>Download checks</h2>
              <p>
                The installation scripts fetch release information over HTTPS. They check the size and
                SHA-256 digest of downloaded release files against the manifest before installing them.
                When downloading Phoenix, the scripts use Discord’s servers and check the package against
                the expected digest.
              </p>
              <p>
                These checks catch incomplete downloads and files that differ from the manifest. The
                manifest itself is signed. The scripts, and Cinder when it updates itself, check the signature
                with Cinder’s public key before they read the manifest, and stop without a good one. They
                can’t vouch for the script or installer you run first.
              </p>
              <p>
                The Windows installer carries its own payload. The Mac installer is not notarized. The
                signature on a patch map covers that map only.
              </p>
            </section>
            <section id="maps">
              <h2>Signed patch maps</h2>
              <p>
                A patch map records information for a particular Discord build so Cinder can avoid
                repeating a local scan. Cinder never uses a map just because it’s there.
              </p>
              <ol>
                <li>
                  <strong>Verify the signature.</strong> The map reader checks the format and verifies an
                  Ed25519 signature with the public key bundled in Cinder. A missing key or invalid
                  signature rules out that map.
                </li>
                <li>
                  <strong>Check the target.</strong> On Windows, the build, platform, architecture and
                  channel must match. A map for Canary can’t stand in for Stable.
                </li>
                <li>
                  <strong>Check the files.</strong> On Windows, each file to be changed must match its
                  expected original SHA-256. Cinder checks the resulting bytes against the map’s patched
                  hash before writing them. A file already matching the patched hash can be left alone.
                </li>
              </ol>
              <p>
                <strong>Linux uses a different check.</strong> The launcher can reuse cached symbols for
                the same binary. A new map must be signed, match Linux and the architecture, contain no
                edits, and match the executable’s exact SHA-256. That hash identifies the binary rather
                than separate build and channel checks.
              </p>
              <p>
                If there’s no suitable map, Cinder can scan locally. Some Windows configurations,
                including builds with app-access changes, always scan. The Linux scanner has a 120-second
                limit. The launcher reports whether it used a signed map or a local scan
                {out('linux') && (
                  <>
                    {' '}
                    in <code>cinder --status</code>
                  </>
                )}
                . If it times out, Discord starts without Cinder. The Mac
                launcher currently builds its symbol information locally.
              </p>
              <h3>If the signing key is compromised</h3>
              <p>
                The project will publish a release with a replacement public key and announce the change
                in the release notes and repository. Update to that release to reject signatures from the
                old key. Local scanning can operate without maps.
              </p>
            </section>
            <section id="support">
              <h2>Supported versions</h2>
              <p>
                Only the latest public release receives security fixes. Older releases and test builds aren’t
                supported.{' '}
                {release.released
                  ? 'Update first and check whether the problem still occurs before reporting it.'
                  : 'There’s no supported public release during this preview. Once releases begin, update and check whether the problem still occurs before reporting it.'}
              </p>
            </section>
            <section id="scope">
              <h2>What to report</h2>
              <p>
                Please report problems in Cinder’s installers, launcher, map verification, patcher,
                runtime, bundled plugins or plugin APIs. Examples include unexpected file changes or
                elevated access, acceptance of an invalid map, unsafe handling of incoming data,
                disclosure of private messages and actions another person can trigger remotely.
              </p>
              <p>
                Report Discord bugs to Discord. The Cinder policy excludes third-party plugins you
                install yourself and problems that require someone to already control your computer or
                user account. The loss of the original signature on a modified copy is expected.
              </p>
              <p>
                Using a client mod violates Discord’s terms. The risk of Discord acting against your account is yours
                when you use Cinder, so please don’t report it as a security problem.
              </p>
            </section>
            <section id="report">
              <h2>Send a private report</h2>
              <p>
                Email <a href="mailto:security@inimi.dev?subject=%5BCINDER%5D%20">security@inimi.dev</a>.
                Start the subject with <code>[CINDER]</code> so the team can find it. Keep details out of
                public issues and the Discord server. You can also report it privately on GitHub: open the
                repository’s Security tab and choose Report a vulnerability.
              </p>
              <ul>
                <li>Describe the problem, its impact and how to reproduce it.</li>
                <li>
                  Include the Cinder version from <code>version.txt</code>
                  {out('linux') && (
                    <>
                      {' '}
                      (on Linux, <code>cinder --version</code> prints it)
                    </>
                  )}
                  , operating system, Discord build and channel.
                </li>
                <li>
                  Say whether the issue is already public. Remove tokens, personal information and
                  private messages from any examples.
                </li>
              </ul>
              <p>
                The team will acknowledge your report within seven days and keep you updated. Please
                allow time for a fix before publishing details. You’ll receive credit in the release
                notes unless you ask to remain anonymous.
              </p>
            </section>
          </div>
        </div>
      </article>
    </>
  );
}
