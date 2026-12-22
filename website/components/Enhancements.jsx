'use client';
import { useEffect } from 'react';

// Enhance the pre-rendered guide and credit content after hydration.
export default function Enhancements() {
  useEffect(() => {
    const cleanup = [];
    function trackChapter(reader) {
      const links = [...reader.querySelectorAll('aside a')];
      const parts = links.map((link) => document.getElementById(link.hash.slice(1)));
      let current = -1;
      let queued = false,
        frame;
      function highlight() {
        queued = false;
        let active = 0;
        for (let i = 0; i < parts.length; i++) {
          if (parts[i].getBoundingClientRect().top <= window.innerHeight * 0.28) active = i;
        }
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
          active = parts.length - 1;
        }
        if (active === current) return;
        if (current >= 0) links[current].removeAttribute('aria-current');
        links[active].setAttribute('aria-current', 'location');
        current = active;
      }
      function queue() {
        if (!queued) frame = requestAnimationFrame(highlight);
        queued = true;
      }
      window.addEventListener('scroll', queue, { passive: true });
      window.addEventListener('resize', queue);
      cleanup.push(() => {
        window.removeEventListener('scroll', queue);
        window.removeEventListener('resize', queue);
        cancelAnimationFrame(frame);
      });
      highlight();
    }
    const reader = document.querySelector('.reader');
    if (reader) trackChapter(reader);

    const authorFilter = document.getElementById('find-author');
    if (authorFilter) {
      const box = authorFilter.querySelector('input');
      const total = authorFilter.querySelector('[role=status]');
      const names = [...document.querySelectorAll('.authors details')];
      function filterAuthors() {
        const term = box.value.trim().toLowerCase();
        let count = 0;
        for (const author of names) {
          author.hidden = !author.textContent.toLowerCase().includes(term);
          if (!author.hidden) count++;
        }
        total.textContent = count + (count === 1 ? ' match' : ' matches');
      }
      authorFilter.hidden = false;
      box.addEventListener('input', filterAuthors);
      cleanup.push(() => box.removeEventListener('input', filterAuthors));
      filterAuthors();
    }

    const byteInput = document.getElementById('byte-input');
    if (byteInput && window.TextEncoder) {
      const box = byteInput.closest('.byte-lab');
      const output = box.querySelector('output');
      const encoder = new TextEncoder();
      function measureInput() {
        const text = byteInput.value;
        const points = [...text].length;
        const bytes = encoder.encode(text).length;
        output.textContent =
          points +
          (points === 1 ? ' code point' : ' code points') +
          ' · ' +
          bytes +
          (bytes === 1 ? ' byte' : ' bytes');
      }
      byteInput.addEventListener('input', measureInput);
      cleanup.push(() => byteInput.removeEventListener('input', measureInput));
      measureInput();
      box.hidden = false;
    }

    for (const figure of document.querySelectorAll('.listing')) {
      const button = document.createElement('button');
      const code = figure.querySelector('code');
      const caption = figure.querySelector('figcaption');
      button.type = 'button';
      button.textContent = 'Copy';
      button.setAttribute('aria-live', 'polite');
      let reset;
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(code.textContent);
          button.textContent = 'Copied';
        } catch {
          const selection = window.getSelection();
          selection.selectAllChildren(code);
          button.textContent = 'Selected';
        }
        clearTimeout(reset);
        reset = setTimeout(() => {
          button.textContent = 'Copy';
        }, 2000);
      });
      caption.append(button);
      cleanup.push(() => {
        clearTimeout(reset);
        button.remove();
      });
    }

    return () => cleanup.forEach((fn) => fn());
  }, []);
  return null;
}
