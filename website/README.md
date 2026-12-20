# Cinder website

The site for https://cinder.inimi.dev: home page with downloads, the plugin list, install guide,
FAQ and credits. Plain static HTML, CSS and a little JavaScript. No framework, no build
dependencies, no trackers, nothing loaded from other hosts (system fonts, inline SVG icons).
Dark, warm "ash and ember" look; the accent colours are Cinder Installer's (`installer/installer.cpp`)
and the logo is the app menu icon, `install/linux-pkg/dev.inimi.Cinder.svg`, read at build time.
Pictures of Discord are HTML/CSS drawings with made-up names, never screenshots.

## Layout

- `build.py` - the generator (Python 3.9+, standard library only). Reads the repo and writes the
  finished site into `dist/`.
- `src/` - the source: `layout.html` (header and footer around every page), one file per page
  (`index`, `plugins`, `install`, `faq`, `credits`, `404`), `style.css`, `site.js` (the system
  tabs, opened on the visitor's system; copy buttons; the switches in the home page's drawings;
  FAQ links; the install guide's section list) and `plugins.js` (search, status and tag filters,
  "More" on long notes). New files in `src/` that dist needs go in `ASSETS` in `build.py`.
- Without JavaScript every system's download and command is shown one under the other, and all
  content stays readable; the plugin filters are hidden.
- `dist/` - the build output (not in git).

Pages use `{{name}}` placeholders that `build.py` fills in (plugin cards, counts, download links,
install commands, the system tabs). Settings that may change live at the top of `build.py`: the repo,
the site URL, the install base URL, the release assets per system (with what each runs on, its
state and the builds it lacks), the plugins in the home page's drawing, and the credits.

## Build

```
python website/build.py              # asks GitHub for the latest release, writes website/dist/
python website/build.py --offline    # no network: download buttons use releases/latest/download links
python website/build.py --offline --released   # the same, without the "Not released yet" notice
python website/build.py --release v1.2.3 --strict   # a given release; fail on any warning
```

What it reads:

- `runtime/plugins/<name>/index.ts(x)`: the `definePlugin({...})` block of each plugin (name,
  description, authors, tags, `required`).
- `PROGRESS.md`: the Plugins table, for each plugin's status (works, partial) and its note.
- GitHub (`api.github.com/repos/InimicalPart/cinder/releases/latest`, unless `--offline`): the
  version and the asset links. Set `GITHUB_TOKEN` (or `GH_TOKEN`) while the repo is private.

With no release (no GitHub answer, or `--offline` without `--released`) the pages say "Not released
yet": the download links and one-line commands only work once a public release (and the `/dl`
tree) exists.

It prints a warning for every plugin it could not read fully or that has no row in PROGRESS.md,
and for every release asset that is missing. It stops with an error when the output contains an em
dash, loads anything from another host, or mentions anything on the forbidden list in `build.py`
(placeholder hosts, and ways around Discord's access gate, which the site must never mention).

Re-run it for every release, and whenever plugins or PROGRESS.md change.

### Downloads and the one-line installers

- The download button in each system tab links to the release asset for that system:
  `CinderInstaller-windows-x86_64.exe`, `CinderInstaller-macos-arm64.zip`,
  `cinder-linux-x86_64.tar.gz` (names as `install/make_manifest.py` writes them). Rename them in
  `DOWNLOADS` in `build.py` if the release names change.
- The install commands use `INSTALL_BASE` (default `https://cinder.inimi.dev/dl`, or the
  `CINDER_SITE_INSTALL_BASE` environment variable). That base must serve the output of
  `install/make_manifest.py` (`install.sh`, `install.ps1`, `manifest.*` and `<version>/`), and
  the scripts' own default (`CINDER_DEFAULT_BASE` in `install/install.sh`, `$CinderDefaultBase` in
  `install/install.ps1`) must point at the same place. See `docs/install.md`.

## Preview

Open `website/dist/index.html` in a browser (all links are relative, so `file://` works), or serve it:

```
python -m http.server 8000 -d website/dist
```

## Deploy

Copy the contents of `dist/` to the web root of cinder.inimi.dev, for example:

```
python website/build.py
rsync -av --delete --exclude dl/ website/dist/ user@host:/var/www/cinder.inimi.dev/
```

`--exclude dl/` keeps the one-line installer release (`/dl/`, uploaded separately from
`install/make_manifest.py`'s `out/`) when it lives in the same web root.

Web server notes:

- Serve `404.html` for missing pages (nginx: `error_page 404 /404.html;`).
- Pages are `name.html`. For clean URLs (`/plugins`) add `try_files $uri $uri.html $uri/ =404;`
  (nginx); the site's own links use `plugins.html`, so this is optional.
- Everything is static and can be cached; `assets/` changes only on a rebuild.
