import { readFileSync } from 'node:fs';
import DiscordIcon from '../components/DiscordIcon';
import { ShownPage } from '../components/Hidden';
import links from '../components/links.json';
import { hiddenMetadata } from '../components/metadata';

// The server sends this page for every address that doesn't exist, at any depth. So nothing here may have a relative
// path, and it has to work without a script. No referrer: a link from here doesn't tell the address somebody typed.
export const metadata = { ...hiddenMetadata('Page not found · Cinder'), referrer: 'no-referrer' as const };

export default function NotFound() {
  return (
    <section className="scene not-found" aria-labelledby="name">
      <input className="sr" type="checkbox" id="still" />
      <div className="art" aria-hidden="true">
        <img src="/static/camp.svg" alt="" width="600" height="284" />
        <div className="sky" dangerouslySetInnerHTML={{ __html: readFileSync('static/embers.svg', 'utf8') }} />
        <i className="puff"></i>
        <i className="puff"></i>
        <i className="puff"></i>
      </div>
      <div className="welcome">
        <h1 id="name">
          <img src="/static/404.svg" alt="404" width="470" height="190" /> <span>Page not found</span>
        </h1>
        <p className="preview-status">This fire has gone out, but the rest of Cinder is still warm.</p>
        <div className="actions">
          <a className="primary" href="/">
            Go to the home page
          </a>
        </div>
        <ul className="actions">
          <ShownPage page="install">
            <li>
              <a href="/install">Install</a>
            </li>
          </ShownPage>
          <ShownPage page="library">
            <li>
              <a href="/library">Plugins</a>
            </li>
          </ShownPage>
          <ShownPage page="docs">
            <li>
              <a href="/docs">Docs</a>
            </li>
          </ShownPage>
          <li>
            <a href={links.discord}>
              <DiscordIcon />
              Help
            </a>
          </li>
        </ul>
      </div>
      <label className="motion" htmlFor="still">
        <span className="sr">Pause scenery</span>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
          <path d="M5 4h5v16H5zM14 4h5v16h-5z" />
          <path d="M6 3l15 9-15 9z" />
        </svg>
      </label>
    </section>
  );
}
