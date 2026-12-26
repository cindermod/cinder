import { SiteText } from '../../components/Site';
import Coverage from '../../components/Coverage';
import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';

export const metadata = pageMetadata('/builds');

export default function Builds() {
  return (
    <>
      <div className="rail inner builds">
        <h1>
          <SiteText field="">Discord builds</SiteText>
        </h1>
        <p className="lead">
          Find your device and Discord channel to see Cinder’s latest checks.
          {!release.released && ' Installers are still in testing.'}
        </p>
        <Coverage />
        <section className="phones">
          <h2>Phones and tablets</h2>
          <p>
            <strong>Android and iOS</strong> · Being explored. There’s nothing to install on either
            platform, including Arm64 devices.
          </p>
        </section>
        <section className="phones">
          <h2>Unsupported computers</h2>
          <p>
            Windows on ARM is in development. Intel Macs and Linux on ARM have no Cinder build. Discord in the browser
            can’t run Cinder.
          </p>
        </section>
        <section id="key">
          <h2>Reading the results</h2>
          <p>
            Each cell shows Discord’s build number, then the state of its patch map or platform port. The
            compatibility line comes from Cinder’s installer data. A signed map can exist for a build
            where some features are missing.
          </p>
          <ul className="legend">
            <li>
              <span className="badge signed">✓ Signed map</span>
              <span>
                The published index lists a signed map matching this channel, device and build.
              </span>
            </li>
            <li>
              <span className="badge scan">No matching map</span>
              <span>
                The index has no signed map for this exact build. Older maps stay in the published list.
              </span>
            </li>
            <li>
              <span className="badge unknown">Feed unavailable</span>
              <span>
                Discord didn’t return a usable version. Any prior result is marked with its last check
                time.
              </span>
            </li>
          </ul>
          <p>
            <strong>Supported</strong> means the installer lists the build as working.{' '}
            <strong>Partial</strong> means some features are off. <strong>Unlisted</strong> means there’s
            no recorded result for that build. The installer may pause Cinder or try the build according
            to platform policy.
          </p>
          <p>
            A signed map can shorten setup by skipping a scan. Cinder checks its signature and the target
            files before use. Windows and Linux can use a local scan when a map is missing. The current
            Mac launcher scans locally even when a map is being prepared.
          </p>
          <p>
            Cinder checks Discord versions every 15 minutes. This page refreshes automatically every
            five minutes while open.
          </p>
          <a className="textlink" href="/security#maps">
            How patch maps are checked
          </a>
        </section>
      </div>
    </>
  );
}
