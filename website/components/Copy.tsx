'use client';
import { useEffect, useRef, useState } from 'react';

export default function Copy({ text, label }: { text: string; label: string }) {
  const code = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState('');
  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (!done) return;
    const reset = setTimeout(() => setDone(''), 2000);
    return () => clearTimeout(reset);
  }, [done]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone('Copied');
    } catch {
      window.getSelection()!.selectAllChildren(code.current!);
      setDone('Selected');
    }
  }
  return (
    <div className="command">
      <code ref={code}>{text}</code>
      <button type="button" onClick={copy} hidden={!ready} aria-label={done ? undefined : label} aria-live="polite">
        {done || 'Copy'}
      </button>
    </div>
  );
}
