'use client';
import { Fragment } from 'react';
import { useSite } from './Site';
import { sourceCredits } from './authors.mjs';
import names from '../generated/authors.json';

// "Alice’s work ..." while the author is shown, and a sentence without the name otherwise.
export default function SourceCredit({ plugin, ids, work, unnamed }) {
  const site = useSite();
  const people = site.authors === 'ready' ? sourceCredits(plugin, ids, names, site) : [];
  if (!people.length) return unnamed;
  return (
    <>
      {people.map(({ name, link }, i) => (
        <Fragment key={name + link}>
          {i > 0 && (i === people.length - 1 ? ' and ' : ', ')}
          {link ? (
            <a href={link} rel="noopener noreferrer nofollow">
              {name}
            </a>
          ) : (
            name
          )}
        </Fragment>
      ))}
      ’s {work}
    </>
  );
}
