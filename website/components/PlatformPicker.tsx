'use client';
import { useEffect, useRef } from 'react';
import { detectSystem, systemNames as names } from './system';

export default function PlatformPicker({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = ref.current!;
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.platforms a'));
    const guides = links.map((link) => document.getElementById(link.hash.slice(1))!);
    const notes = root.querySelectorAll<HTMLElement>('[data-system]');
    const hint = root.querySelector('#device-hint')!;
    const detected = detectSystem();
    let selected = detected;
    function sync() {
      const target = document.getElementById(location.hash.slice(1));
      // A help link changes the fragment without changing the chosen system or method.
      const guide = guides.find((one) => one.contains(target));
      const help = target?.closest<HTMLElement>('.setup-help')?.dataset.system!.split(' ');
      if (guide) selected = guide.id;
      else if (!help) selected = detected;
      // The help is only for systems that are out.
      else if (selected && !help.includes(selected)) selected = help[0];
      const id = selected;
      links.forEach((link, i) => {
        const current = guides[i].id === id;
        // (The question about Discord's new app has no first choice.)
        const first = guides[i].querySelector<HTMLInputElement>('.methods:not(.asks) > input[type=radio]');
        if (first && current && guides[i].hidden) first.checked = true;
        guides[i].hidden = !current;
        if (current) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
      for (const note of notes) note.hidden = !!id && !note.dataset.system!.split(' ').includes(id);
      hint.textContent =
        id && id !== detected
          ? 'Showing ' + names[id]
          : detected
            ? names[id] + ' detected on this device'
            : 'Cinder runs on desktop computers. Pick a system to see how.';
      if (target instanceof HTMLDetailsElement) target.open = true;
      // A link to one of the methods chooses it.
      if (target instanceof HTMLInputElement) target.checked = true;
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    links.forEach((link, index) => {
      link.addEventListener(
        'click',
        (event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
          event.preventDefault();
          if (location.hash !== link.hash) history.pushState(null, '', link.hash);
          sync();
        },
        options,
      );
      link.addEventListener(
        'keydown',
        (event) => {
          const next: Record<string, number> = {
            ArrowLeft: index - 1,
            ArrowRight: index + 1,
            Home: 0,
            End: links.length - 1,
          };
          if (!(event.key in next)) return;
          event.preventDefault();
          const choice = links[(next[event.key] + links.length) % links.length];
          choice.focus();
          choice.click();
        },
        options,
      );
    });
    window.addEventListener('hashchange', sync, options);
    // The same link again doesn't change the address, so there is no hashchange.
    for (const link of root.querySelectorAll<HTMLAnchorElement>('.methods a[href^="#"]'))
      link.addEventListener('click', () => link.hash === location.hash && sync(), options);
    sync();
    return () => controller.abort();
  }, []);
  return (
    <article ref={ref} className="inner rail setup">
      {children}
    </article>
  );
}
