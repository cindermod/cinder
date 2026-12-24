'use client';
import { useEffect, useRef, useState } from 'react';

// A moving example. It plays once when it comes into view, then it stays on its last picture, which is also what
// people see without JavaScript or with reduced motion. The styles animate only while data-play is set.
// stage: the part that moves, when there is more in the example. It starts when that part is in view.
export default function Demo({
  seconds,
  className = '',
  id,
  stage,
  children,
}: {
  seconds: number;
  className?: string;
  id?: string;
  stage?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('');
  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (still.matches || !window.IntersectionObserver) return;
    setState('wait');
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        watch.disconnect();
        setState('run');
      },
      { rootMargin: '0px 0px -30% 0px', threshold: 0.35 },
    );
    watch.observe((stage && ref.current!.querySelector(stage)) || ref.current!);
    return () => watch.disconnect();
  }, [stage]);
  useEffect(() => {
    if (state !== 'run') return;
    const end = setTimeout(() => setState('end'), seconds * 1000);
    return () => clearTimeout(end);
  }, [state, seconds]);
  const running = state === 'run';
  return (
    <div
      ref={ref}
      id={id}
      className={'demo ' + className}
      data-play={state === 'wait' || running ? state : undefined}
      style={{ '--time': seconds + 's' } as React.CSSProperties}
    >
      {children}
      <button
        type="button"
        className="replay"
        data-ready={running || state === 'end' ? '' : undefined}
        onClick={() => setState(running ? 'end' : 'run')}
      >
        {running ? 'Skip' : 'Play again'}
      </button>
    </div>
  );
}
