'use client';
import { useEffect, useRef } from 'react';

// The mouse pointer in a moving example. The styles say when it moves and presses, this says where: it measures the real
// elements, so the tip lands on them at every width and text size. Sizes from the layout, not from the picture on the
// screen, because a button that is just being pressed is drawn smaller.
export default function Pointer({ targets }: { targets: string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  const list = targets.join('|');
  useEffect(() => {
    const pointer = ref.current!;
    const stage = pointer.parentElement!;
    function set(i: number, x: number, y: number) {
      pointer.style.setProperty('--x' + i, x + 'px');
      pointer.style.setProperty('--y' + i, y + 'px');
    }
    function measure() {
      set(0, stage.clientWidth * 0.7, stage.clientHeight * 0.9);
      list.split('|').forEach((selector, i) => {
        let part = stage.querySelector<HTMLElement>(selector);
        if (!part) return;
        // Right of the middle and a little below it, so that the label can still be read
        let x = part.offsetWidth * 0.62;
        let y = part.offsetHeight * 0.58;
        while (part && part !== stage) {
          x += part.offsetLeft;
          y += part.offsetTop;
          part = part.offsetParent as HTMLElement | null;
        }
        set(i + 1, x, y);
      });
    }
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(stage);
    document.fonts?.ready.then(measure);
    pointer.addEventListener('animationstart', measure); // Play again: the example is back at its first picture
    return () => {
      sizes.disconnect();
      pointer.removeEventListener('animationstart', measure);
    };
  }, [list]);
  return (
    <span className="pointer" ref={ref} aria-hidden="true">
      <svg viewBox="0 0 16 16" shapeRendering="crispEdges">
        <path d="M2 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2H8v1h1v2h1v1H7v-1H6v-2H5v1H4v1H2z" />
        <path fill="#fff" d="M3 2h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1H7v3h1v1H7v-2H6v-2H5v1H4v1H3z" />
      </svg>
    </span>
  );
}
