import { SiteText } from '../../components/Site';
import content from '../../generated/content.json';
import { PluginCount } from '../../components/Hidden';
import Directory from '../../components/Directory';
import release from '../../components/release.json';
import plugins from '../../generated/plugins.json';
import notes from '../../generated/notes.json';
import { pageMetadata } from '../../components/metadata';
import { out } from '../../components/systems';
export const metadata = pageMetadata('/library');

export default function Library() {
  return (
    <>
      <div className="rail inner">
        <h1>
          <SiteText field="">Plugins for Discord Phoenix</SiteText>
        </h1>
        <p className="lead">
          Cinder {release.released && release.version} comes with <PluginCount names={content.names} /> plugins to
          choose from. To turn them on, open User Settings → Cinder Settings → Plugins. Settings, Updater and NoTrack
          always run.
        </p>
        <p className="also">
          Don’t have Cinder? <a href="/install">Install Cinder for Discord Phoenix</a>. Used Vencord before?{' '}
          <a href="/vencord">See what’s the same and what isn’t</a>.
        </p>
        <details className="key">
          <summary>How to read the ratings</summary>
          <p>
            The project tracks Windows x64 first. “Ported” means the team lists it as working. “Partial”
            means some parts are missing. “Built in” means Cinder provides the feature directly.
          </p>
          <p>
            “Untested” means a port still needs a live check. “Unconfirmed” means the project hasn’t
            documented a separate result on that system. “Unavailable” indicates a known gap. A plugin
            without a progress entry is “Unrated”.
          </p>
          <p>
            {!out('linux') && 'Cinder isn’t out for Linux yet. '}On Linux, some plugins lack something that Cinder can’t do
            there yet. They are “Partial” or “Unavailable”. The others have the same rating as on Windows, but not each of
            them has been tried on Linux.{' '}
            <a href="https://github.com/cindermod/cinder/blob/main/docs/linux-plugins.md">What each plugin lacks on Linux</a>.
          </p>
        </details>
        <Directory records={plugins} said={notes} date={content.date} />
        <a className="textlink" href="#content">
          Back to search
        </a>
      </div>
    </>
  );
}
