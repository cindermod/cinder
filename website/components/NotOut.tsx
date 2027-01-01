import DiscordIcon from './DiscordIcon';
import links from './links.json';

// What the home page and the install page say about a system that comes later.
const systems = {
  mac: {
    name: 'Mac',
    text: 'Cinder already starts on Macs with Apple silicon, but it isn’t ready for everyone yet. Intel Macs aren’t supported.',
    works: ['Cinder’s settings', 'Message menus', 'Buttons in the message box'],
    missing: ['Themes', 'Plugins that open a window', 'Plugins that change your draft'],
  },
  linux: {
    name: 'Linux',
    text: 'Cinder already starts on 64-bit Linux (x86-64), but it isn’t ready for everyone yet.',
    works: ['Cinder’s settings', 'Many plugins', 'Plugin entries in menus', 'Themes'],
    missing: ['Slash commands', 'Keyboard shortcuts of plugins', 'Extras next to names'],
  },
};
export type Later = keyof typeof systems;

export function State({ system }: { system: Later }) {
  const { works, missing } = systems[system];
  return (
    <div className="state">
      <h4>Works today</h4>
      <ul>
        {works.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      <h4>Still missing</h4>
      <ul className="missing">
        {missing.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

export default function NotOut({ system }: { system: Later }) {
  return (
    <>
      <div className="get-now">
        <h3>Cinder for {systems[system].name}</h3>
        <p className="soon">Coming after Windows</p>
        <p className="get-text">{systems[system].text}</p>
        <a className="big-button" href={links.discord}>
          <DiscordIcon />
          Follow along on our Discord
        </a>
      </div>
      <State system={system} />
    </>
  );
}
