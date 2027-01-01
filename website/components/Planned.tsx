'use client';
import { useSite } from './Site';
import { plannedHTML, plannedInclude } from '../admin/parts.mjs';
import { plansFor } from '../admin/planned.mjs';
import release from './release.json';

type Plans = { version: string; items: { kind: string; text: string; to: string }[][] };

// The page is built with the list from next.txt, and nginx puts the owner's choice there, as with StatusPin.
// `site` is the editor's draft.
export default function Planned({ built, site }: { built: Plans | null; site?: { planned: object } }) {
  const settings = useSite();
  const html = plannedHTML(plansFor((site || settings).planned, release, built));
  const place = typeof window === 'undefined' && !site;
  return <div suppressHydrationWarning dangerouslySetInnerHTML={{ __html: place ? plannedInclude(html, release) : html }} />;
}
