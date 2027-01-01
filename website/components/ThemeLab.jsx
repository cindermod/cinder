'use client';
import { useMemo, useRef } from 'react';
import { ShownPage } from './Hidden';
import { coloursOf, Picture } from './ThemePicture';
import { Ask, Bases, Examples, Field, Picked, ThemeText } from './ThemeParts';
import { LABELS, LIST, useTheme } from './themeState';

// The small preview on /docs-themes. ThemeBuilder.jsx is the large one, with all colours.
const MAIN = LIST.filter(({ main }) => main);

export default function ThemeLab() {
  const lab = useTheme();
  const box = useRef(null);
  const colours = useMemo(() => coloursOf(lab.shown, lab.base), [lab.shown, lab.base]);
  function pick(name) {
    lab.choose(name);
    box.current.querySelector(`[data-name="${name}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  return (
    <div className="theme-lab" ref={box}>
      <Examples lab={lab} />
      <Ask lab={lab} />
      <Picture colours={colours} base={lab.base} picked={lab.picked} onPick={pick} />
      <ShownPage page="docs">
        <ShownPage page="theme-builder">
          <p className="lab-more">
            <a href="/theme-builder">Open the theme builder</a>
            <span>More room, every colour, and your theme comes along.</span>
          </p>
        </ShownPage>
      </ShownPage>
      <Bases lab={lab}>This is close to Discord, but not exactly the same. Midnight and Darker start from our dark colours here.</Bases>
      <Picked lab={lab} box={box} />
      <div className="lab-fields" role="group" aria-label={`Colours for ${LABELS[lab.base]}`}>
        {MAIN.map((one) => (
          <Field key={one.name} one={one} lab={lab} hex={colours[one.name]} />
        ))}
      </div>
      <ThemeText lab={lab} />
      <p className="lab-said" role="status">
        {lab.said}{' '}
        {lab.before && (
          <button type="button" onClick={lab.restore}>
            Bring the earlier text back
          </button>
        )}
      </p>
      <p className="lab-promise">Everything stays in your browser. Your theme will be lost when you close this tab, so copy or download it first.</p>
    </div>
  );
}
