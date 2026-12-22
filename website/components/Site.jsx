'use client';
import { createContext, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Announcement from './Announcement';
import { defaults, publishedSettings } from '../admin/settings.mjs';

const SiteContext = createContext(defaults);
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
  const [site, set] = useState(defaults);
  const admin = current(usePathname()) === 'admin';
  useEffect(() => {
    if (admin) return;
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      try {
        const r = await fetch('/api/site', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!r.ok) return;
        const result = await r.json();
        if (active && result.settings) set(publishedSettings(result.settings));
      } catch {
        /* Keep the last published settings if the service is unreachable. */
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

export function PageContent({ children }) {
  const page = current(usePathname());
  const { hiddenPages, pageNotes } = useSite();
  const note = pageNotes[page];
  if (hiddenPages.includes(page) && page !== 'admin')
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

export function SiteText({ field, children }) {
  const settings = useSite();
  const page = current(usePathname());
  return (field ? settings[field] : settings.titles[page]) || children;
}
