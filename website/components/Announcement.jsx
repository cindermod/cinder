import { useSite } from './Site';
import { announcementHTML, include } from '../admin/parts.mjs';

// nginx puts the current one into the page, so React has to accept what is there. `draft` is the editor's.
export default function Announcement({ draft }) {
  const site = useSite();
  const html = typeof window === 'undefined' ? include('announcement', ' ') : announcementHTML(draft || site, !!draft);
  return <div suppressHydrationWarning dangerouslySetInnerHTML={{ __html: html }} />;
}
