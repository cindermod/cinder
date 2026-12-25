import { Site, PageContent } from '../components/Site';
import Navigation from '../components/Navigation';
import { ShownPage } from '../components/Hidden';
import links from '../components/links.json';
import { facts, pageMetadata } from '../components/metadata';
import '../static/night.css';

// The home page takes all of this. Every other page has its own (check_export.py makes sure).
export const metadata = { ...pageMetadata('/'), icons: { icon: '/static/spark.svg' } };
// Discord draws the edge of a link preview in this color.
export const viewport = { themeColor: '#ffb078' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Site>
          <a className="skip" href="#content">
            Skip navigation
          </a>
          <Navigation />
          <main id="content">
            <PageContent>{children}</PageContent>
          </main>
          <footer>
            <div className="rail">
              <a className="brand" href="/">
                <img width="24" height="24" src="/static/spark.svg" alt="" />
                Cinder
              </a>
              <a href="/project#team">Contributors</a>
              <a href="/contributing">Contribute</a>
              <ShownPage page="docs">
                <a href="/docs">Docs</a>
              </ShownPage>
              <a href="/install">Install</a>
              <a href="/library">Plugins</a>
              <a href="/vencord">Coming from Vencord</a>
              <a href="/security">Security</a>
              <a href="/privacy">Privacy</a>
              <a href={links.discord}>Discord</a>
              <p>
                An independent community project based on Vencord. Discord prohibits client
                modifications. Using one can put your account at risk.
              </p>
              <p>
                The only official places for Cinder are <a href="/">cinder.inimi.dev</a> and{' '}
                <a href={links.github}>github.com/cindermod/cinder</a>. Don’t download it from any other site.
              </p>
            </div>
          </footer>
        </Site>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: facts }} />
      </body>
    </html>
  );
}
