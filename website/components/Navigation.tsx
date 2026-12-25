'use client';
import { useSite } from './Site';
import { usePathname } from 'next/navigation';
import DiscordIcon from './DiscordIcon';
import links from './links.json';

export default function Navigation() {
  const { hiddenNav, hiddenPages } = useSite();
  const hidden = new Set<string>([...hiddenNav, ...hiddenPages]);
  const path = usePathname()
    .replace(/\.html$/, '')
    .replace(/^\/index$/, '/');
  function current(route: string) {
    if (path === route) return 'page';
    if (route === '/docs' && path.startsWith('/docs-')) return 'true';
    if (route === '/developers' && path.startsWith('/dev-')) return 'true';
  }
  return (
    <header>
      <nav aria-label="Primary">
        <a className="brand" href="/" aria-current={current('/')}>
          <img width="28" height="28" src="/static/spark.svg" alt="" />
          Cinder
        </a>
        {!hidden.has('library') && (
          <a href="/library" aria-current={current('/library')}>
            Plugins
          </a>
        )}
        {!hidden.has('builds') && (
          <a href="/builds" aria-current={current('/builds')}>
            Builds
          </a>
        )}
        {!hidden.has('guide') && (
          <a href="/guide" aria-current={current('/guide')}>
            Guide
          </a>
        )}
        {!hidden.has('developers') && (
          <a href="/developers" aria-current={current('/developers')}>
            Developers
          </a>
        )}
        {!hidden.has('docs') && (
          <a href="/docs" aria-current={current('/docs')}>
            Docs
          </a>
        )}
        {!hidden.has('security') && (
          <a href="/security" aria-current={current('/security')}>
            Security
          </a>
        )}
        {!hidden.has('project') && (
          <a href="/project" aria-current={current('/project')}>
            About
          </a>
        )}
        <a className="discord-link" href={links.discord}>
          <DiscordIcon />
          <span>Discord</span>
        </a>
        {!hidden.has('install') && (
          <a className="install-link" href="/install" aria-current={current('/install')}>
            Install
          </a>
        )}
      </nav>
    </header>
  );
}
