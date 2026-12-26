'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import Announcement from './Announcement';
import { paint } from './paint.mjs';
import { cameWithPage, get, initial, place, refresh, subscribe } from './site-store.mjs';
import { defaults } from '../admin/settings.mjs';
import { include } from '../admin/parts.mjs';

// The pages are built without the owner's settings, so React starts with the defaults and changes right after that.
export function useSite() {
  return useSyncExternalStore(subscribe, get, () => initial);
}
function current(path) {
  return (
    path
      .slice(1)
      .replace(/\.html$/, '')
      .replace(/^index$/, '') || 'home'
  );
}

// nginx puts the settings in here. The script after them runs before the page is visible. React only keeps both.
const settingsPlace = typeof window === 'undefined' ? include('settings', 'null') : '';
const first = `try{(${paint})(JSON.parse(document.getElementById('${place}').textContent).settings)}catch{}`;

export function Site({ children }) {
  const admin = current(usePathname()) === 'admin';
  useEffect(() => {
    if (admin) return;
    const look = () => document.hidden || refresh();
    // Going back can show a page from the browser's own store, with the settings of that time.
    const back = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
    if (!cameWithPage() || back) look();
    const timer = setInterval(look, 60000);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [admin]);
  return (
    <>
      {!admin && (
        <>
          <script
            id={place}
            type="application/json"
            suppressHydrationWarning
            dangerouslySetInnerHTML={{ __html: settingsPlace }}
          />
          <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: first }} />
          <Announcement />
        </>
      )}
      {children}
    </>
  );
}

// The theme builder belongs to the theme guide, and that one to the docs.
const BELONGS = { 'theme-builder': ['docs', 'docs-themes'] };
export function PageContent({ children }) {
  const page = current(usePathname());
  const { hiddenPages, pageNotes } = useSite();
  const note = pageNotes[page];
  if ([page, ...(BELONGS[page] ?? [])].some((one) => hiddenPages.includes(one)) && page !== 'admin')
    return (
      <section className="rail inner">
        <h1>Page paused</h1>
        <p>{note || 'This page is temporarily unavailable.'}</p>
        <a href="/">Back home</a>
      </section>
    );
  return (
    <>
      {note && <aside className="rail page-note">{note}</aside>}
      {children}
    </>
  );
}

// The children are the default. A text that the owner changed goes before them.
export function SiteText({ field, children }) {
  const settings = useSite();
  const page = current(usePathname());
  if (field) return (settings[field] !== defaults[field] && settings[field]) || children;
  return settings.titles[page] || children;
}
