# Cinder website

The App Router in `app/` exports static Next.js pages. Use Node 24, npm and
Python 3.11 or later. Run these commands from `website/`.

```sh
npm ci --ignore-scripts
npm ci --prefix ../runtime/tools
npm test
npm run build
python3 check_export.py
```

Use `npm run dev` for local work. `build.py` extracts ratings, authors, listings
and platform metadata from the repository. Never edit generated/, public/ or
out/ by hand. Restart the dev server to regenerate these inputs. The separate
origin services supply /builds.json, /maps/index.json and /api/* in production.
Without those services the editor stays locked and live data displays its
unavailable state. Keep real Discord credentials out of local builds.

Names and roles come from the runtime credits. The four local Discord portraits
came from the project team. The landscape, wordmark and flame are original SVGs.
All assets are local. About links to the team’s profiles and Developers links
to the source and docs. The Discord invite is in the header, the footer and on a few
pages; its address is in `components/links.json`. So is `board`, the address of the todo board for
`/contributing`. While that is empty, the page mentions the board without a link. External links contact a third party only when followed.
Install suggests a desktop using local browser information. An explicit platform
link wins. Method selection works with native radio buttons even without scripts.
The home page inlines lookout.svg so night.css can animate its layers together.
Pause scenery freezes the landscape. Reduced motion keeps the scene still.
`app/not-found.tsx` becomes `404.html`. The server sends it for every address that doesn't exist, at any depth, so it
only has absolute paths and works without scripts. check_export.py makes sure. `static/camp.svg` is its picture, and
the layers in `static/embers.svg` lie on top of it and move.

## Search engines and link previews

`components/pages.json` has the title, description and picture of every public
page. A new page needs an entry there and `pageMetadata('/address')` as its
metadata. Pages that nobody should find use `hiddenMetadata()`. The words under
`released` replace the others when `components/release.json` says so.
`seo.py` makes sitemap.txt, robots.txt and the structured data from it, and
check_export.py compares them with the finished pages.

The main heading of a page needs text, a picture alone isn't enough. `/library` is the one page about the plugins,
with a section for each. Google calls many similar pages made for searches
[doorway abuse](https://developers.google.com/search/docs/essentials/spam-policies), so improve that page
instead of making one per plugin. It lists the plugins that are in the tag of the version in `release.json`. The list of
missing plugins on `/vencord` comes from PROGRESS.md (❌ and ⌛).

The ratings for Windows come from the marks in PROGRESS.md, those for Linux from the three lists in `docs/linux-plugins.md`:
nothing missing is rated as on Windows, "Work in part" is Partial and "Can't do anything yet" is Unavailable. The build stops when
it can't read the lists or their counts don't fit.

`node pictures.mjs` draws the link preview pictures into `static/`. Commit the
result. Discord and others keep a picture for a while, so a new one shows
sooner under a new name.

## Maintaining the developer guide

Edit the chapter list in `handbook.py` and the chapter text in `lessons/`.
Each `@@file:plugins/wave/index.ts@@` directive embeds a tested example from
`examples/`. Keep the same relative paths as the runtime. These example plugins
are separate from the shipped catalog. The guide index also reads Wave from
that directory.

From the repository root, run the following when an example, runtime API or
build script changes. The first command prepares the same tools as the plugin
tests. The native check requires C++20 and the Windows developer prompt on Windows.
Omit `--native` to run only the Node and bundler checks.

```sh
npm ci --prefix runtime/tools
python3 website/check_examples.py --native
python3 -m unittest discover -s website
npm --prefix website run build
```

The example check uses a temporary folder inside runtime/tools and removes it
afterward. The site test compares each rendered listing with its source. The
offline build validates local links and repository file targets. Check platform
support against PROGRESS.md, the native build scripts and docs/writing-plugins.md
before publishing. Confirm OS-specific changes on the target OS. The Node tests
use stand-ins for native functions, and the C++ test only exercises the registry.

## Maintaining the course

`/learn` is the interactive course. Its steps are in `course/steps/`, one file each. A step has a text, code and a
check for each level that has it, and `course/course.mjs` puts them in order. `course/words.mjs` explains the words
that a text marks as `[[word]]`. `tests/course.test.mjs` runs every step: its starting code has to work and must not
pass the check, its answer has to pass, and every line needs an explanation.

A step goes on with the reader's own code. One with `aside` has a plugin of its own, and the reader's comes back after
it. `course/steps/lines.mjs` explains the lines of earlier steps. The checks can send, receive, change settings, open
the message menu and use the switch, as the reader can. `tests/course-plugins.test.mjs` runs the finished plugins in
`check-plugin` and in Cinder's test harness.

The reader's code runs against Cinder's own JavaScript. `course/build.mjs` bundles `runtime/js` with the made-up
Discord of `course/engine.mjs`, using the esbuild from `runtime/tools`. The code runs in a worker inside a frame
that has no origin and may not connect to anything (`course/frame.mjs`). An answer that takes over two seconds ends
the worker. `tests/course-sandbox.test.mjs` tries to break out of it in Chrome or Edge, and is skipped without one.

## Maintaining the MCP server

`mcp/server.mjs` answers at /mcp on the origin, so that AI tools can read the docs. It is plain Node without
packages and speaks the [current protocol](https://modelcontextprotocol.io/specification/2026-07-28) and the older ones.

`mcp/build.mjs`, the last step of `build.py`, makes `static/mcp.txt` out of the finished pages, the plugin list and the
files that llms.txt links to. The server reloads that file after each deployment, so it always matches the
site. `llms-full.txt` comes from the same data. `docs/plugin-status.md` stays out: it can name plugins that aren't released.

- `mcp/tools.json` is the one list of tools. llms.txt is made from it, and a test compares every other place that names them.
- `mcp/clients.mjs` has the steps for each AI tool on /developers, each with the official page that they come from.
- `mcp/start.md` is the text of `start_here`. Its example is Wave from the developer guide.
- `mcp/text.mjs` turns the pages into Markdown. The build fails at a tag that it doesn't know.
- What the owner hides, describes or plans at /admin applies here too: the server asks /api/site once a minute. The guides from
  the repository, static/mcp.txt and llms-full.txt can still name a hidden plugin.
- It logs when it starts and when it loads new data, but never what somebody asks.

```sh
MCP_DATA=public/static/mcp.txt MCP_PORT=8790 node mcp/server.mjs
node --test tests/mcp.test.mjs
```

The program only changes when somebody installs it on the origin. Its data is published with the site.

## Live build coverage

The server reads Discord’s 18 desktop manifest feeds every 15 minutes. It
keeps the previous version and timestamp on individual failures. The table
refreshes on page load, every five minutes while visible and on return to a
stale tab. Exact platform, CPU, channel and version must match a signed
published entry from /maps/index.json. The history includes mobile research
builds. A matching map does not imply launch compatibility.

Installer ratings come from install/compat.json whenever main changes. The
owner can adjust visibility, descriptions and page messages at /admin.
Open **Patch maps** to search the live index, inspect a file with **View JSON**
and select **Manage**. The publication label describes visibility on Builds.
Hiding a listing leaves the JSON accessible at its original URL. Check Builds
and Pages for site-wide visibility controls if a map is still hidden.

Choose an owner review or leave it on Automatic to show only the source status.
Reviews follow the file SHA-256, so a replacement starts with no owner review.
Notes and visibility follow the build, platform, architecture and channel.
Under **Authors**, change the displayed name of a plugin author, add a link, or
choose Anonymous or Hidden. **Plugins** can give one plugin its own author list.
`build.py` gives each author an id made from the name in the source, so saved
choices survive a new build. The pages show no authors until the settings have
loaded, and check_export.py makes sure that the exported pages contain no names.
Discord ids that authors gave with their names never reach the site; check_export.py checks that too.
The names are still in the public source, the app and the site's scripts.
Going back to an admin service without these fields needs an older history.json.

The plugin directory shows the `privacy` and `security` notes that each plugin
declares in its own source, word for word. “Show privacy notes” hides the
privacy ones, and the browser remembers it. Security notes always show. Change
a note in the plugin, never here.

**Overview** also has the status pin of the home page. It is automatic at first:
`admin/pin.mjs` writes it from `components/release.json`, "In testing" before
the release and "NEW RELEASE" with `Cinder v<version>` after it. When Windows and Linux
have different versions, the pin shows the higher published number. Windows plans still
follow the Windows version. A text of your own replaces it
until you press Back to automatic. If a release came out after you wrote the text,
the editor asks whether it is still true, and the home page shows the automatic
text until you press Keep it. An empty text means no pin.

**Planned** is the box on top of /changelog. At first it shows the list from `docs/releases/next.txt`. You can write
your own list instead, or show no plans. Your own starts with the words of that file. It has a version and up to 12
points, each with a bold start and at most 200 characters. `**bold**`, `` `code` `` and `[text](https://...)` work in
the text, and everything else is plain text. The box goes away by itself once its version is out.

Publish changes together or restore one of the last 50 revisions in History. An owner review
cannot promote an unsigned or experimental file into the public list.
Display settings cannot change map files, signing or executable releases.
Only the single Discord ID configured on the origin can open the editor.
Deploy the admin service before publishing an export that uses new settings.

### What people see first

The pages are built with the default settings. nginx puts the current ones in while it sends a page, with its
`ssi` module. `admin/parts.mjs` makes the places in the page and also what the service puts there: the settings as
data and the announcement on every page, the pin on the home page and the plans on /changelog. So they are right in the first picture. The
menu, the hidden plugins, the colour and the scenery follow from the data before anything is visible
(`components/paint.mjs`). Names, notes and texts of your own change as soon as the page's scripts run.

If the service doesn't answer in time, people get the page as it was built, and it asks /api/site by itself. The same
happens without nginx, for example in `npm run dev`. A changed setting reaches open pages within a minute.

nginx needs `ssi on` for the pages and a location `/page/` that only it can use, with short time limits. It must
not pass on anything from the visitor. check_export.py makes sure that the pages have exactly these places.

The service needs five files on the origin: `server.mjs`, `settings.mjs`, `pin.mjs`, `planned.mjs` and `parts.mjs` from
`admin/`. They belong together. The check of a new site on the origin has a list of the places that nginx fills in. A new
place has to be on it before the export.

1. Copy `history.json` and the present files to a backup.
2. Replace all of them and restart the service. Saved revisions keep working, and
   so does an editor from before the change.
3. Publish the export. If it is published first, the pin stays automatic, /changelog
   shows the list from the file, and the editor says that the service needs the update. Everything else can be saved.

To go back, stop the service, restore the files and start it again. If something
was published in the meantime, restore the copied `history.json` too: the older
service doesn't start with fields it doesn't know. Publications made since the
copy are lost then. The export can stay, its pin is automatic again.

## Publishing to https://cinder.inimi.dev/

Merge the site changes into main, then start the Website workflow by hand
(Actions, Website, Run workflow, on main). Nothing publishes the site by itself.
It runs the site tests, checks the JavaScript and builds from the latest main.
It compares the result with the separate site-dist branch, publishes only
changed files and removes obsolete files in the same commit. Starting it again
retries a failed deployment. Building and publishing are two jobs, and only the
second may write. It stops when main has changed since the build: start the
workflow again then. Do not merge site-dist into main.

The server checks for a new build ten minutes after the last check finishes.
The workflow waits up to 15 minutes for the public content digest at
/static/build.txt to match. The origin verifies the home
page, install guide, styles, script and map index before accepting a release.

## A new Cinder release

`components/release.json` says what the site offers. Linux has releases of its
own ([why](../docs/maintaining.md#two-addresses)). For one of those, change only
`linuxVersion`. For a new Windows release, write the installer into it
with one command, from the `manifest.json` of the `/dl` tree:

```sh
python3 website/release_day.py path/to/dl/manifest.json
```

It changes `version`, `installer`, `installerSize` and `installerSha256` together. If the
installer is in that tree, it has to be the file that the manifest describes. With `--check` the
command only compares. The Website workflow does that with the manifest of the GitHub release and
publishes nothing if a value is different. The file is at
`/dl/<version>/CinderInstaller-windows-x86_64.exe`, so the page and its checksum still fit
together while the new release is online and the site isn't updated yet. Keep the folders of
older versions for that. `released` switches every
sentence about Cinder not being out yet, on all pages. `systems` lists the
systems people can install it on; the steps for a system show up on /install by
themselves then. For the others, `components/NotOut.tsx` has the words for both
the home page and /install, and `check_export.py` refuses steps or commands.
The Linux steps are written already. To see them, add `"linux"` to `systems` in
your copy, and a number as `linuxVersion`. `test_site.py` checks that their
commands and options exist in `install.sh` and `cinder`. They also link the
package next to `install.sh`, `/dl/linux/cinder-setup_<linuxVersion>_all.deb`.
When the site offers Linux, the Website workflow also checks the published
`v<linuxVersion>-linux` manifest. Run `python3 website/release_day.py --check-linux path/to/linux/manifest.json`
to compare the version, x86_64 bundle and install script entries locally.
This checks metadata only. Verify the signed files and Debian package separately.
Upload the `/dl` or `/dl/linux` tree first, then merge the change and publish
the site.
On Windows the home page and /install ask first whether people have Discord's new app, because the installer needs it and
the PowerShell command gets it. The question is only in `components/HaveApp.tsx`. "Not sure" has to lead to the way that
works for everybody. Some ad blockers stop pages from copying such commands, and the page can’t see that. `PowerShellCommand.tsx` says so below the
command. Don’t change how the button copies to get around that.

`check_export.py` refuses an address, size or checksum that is missing or has the wrong
form, a download before the release and an old "in testing" sentence after it.

## Changelog

`/changelog` shows the text of every version that is out, from `docs/releases`. `<version>.txt` is the plain text for
`tools/release.py --notes`. `<version>.md` has the same words with marks for the page: `**bold**`, `` `code` `` and
`[text](/page)`, nothing else. The build stops when the words differ. Start every point with its key words in bold.
Without the .md the page shows the plain text. Both can be there before the release: `release.json` decides, and the
date is the one of the tag. The box on top is `docs/releases/next.txt`, unless the owner chose something else at /admin: a heading with the version and a short list,
without dates. Once that version is out, the box is gone until the file has new plans.

Linux has releases of its own, with the files `<version>-linux.txt` and `<version>-linux.md`. They show as soon as `systems`
in `release.json` has `linux`, up to `linuxVersion`.

## Version history and announcements

The Builds page and the Builds tab in admin group versions by OS, architecture
and channel. Each successful manifest poll keeps the last reported version
and up to 100 prior builds per target. Delta metadata can identify older
versions between polls. The map index adds builds with no recorded observation
time, including mobile builds. Dates are last observations, not release dates.
When a feed fails, the poller preserves its history and marks its data stale.

Use Announcements to choose Info, Success, Warning or Critical, add an optional
title, preview the message and publish. Pausing an announcement keeps the
message in the editor and removes its text from the public settings response.
The editor restores the announcement with other settings in History.
