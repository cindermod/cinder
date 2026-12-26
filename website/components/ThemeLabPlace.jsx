'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

// Puts the theme preview into the text of /docs-themes. It is only fetched when its place comes near.
export default function ThemeLabPlace() {
  const [place, setPlace] = useState(null);
  const [Lab, setLab] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const found = document.getElementById('theme-lab');
    setPlace(found);
    const seen = new IntersectionObserver(
      (all) => {
        if (!all.some((one) => one.isIntersecting)) return;
        seen.disconnect();
        import('./ThemeLab').then(
          (module) => {
            found.replaceChildren();
            setLab(() => module.default);
          },
          () => setFailed(true),
        );
      },
      { rootMargin: '500px' },
    );
    seen.observe(found);
    return () => seen.disconnect();
  }, []);
  if (Lab) return createPortal(<Lab />, place);
  return failed && createPortal(<p role="alert">The preview didn’t load. Reload the page to try again.</p>, place);
}
