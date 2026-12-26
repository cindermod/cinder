import { ShownPage } from './Hidden';
import links from './links.json';

function Group({ id, name, children }: { id: string; name: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 id={id}>{name}</h2>
      <ul aria-labelledby={id}>{children}</ul>
    </div>
  );
}

// A new link goes into the group it belongs to. The groups find their places by themselves.
export default function Footer() {
  return (
    <footer>
      <div className="rail">
        <div>
          <a className="brand" href="/">
            <img width="24" height="24" src="/static/spark.svg" alt="" />
            Cinder
          </a>
          <p>
            An independent community project based on Vencord. Discord prohibits client modifications. Using one can put
            your account at risk.
          </p>
        </div>
        <div className="footer-links">
          <Group id="footer-cinder" name="Cinder">
            <li>
              <a href="/install">Install</a>
            </li>
            <li>
              <a href="/library">Plugins</a>
            </li>
            <li>
              <a href="/vencord">Coming from Vencord</a>
            </li>
            <li>
              <a href="/changelog">Changelog</a>
            </li>
          </Group>
          <Group id="footer-developers" name="Developers">
            <ShownPage page="docs">
              <li>
                <a href="/docs">Docs</a>
              </li>
            </ShownPage>
            <li>
              <a href="/contributing">Contribute</a>
            </li>
            <li>
              <a href="/project#team">Contributors</a>
            </li>
          </Group>
          <Group id="footer-help" name="Help">
            <li>
              <a href={links.discord}>Discord</a>
            </li>
            <li>
              <a href="/security">Security</a>
            </li>
            <li>
              <a href="/privacy">Privacy</a>
            </li>
          </Group>
        </div>
        <p className="official">
          The only official places for Cinder are <a href="/">cinder.inimi.dev</a> and{' '}
          <a href={links.github}>github.com/cindermod/cinder</a>. Don’t download it from any other site.
        </p>
      </div>
    </footer>
  );
}
