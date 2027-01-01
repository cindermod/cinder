'use client';
import { useEffect, useRef } from 'react';
import { detectSystem, systemNames } from './system';

// Shows one system at a time. Without JavaScript all three are there, one below the other.
export default function GetPicker({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current!;
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.platforms a'));
    const hint = root.querySelector('#get-hint')!;
    const guide = root.querySelector<HTMLAnchorElement>('[data-install-guide]')!;
    const detected = detectSystem();
    function show(id: string) {
      guide.hash = id;
      for (const link of links) {
        const current = link.hash === '#get-' + id;
        root.querySelector<HTMLElement>(link.hash)!.hidden = !current;
        if (current) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      }
      hint.textContent = !detected
        ? 'Cinder runs on desktop computers. Pick a system to see how.'
        : id === detected
          ? systemNames[id] + ' detected on this device'
          : 'Showing ' + systemNames[id];
    }
    const asked = links.find((link) => link.hash === location.hash);
    show(asked ? asked.hash.slice(5) : detected || 'windows');
    const controller = new AbortController();
    for (const link of links) {
      link.addEventListener(
        'click',
        (event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
          event.preventDefault();
          show(link.hash.slice(5));
        },
        { signal: controller.signal },
      );
    }
    return () => controller.abort();
  }, []);
  return <div ref={ref}>{children}</div>;
}
