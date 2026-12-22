import { SiteText } from '../components/Site';
import content from '../generated/content.json';
import { readFileSync } from 'node:fs';
import { Scene, Playground } from '../components/Lookout';
import DiscordIcon from '../components/DiscordIcon';
import links from '../components/links.json';
export const metadata = { title: 'Cinder for Discord Phoenix' };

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
            <span><strong>In testing</strong> No public download yet.</span>
          </p>
          <div className="actions">
            <a className="primary" href="/install">
              <SiteText field="homeButton">Preview installation</SiteText>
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
      <section className="rail playground" id="try">
        <div className="split">
          <div>
            <h2>Try a plugin</h2>
            <p>
              Play with a few examples here while Cinder is in testing. Nothing gets sent to Discord.
            </p>
          </div>
          <a className="textlink" href="/library">
            Browse all {content.count} plugins
          </a>
        </div>
        <Playground />
      </section>
      <section className="rail availability">
        <h2>Where Cinder runs</h2>
        <p>
          Feature support varies by system. Check your device and Discord version before you start.
        </p>
        <ul className="systems" dangerouslySetInnerHTML={{ __html: content.platforms }} />
        <a className="textlink" href="/builds">
          Compare Discord builds and device support
        </a>
      </section>
    </>
  );
}
