import { SiteText } from '../../components/Site';
import content from '../../generated/content.json';

export const metadata = { title: 'Desktop guide' };

export default function Guide() {
  return (
    <>
      <article className="rail inner prose">
        <h1>
          <SiteText field="">Desktop guide</SiteText>
        </h1>
        <p className="lead">
          Cinder runs inside Discord Phoenix, the native desktop client. It’s currently in testing.
          Public installers are still to come.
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
          See installers for each platform
        </a>
        <h2>Choose how Discord opens</h2>
        <p>
          <strong>Install alongside</strong> gives Cinder its own launcher. Pick this if you want to keep
          opening regular Discord from the same shortcut.
        </p>
        <p>
          <strong>Replace Discord</strong> makes your usual Discord shortcut open Cinder. The installer
          can restore the original launch behaviour when you uninstall.
        </p>
        <p>
          On Windows and macOS, Cinder prepares a separate copy of the app. On Linux, it loads the
          runtime at launch. On Mac, the separate copy may ask you to sign in again.
        </p>
        <h2>Bring your settings</h2>
        <p>
          Open User Settings and look for Cinder. In Backup &amp; Restore, import a settings file from
          Cinder or Vencord. Save a local backup before changing machines. Cloud sync isn’t available.
        </p>
        <p>
          On Windows and Linux, Phoenix theme files can change colours. Only colour variables carry over
          from CSS themes. Layout rules and selectors have no effect.
        </p>
        <h2>When Discord updates</h2>
        <p>
          A new Discord build can break a plugin or stop Cinder from loading. If Cinder can’t prepare the
          new build, use regular Discord while you wait for compatibility.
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
