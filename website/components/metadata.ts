import type { Metadata } from 'next';
import data from '../generated/pages.json';

type Page = { title: string; description: string; picture: string; alt: string };
const pages: Record<string, Page> = data.pages;

// Everything the head of a public page says about it. The words are in pages.json.
export function pageMetadata(address: string): Metadata {
  const page = pages[address];
  if (!page) throw new Error(`${address} has no entry in components/pages.json`);
  return {
    title: fullTitle(page.title),
    description: page.description,
    alternates: { canonical: data.site + address },
    openGraph: {
      type: 'website',
      siteName: 'Cinder',
      locale: 'en_US',
      url: data.site + address,
      title: page.title,
      description: page.description,
      images: [
        { url: data.site + page.picture, width: 1200, height: 630, alt: page.alt, type: 'image/png' },
      ],
    },
    twitter: { card: 'summary_large_image' },
  };
}

function fullTitle(title: string) {
  return title.includes('Cinder') ? title : `${title} · Cinder`;
}

// For pages that no search engine should list. The layout describes the home page, so all of that has to go.
export function hiddenMetadata(title: string): Metadata {
  return {
    title,
    description: null,
    robots: { index: false, follow: false },
    alternates: null,
    openGraph: null,
    twitter: null,
  };
}

export const facts = JSON.stringify(data.facts).replaceAll('<', '\\u003c');
