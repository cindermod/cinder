import Demo from './Demo';

const steps = [
  ['Discord updates', 'A new version moves things around inside the app.', 'M8 2v8m-3-3 3 3 3-3M3 13h10'],
  [
    'Cinder checks it',
    'It looks for our signed notes about exactly this version, or goes through the app on your computer.',
    'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8m3 7 4 4',
  ],
  ['It fits', 'Cinder gets ready for the new version. Your plugins and settings stay.', 'm3 8 3 4 7-8'],
  ['Discord opens', 'With Cinder in it, like yesterday. The first start can take a little longer.', 'M5 3v10l8-5z'],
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
        <h3>And if it doesn’t fit yet?</h3>
        <p>
          Then Discord still opens, without Cinder if necessary. Pause Cinder, use regular Discord, and come back
          when the next Cinder version is out. Your settings wait for you.
        </p>
        <a className="textlink" href="/install#discord">
          What you can choose then
        </a>
      </div>
    </section>
  );
}
