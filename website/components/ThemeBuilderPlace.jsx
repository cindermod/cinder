'use client';
import { useEffect, useState } from 'react';

// The builder needs the reader's browser from its first moment, so it isn't part of the finished page.
export default function ThemeBuilderPlace() {
  const [Builder, setBuilder] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    import('./ThemeBuilder').then(
      (module) => setBuilder(() => module.default),
      () => setFailed(true),
    );
  }, []);
  if (Builder) return <Builder />;
  return (
    <div className="lab-wait">
      {failed ? <p role="alert">The builder didn’t load. Reload the page to try again.</p> : <noscript><p>The builder needs JavaScript. You can still write a theme by hand, and the guide shows you how.</p></noscript>}
    </div>
  );
}
