import { SiteText } from '../components/Site';
import content from '../generated/content.json';
import { readFileSync } from 'node:fs';
import { Scene, Playground } from '../components/Lookout';
import Features from '../components/Features';
import GetCinder from '../components/GetCinder';
import DiscordIcon from '../components/DiscordIcon';
import StatusPin from '../components/StatusPin';
import links from '../components/links.json';
import homeButton from '../components/homeButton.mjs';
import release from '../components/release.json';
import { comesLater, outFor } from '../components/systems';
import plugins from '../generated/plugins.json';
import Screenshots from '../components/Screenshots';
import Shelf from '../components/Shelf';
import Updates from '../components/Updates';
import Safe from '../components/Safe';
import { PluginCount, Shown } from '../components/Hidden';
import Questions from '../components/Questions';
import { pageMetadata } from '../components/metadata';
export const metadata = pageMetadata('/');

// Some of the plugins that work on Windows, with a description that fits on one line.
const shelf = (plugins as (string | string[])[][])
  .filter(([, text, ratings]) => ratings[0] === 'Ported' && text.length <= 66 && !/Vencord|!/.test(String(text)))
  .map(([name, text]) => [String(name), String(text).replace(/\.$/, '')])
  .slice(0, 36);

const playground = ['TextReplace', 'ClearURLs', 'CharacterCounter'];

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
            <img src="/static/cinder.svg" alt="Cinder" width="510" height="170" />{' '}
            <span>
              <SiteText field="homeTitle">Plugins for Discord Phoenix</SiteText>
            </span>
          </h1>
          <p className="preview-status">
            Phoenix is Discord’s new native desktop app. Cinder is a free mod for it, based on Vencord.
            <StatusPin />
          </p>
          <div className="actions">
            <a className="primary" href="#get">
              <SiteText field="homeButton">{homeButton}</SiteText>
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
      <Screenshots />
      <section className="rail late" id="plugins">
        <div className="split">
          <h2>
            <PluginCount names={content.names} /> plugins to choose from
          </h2>
          <a className="textlink" href="/library">
            All plugins for Discord Phoenix
          </a>
        </div>
        <Shelf plugins={shelf} />
      </section>
      <Shown plugins={playground}>
        <section className="rail playground" id="try">
          <div className="split">
            <div>
              <h2>Try a plugin</h2>
              <p>
                Type something. Everything happens on this page. Nothing is sent to Discord.
              </p>
            </div>
            <a className="textlink" href="/library">
              Browse all plugins
            </a>
          </div>
          <Playground />
        </section>
      </Shown>
      <Updates />
      <Safe />
      <section className="rail late" id="systems">
        <h2>Where Cinder runs</h2>
        <p className="lead">
          {release.released && `Cinder is out for ${outFor}. ${comesLater || ''} `}Windows has the most plugins. On Mac and
          Linux, some things are still missing.
        </p>
        <ul className="systems" dangerouslySetInnerHTML={{ __html: content.platforms.replace(/<p>.*?<\/p>/g, '') }} />
        <p>
          Cinder doesn’t run on Windows on ARM, Intel Macs, Linux on ARM or phones yet. It can’t run in the browser
          version of Discord.
        </p>
        <a className="textlink" href="/builds">
          Compare Discord versions and systems
        </a>
      </section>
      <section className="rail late" id="make">
        <div className="two">
          <div>
            <h2>Make your own</h2>
            <p>
              This is a complete plugin. When you type <code>o/</code>, your message will say 👋 instead. Replace “You”
              with your name.
            </p>
            <p>
              The developer guide goes through it line by line, and you can test it without opening Discord. You can
              also learn it step by step in our <a href="/learn">interactive course</a>.
            </p>
            <a className="big-button" href="/developers">
              Make a plugin or theme
            </a>
          </div>
          <pre tabIndex={0} aria-label="The code of a small plugin">
            <code dangerouslySetInnerHTML={{ __html: content.wave }} />
          </pre>
        </div>
      </section>
      <Questions />
      <section className="rail late" id="last">
        <img src="/static/spark.svg" alt="" width="64" height="64" loading="lazy" />
        <h2>Ready when you are</h2>
        <p>
          {release.released
            ? 'Get Cinder, or come say hi first.'
            : 'Cinder isn’t out yet. We’ll announce it on our Discord when it is.'}
        </p>
        <div className="actions">
          <a className="primary" href="#get">
            Get Cinder
          </a>
          <a href={links.discord}>
            <DiscordIcon />
            Join the Discord
          </a>
        </div>
        <p className="help">
          Cinder gets better with help from the people who use it. <a href="/contributing">Help us make it better</a>
        </p>
      </section>
    </>
  );
}
