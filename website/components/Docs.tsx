import Enhancements from './Enhancements';
import DocsMenu from './DocsMenu';
import ThemeLabPlace from './ThemeLabPlace';
import docs from '../generated/docs.json';
import './docs.css';

type Page = { title: string; address: string; sections: string[][]; html: string };
export const docsPages: Record<string, Page> = docs;

// One page of the reference. docs/build.mjs makes the text from docs/pages and the code.
export default function Docs({ page }: { page: string }) {
  const order = Object.values(docsPages);
  const { address, sections, html } = docsPages[page];
  const at = order.findIndex((one) => one.address === address);
  const [before, after] = [order[at - 1], order[at + 1]];
  return (
    <div className="rail inner docs">
      <Enhancements />
      <DocsMenu
        pages={order.map((one) => [one.address, one.title])}
        current={address}
        sections={sections}
      />
      <article className="lesson">
        <div dangerouslySetInnerHTML={{ __html: html }} />
        {page === 'themes' && <ThemeLabPlace />}
        <div className="chapter-links">
          {before && <a href={before.address}>← {before.title}</a>}
          {after && <a href={after.address}>{after.title} →</a>}
        </div>
      </article>
    </div>
  );
}
