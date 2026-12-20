# Cinder lookout

From the repository root run `python3 website/build.py` with Python 3.9 or later.
Serve `website/dist/` as a static directory or open its index.html. The build is
offline, uses only the standard library, and replaces the generated directory.
There are no release links or shell installation instructions in this preview.

The generator matches plugin entry files to the progress table, taking Windows
as the default. Only documented exceptions get a separate macOS or Linux
assessment. The Updater plugin is currently missing from that table and is
marked unrated. Check the exceptions and descriptions.py when progress changes.

Names and roles come from the runtime credits. The four local Discord portraits
came from the project team. The landscape, wordmark and flame are original SVGs.
All assets are local. About links to the team’s profiles and repository. Developers links to the source
and docs and shows the same wave.ts in both editors.
These links only contact a third party when followed. Native radio buttons switch between examples even without
scripts. Scripts add editing, directory filters and scenery controls. The home page inlines lookout.svg so night.css can animate its layers together.
Pause scenery freezes the entire landscape. Without scripts or with reduced motion
enabled the scene stays still.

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
