import { SiteText } from '../../components/Site';
import { PluginCount } from '../../components/Hidden';
import { comesLater, out, outFor } from '../../components/systems';
import links from '../../components/links.json';
import release from '../../components/release.json';
import content from '../../generated/content.json';
import missing from '../../generated/missing.json';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/vencord');

export default function Vencord() {
  return (
    <article className="inner rail story">
      <h1>
        <SiteText field="">Vencord plugins on Discord Phoenix</SiteText>
      </h1>
      <p className="lead">
        Looking for Vencord for Discord Phoenix? Vencord itself is made for Discord’s usual app. Cinder, a separate mod,
        brings many of its plugins to the new one.
      </p>
      <p>
        Vencord works by changing the web code of Discord’s usual app. Discord Phoenix is a native app without that code,
        so a mod for it has to be built differently. That’s why Cinder exists.
      </p>
      <p>
        Cinder is based on <a href="https://github.com/Vendicated/Vencord">Vencord</a> but is no version of it. The
        Vencord team doesn’t make, check or support Cinder, so please ask us when something doesn’t work.
      </p>
      <section id="same">
        <h2>What stays the same</h2>
        <ul className="points">
          <li>
            <b>The plugins:</b> <PluginCount names={content.names} /> to pick from, most of them under the names you
            know. <a href="/library">See all plugins for Discord Phoenix</a>.
          </li>
          <li>
            <b>The settings:</b> they sit inside Discord’s own settings, and each plugin has a switch.
          </li>
          <li>
            <b>Making plugins:</b> the code looks like Vencord’s, and many plugins need only small changes.{' '}
            <a href="/docs-vencord">How to bring a Vencord plugin over</a>.
          </li>
          <li>
            <b>The risk:</b> client mods are against Discord’s Terms of Service and can put your account at risk.
          </li>
        </ul>
      </section>
      <section id="different">
        <h2>What’s different</h2>
        <ul className="points">
          <li>
            <b>The app:</b> Cinder needs Discord Phoenix, and Discord opens it to some accounts only.{' '}
            <a href="/#access">What that means for you</a>.
          </li>
          <li>
            <b>Themes:</b> a Vencord theme only changes colours here. The new app has no layout that a theme could
            change.
          </li>
          <li>
            <b>Buttons:</b> some plugins put theirs in the right-click menu, because the bar over a message takes no new
            ones.
          </li>
          {release.released && (
            <li>
              <b>Your system:</b> Cinder {release.version} is out for {outFor}
              {out('windows') && ' on a 64-bit PC (x64)'}. {comesLater} There’s no browser version.
            </li>
          )}
        </ul>
      </section>
      <section id="missing">
        <h2>What doesn’t work</h2>
        <p>
          Some plugins are here with a part missing. The <a href="/library">plugin list</a> calls those “Partial” and
          mostly says what’s missing. There’s also no cloud sync for settings.
        </p>
        <p>These {missing.length} Vencord plugins aren’t in Cinder:</p>
        <ul className="absent">
          {missing.map(([name, text]) => (
            <li key={name}>
              <b>{name}</b> {text}
            </li>
          ))}
        </ul>
        <p>
          Plugins that only make sense in a web app aren’t in this list. Neither are the ones for things that Discord
          Phoenix does by itself.
        </p>
      </section>
      <section id="move">
        <h2>Bring your settings</h2>
        <ol className="points">
          <li>Export your settings in Vencord. You get a file.</li>
          <li>
            <a href="/install">Install Cinder</a> and open <strong>Backup &amp; Restore</strong> in Cinder settings.
          </li>
          <li>
            Choose <strong>Import Settings</strong> and select that file.
          </li>
        </ol>
        <p>
          Only plugins that Cinder has too are taken over. Discord’s own files stay as they are, and so does Vencord in
          them.
        </p>
        <p>
          On Windows, your usual icon then opens Discord with Cinder. To keep both within reach, choose Alongside
          while installing: Cinder then gets its own icon.
        </p>
        <a className="textlink" href={links.discord}>
          Ask us on Discord
        </a>
      </section>
    </article>
  );
}
