'use client';
import { createContext, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Announcement from './Announcement';
import { defaults, publishedSettings } from '../admin/settings.mjs';

// `authors` says if the owner's choices about plugin authors are known: loading, ready or failed.
const initial = { ...defaults, authors: 'loading' };
const SiteContext = createContext(initial);
export function useSite() {
  return useContext(SiteContext);
}
function current(path) {
  return (
    path
      .slice(1)
      .replace(/\.html$/, '')
      .replace(/^index$/, '') || 'home'
  );
}

export function Site({ children }) {
  const [site, set] = useState(initial);
  const admin = current(usePathname()) === 'admin';
  useEffect(() => {
    if (admin) return;
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      try {
        const r = await fetch('/api/site', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw Error();
        const { settings } = await r.json();
        // An older service doesn't know about authors. Then nobody can tell who wants to be left out.
        const authors = settings.pluginAuthors && settings.pluginCredits ? 'ready' : 'failed';
        if (active) set({ ...publishedSettings(settings), authors });
      } catch {
        // Keep the last published settings if the service is unreachable.
        if (active) set((last) => ({ ...last, authors: last.authors === 'ready' ? 'ready' : 'failed' }));
      }
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [admin]);
  useEffect(() => {
    document.documentElement.dataset.accent = site.accent;
    document.documentElement.classList.toggle('no-scenery', !site.showScenery);
    document.documentElement.classList.toggle('no-play', !site.showPlayground);
  }, [site]);
  return (
    <SiteContext.Provider value={site}>
      {site.announcementEnabled && <Announcement site={site} />}
      {children}
    </SiteContext.Provider>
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
