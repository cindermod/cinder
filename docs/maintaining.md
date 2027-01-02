# Maintaining Cinder

For the people on Cinder's team: signing and publishing patch maps, checking and publishing a release. Everybody else needs none
of it: [CONTRIBUTING.md](../CONTRIBUTING.md) says how to send a change.

- [Patch maps](#patch-maps): signing, exceptions, the live launch gate, publishing
- [Releasing](#releasing): the files, the draft, [the signature](#signing-a-release), and [the maps before it](#before-a-release)
- [A new Discord for a released Cinder](#a-new-discord-for-a-released-cinder): about every 9 days for Linux
- [Tests before a release](#tests-before-a-release)
- [Milestones and the version](#milestones-and-the-version)

The job that makes maps by itself, storing or rotating the map key and rebuilding stale maps are in [map-schedule.md](map-schedule.md).

## Patch maps

How maps are made and what is in them: [patch-maps.md](patch-maps.md).

### Signing a map

```
python tools/patchmap.py sign <map.json> [--key FILE] [-o signed.json] [--unchecked]
python tools/mappipeline.py sign maps/stable-win-x64-2.0.101989.json
```

`tools/patchmap.py`:

- **`sign`** signs the map with Ed25519, after the same check as the pipeline's `sign` (below); `--unchecked` leaves it out.
  - The private key is 32 random bytes in base64, read from `--key FILE` or the `CINDER_MAP_SIGNING_KEY` environment variable (a CI secret later).
  - The real key is the maintainer's, who signs by hand. It is stored only if the automatic signer gets one, and then protected for that signer's user (`key-setup`, [map-schedule.md](map-schedule.md#a-stored-key)). The job that makes maps never has it, and it is never written anywhere in the repo.

`tools/mappipeline.py`:

- **`sign`** by hand is the maintainer's step.
  - It asks for the key in base64, without echo. The key stays in memory. `key-check` asks the same way and only says whether it is the right one.
  - It writes the signed map only if the key is `PUBLIC_KEY` in `patcher/map_pubkey.py` and the new signature verifies. Then it updates the index.
  - Every way to sign first checks the map with `tools/mapshape.py` and refuses it, with the reason, when it doesn't look like one Cinder's tools make. A refused map doesn't stop the others in the folder. The rules:
    - Each part has its form, and every symbol and field is one this Cinder knows. For fields that means a name `runtime/` uses.
    - A map for Linux, Mac or a phone changes no file.
    - A map for Windows x64 changes exactly what `patcher/phxpatch.py` does: two places for the crash reports in both programs, one place for the Krisp check, and the loader for `cindercore.dll` with everything in the file header that belongs to it. All of it is worked out again from the addresses, and each address must belong to its place in the file.
    - When `phxpatch.py` changes what it edits, `mapshape.py` has to change with it.
  - There are no rules for Windows arm64 yet. To sign such a map, or another one the check refuses, look at every edit in it and then run `sign MAP --unchecked`. That works for one map by hand, not for `--all` or a stored key.
  - The check can't see whether an address is the right one. Whoever picks the addresses decides which of Discord's functions Cinder calls. That can crash Discord, and somebody who chooses them on purpose may do worse. So sign only maps you or somebody you trust made.
  - It uses the pure-Python Ed25519 in `patcher/ed25519.py`, so it needs no PyNaCl.
- **On a schedule:** `tools/mapjob.py` runs fetch as a user without the signing key, and leaves the maps unsigned. Signing is done by hand. `tools/mapsign.py` can do it, and is switched off: see [map-schedule.md](map-schedule.md).

[`tools/allmaps.py`](all-maps.md) makes the maps of every build. The maintainer signs all of them at once:

```
python tools/mappipeline.py sign --all <root>/maps
```

### Exceptions and new values

They belong to the [must-haves](patch-maps.md#must-haves).

- **An exception** is an entry in `tools/map_exceptions.json`, for one map and one feature, with the reason: `{"<channel>-<platform>-<arch>-<build>.json": {"toasts": "why this map may go without them"}}`. Every report shows it. An entry that isn't right allows nothing, and stops no other map.
- **A value that only a newer runtime takes** is in `SINCE` with the first Cinder that takes it. A map with that value needs that version or a later one as its `cinder_min`, so no older Cinder uses it. While the version is `None`, no map with the value is signed. `SINCE_SYMBOL` is the same for a function in a form that only a newer runtime hooks: it has a name of its own, so an older Cinder finds nothing there. After the change is on main, `python tools/version.py` at that commit has to say the number that is there.

### The live launch gate (`verified`)

`tools/mapverify.py`; nothing in it launches anything. The live check (in the Windows Sandbox or on a Mac) runs a build made from a `verified-static` map and records what it saw:

```
python tools/mappipeline.py attest <map.json> --installed <the build folder that ran> \
    --check launch=pass --check runtime=pass --check symbols=pass --check gateway=pass \
    --by "sandbox live check, <host>" --cinder 0.96.0 -o <name>.live.json
python tools/mappipeline.py promote <map.json> --attestation <name>.live.json [--out DIR]
```

- **The checks**, each `pass` or `fail: <why>` (more names may be added and are kept):
  - `launch`: Discord started from the build made with this map, and its window came up;
  - `runtime`: Cinder's runtime loaded (cindercore.dll, libcinder.so) and said so in its log;
  - `symbols`: the runtime took every symbol of the map, with no head mismatch or missing-symbol line in its log;
  - `gateway`: a live gateway event (such as MESSAGE_CREATE) reached the runtime's hooks.
- **The attestation** (`{"format": 1, "kind": "cinder-live-launch", "map": {"name", "content_sha256", "discord"}, "files", "checks", "result", "problems", "by", "cinder", "when"}`) is tied to one map and one build:
  - `content_sha256` is the sha256 of the map's canonical JSON without `status`, `checks` and `signature` (what promotion changes), so it names exactly these symbols, fields, edits and hashes;
  - `files` is the sha256 of each of the map's files in the folder that ran, and must be the map's `patched_sha256`s: a launch of a build that wasn't made from this map can't promote it;
  - `result` is `pass` only when every file matches and every check passed. `attest` exits 1 otherwise, and writes the attestation anyway, as a record of the failure.
- **`promote`** checks the attestation against the map and writes it with `"status": "verified"` and `checks.live` (`result`, `by`, `cinder`, `when`, the checks as one string, and the attestation's sha256). Only a `verified-static` map can be promoted.
  - The status is part of the signed bytes, so promotion comes before signing. A signed map is never rewritten: with one, `--out` must be another folder, and the promoted map there is unsigned until it is signed again. The folder's `index.json` is rewritten.
- `mapverify.live_ok(m)` says whether a map's `verified` or `supported` status has a passing `checks.live` behind it. `sign MAP`, `sign --all` (both also with a stored key) and `publish` refuse a `verified` or `supported` map without one, so a status that was only typed in never gets signed or served; `sign` then exits 1. The automatic signer (`tools/mapsign.py`) signs only `verified-static` maps, and the scheduled job signs nothing.
- An attestation (`<name>.live.json`) can sit next to its map: `index.json`, `sign --all`, the job and `publish` skip it (and any other JSON that isn't a map), and it is never uploaded.
- Tests: `tools/test_mapverify.py`, with made-up attestations (no live run).

### Stale maps

What they are: [patch-maps.md](patch-maps.md#stale-maps). When a release adds a field for a plugin and no symbol, rebuild the maps by hand.

To see which published maps to rebuild, run `mappipeline.py stale <tree>`; the job writes the same list to `last-run.json`. How to rebuild one is in [map-schedule.md](map-schedule.md#rebuilding-stale-maps).

### The Mac finders are frozen between maps

The Mac launcher takes a signed map only when exactly its own finders made it. It compares one hash
over `mac_symbols.py`, `macho.py`, `native_anchors.py` and `mac_ui_symbols.py` (`buildinfo.MAC_FINDERS`)
with the one in the map. So once the maps for a release are made, these four files stay as they are
until the next maps. Any change to them, even to a comment, puts every Mac back to scanning, and
nobody sees an error: only `launcher.log` says "made by other Mac finders". When one has to
change, make and sign the osx maps again before the release.

The check before a release (`tools/mapbehind.py`) says when a published Mac map comes from other finders than the release has, and `allmaps.py` makes a new one then, also when it finds the same.

### Plan update checks

Run `python tools/update_levels.py --base v1.0.1` from the repository to compare a previous release with HEAD.
For files outside Git, pass their names instead, for example `python tools/update_levels.py maps/stable-win-x64-2.0.7.json`.
Use `--urgent` to flag a time-sensitive fix at any level.

The highest level wins. A release list change is L0, a patch map is L1, a runtime change is L2 and a launcher,
patcher or bundle change is L3. Changes to the Windows installer download alone need an installer check.
Unknown paths get the full set of checks. If a map changes, the report lists the exact Discord builds to try.

Use `test_files` to find the focused tests for each changed level in isolated CI. The list is additive.
For account and profile changes it includes the session and credit regressions. For changes to the stores
or JavaScript runtime, compare peak memory and memory still in use after each of ten large synthetic
sign-ins. Check plugin recovery after a long desktop session on each affected platform.
The list includes user plugin tests for approval and reload, file imports, editor setup or native code,
depending on the changed files. For a shared plugin host change, run all four groups. Use each desktop
test on its isolated runner. Chat button changes include the thread permission cases.
For Windows updates, the report lists tests for shortcut repair, startup, rollback and the upgrade
notice according to the files that changed. The separate `Windows installer` group in `test_files`
does not raise the client level. Check the actual restart in both Replace and Alongside with Discord
startup on and off, including a switch between modes and a repair after upgrading from 1.0.1.
The planner does not run tests, replace regular CI or certify a release.
Pass `--map-indexes OLD NEW` to get a `map_checks` row for each affected build. Check the signature
and record one live start for each new or changed map. For a withdrawn map check the index and
fallback on its build. Resolve any unconfirmed entry against both indexes before signing off.

The Windows recommendation assumes a complete comparison with the published commit. For changes confined
to the site, release list, maps or installer download, keep the published client build and its signed files together.
Compare both map indexes even when the report already names individual maps. Check runtime changes separately.
If a full bundle is needed, follow the normal build and signing process.

The updater ignores ZIP timestamps and the separate VERSION stamp when comparing installed files.
A rebuild embeds version details in Cinder.exe and counts as a changed file. Never edit those details or
reuse an old launcher under a new build stamp to suppress an offer.

This is a planning aid. It cannot tell which bytes are already installed on a particular PC.
Keep the usual CI, signing and release checks in place.

### Before a release

A release must not go out while its maps are behind its finders: its new features would stay off for everybody. `tools/release.py --draft` therefore reads the published maps and stops when one is behind (`tools/mapbehind.py`). Both ways to be behind count: a symbol the map's finders never looked for, and finders that got better, which only a new scan shows.

1. Make the maps again from the release's commit, for the builds below: `python tools/allmaps.py --root <a new folder>`, which puts them into `maps/` there, or `mappipeline.py build` or `fetch`. For one system: `python tools/allmaps.py run --root ../rel/cinder-maps --platforms linux --arches x64 --channels stable,ptb`. Linux maps need a `cinder-scan` built from the same commit. The one of the release build (`scanner/out`) counts, `python tools/allmaps.py doctor` says whether one is there, and `doctor --install` builds it. `finders.txt` beside the maps says which finders made each map. Maps made by another commit's finders don't count, unless the finders are the same. A map with an AI's fix in it ([ai-maps.md](ai-maps.md)) doesn't count either: the fix has to be in the release's finders first.
2. `python tools/release.py --dist DIST --maps https://cinder.inimi.dev/maps --new-maps <the folder with the maps>` compares them with the published ones. This is a dry run that reads the maps from that server. It says what would stop a draft, and ends with exit code 0 also then. `--maps` can name another address or a folder to try something out. `--draft` doesn't take it: a draft always looks at the maps users get.
3. A map that says the same stays as it is, with its signature. Each one that differs is signed and published first, then the release.

| Map | Behind, or not there |
| --- | --- |
| The newest stable build, for every system the release has a file for | no draft |
| The newest PTB build of those systems | no draft, unless `--allow-ptb-behind` is given |
| Canary, and systems the release has no file for | only a note |

A PTB build that came out since the last maps is the usual reason for the second row. Sign and publish its new map together with
the stable one. `--allow-ptb-behind` is for when that can't be done in time: the people on PTB then keep the features that the
old map has.

On Linux, stable can be the same program as an earlier PTB and use its map. Without a map of its own, the newest PTB map up to the stable build of the other systems counts as stable's. The check knows only builds that have a map. It can't tell that Discord has released a newer one since.

Any change to a finder file asks for a new scan, also one that changes nothing in the maps. If a map can't be read from the server, there is no draft either.

Tests: `patcher/tests/test_stale_maps.py`, `tools/test_mapbehind.py`.

### Publishing maps

The tree and what a client takes from it: [patch-maps.md](patch-maps.md#hosted-maps).

- **Making the tree:** `python tools/mappipeline.py publish <maps folder> [<more folders>] --out <tree> [--min-status verified-static] [--to user@host:/path]` (`tools/mappublish.py`).
  - A map is published only when its signature verifies against `PUBLIC_KEY` in `patcher/map_pubkey.py` (an unsigned map, or one signed with another key, never is), its file name is its `map_name`, and its status is at least `--min-status` (default `verified-static`; the order is experimental, verified-static, verified, supported). `.debug.jsonc` files never go out.
  - A map older than the one in the tree (`made`) is not copied over it, so the job's `maps/` folder can't undo a rebuild.
  - Maps already in the tree stay, so clients on older Discord builds keep finding theirs; a map in the tree that no longer passes those checks is left out of the index.
  - `index.json` is written last, and `--to` copies the maps first and `index.json` last (rsync when the host has it, else scp), so the server never has an index naming a map it doesn't have. It sends only `index.json` and the maps it lists (so make `--out` a copy of the tree that is online first: a map that isn't in it drops out of the index there), each checked again (sha256 as indexed, signed with the key) into a staging folder first; anything else left in the tree, such as a map `publish` refused, stays behind, and an index that doesn't check stops the upload before anything is sent. Nothing is deployed unless `--to` is given.

**Correcting a Windows map:** never only withdraw a published Windows map that has a mistake. Publish a corrected one that was made again, with a newer `made` time.
Cinder on Windows keeps using the map it has when that map is gone from the index, and replaces it only with one that [supersedes](patch-maps.md#stale-maps) it.
It looks for one about every six hours and uses it from Discord's next start. What the corrected map leaves out has to be in its `removed`. Functions that Cinder can't do without can't be taken out like that: if one has no right place in that build, it takes a new version of Cinder.

## Releasing

Test the files you are going to publish on machines you can reset, for each system: a new install, an
update from the last release, an update that is cut off halfway, and an uninstall. Discord's own app and
the settings have to be there afterwards, and a damaged download has to be refused. Write down
the commit, the Discord build and the result of each test. A maintainer then decides whether it goes out.

For a Windows x64 runtime-only release, first compare the previous Windows build commit
with the release commit using `python tools/update_levels.py --base <commit>`. Expect L2.
Only reuse the preserved, verified frozen app directory from that exact build. Use
`installer/build.py --no-freeze` with the new runtime and collect the full release as usual.
Add `--check-runtime-only` to both the dry run with `--older` and the draft. It checks
the previous source commit, the launcher files, their list, the install script, the
minimum updater version and the changed DLL. Run these checks on Windows so the
installer can be unpacked in memory and compared with the standalone files. If this comparison fails, the dry run
returns a nonzero exit code and the draft stops. If the previous build is unavailable
or anything requires a new launcher, rebuild from scratch for a full release instead.
Keep the full package for new installations and for clients whose files differ.
Test both upgrade paths and rollback before signing.

`tools/release.py` turns the builds into the GitHub release assets and the `/dl` tree that
https://cinder.inimi.dev/dl serves. It publishes nothing: a run makes a DRAFT release at most, and
the draft and the `/dl` upload are published by hand.

### Two addresses

One run makes one release, for Windows and macOS or for Linux:

| | Windows and macOS | Linux |
| --- | --- | --- |
| `tools/release.py` | as it is | with `--linux` |
| People get it from | https://cinder.inimi.dev/dl | https://cinder.inimi.dev/dl/linux |
| Tag and title on GitHub | `v1.1.0`, Cinder 1.1.0 | `v1.1.0-linux`, Cinder 1.1.0 for Linux |
| GitHub's latest release | yes | **never** |
| On the website (`release.json`) | `version`, `installer` | `linuxVersion` |

- **Why Linux is apart.** A signed list has one version for everything in it. In a shared one, a release for Linux alone would offer
  every Windows PC an update without Windows files, so each release would need new Windows builds that are tested and signed, about
  every 9 days because of [Discord's end dates](#a-new-discord-for-a-released-cinder). Apart, nothing that is done for Linux
  touches a file that Windows reads.
- **The numbers come from one place**, `tools/version.py` on `main`. Each of the two leaves out the numbers that only the
  other one had: Windows can go from 1.0.0 to 1.2.0 when 1.1.0 was for Linux. An installed Cinder only compares with its own address, so
  "higher than what is out" is about the last release of the same kind. When both have the same number, the build says which commit
  each is from (`1.1.0+1a2b3c4`).
- **GitHub's latest release stays the one for Windows.** CinderInstaller.exe and the download links in the README and in
  [install.md](install.md) read it. With a Linux release there, the links lead nowhere, and an older installer offers a version that has no installer. It
  can be put right at once: `python tools/release.py --publish v<version>-linux` looks at it and puts it right, also for a release that is out already.
- **A release says for whom it is** (`systems` in `manifest.json`, `system` in `manifest.txt`). The same key signs both kinds, so a signature
  alone can't tell them apart. `install.sh` and the updater on Linux refuse a release that doesn't name Linux. The Windows programs don't look at it:
  Cinder 1.0.0 and 1.0.1 don't know it, and their releases don't have it.
- **Who has which address.** `install.sh` is the same file in both places and takes the address of the system it runs on. A
  Linux test build from before asks `/dl` and finds nothing there: run the Linux command once. From then on Cinder asks at the
  new address, whatever was saved before. A `cinder-setup` package from before has the old address in it, so it needs the new package.
- **Macs** stay at `/dl` with Windows. That can be decided again when there is a build for them.

### Making the release

These steps are for the Windows release. **For Linux**, only the Linux files are built, `tools/version.py --release` and every
`tools/release.py` get `--linux`, and the address on the server is `/dl/linux`. What else differs is said in the step.

Before the day, merge `main` into `develop` in a pull request and let the checks run. The website is changed on `main`, too, so
`develop` can have conflicts there. Then `develop` goes into `main` without any.

1. **Build** every payload from the same commit on main (the version comes from the commit
   titles, so builds of different commits carry different versions). First run
   `git fetch --tags` and `python tools/version.py --release` there (`--release --linux` for Linux). It prints the number, and says so when that one is out
   already: then don't build. The number also has to be higher than every test build that was handed out
   ([why, and how to set it](#setting-the-version)). On each machine,
   `python install/make_manifest.py --collect dist/` then gathers the outputs under their asset names. The Linux bundle's files have the commit's
   time and fixed modes, so the same built programs and the same commit give the same bytes.
   - Windows (here): `runtime\build.cmd`, then `python installer\build.py` (needs
     `pip install -r installer/requirements-build.txt`; it stops when a package of it is missing or has another
     version ([a newer one](#the-packages-of-the-windows-build)), or brotli is not frozen into Cinder.exe). The program that starts Cinder.exe is compiled here too, from
     PyInstaller's source (`installer/starter.py`): the first build downloads that archive and checks its hash;
     without a connection, put it into `installer/out/starter`. Gives `cinder-windows-x86_64.zip`, `cindercore-windows-x86_64.dll` and
     `CinderInstaller-windows-x86_64.exe`.
   - macOS (on a Mac): `bash runtime/platform/mac/build.sh`, then `installer/mac/build.sh`. Gives
     `CinderInstaller-macos-arm64.zip` (the `.zip` build.sh writes next to `CinderInstaller.dmg`; the
     `.dmg` is not a release asset).
   - Linux: `sh runtime/tools/build_linux_release.sh` (built for Phoenix's glibc
     floor and without debug data; `--collect` refuses any other `libcinder.so`, and one that needs a library
     which Discord doesn't need itself) and `sh scanner/build_release.sh`
     (the static musl `cinder-scan`; `--collect` refuses a dynamically linked one). Both need docker.
     Build both from the commit you are on: `--collect` compares what they say they were built from.
     Gives `cinder-linux-x86_64.tar.gz` and `libcinder.so.debug`, which is needed to read the addresses in
     crash reports of this release ([how](building.md#the-release-build-and-reading-an-address-in-a-crash-report)). Nobody
     installs it, but copy it along: `release.py` puts it on the GitHub release, and a draft stops without it.
     GitHub's `before-release` workflow does the same when it is started by hand
     on main (Actions, before-release, Run workflow) and keeps the files for one day:
     `gh run download <run id> -n unsigned-linux` (the run of the commit the other builds use).

   Copy the files into one folder outside the checkout on the Windows machine (`../rel/dist` below:
   a draft needs a clean tree). A file can also be added as it is with
   `--asset PATH`, or renamed on the way with `--asset PATH=NAME`
   (`--asset CinderInstaller.zip=CinderInstaller-macos-arm64.zip`). Only the names in the table under
   [What each system gets today](install.md#what-each-system-gets-today) are taken; release.py reads them from
   there.
2. **Compat**: add the Discord builds tested against this release to `install/compat.json`.
   `--min-updater X.Y.Z` in the release.py runs below is for installed launchers older than
   X.Y.Z, which must not install this release by themselves (it changes update.json, update-request.json
   or `--apply-update`): they only say a release is out and the user runs the installer
   (docs/updater.md). Take over the `min_updater` of the release that is online at the same address, or a higher one; the first
   Linux release needs none. Without it, an older
   Cinder that skipped the last release would install this one by itself.
3. **Dry run** (the default, reads only the patch maps from the server). Copy the tree that is online first
   (`rsync -av --delete --exclude=/linux <server>:<folder behind https://cinder.inimi.dev/dl>/ ../rel/online/`): it is also the way back.
   **For Linux** copy both. `/dl` goes into `../rel/online-windows` with the same command, in case the upload lands one folder too high.
   The folder `linux` in there goes into `../rel/online`, without the `--exclude`. The two never go into one folder: a page
   would then list files that aren't at its address, and release.py stops. The first Linux release has no folder `linux` to copy: leave out `--older`.
   `curl -sI https://cinder.inimi.dev/dl/linux/manifest.json | head -n 1` has to say 404 before it. With any other answer the signing and
   the draft can't tell that nothing is there, and stop: then sign with `--online ../rel/dl`, and upload the signed folder before the draft.
   Write the notes into a file outside the checkout, and capture the UTC timestamp once for a new candidate.
   Keep the same `--released` value for retries and the draft so the manifest and checksums match.

   ```
   RELEASED=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
   python tools/release.py --released "${RELEASED:?}" --min-updater 1.0.0 --notes ../rel/notes.txt --older ../rel/online \
     --dist ../rel/dist --maps https://cinder.inimi.dev/maps --new-maps ../rel/maps --out ../rel/dry --dl-out ../rel/dl
   ```

   For Linux (the first release without `--older ../rel/online`):

   ```
   RELEASED=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
   python tools/release.py --linux --released "${RELEASED:?}" --notes docs/releases/<version>-linux.txt --older ../rel/online \
     --dist ../rel/dist --maps https://cinder.inimi.dev/maps --new-maps ../rel/maps --out ../rel/dry --dl-out ../rel/dl
   ```

   Both folders have to be new or empty. Before you repeat it, such as after the maps are published: `rm -rf ../rel/dry ../rel/dl`.

   It prints the plan: version, tag (`v<version>`) and commit; each asset with its size and SHA-256,
   and a MISSING line for each one not given; files in `--dist` that belong to the other release, which it leaves out; the `/dl` tree; warnings; the release notes; and what would stop a draft. It writes
   `dry/assets/` (the GitHub assets, the same bytes as in the `/dl` tree, with `libcinder.so.debug` and `SHA256SUMS`),
   `dry/dl/` (make_manifest.py's release folder), `dry/notes.md` (commit titles since the previous
   tag of the same kind, grouped into New, Plugins and Fixed; or your own text, see below. The first release for Linux lists every commit there is, which is
   longer than the 125,000 characters GitHub takes: it needs `--notes`) and, with
   `--dl-out`, a copy of the `/dl` tree in `../rel/dl`, ready for rsync. It never rsyncs anything.
   The tree's `index.html` is the page people see at https://cinder.inimi.dev/dl/. `install/dl_page.py` makes it from
   `manifest.json`: the version, each system's command and files with size and SHA-256. Never edit it by hand.
   With `--older` it lists the older versions, and the plan says whether this release can take the place of the one that is
   online. Give the draft the same `--older`: `SHA256SUMS` covers the page.

   The first commit titles also go into `manifest.json` for Cinder's update notice, as many as fit. The plan says how many.
   `--notes FILE` replaces both with one text of your own: the notice and the release page then say exactly the same. It has
   to be plain text in UTF-8, at most 4000 characters, without Markdown (only headings such as `# New` work), control
   characters, `TODO` or `(draft)`. Otherwise release.py stops and says why; it never cuts anything off. The text is
   signed with the manifest, so it can't be changed afterwards. Commit it before as `docs/releases/<version>.txt`
   (`docs/releases/<version>-linux.txt` for Linux) and use that file. The website's changelog shows it as soon as
   `website/components/release.json` has the version, or the `.md` beside it when that is there: the same words with bold, code and
   links (website/README.md). [release-notes-linux.txt](release-notes-linux.txt) is the text for the first Linux release in that form: check it
   against the release and copy it into that file.

   A Windows release links to `/dl/linux/` on its page. Before the first Linux release, `python install/dl_page.py --none ../rel/none`
   makes a page to put there that says there is no download yet.
4. **Check** before the draft:
   - no Warnings, nothing that says STOPS A DRAFT, and no MISSING line except the ones below;
   - **which files are missing.** A release takes the place of the one at its address, so it needs the files of every system that
     can be installed from there now. For Linux, nothing may be missing. For Windows, one MISSING line is right as long as there is
     no Mac build: `CinderInstaller-macos-arm64.zip`. The draft then needs `--allow-missing`. That option doesn't cover a system that is online now and missing here: people with
     Cinder on it would be offered an update that fails, and new installs there would stop with "not available yet". The draft and
     the signing both stop for it, and name `--drop SYSTEM` for when that is really meant;
   - the builds. Every asset that records its build must say
     `<version>+<this commit>`, not `-dirty`: `VERSION` in the Windows zip (written by `--collect`) and
     in the Linux bundle, the text inside the bundle's `libcinder.so`, `version.txt` (RCDATA 2) in
     `CinderInstaller-windows-x86_64.exe`, and the installer app's `CFBundleShortVersionString` on macOS. The bundle's
     `cinder-scan` must be built from this commit's `scanner/`. A build from another commit or with
     uncommitted changes has to be built again;
   - the patch maps are made again from this commit, into `../rel/maps` (`python tools/allmaps.py --root ../rel/cinder-maps`, then copy its folder `maps` there), and compared with the published ones
     ([before a release](#before-a-release)). Stop when one is behind: it has to be signed and published
     before the release. For a new PTB build there is [a way around](#before-a-release);
   - the bundle's own `cinder-scan` finds everything in a real Discord. On Linux, with the `bin/discord-phoenix` of each build in
     `scanner/tests/golden/` that you have (the tests on GitHub can't do this, because Discord's files never go there):
     `sh scanner/tests/golden.sh <the unpacked bundle>/cinder-scan <discord-phoenix>...` says `same` for each;
   - the notes read well. The signing fixes those in the update notice. The ones on the draft can still be edited;
   - the `/dl` tree installs: `CINDER_BASE_URL=$(cd ../rel/dl && pwd) sh ../rel/dl/install.sh --dry-run`
     (and `..\rel\dl\install.ps1 -DryRun` with `$env:CINDER_BASE_URL`), and on a test machine a real install from
     it with `CINDER_ALLOW_LOCAL=1` ([how](install.md#a-real-install-from-local-files-testing-only)).
5. **Sign** the tested `/dl` folder ([Signing a release](#signing-a-release)): `python install/sign_release.py look ../rel/dl`
   prints its code, `python install/sign_release.py sign ../rel/dl --tested CODE` signs it.
6. **Draft**, from a clean worktree of main (the everyday checkout has untracked files, which stop a
   draft), into a new out folder:

   ```
   git worktree add ../cinder-release origin/main && cd ../cinder-release
   GITHUB_TOKEN=... python tools/release.py --dist ../rel/dist --new-maps ../rel/maps --notes ../rel/notes.txt --older ../rel/online \
     --out ../rel/draft --draft --signed ../rel/dl --tested CODE --allow-missing
   ```

   It takes the time and `--min-updater` from the signed release, makes the release again and stops when a byte differs
   from the signed one: another commit, other files, or another `--older` or `--notes` than in step 3. Leave out
   `--allow-missing` when step 3 had no MISSING line. `manifest.json`, `manifest.txt` and their signatures become assets
   as well, so GitHub and `/dl` have the same list. An older CinderInstaller.exe finds the release through them.

   The token needs **Contents and Workflows, both read and write**, on cindermod/cinder. GitHub asks for Workflows as soon as a workflow
   file differs between the release's commit and develop, which is nearly always, and answers only "Not Found" without it. The token is read from the environment,
   never printed and only sent to api.github.com and uploads.github.com. First it runs
   `git fetch --tags` on origin's `main`, so the notes start at the newest tag. It stops
   before anything is created when:
   - `--signed` isn't the folder with that code, isn't signed with Cinder's key, or isn't the release made here;
   - `--version`, `--build`, `CINDER_VERSION` or `CINDER_BUILD_HASH` is given (a draft's version always
     comes from the commit titles), or the version is 0.0.0;
   - `git status` shows changes or untracked files (`--dist`, `--out`, `--dl-out` and the `--asset`
     files excepted) or cannot run;
   - `GITHUB_TOKEN` holds anything but letters, digits and `_`, or `origin` is not exactly
     github.com/cindermod/cinder;
   - the commit is not on GitHub or not on `main` (`origin/main` after the fetch);
   - the tag exists here or on GitHub, or any release or draft (every page) has it;
   - an asset is missing (`--allow-missing` goes ahead without it) or there are warnings;
   - a system can be installed from the release that is online at the same address and not from this one (`--drop SYSTEM` goes
     ahead), the number isn't higher than that release's, or it can't be read;
   - a published patch map is behind this commit's finders. Add `--new-maps DIR` with the maps made again from this
     commit ([before a release](#before-a-release)).

   Then it creates a DRAFT
   release `v<version>` (or `v<version>-linux`) aimed at the commit, with the notes, uploads every asset and downloads each
   one back to check its size and SHA-256. A mismatch names the file and exits 1: delete the draft on
   GitHub and run it again.
7. **Publish, by hand**:
   - Open the draft on GitHub, look over the files and notes, and publish it. Publishing creates the
     tag on the commit (`git fetch --tags` afterwards, so the next notes start there).
     https://cinder.inimi.dev/dl/ shows the page from step 3.
   - **Publish a Linux draft with this command**, not with the button on GitHub, which would make it the latest release. The token is
     the same as in step 6:

     ```
     GITHUB_TOKEN=... python tools/release.py --publish v<version>-linux
     ```

     It first checks that every file is there, and publishes nothing when one is missing. Then it publishes the draft, looks for a few seconds which release is the latest, and makes the one for Windows the latest again when it has to.
     The last line has to be `GitHub's latest release is v..., as it has to be.` It publishes nothing while there is no release for Windows.
     With any other last line, do what it says and run the command again: for a release that is out it only looks.
   - **After taking back a Windows release** (deleted, or made a draft or a pre-release again), run the same command at once with the tag of
     the newest Linux release. GitHub then takes the newest release that is left as the latest one, and that can be the one for Linux.
   - The one-line installers and Cinder's updater read only the `/dl` tree
     (https://cinder.inimi.dev/dl: `manifest.json` / `manifest.txt` and `<version>/`), so a release is
     not out for existing installs until the `/dl` tree is uploaded. CinderInstaller.exe reads only the
     newest published GitHub release (docs/updater.md). It doesn't see drafts and pre-releases.
   - Keep `../rel/online` (and `../rel/online-windows`), so it can be put back as a whole. Files that are
     already published under a version are never replaced: a repair gets a new version. (Only the lists change when
     [a released Cinder gets a new Discord](#a-new-discord-for-a-released-cinder).)
   - Upload the `/dl` tree: `rsync -av ../rel/dl/ <server>:<folder behind https://cinder.inimi.dev/dl>/`, for Linux into the folder
     `linux` in there. Look at the end of that line twice: the wrong folder puts one system's list in the other's place.
     The page and the scripts are at the root, the files under `<version>/`. Never add `--delete`. The website still links to the previous
     installer and its checksum until the site is updated. Deleting older files could also remove `/dl/linux`. HTTPS only. The folder has to be signed first ([Signing a release](#signing-a-release)).
   - Check it is live: `curl -fsSL https://cinder.inimi.dev/dl/manifest.txt | head -n 3` shows the new
     version, the same line for the other address still shows its old one, and a one-line install on a test machine goes through.
   - **With the first Linux release, renew the page at `/dl/`.** The one from Cinder 1.0.0 says "Not available yet" for Linux, until the
     next Windows release. This makes the same page with a link to `/dl/linux/`. `../rel/windows` is a copy of `/dl` without the folder `linux`:

     ```
     rm ../rel/windows/*.sig        # only in the copy: a signed folder gets no new page
     python install/dl_page.py ../rel/windows
     ```

     Upload only its `index.html` and `SHA256SUMS`. The signed lists and the files stay as they are. `/dl/install.sh` stays too: on Linux
     it says "has no build for linux-x86_64 yet" until the next Windows release brings the new script.
     (If a Windows release with the new script is out before the first Linux release, that script can only say on Linux that it
     couldn't download the manifest from `/dl/linux`: nothing is there yet.)
   - **The website comes last**, once `/dl` works, so that it never offers a command or a download that isn't there. In a pull request,
     for Windows, run `python website/release_day.py ../rel/dl/manifest.json`. It writes the version and the installer's address, size and
     checksum into `website/components/release.json`. For Linux, update only `linuxVersion`. Set `systems` there too (only systems with a release), and
     read the install page. With the first Linux release, also take out that there is none yet:
     - [install.md](install.md): the two paragraphs under the commands at the top of the page ("The first release is for Windows only", "Linux and macOS
       come later"), the top of "Linux", step 1 under "Install", and the top of "No terminal: cinder-setup.deb".
     - [README.md](../README.md): the first lines under "Get Cinder" and the Linux row of the table.
     - [PROGRESS.md](../PROGRESS.md): the "Public release" row.

     The website's install page needs no change for that: its Linux steps show once `systems` lists `linux`. Read them all the
     same. Then publish the site
     ([website/README.md](../website/README.md#a-new-cinder-release)).
   - Clean up: `git worktree remove ../cinder-release` in the everyday checkout, or step 6 stops at the next release. Keep `../rel/dist`,
     `../rel/maps` and `../rel/dl`: [a new Discord](#a-new-discord-for-a-released-cinder) needs them.

`make_manifest.py --flat` puts every file at the top of `out/`, each `url` its bare name. Cinder's releases don't
use it: that list would be another one than `/dl`'s, with a signature of its own. `--notes FILE` and `--notes-url URL` add a short changelog and the release page to
`manifest.json` for the update notice (`docs/updater.md`).

### Signing a release

The key is an Ed25519 key of its own, not the one for the patch maps. The private half is kept offline.

Once, before the first signed release: `python install/sign_release.py pin release.pub` writes the public key
into the launcher and both installers. Everything in the release is built from that commit. Without a
signature of that key they take nothing from a server, wherever it is, and without a key nothing at all from
there. Only a local folder needs no signature. That is for tests: a dry run or `CINDER_ALLOW_LOCAL=1`.

`python install/sign_release.py key-check` asks for the private key and only says whether it is the right one.

For every release:

1. Make the folder (`tools/release.py`) and test it, as a local folder (`CINDER_ALLOW_LOCAL=1`).
2. `python install/sign_release.py look OUT/dl` prints what the folder is (version, build, systems, and the manifest's files with
   their SHA-256) and the code of the tested folder. The code is the SHA-256 of `SHA256SUMS`, so it changes with every file.
3. `python install/sign_release.py sign OUT/dl --tested CODE` checks that nothing changed since, that both
   manifests say the same as the files, and that the installers and the Linux updater in the folder know this
   key. It looks at the release that is online at the same address and stops when this one would take a system away (`--drop SYSTEM` when that is
   meant). On a machine without internet, `--online ../rel/online` reads the copy instead. Only then it asks for the private key, from the clipboard or pasted. It shows and stores nothing of it.
   It has to be an OpenSSH key without a passphrase. Then it signs, and checks both signatures with the public
   key, with its own code and with OpenSSH. Right before the key it prints the same as `look`: compare it with what you mean to sign. The last line is `ALL GOOD: ...`, or `STOP: ...` with the reason.
4. Upload the whole folder with `manifest.json.sig` and `manifest.txt.sig`, and switch it over at once. They are
   not in `SHA256SUMS`, which was there first.
5. Install and update from the server once before it is announced.

`Cinder.exe` is packed, so step 3 can't look for the key in it. Step 5 shows that it has the right one.

With another key, a Cinder that only knows the old one can't update by itself: people run the installer again.

### A new Discord for a released Cinder

A Discord that Cinder downloaded on Linux stops connecting 14 days after Discord made it, and a release or renewal needs one with
5 days left. So about every 9 days the list has to name a newer build. That needs no new Cinder: the list is in the two
manifests, not in the bundle. An installed Cinder of the same version takes the new list at its next look, and the
installer offers the new build.

1. **Look every day** for a new stable build: `python3 -I tools/discord_manifests.py --platforms linux --arches x64`.
2. **Test it with the released Cinder**, from a clean checkout of the release's tag with that release's own `cinder-scan`. Without it no
   map can be made there either:

   ```
   git worktree add ../cinder-list v<version>-linux && cd ../cinder-list
   mkdir -p scanner/out && tar xzf ../rel/dist/cinder-linux-x86_64.tar.gz -C scanner/out cinder-scan
   ```

   `scanner/out/cinder-scan check <discord-phoenix>` has to find everything required, and Discord has to start with Cinder. When something
   required is missing, this way ends here: a new Cinder is needed before the old build ends.
3. **Add it** to `install/compat.json` as the new `pin` ([how](discord-updates.md#on-a-new-phoenix-build), step 7), in a pull
   request into `develop` as always. Use that file below.
4. **Its patch map**: made in the tag's checkout, signed and published ([before a release](#before-a-release)). Without it
   everybody's own scan does the work, and `cinder --status` says that some features may be off. Whoever has scanned this Discord keeps that
   scan until the next Discord, also when the map is there later. It finds the same.
5. **Make the folder again**, in the tag's checkout, with the release's own `../rel/dist` and notes, and its `min_updater` if it has one. (Without that
   folder: take the files from the release on GitHub, all but `SHA256SUMS`, the manifests and their signatures.) First copy what is
   online now. It is also the way back:

   ```
   rsync -av --delete <server>:<folder behind https://cinder.inimi.dev/dl>/linux/ ../rel/online/
   python tools/release.py --linux --released "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" --notes ../rel/notes.txt --older ../rel/online \
     --compat <the new compat.json> --dist ../rel/dist --out ../rel/list --dl-out ../rel/dl-list
   diff -r ../rel/online ../rel/dl-list
   ```

   Only `manifest.json` (twice), `manifest.txt`, `index.html` and `SHA256SUMS` may differ. The signatures and the folders of
   older versions are only in `online`.
6. **Test, sign and upload it** to `/dl/linux`, as in steps 4, 5 and 7 of the release. No draft, no tag, no new number. Never upload it
   unsigned: installs and updates stop until a signed one is there. To go back, upload `../rel/online`. When the signing can't read what
   is online, add `--online ../rel/online`.

If nobody does it: from 3 days before the end, a Cinder that downloaded its Discord looks for Discord's newest stable build
itself, checks it, and offers it or takes it. New installs get that build too, marked as not tested. Discord's own package never ends.

## Tests before a release

Every Windows release also needs `python runtime\test\run_all.py --vm`, run in a virtual machine for tests
(`installer\tests\only_vm.cmd` says which one counts). It builds and runs each native test and fails on one that is red, doesn't
build or isn't in its lists. The run without `--vm` works on any PC and is for everyday work. It is not enough for a release: it
leaves out the seven tests that delete or strain something, and only builds two others. With `--vm` one of these two runs as
well; the other, the settings window's, needs somebody to look at it.

GitHub has a workflow for it, beside those in [building.md](building.md#tests):

- **before-release**, by hand: builds the unsigned files for Windows and Linux, installs, updates and uninstalls on a fresh
  Windows and on the Linux distributions of `install/tests/distros`, with stand-ins for Discord, and scans the files with Windows Defender.

Nothing that GitHub builds is signed today. Before that ever changes, everything the build downloads has to be pinned by its
hash. The packages of the Windows build are (below). The packages that the Linux build installs in its containers are not yet. The
images themselves, and with them Rust, are pinned in `runtime/tools/build_linux_release.sh` and `scanner/build_release.sh`, which
say how to get a newer one.

### The packages of the Windows build

`installer/requirements-build.txt` names every Python package of the build with its exact version and the hashes of its files for
Windows x64 and Python 3.12 to 3.14. pip refuses any other file, and `installer/build.py` any other version. Look at it before a
release: a package with a fix for a security problem should go in. For a newer version, change the number and the hashes:

```
pip download --no-deps --only-binary :all: --platform win_amd64 --python-version 3.12 -d new numpy==<version>
pip hash new/*.whl
```

(once for each Python version when the files differ). When pip then says that a package is missing, PyInstaller needs a new one: add
it to the second part. PyInstaller's version is in `installer/starter.py` too. Build, and run a scan and an install with the result.

## Milestones and the version

A pull request can be merged when `checks` is green. After a change of only its description, a small run repeats the answer
of the full run, once: when failed jobs of the full run are run again, run the small run again too, after they have passed.

### Milestones

The website's About page has a timeline of Cinder's big steps, made from the commits. For one of those, add a line to the
last paragraph of the message of the commit, or of the merge that brings it in:

```
feat(linux): colour Discord with themes

X-Milestone: Themes work on Linux.
```

- **Only what users would call big news:** a release, a new platform, a large group of new plugins. Not every plugin or fix.
- **One plain sentence** of 10 to 140 characters, with a full stop. `tools/commit-title.mjs` checks that.
- **It shows up** once it is on `main` and the website is published again. The page always has the newest
  seven and the very first one. Older ones fold out.
- **Nobody can change a commit later.** `website/milestones.json` can give one another text or leave it out.

### Setting the version

[CONTRIBUTING.md](../CONTRIBUTING.md#versions) says how the version comes from the titles.

- **Setting the version outright:** add a `Release-As: 1.0.0` footer. It goes at the end of the message of the merge into `main`, with
  the number you want. Of several that a merge brings in, the newest counts, and the merge's own one before all of them.
- **Never a number that is out already.** While a release is prepared, every merge into `main` needs the same `Release-As`, a
  late fix too. Without it the number counts on from there, for example to 1.1.1 instead of 1.1.0, and the notes and the tag no
  longer fit. Keep the same footer until both platform builds are ready, even if Linux ships first.
  After both are out, use a higher number or omit the footer. Before you build, `git fetch --tags` and then
  `python tools/version.py --release` on `main` says whether the number is still free. `python tools/version.py --explain`
  shows where it comes from. `release.py` checks it once more, but by then everything is built.
- **One version for both platforms.** For a coordinated release, keep the same `Release-As: 1.1.0` on the release
  commit and any follow-up fixes for the platform that has yet to ship. Check each number separately with `tools/version.py --release` and
  `tools/version.py --release --linux`. The two tags are `v1.1.0` and `v1.1.0-linux`. Each platform has its own notes,
  downloads and signed manifest. Update only the published platform on the website. Never reuse a tag or replace its files.
- **`develop` has a number of its own.** It can be one that is out already, because it changes when `main` is merged back. A test
  build from there isn't that release. Don't hand one out with such a number: nobody could tell the two apart.
- **Never lower than a test build:** a Cinder never updates itself to the same or a lower number. Test builds from `develop` can have a
  higher one than `main`, because every merge into `develop` counts there, but on `main` all of `develop` is one step. So before a release,
  compare `python tools/version.py` with the highest number that anybody got, and set a higher one when needed.
  Testers already running a higher-numbered development build need to install 1.1.0 manually.
