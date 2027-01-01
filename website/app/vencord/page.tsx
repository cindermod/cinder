import { SiteText } from '../../components/Site';
import { PluginCount } from '../../components/Hidden';
import { comesLater, out, outNow } from '../../components/systems';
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
        Cinder is based on <a href="https://github.com/Vendicated/Vencord">Vencord</a> but isn’t a version of it. The
        Vencord team doesn’t make, check or support Cinder, so please ask us if something doesn’t work.
      </p>
      <section id="same">
        <h2>What stays the same</h2>
        <ul className="points">
          <li>
            <b>The plugins.</b> There are <PluginCount names={content.names} /> to choose from, most of them under the
            names you know. <a href="/library">See all plugins for Discord Phoenix</a>.
          </li>
          <li>
            <b>The settings.</b> You’ll find them inside Discord’s own settings, and each plugin has a switch.
          </li>
          <li>
            <b>Making plugins.</b> The code looks like Vencord’s, and many plugins need only small changes.{' '}
            <a href="/docs-vencord">How to bring a Vencord plugin over</a>.
          </li>
          <li>
            <b>The risk.</b> Client mods are against Discord’s Terms of Service and can put your account at risk.
          </li>
        </ul>
      </section>
      <section id="different">
        <h2>What’s different</h2>
        <ul className="points">
          <li>
            <b>The app.</b> Cinder needs Discord Phoenix, and Discord only gives some accounts access to it.{' '}
            Read <a href="/#access">Do I need access to Discord’s new app?</a>
          </li>
          <li>
            <b>Themes.</b> A Vencord theme only changes colours here, because the new app has no layout that a theme
            could change.
          </li>
          <li>
            <b>Buttons.</b> Some plugins put theirs in the right-click menu, because new buttons can’t be added to the
            bar above a message.
          </li>
          {release.released && (
            <li>
              <b>Your system.</b> {outNow} {out('windows') && 'Windows needs a 64-bit PC (x64). '}
              {comesLater} There’s no browser version.
            </li>
          )}
        </ul>
      </section>
      <section id="missing">
        <h2>What doesn’t work</h2>
        <p>
          Some plugins are missing a part. The <a href="/library">plugin list</a> marks them as “Partial” and usually
          says what’s missing. There’s also no cloud sync for settings. Plugins made for BetterDiscord can’t run in
          Cinder.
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
          Phoenix already does.
        </p>
      </section>
      <section id="move">
        <h2>Bring your settings</h2>
        <ol className="points">
          <li>Export your settings in Vencord to a file.</li>
          <li>
            <a href="/install">Install Cinder</a> and open <strong>Backup &amp; Restore</strong> in Cinder settings.
          </li>
          <li>
            Choose <strong>Import Settings</strong> and select that file.
          </li>
        </ol>
        <p>
          Cinder only imports settings for plugins it also has. It doesn’t change Discord’s own files, so Vencord stays
          installed there.
        </p>
        <p>
          On Windows, your usual icon will then open Discord with Cinder. If you want to keep both, choose Alongside
          during installation, and Cinder will get its own icon.
        </p>
        <a className="textlink" href={links.discord}>
          Ask us on Discord
        </a>
      </section>
    </article>
  );
}
