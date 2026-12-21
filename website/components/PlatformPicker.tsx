'use client';
import { useEffect, useRef } from 'react';

export default function PlatformPicker({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = ref.current!;
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.platforms a'));
    const guides = links.map((link) => document.getElementById(link.hash.slice(1))!);
    const notes = root.querySelectorAll<HTMLElement>('[data-system]');
    const hint = root.querySelector('#device-hint')!;
    const { userAgentData: ua } = navigator as Navigator & {
      userAgentData?: { platform: string; mobile: boolean };
    };
    const platform = ua?.platform || navigator.platform;
    const mobile =
      ua?.mobile ||
      /Android|iPhone|iPad|iPod|CrOS/i.test(navigator.userAgent) ||
      (/Mac/i.test(platform) && navigator.maxTouchPoints > 1);
    const detected = mobile
      ? ''
      : /^Win/i.test(platform)
        ? 'windows'
        : /^Mac/i.test(platform)
          ? 'mac'
          : /^Linux/i.test(platform) && !/arm|aarch/i.test(platform)
            ? 'linux'
            : '';
    let selected = detected;
    function sync() {
      const target = document.getElementById(location.hash.slice(1));
      // A help link changes the fragment without changing the chosen system or method.
      if (target && guides.includes(target)) selected = target.id;
      else if (!target?.closest('.setup-help')) selected = detected;
      const id = selected;
      links.forEach((link, i) => {
        const current = guides[i].id === id;
        if (current && guides[i].hidden)
          guides[i].querySelector<HTMLInputElement>('input[type=radio]')!.checked = true;
        guides[i].hidden = !current;
        if (current) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
      for (const note of notes) note.hidden = !!id && !note.dataset.system!.split(' ').includes(id);
      const names: Record<string, string> = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };
      hint.textContent =
        id && id !== detected
          ? 'Showing the ' + names[id] + ' guide'
          : detected
            ? names[id] + ' detected on this device'
            : 'Cinder runs on desktop computers. Pick a system to see its guide.';
      if (target instanceof HTMLDetailsElement) target.open = true;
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
    sync();
    return () => controller.abort();
  }, []);
  return (
    <article ref={ref} className="inner rail setup">
      {children}
    </article>
  );
}
