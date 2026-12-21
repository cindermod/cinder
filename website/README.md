# Cinder lookout

From the repository root run `python3 website/build.py` with Python 3.9 or later.
Serve `website/dist/` as a static directory or open its index.html. The build is
offline, uses only the standard library, and replaces the generated directory.
There are no release downloads in this preview.

The generator matches plugin entry files to the progress table, taking Windows
as the default. Only documented exceptions get a separate macOS or Linux
assessment. The Updater plugin is currently missing from that table and is
marked unrated. Check the exceptions and descriptions.py when progress changes.

Names and roles come from the runtime credits. The four local Discord portraits
came from the project team. The landscape, wordmark and flame are original SVGs.
All assets are local. About links to the team’s profiles and Developers links
to the source and docs. External links contact a third party only when followed.
Install suggests a desktop using local browser information. An explicit platform
link wins. Method selection works with native radio buttons even without scripts.
The home page inlines lookout.svg so night.css can animate its layers together.
Pause scenery freezes the landscape. Reduced motion keeps the scene still.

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
python3 website/build.py
```

The example check uses a temporary folder inside runtime/tools and removes it
afterward. The site test compares each rendered listing with its source. The
offline build validates local links and repository file targets. Check platform
support against PROGRESS.md, the native build scripts and docs/writing-plugins.md
before publishing. Confirm OS-specific changes on the target OS. The Node tests
use stand-ins for native functions, and the C++ test only exercises the registry.

## Refreshing the Builds page

The site reads an offline snapshot. For the first snapshot, the project supplied the
map states from its sandbox and the build numbers were rechecked against Discord.
On a checkout containing the status command, run from the repo root:

```sh
python3 tools/mappipeline.py status --out /path/to/actual/maps --json > website/data/builds.json
date -u +%F > website/data/as-of.txt
python3 website/build.py
```

Check the output for feed failures before committing the data. Use the actual map
directory since checking an empty folder reports every map as missing. A signature
does not establish launch compatibility. The compatibility line reads
`install/compat.json` separately. Port labels in `build_coverage.py` require a
manual review when a new architecture ships. Mobile work is tracked separately.

## Publishing to https://cinder.inimi.dev/

Merge the site changes into main. The Website workflow also watches the plugin
entry points, progress table, compatibility data, native credits and licenses.
It runs the site tests, checks the JavaScript and builds from the latest main.
It compares the result with the separate site-dist branch, publishes only
changed files and removes obsolete files in the same commit. A manual run on
main can retry a failed deployment. Do not merge site-dist into main.

The server checks for a new build every two minutes. The workflow checks
the public content digest at /static/build.txt. The origin verifies the home
page, install guide, styles, script and map index before accepting a release. For server setup and recovery see [operations](../ops/website/README.md).
