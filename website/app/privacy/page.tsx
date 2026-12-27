import { SiteText } from '../../components/Site';
import StatsSwitch from '../../components/StatsSwitch';
import Enhancements from '../../components/Enhancements';
import { pageMetadata } from '../../components/metadata';
import Copy from '../../components/Copy';
import PowerShellCommand from '../../components/PowerShellCommand';
import release from '../../components/release.json';
import { out } from '../../components/systems';
export const metadata = pageMetadata('/privacy');

export default function Privacy() {
  return (
    <>
      <Enhancements />
      <article className="inner rail handbook">
        <h1>
          <SiteText field="">Privacy</SiteText>
        </h1>
        <p className="lead">
          Cinder has no accounts, no ads and no tracking. This page says what our server sees when you visit
          this website, download Cinder or use it.
        </p>
        <div className="notice">
          <strong>In short:</strong> our server keeps a log with IP addresses for 14 days. Your messages, your
          settings and your Discord account never reach us.
        </div>
        <div className="reader">
          <aside aria-label="Privacy topics">
            <a href="#who">Who runs this</a>
            <a href="#server">What the server sees</a>
            <a href="#statistics">Statistics</a>
            <a href="#website">This website</a>
            <a href="#cinder">Cinder on your computer</a>
            <a href="#plugins">Plugins</a>
            <a href="#contact">When you write to us</a>
            <a href="#rights">Your rights</a>
          </aside>
          <div>
            <section id="who">
              <h2>Who runs this</h2>
              <p>
                Inimi runs cinder.inimi.dev and is responsible for the data described here. For anything about
                your data, write to <a href="mailto:contact@inimi.dev">contact@inimi.dev</a>.
              </p>
            </section>
            <section id="server">
              <h2>What the server sees</h2>
              <p>
                Opening a page here, downloading Cinder, looking for an update and fetching a patch map are all
                requests to our server. It writes a line to its log for most of them:
              </p>
              <ul>
                <li>your IP address</li>
                <li>the date and time</li>
                <li>what was requested, whether it worked and how large the answer was</li>
                <li>the page you came from, if your browser says so</li>
                <li>the name your browser or program gives itself, often with your operating system</li>
              </ul>
              <p>If your AI tool uses our docs server, the log shows that it sent a request, but not what it asked for.</p>
              <p>
                <strong>Why.</strong> To keep the server running, find errors and stop attacks. The law calls
                this a legitimate interest (Article 6(1)(f) of the GDPR).
              </p>
              <p>
                <strong>How long.</strong> The log is deleted after 14 days. Requests from before 24 December
                2026 are in an older log, and the last of those will be gone by mid-February 2027.
              </p>
              <p>
                <strong>Who else.</strong> The server is in the EU, at Amazon Web Services. Requests reach it
                through Cloudflare, which protects it from attacks. Both handle this data for us, and
                Cloudflare can do so outside the EU. Read{' '}
                <a href="https://www.cloudflare.com/privacypolicy/">Cloudflare’s privacy policy</a>. We don’t
                sell the data or give it to advertisers.
              </p>
            </section>
            <section id="statistics">
              <h2>Statistics</h2>
              <p>
                We count visits to this website and downloads of the install scripts and installers to see how many
                there are and which systems matter most. The server adds a line like this one:{' '}
                <code>2026-12-24 visit windows</code>. It has the day, what was opened or downloaded and the
                operating system. It has no IP address, no time and nothing that tells one visitor from another.
              </p>
              <p>
                Bots aren’t counted, and neither are Cinder’s own requests for updates and patch maps.
              </p>
              <h3>Opting out</h3>
              <StatsSwitch />
              <ul>
                <li>
                  If your browser sends “Do Not Track” or “Global Privacy Control”, you are never counted.
                </li>
                {out('windows') && (
                  <li>
                    In PowerShell, add <code>?stats=off</code> to the address of the script:
                    <PowerShellCommand
                      command={release.powershell.replace(/https:\S+/, "'$&?stats=off'")}
                      label="Copy the command without statistics"
                    />
                  </li>
                )}
                {(out('mac') || out('linux')) && (
                  <li>
                    In a terminal, do the same with this one:
                    <Copy
                      text={release.shell.replace(/https:\S+/, "'$&?stats=off'")}
                      label="Copy the terminal command without statistics"
                    />
                  </li>
                )}
              </ul>
            </section>
            <section id="website">
              <h2>This website</h2>
              <p>
                Our pages set no cookies for visitors, except one that remembers if you opt out of the
                statistics. The team’s sign-in for editing the site uses cookies too.
                Cloudflare may set a cookie of its own when it checks that a visitor isn’t a bot.
              </p>
              <p>
                If you turn off “Show privacy notes” in the <a href="/library">plugin directory</a>, your browser
                remembers that. It isn’t sent to us.
              </p>
              <p>
                The course for plugin makers remembers your progress and your code in your browser. We never get
                them.
              </p>
              <p>Links to GitHub, Discord and other sites lead to services with their own privacy rules.</p>
            </section>
            <section id="cinder">
              <h2>Cinder on your computer</h2>
              <p>
                Your settings, plugin data and logs stay on your computer. Cinder doesn’t send us usage data,
                crash reports, messages or anything about your Discord account. On its own, it contacts:
              </p>
              <ul>
                <li>
                  <strong>our server</strong>, for new Cinder versions and for patch maps that match your version of
                  Discord. These requests appear in the log described under <a href="#server">What the server sees</a>.
                </li>
                <li>
                  <strong>GitHub</strong>, when you open the Windows installer. It checks for a newer version there and
                  downloads it if you agree. GitHub sees your IP address as soon as the installer checks, and{' '}
                  <a href="https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement">
                    its privacy statement
                  </a>{' '}
                  applies.
                </li>
                <li>
                  <strong>Discord’s servers</strong>, to download Discord, and as part of the Discord app you
                  use. Cinder prepares the four credits in the background. Once you sign in, it asks Discord
                  through your account for any missing names, avatars, decorations and name styles. It keeps
                  the results in memory and loads the pictures from Discord. It sends no credit lookups to
                  Cinder servers. <a href="https://discord.com/privacy">Discord’s privacy policy</a> covers what Discord
                  does.
                </li>
                <li>
                  <strong>PyPI</strong>, on Linux, only when nothing on your computer can unpack the Discord that
                  Cinder downloads. PyPI is where Python’s add-ons come from. It sees your IP address, your Python
                  version, your system and your processor type.
                </li>
              </ul>
              <p>
                The <a href="https://github.com/cindermod/cinder#privacy">README</a> lists when that happens
                and how to turn it off.
              </p>
            </section>
            <section id="plugins">
              <h2>Plugins</h2>
              <p>
                Some plugins need another service to work. Translate, for example, sends the text you translate
                to a translation service. That service then sees the text and your IP address.
              </p>
              <p>
                Only three plugins run from the start: Settings, Updater and NoTrack. NoTrack removes most of
                Discord’s own analytics. All others are off until you turn them on, so check what a plugin does first.
                The <a href="/library">plugin directory</a> tells you what each plugin sends and keeps.
              </p>
            </section>
            <section id="contact">
              <h2>When you write to us</h2>
              <p>
                If you send an email, we use your address and your message to answer you. We delete them when
                they are no longer needed. Ask us if you want that sooner. What you post on GitHub or in our
                Discord server is stored there, under the rules of those services.
              </p>
            </section>
            <section id="rights">
              <h2>Your rights</h2>
              <p>
                You can ask what we have about you, get a copy, and have it corrected or deleted. You can also
                ask us to limit how we use it, or object to it. Write to{' '}
                <a href="mailto:contact@inimi.dev">contact@inimi.dev</a>. To find you in the server’s log we need
                the IP address and roughly the time, because it holds no names.
              </p>
              <p>
                If you think we handle your data wrongly, you can complain to the data protection authority of
                the country you live in.
              </p>
              <p>
                When this page changes, the old versions stay readable in{' '}
                <a href="https://github.com/cindermod/cinder/commits/main/website/app/privacy/page.tsx">
                  its history on GitHub
                </a>
                .
              </p>
            </section>
          </div>
        </div>
      </article>
    </>
  );
}
