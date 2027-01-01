// The settings that need no React: colour, scenery, and what the owner hid from the menu and the plugin list.
// Site.jsx also puts the text of this function into the page, where it runs before anything is visible. So it can't use
// anything from outside. React leaves the hidden parts out as soon as it runs.
export function paint(site) {
  const root = document.documentElement;
  root.dataset.accent = site.accent;
  root.classList.toggle('no-scenery', !site.showScenery);
  root.classList.toggle('no-play', !site.showPlayground);
  let style = document.getElementById('site-hidden');
  if (!style) {
    style = document.createElement('style');
    style.id = 'site-hidden';
    document.head.append(style);
  }
  const hidden = [
    ...[...site.hiddenNav, ...site.hiddenPages].map((page) => 'header nav a[href=' + JSON.stringify('/' + page) + ']'),
    ...site.hiddenPlugins.map((name) => '.entries > li[id=' + JSON.stringify(name) + ']'),
  ];
  // One rule each: a wrong one doesn't take the others with it.
  style.textContent = hidden.map((what) => what + '{display:none}').join('');
}
