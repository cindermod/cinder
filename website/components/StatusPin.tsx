'use client';
import { useSite } from './Site';
import { pinFor } from '../admin/pin.mjs';
import { pinHTML, pinInclude } from '../admin/parts.mjs';
import release from './release.json';

// The page is built with the automatic pin, and nginx puts the current one there. So React has to accept what is there.
// `site` is the editor's draft.
export default function StatusPin({ site }: { site?: object }) {
  const settings = useSite();
  const html = pinHTML(pinFor(site || settings, release));
  const built = typeof window === 'undefined' && !site;
  return <span suppressHydrationWarning dangerouslySetInnerHTML={{ __html: built ? pinInclude(html, release) : html }} />;
}
