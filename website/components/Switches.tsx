'use client';
import { useEffect, useRef } from 'react';
import { useShown } from './Hidden';

const plugins = [
  ['names', 'ShowMeYourName', 'Usernames next to nicknames'],
  ['count', 'CharacterCounter', 'How long your message is'],
  ['stamp', 'SendTimestamps', 'A button that sends a time'],
];

// The styles show what a switch does, so it works without JavaScript, too. This only turns the second one on by
// itself, once, when the example comes into view and nobody has touched it.
export default function Switches() {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useShown();
  useEffect(() => {
    const root = ref.current!;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !window.IntersectionObserver) return;
    let timer: ReturnType<typeof setTimeout>;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        watch.disconnect();
        timer = setTimeout(() => {
          const count = root.querySelector<HTMLInputElement>('#switch-count');
          if (count) count.checked = true;
        }, 900);
      },
      { rootMargin: '0px 0px -30% 0px', threshold: 0.3 },
    );
    function stop() {
      watch.disconnect();
      clearTimeout(timer);
    }
    root.addEventListener('change', stop, { once: true });
    watch.observe(root);
    return () => {
      stop();
      root.removeEventListener('change', stop);
    };
  }, []);
  return (
    <div className="chat switch-demo" ref={ref}>
      <div className="switches">
        {plugins.filter(([, name]) => shown(name)).map(([id, name, text]) => (
          <label key={id} htmlFor={'switch-' + id}>
            <span>
              <b>{name}</b>
              {text}
            </span>
            <input type="checkbox" id={'switch-' + id} defaultChecked={id === 'names'} />
          </label>
        ))}
      </div>
      <div className="message">
        <i data-who="Sam">S</i>
        <p>
          <b>
            Captain Sam
            <span className="extra username">
              <span>sam.makes.tea</span>
            </span>
          </b>
          <time>12:30</time>
        </p>
        <div>Lunch on the roof?</div>
      </div>
      <p className="box">
        <span>On my way, save a seat</span>
        <span className="extra stamp-button">
          <span>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path
                d="M4 6h16v14H4zM4 10h16M8 3v5m8-5v5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              />
            </svg>
          </span>
        </span>
        <span className="extra counter">
          <span>22/2000</span>
        </span>
      </p>
    </div>
  );
}
