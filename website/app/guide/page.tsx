import { SiteText } from '../../components/Site';
import content from '../../generated/content.json';

import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';
import { comesLater, out, outFor } from '../../components/systems';

export const metadata = pageMetadata('/guide');

export default function Guide() {
  return (
    <>
      <article className="rail inner prose">
        <h1>
          <SiteText field="">Desktop guide</SiteText>
        </h1>
        <p className="lead">
          Cinder runs inside Discord Phoenix, the native desktop client.{' '}
          {release.released
            ? `Version ${release.version} is out for ${outFor}. ${comesLater || ''}`
            : 'It’s currently in testing. Public installers are still to come.'}
        </p>
        <h2>Check your computer</h2>
        <p>
          <a href="/builds">Check your Discord build and channel</a>
        </p>
        <ul className="systems" dangerouslySetInnerHTML={{ __html: content.platforms }} />
        <p>
          Windows on ARM is in development. Intel Macs and Linux on ARM have no Cinder build. Mobile work
          is exploratory. The browser version of Discord can’t run Cinder.
        </p>
        <a className="textlink" href="/install">
          Install Cinder
        </a>
        <h2>Choose how Discord opens</h2>
        <p>
          <strong>Replace</strong> looks like the real Discord: your usual Discord icon opens Discord with
          Cinder. Uninstalling puts everything back.
        </p>
        <p>
          <strong>Alongside</strong> gives Cinder its own icon, and Discord’s shortcuts stay as they are. Pick
          this if you want to use both.
        </p>
        <p>
          Both modes leave your original Discord files in place. On Windows, a first Stable install
          uses Replace. For Alongside, choose it in the installer window or add <code>-Mode Alongside</code>{' '}
          to the PowerShell command.
        </p>
        {out('mac') && (
          <p>
            On Mac, clear <strong>Open Cinder when Discord opens</strong> for Alongside.
          </p>
        )}
        {out('linux') && <p>On Linux, check the installer’s summary to see which icon to use.</p>}
        <h2>Bring your settings</h2>
        <p>
          Open User Settings and look for Cinder. In Backup &amp; Restore, import a settings file from
          Cinder or Vencord. Save a local backup before changing machines. Cloud sync isn’t available.
        </p>
        <p id="themes">
          On Windows and Linux, Phoenix theme files can change colours. Only colour variables carry over
          from CSS themes. Layout rules and selectors have no effect.
        </p>
        <h2>When Discord updates</h2>
        <p>
          The first launch can take longer while Cinder checks the new build. Windows and Linux can
          save time with a matching <a href="/security#maps">signed patch map</a> or scan locally.
          The Mac launcher checks new builds locally. On the <a href="/builds">Builds page</a>, read
          the compatibility rating to see whether some features may be missing.
        </p>
        <p>
          If the installer offers <strong>Pause Cinder</strong>, choose it to use regular Discord
          while you wait for support. You can keep Cinder installed.
        </p>
        <p>
          Uninstalling normally keeps your settings. Choose the purge option only if you want to remove
          them too.
        </p>
        <p>
          <a href="/install#updates">Updates, compatibility and removal</a>
        </p>
        <a className="textlink" href="/security">
          Read about account risk and security
        </a>
      </article>
    </>
  );
}
