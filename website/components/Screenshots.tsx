import { existsSync, readFileSync } from 'node:fs';

const pictures = [
  ['shot-cinder', 'Cinder has its own place in Discord’s settings.'],
  ['shot-plugins', 'Every plugin in one list. Search for it, switch it on.'],
  ['shot-settings', 'One plugin and the things you can change about it.'],
];

// A picture shows up as soon as static/ has it. check_export.py refuses the empty places, except with --preview.
function Picture({ name, caption }: { name: string; caption: string }) {
  const file = `static/${name}.png`;
  if (!existsSync(file)) return <p data-placeholder="">{file}</p>;
  const head = readFileSync(file).subarray(16, 24);
  return (
    <a href={'/' + file}>
      <img
        src={'/' + file}
        alt={caption}
        width={head.readUInt32BE(0)}
        height={head.readUInt32BE(4)}
        loading="lazy"
        decoding="async"
      />
    </a>
  );
}

export default function Screenshots() {
  return (
    <section className="rail late shots" id="screenshots">
      <h2>How it looks in Discord</h2>
      <p className="lead">Real screenshots. Click one to see it in full size.</p>
      <div>
        {pictures.map(([name, caption]) => (
          <figure key={name}>
            <Picture name={name} caption={caption} />
            <figcaption>{caption}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
