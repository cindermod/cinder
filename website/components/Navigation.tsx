'use client';
import { useEffect, useRef } from 'react';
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
  const menu = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // Turned to the wide side, the links are a row again.
    const narrow = window.matchMedia('(max-width:42.5em)');
    const close = () => menu.current?.matches(':popover-open') && menu.current.hidePopover();
    narrow.addEventListener('change', close);
    // Safari on phones before 18.3 doesn't close it with a tap beside it.
    const beside = (event: PointerEvent) => !(event.target as Element).closest('#site-menu, .menu-button') && close();
    document.addEventListener('pointerup', beside);
    return () => {
      narrow.removeEventListener('change', close);
      document.removeEventListener('pointerup', beside);
    };
  }, []);
  function current(route: string) {
    if (path === route) return 'page';
    // The course, the chapters, the plugin reference and the theme builder belong to Developers.
    if (route === '/developers' && /^\/(learn$|theme-builder$|dev-|docs$|docs-)/.test(path)) return 'true';
  }
  return (
    <header>
      <nav aria-label="Primary">
        <a className="brand" href="/" aria-current={current('/')}>
          <img width="28" height="28" src="/static/spark.svg" alt="" />
          Cinder
        </a>
        {/* A row where there is room. On a phone the button opens it. The browser itself closes it with Escape or a tap
            beside it, gives the focus back and tells screen readers if it's open. */}
        <ul
          ref={menu}
          id="site-menu"
          popover="auto"
          onBeforeToggle={(event) => {
            // An announcement moves the header down.
            const nav = event.currentTarget.closest('nav')!;
            event.currentTarget.style.setProperty('--below', `${nav.getBoundingClientRect().bottom + window.scrollY}px`);
          }}
          onClick={(event) => {
            // Going back to this page would show it open again.
            if ((event.target as Element).closest('a') && event.currentTarget.matches(':popover-open')) event.currentTarget.hidePopover();
          }}
        >
          {!hidden.has('library') && (
            <li>
              <a href="/library" aria-current={current('/library')}>
                Plugins
              </a>
            </li>
          )}
          {!hidden.has('builds') && (
            <li>
              <a href="/builds" aria-current={current('/builds')}>
                Builds
              </a>
            </li>
          )}
          {!hidden.has('developers') && (
            <li>
              <a href="/developers" aria-current={current('/developers')}>
                Developers
              </a>
            </li>
          )}
          {!hidden.has('security') && (
            <li>
              <a href="/security" aria-current={current('/security')}>
                Security
              </a>
            </li>
          )}
          {!hidden.has('project') && (
            <li>
              <a href="/project" aria-current={current('/project')}>
                About
              </a>
            </li>
          )}
          <li>
            <a className="discord-link" href={links.discord}>
              <DiscordIcon />
              <span>Discord</span>
            </a>
          </li>
        </ul>
        {!hidden.has('install') && (
          <a className="install-link" href="/install" aria-current={current('/install')}>
            Install
          </a>
        )}
        <button type="button" className="menu-button" popoverTarget="site-menu">
          <span className="sr">Site menu</span>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor">
            <path d="M3 5h18v2H3zM3 11h18v2H3zM3 17h18v2H3z" />
            <path d="M5.3 6.7l1.4-1.4 5.3 5.3 5.3-5.3 1.4 1.4-5.3 5.3 5.3 5.3-1.4 1.4-5.3-5.3-5.3 5.3-1.4-1.4 5.3-5.3z" />
          </svg>
        </button>
      </nav>
    </header>
  );
}
