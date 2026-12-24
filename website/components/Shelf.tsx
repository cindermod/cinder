'use client';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSite } from './Site';

// Two slow rows of plugins. They move only in view and without reduced motion, and stop for the mouse, the keyboard,
// a finger or the button. While they stand still they can be scrolled, which is also what they do without JavaScript.
export default function Shelf({ plugins }: { plugins: string[][] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState<boolean>();
  const hidden = new Set<string>(useSite().hiddenPlugins);
  const shown = plugins.filter(([name]) => !hidden.has(name));
  const half = Math.ceil(shown.length / 2);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !window.IntersectionObserver) return;
    const watch = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watch.disconnect();
      setMoving(true);
    });
    watch.observe(ref.current!);
    return () => watch.disconnect();
  }, []);
  const rows = () => [...ref.current!.querySelectorAll<HTMLElement>('.row')];
  function stop() {
    if (!moving) return;
    // What the animation moved becomes scrolling, so the rows stay where they are.
    const at = rows().map((row) => row.scrollLeft - new DOMMatrix(getComputedStyle(row.firstElementChild!).transform).m41);
    flushSync(() => setMoving(false));
    rows().forEach((row, i) => (row.scrollLeft = at[i]));
  }
  function start() {
    rows().forEach((row, i) => {
      const track = row.firstElementChild as HTMLElement;
      const width = track.firstElementChild!.scrollWidth;
      const at = (row.scrollLeft % width) / width;
      track.style.animationDelay = `calc(var(--time) * ${-(i ? 1 - at : at)})`;
      row.scrollLeft = 0;
    });
    setMoving(true);
  }
  const list = (part: string[][], copy = false) => (
    <ul aria-hidden={copy || undefined}>
      {part.map(([name, text]) => (
        <li key={name}>
          <a href={'/library#' + name} tabIndex={copy ? -1 : undefined}>
            <b>{name}</b>
            <span>{text}</span>
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <div
      ref={ref}
      className="shelf"
      data-moving={moving || undefined}
      onFocus={(e) => (e.target as HTMLElement).matches('.row a:focus-visible') && stop()}
      onPointerDown={(e) => e.pointerType === 'touch' && (e.target as HTMLElement).closest('.row') && stop()}
    >
      {[shown.slice(0, half), shown.slice(half)].map((part, i) => (
        <div className="row" key={i} style={{ '--time': part.length * 9 + 's' } as React.CSSProperties}>
          <div>
            {list(part)}
            {moving !== undefined && list(part, true)}
          </div>
        </div>
      ))}
      <button type="button" className="replay" data-ready={moving === undefined ? undefined : ''} onClick={moving ? stop : start}>
        {moving ? 'Pause' : 'Move again'}
      </button>
    </div>
  );
}
