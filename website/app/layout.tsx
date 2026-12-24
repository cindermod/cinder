import { Site, PageContent } from '../components/Site';
import Navigation from '../components/Navigation';
import links from '../components/links.json';
import '../static/night.css';

export const metadata = {
  title: 'Cinder for Discord Phoenix',
  description:
    'Try plugin examples and check desktop compatibility for Cinder, a community mod for Discord Phoenix.',
  icons: { icon: '/static/spark.svg' },
};
export const viewport = { themeColor: '#0b102b' };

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
              <a href="/install">Install</a>
              <a href="/security">Security</a>
              <a href="/privacy">Privacy</a>
              <a href={links.discord}>Discord</a>
              <p>
                An independent community project based on Vencord. Discord prohibits client
                modifications. Using one can put your account at risk.
              </p>
            </div>
          </footer>
        </Site>
      </body>
    </html>
  );
}
