import Demo from './Demo';

const steps = [
  ['Discord updates', 'A new version moves things around inside the app.', 'M8 2v8m-3-3 3 3 3-3M3 13h10'],
  [
    'Cinder checks it',
    'It looks for our signed notes on this exact version, or scans the app on your computer.',
    'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8m3 7 4 4',
  ],
  ['It’s ready', 'Cinder is set up for the new version. You keep your plugins and settings.', 'm3 8 3 4 7-8'],
  ['Discord opens', 'Cinder is still there, just like before. The first start can take a little longer.', 'M5 3v10l8-5z'],
];

export default function Updates() {
  return (
    <section className="rail late" id="updates">
      <h2>When Discord updates</h2>
      <Demo seconds={9} className="path">
        <ol>
          {steps.map(([title, text, icon]) => (
            <li key={title}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d={icon} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </Demo>
      <div className="aside">
        <h3>What if it isn’t supported yet?</h3>
        <p>
          Discord will still open, without Cinder if necessary. You can pause Cinder, use regular Discord and come back
          a little later. Your settings will still be there.
        </p>
        <a className="textlink" href="/install#discord">
          See your options
        </a>
      </div>
    </section>
  );
}
