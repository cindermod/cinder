import { Site, PageContent } from '../components/Site';
import Navigation from '../components/Navigation';
import Footer from '../components/Footer';
import { facts, pageMetadata } from '../components/metadata';
import '../static/night.css';

// The home page takes all of this. Every other page has its own (check_export.py makes sure).
export const metadata = { ...pageMetadata('/'), icons: { icon: '/static/favicon.svg' } };
// Discord draws the edge of a link preview in this color.
export const viewport = { themeColor: '#ffb078' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Site>
          <a className="skip" href="#content">
            Skip navigation
          </a>
          <Navigation />
          <main id="content">
            <PageContent>{children}</PageContent>
          </main>
          <Footer />
        </Site>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: facts }} />
      </body>
    </html>
  );
}
