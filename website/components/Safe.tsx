import { Shown } from './Hidden';

export default function Safe() {
  return (
    <section className="rail late" id="safe">
      <h2>Safe and private</h2>
      <div className="two">
        <dl className="promises">
          <dt>No tracking</dt>
          <dd>
            Cinder has no accounts or ads. Your messages, your settings and your Discord account never
            reach us.
          </dd>
          <dt>Your login stays yours</dt>
          <dd>
            Cinder doesn’t read your login token. The most it does is hide it from plugins and pass it on to
            Discord unread.
          </dd>
          <dt>Nothing hidden</dt>
          <dd>
            All of the code is public. <a href="/project">See who makes Cinder and where the code is</a>.
          </dd>
          <dt>Easy to remove</dt>
          <dd>
            You can <a href="/install#remove">uninstall Cinder</a> at any time.
          </dd>
        </dl>
        <div className="contacts">
          <h3>Who Cinder contacts on its own</h3>
          <ul>
            <li>
              <b>Our server</b> for new Cinder versions and for the notes that match your version of Discord.
            </li>
            <li>
              <b>GitHub</b> when you open the Windows installer, to look for a newer version.
            </li>
            <li>
              <b>Discord</b> to download Discord, and as part of the app you use.
            </li>
            <li>
              <b>PyPI</b>, where Python’s add-ons come from, on Linux and only if nothing on your computer can unpack Discord.
            </li>
          </ul>
          <p>They see your IP address, as with any download.</p>
          <p>
            <strong>Plugins are your choice.</strong> Some need another service.
            <Shown plugins={['Translate']}>
              {' '}
              Translate, for example, sends the text you translate to a translation service.
            </Shown>{' '}
            Only turn on plugins you trust.
          </p>
          <p>
            Only three run from the start: Settings, Updater and NoTrack. NoTrack removes most of Discord’s own
            analytics.
          </p>
        </div>
      </div>
      <p className="get-more">
        <a className="textlink" href="/privacy">
          Full privacy details
        </a>
        <a className="textlink" href="/security">
          What changes on your computer
        </a>
      </p>
    </section>
  );
}
