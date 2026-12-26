import { SiteText } from '../../components/Site';
import { pageMetadata } from '../../components/metadata';
import release from '../../components/release.json';
import changelog from '../../generated/changelog.json';
export const metadata = pageMetadata('/changelog');

type Piece = { kind: string; text: string; to: string };

function Marked({ pieces }: { pieces: Piece[] }) {
  return pieces.map(({ kind, text, to }, i) => {
    if (kind === 'bold') return <strong key={i}>{text}</strong>;
    if (kind === 'code') return <code key={i}>{text}</code>;
    if (kind === 'link')
      return (
        <a key={i} href={to}>
          {text}
        </a>
      );
    return text;
  });
}

function Points({ items }: { items: Piece[][] }) {
  return (
    <ul>
      {items.map((pieces, i) => (
        <li key={i}>
          <Marked pieces={pieces} />
        </li>
      ))}
    </ul>
  );
}

// docs/releases has the texts, changelog.py says which versions are out.
export default function Changelog() {
  const { planned, released } = changelog;
  return (
    <div className="rail inner changelog">
      <h1>
        <SiteText field="">Changelog</SiteText>
      </h1>
      <p className="lead">What’s new in each version of Cinder, and what comes next.</p>
      {planned && (
        <section className="planned" id="next" aria-labelledby="planned">
          <h2 id="planned">Planned for {planned.version}</h2>
          <p>These are plans. They can change or move to a later version.</p>
          <Points items={planned.items} />
        </section>
      )}
      {released.map(({ version, title, newest, date, day, parts }) => (
        <section className="version" id={version} key={version}>
          <div>
            <h2>Cinder {title}</h2>
            {date && <time dateTime={date}>{day}</time>}
            {newest && <span className="newest">Newest version</span>}
            <a className="textlink" href={`${release.github}/tag/v${version}`}>
              {title} on GitHub
            </a>
          </div>
          <div>
            {parts.map(({ title, texts, items }) => (
              <div key={title}>
                {title && <h3 data-part={title}>{title}</h3>}
                {texts.map((pieces, n) => (
                  <p key={n}>
                    <Marked pieces={pieces} />
                  </p>
                ))}
                {items.length > 0 && <Points items={items} />}
              </div>
            ))}
          </div>
        </section>
      ))}
      <p>
        How Cinder got here: <a href="/project#beginnings">the milestones</a>.
      </p>
    </div>
  );
}
