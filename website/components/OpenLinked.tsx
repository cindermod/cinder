'use client';
import { useEffect } from 'react';

// A link to a closed question opens it. Without JavaScript the link still goes there.
export default function OpenLinked() {
  useEffect(() => {
    function open(hash: string) {
      const target = document.getElementById(hash.slice(1));
      if (target instanceof HTMLDetailsElement) target.open = true;
    }
    const arrive = () => open(location.hash);
    // The address doesn't change when the same link is used twice.
    const click = (event: MouseEvent) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
      if (link) open(link.hash);
    };
    arrive();
    window.addEventListener('hashchange', arrive);
    document.addEventListener('click', click);
    return () => {
      window.removeEventListener('hashchange', arrive);
      document.removeEventListener('click', click);
    };
  }, []);
  return null;
}
