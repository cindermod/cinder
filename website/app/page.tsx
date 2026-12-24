import { SiteText } from '../components/Site';
import content from '../generated/content.json';
import { readFileSync } from 'node:fs';
import { Scene, Playground } from '../components/Lookout';
import Features from '../components/Features';
import GetCinder from '../components/GetCinder';
import DiscordIcon from '../components/DiscordIcon';
import links from '../components/links.json';
import release from '../components/release.json';
export const metadata = { title: 'Cinder for Discord Phoenix' };

// A part of the page that isn't made yet. check_export.py refuses these, except with --preview.
function Later({ id, title, children }: { id: string; title: string; children: string }) {
  return (
    <section className="rail later" id={id}>
      <h2>{title}</h2>
      <p data-placeholder="">{children}</p>
    </section>
  );
}

export default function Home() {
  return (
    <>
      <Scene>
        <div className="art" aria-hidden="true">
          <div
            className="sky"
            dangerouslySetInnerHTML={{ __html: readFileSync('static/lookout.svg', 'utf8') }}
          />
          <div className="meteor"></div>
        </div>

        <div className="welcome">
          <h1 id="name">
            <img src="/static/cinder.svg" alt="Cinder" width="510" height="170" />
          </h1>
          <p>
            <SiteText field="homeTitle">Plugins for Discord Phoenix</SiteText>
          </p>
          <p className="preview-status">
            Phoenix is Discord’s native desktop app.
            {!release.released && (
              <span>
                <strong>In testing</strong> No public download yet.
              </span>
            )}
          </p>
          <div className="actions">
            <a className="primary" href="#get">
              <SiteText field="homeButton">{release.released ? 'Get Cinder' : 'Preview installation'}</SiteText>
            </a>
            <a href="#try">
              Try plugins{' '}
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M9 2v13m-6-6 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            </a>
            <a href={links.discord}>
              <DiscordIcon />
              Join the Discord
            </a>
          </div>
        </div>
      </Scene>
      <GetCinder />
      <Features />
      <Later id="screenshots" title="How it looks in Discord">
        Real screenshots: Cinder’s settings, the plugin list and one plugin’s settings.
      </Later>
      <Later id="plugins" title={content.count + ' plugins to pick from'}>
        Two slow rows with the plugins from the library.
      </Later>
      <section className="rail playground" id="try">
        <div className="split">
          <div>
            <h2>Try a plugin</h2>
            <p>
              Type something. This all happens on this page, nothing gets sent to Discord.
            </p>
          </div>
          <a className="textlink" href="/library">
            Browse all {content.count} plugins
          </a>
        </div>
        <Playground />
      </section>
      <Later id="updates" title="When Discord updates">
        Four small steps: Discord updates, Cinder checks, it fits, it starts. And what happens if it doesn’t fit.
      </Later>
      <Later id="safe" title="Safe and private">
        What Cinder contacts, what it doesn’t read, and where to look it up.
      </Later>
      <section className="rail availability" id="systems">
        <h2>Where Cinder runs</h2>
        <p>
          Feature support varies by system. Check your device and Discord version before you start.
        </p>
        <ul className="systems" dangerouslySetInnerHTML={{ __html: content.platforms }} />
        <a className="textlink" href="/builds">
          Compare Discord builds and device support
        </a>
      </section>
      <Later id="make" title="Make your own">
        One small piece of code and the way to the developer guide.
      </Later>
      <Later id="questions" title="Questions">
        Bans, Vencord, updates, removing it, and what it costs.
      </Later>
      <Later id="last" title="Ready when you are">
        Get Cinder and our Discord once more.
      </Later>
    </>
  );
}
