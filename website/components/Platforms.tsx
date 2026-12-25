// The three systems to choose from, on the install page and on the home page.
const platforms = [
  {
    id: 'windows',
    name: 'Windows',
    kind: 'x64',
    icon: (
      <svg viewBox="0 0 24 24" fill="#84c9ff" aria-hidden="true">
        <path d="M2 3h9v9H2zm10 0h9v9h-9zM2 13h9v9H2zm10 0h9v9h-9z" />
      </svg>
    ),
  },
  {
    id: 'mac',
    name: 'macOS',
    kind: 'Apple silicon',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#b9acdc" d="M4 3h16v18H4zM6 21h12v2H6z" />
        <path fill="#fff3db" d="M4 2h16v18H4z" />
        <path fill="#252641" d="M6 4h12v11H6zm8 13h4v1h-4z" />
        <path fill="#91ebd8" d="M7 5h10v9H7z" />
        <path fill="#252641" d="M9 7h1v2H9zm5 0h1v2h-1zm-5 3h1v1H9zm1 1h4v1h-4zm4-1h1v1h-1z" />
      </svg>
    ),
  },
  {
    id: 'linux',
    name: 'Linux',
    kind: 'x86-64',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#080b1d" d="M9 2h6v1h2v3h1v5h2v3h1v5h-3v2H6v-2H3v-5h1v-3h2V6h1V3h2z" />
        <path fill="#fff5df" d="M8 6h3v3H8zm5 0h3v3h-3zM9 10h6v2h2v3h1v5H6v-5h1v-3h2z" />
        <path fill="#161a36" d="M10 7h1v2h-1zm3 0h1v2h-1z" />
        <path fill="#ffb157" d="M10 9h4v2h-4zm-6 9h5v2h1v2H3v-2h1zm11 0h5v2h1v2h-7v-2h1z" />
      </svg>
    ),
  },
];

export default function Platforms({ prefix = '' }: { prefix?: string }) {
  return (
    <div className="platforms" role="group" aria-label="Operating system">
      {platforms.map(({ id, name, kind, icon }) => (
        <a href={'#' + prefix + id} id={'pick-' + prefix + id} key={id}>
          {icon}
          <span>
            {name}
            <small>{kind}</small>
          </span>
        </a>
      ))}
    </div>
  );
}
