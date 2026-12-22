# Desktop release checklist

The release team runs the checks and prepares the files. **Inimi enters the signing passphrase locally and decides when to publish.** Stop at the handoff unless Inimi explicitly authorizes publication. A rehearsal ends before creation of any GitHub draft or public download. Keep fixtures and disposable keys out of the release directory.

## Before building · release team

- [ ] Pick a clean main commit. Fetch tags, run `git status --porcelain`, record `git rev-parse HEAD` and run `python tools/version.py --full` on each builder with version and build overrides unset. Resolve any differences. Check the proposed version against GitHub tags, drafts and releases.
- [ ] Check [compatibility data](../install/compat.json) against the builds actually tested. **Stop if a release containing [#288](https://github.com/cindermod/cinder/pull/288) lacks `min_updater` set to `0.15.0` in manifest.json.** Use `--min-updater 0.15.0` on both dry run and draft. An older watcher must display the installer path instead of retrying the update. Test both sides of this [updater](updater.md) boundary. If a change is needed, land it first and select the new commit.
- [ ] Confirm release signing support is present and the same approved public key is pinned in the launcher and both installers **before** building. If the signing changes are still under review, use the isolated rehearsal below and leave the real release on hold.
- [ ] Use the full Windows release build (`build.cmd` without `dev`). Follow the [build instructions](install.md#releasing) for each platform. Collect each builder's output with `python install/make_manifest.py --collect dist`. Use a fresh directory per platform. Copy to one empty directory outside the checkout. Record the CI run and commit for any downloaded CI artifact.
- [ ] Account for the Windows x64 launcher ZIP, runtime DLL and GUI installer EXE, the Linux x86-64 tarball and the macOS ARM64 installer ZIP. Check that the Linux bundle includes the runtime, Python installer, scanner, notices and VERSION. A missing platform needs an explicit release decision. Never fill a gap with a placeholder.

## Prepare and test · release team

- [ ] Run the following in a fresh shell from the release checkout. Capture the UTC time once for this candidate and record it with the commit. Reuse that exact value for `--released` on every later pass, including the draft. Otherwise the manifest has another time in it, and no signature or checksum of the tested one fits. Keep the compatibility and minimum-updater options identical and choose new output paths for each pass.

```sh
RELEASED=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
python tools/release.py --dry-run --released "${RELEASED:?}" --min-updater 0.15.0 --dist ../rel/dist --out ../rel/plan --dl-out ../rel/dl
(cd ../rel/plan/assets && shasum -a 256 -c SHA256SUMS)
(cd ../rel/dl && shasum -a 256 -c SHA256SUMS)
```

- [ ] Stop on warnings, missing files, duplicate assets or mismatched hashes. Compare embedded versions against the commit. Compare each platform, role, URL, size and digest in both manifest formats. Inspect the scripts and Debian wrapper. Confirm the notes and update link point at the proposed version.
- [ ] Replace the generated commit list with reviewed [user notes](release-notes-draft.md) for the GitHub draft. Check the shorter in-app notes separately. Verify all compatibility statements and links.
- [ ] On isolated Windows x64 and Linux x86-64 machines, run the packaged scripts in dry-run mode against a local download tree first. Then test the actual release candidate on disposable machines, including GUI installation on Windows. Test Alongside and Replace, launch, plugins, an update from the last available build, rollback after a controlled failure and uninstall. Verify shortcuts, settings, the previous install and the original Discord app. Record OS, Discord version, build, mode, result and logs for each test. A first release needs a clearly labelled simulated prior version.
- [ ] Confirm that damaged downloads fail. On signed builds verify the signature checks with the test suite as well. Keep real credentials out of fixtures and test logs.

## Mac first-run and recovery gates

- [ ] Verify the [Apple silicon ZIP and user instructions](mac-install.md#for-users). Check the outer and inner app bundles and runtime. A dry run of the shell installer alone does not demonstrate the app can open.
- [ ] Use a disposable Mac user with no maintainer keys. Install alongside, test the default opening behavior separately, launch with Option, switch back with Repair / Update and remove with settings preserved. Confirm Dock, login item, links and the original Discord app after each operation.
- [ ] Interrupt preparation after the new app is copied. Verify manual recovery and a usable previous version. The current [Mac installer](../installer/mac/CinderInstaller.swift) removes its old copy before preparation completes. Do not promise automatic rollback.
- [ ] Simulate a failure restoring shortcuts during uninstall. **Stop release if the app or recovery data is discarded before restoration succeeds.** Check the retry with the previous Dock, links and login settings. Keep all maintainer credentials away from disposable test homes.

## Release decision

- [ ] **Release lead** records the commit, version, builder outputs, installer hashes, platform results and open issues. Check the Windows installer on a default-policy machine, including a previous script-only install. Check the Linux plugin menus on every build advertised as supported. Stop on missing evidence, unsupported compatibility claims, regressions or a failed recovery test.
- [ ] **Release lead** confirms a backup of the last good public download tree, a tested way to switch it back with its signatures, and a named rollback operator. For a first release, record how to withdraw the new download links safely. If map keys change, complete the [separate key rotation](map-key-rollover.md) first.
- [ ] **Inimi** reviews the evidence and decides whether to proceed. A rehearsal stops here. Real signing, publication and promotion each require the corresponding go-ahead.

## Signing and handoff

- [ ] **Release team** transfers the tested download tree to the signing machine. If it must be regenerated, use the recorded `--released` value and compare both manifests and `SHA256SUMS` byte for byte with the tested tree before signing. After signing support lands, run `python install/sign_release.py sign ../rel/dl /path/to/offline-key` using the agreed local key path.
- [ ] **Inimi** enters the passphrase at the local signing prompt. Keep it out of command arguments, chat and CI.
- [ ] **Release team** confirms verification succeeded for both manifest signatures, checks the hashes again and repeats the installer checks with the signed tree. Any change to a manifest requires signing it again. Keep the two detached signatures beside the manifests.
- [ ] **Release team**, only for an authorized real release, follows the [draft procedure](install.md#releasing) with the same assets. It takes the timestamp and `--min-updater` from the tested `manifest.json`: check that it prints `--min-updater 0.15.0`. Check the target SHA, uploaded files, downloaded hashes, reviewed notes and download tree against the signed candidate. Keep the signed tree intact. Stop on any difference. Prepare a private staging copy and preserve the previous download tree for rollback.
- [ ] **Release team** obtains the approved server and a private staging directory from the host operator. Start with a snapshot that retains earlier version folders. Use the same trailing slashes as the [upload instructions](install.md#releasing). Check the destination and the dry-run listing before transferring. Never use `--delete`.

```sh
rsync -avn ../rel/dl/ "${SERVER:?}:${STAGE:?}/"
rsync -av ../rel/dl/ "${SERVER:?}:${STAGE:?}/"
```

- [ ] **Before publishing GitHub** verify the draft title, tag, target SHA, asset checksums, signed staging copy, release notes, rollback access and approval. Stop if anything differs. **Inimi** publishes the draft. The tag and latest download links can now reach users. Never replace published bytes under that version.
- [ ] **Before switching /dl** verify the published tag points to the reviewed SHA and download each GitHub asset to check its digest. Verify both staged manifests, their signatures, the versioned payload and the minimum updater again. **Inimi** authorizes the host operator to promote the entire staged directory together. Stop if the host cannot switch it as a unit.
- [ ] **Release team** checks `https://cinder.inimi.dev/dl/manifest.txt`, manifest.json, signatures, checksums and install/update discovery from clean machines. Record the observed version, time and result.

## If a check fails

Before publication, leave the draft private and rebuild from a clean checkout. After GitHub publication, freeze promotion and tell Inimi immediately. The latest link may already serve the candidate. Have the release owner withdraw the faulty offer and verify what the website serves. If /dl has changed, the host operator restores the complete previous snapshot on Inimi's approval, including signatures and versioned files. On a first release, withdraw the offer. Confirm public downloads and update discovery again. A server rollback cannot undo a completed install. Keep recovery instructions available and ship the repair as a new version.

## Offline rehearsal · 22 December 2026

Main at `3f115bb8` produced `0.60.3+3f115bb`. There was no prior release tag. The generated notes spanned 676 commits. The previous version fixture `0.60.2+d575a14` came from the version history. Neither build was published.

1. In a clean checkout, derive the version as above. Use `tools/test_release.py`'s `fake_dist` with that full build string in a temporary directory. On this historical commit the Linux fixture omitted `cinder-scan`. The dry run accepted it and the installer refused it. Adding the inert ELF fixture made the installer dry run pass. The regression test now covers both file and directory inputs.
2. Run the three preparation commands above against the sample files. All five asset checksums and ten download checksums passed. The two manifests agreed on seven rows. The macOS ZIP served only to complete the layout.
3. Generate fake homes with `install/tests/make_fixtures.py`'s `installed_homes`. For Linux use its `phoenix_files` helper to create the x86-64 fixture for `2.0.101989`. Set `HOME` and `CINDER_TEST_HOME` to the temporary home, `CINDER_TEST_OS=linux`, `CINDER_TEST_ARCH=x86_64`, `CINDER_BASE_URL` to the absolute local download directory and `CINDER_FIXTURES` to an empty directory. Block network downloads. Run the packaged `install.sh --dry-run --yes --verbose --mode alongside --phoenix <fixture-directory>`. The plan succeeded. An empty ARM64 home reported no package. A single changed byte in the archive failed checksum verification.
4. Repeat with the generated Linux installed home. Set its install.conf to the previous version, Replace mode and the fixture Discord build. Match the Phoenix directory and ownership marker to that build. Run `sh install.sh --dry-run --update --yes --verbose` from the download tree. The plan moved to the new version and kept Replace mode.
5. For Windows use a disconnected sandbox, the absolute local download path in `CINDER_BASE_URL` and an empty directory in `CINDER_FIXTURES`. Set `$homeDir` to the generated home-windows directory. Check `Get-ExecutionPolicy -List` first. Use a test machine where the reviewed script is permitted. If signing is required, use a trusted signed copy. If blocked, record the result and stop the script test without changing policy. Run the following from the download tree. Check the ZIP and DLL hashes and confirm the plan stays under the test home. Never run the placeholder binaries.

```powershell
.\install.ps1 -DryRun -Yes -Detailed -Mode Alongside -TestHome $homeDir -Phoenix "$homeDir\AppData\Local\Discord"
```

6. For the separate signing test, export [#219 at ab52a2f](https://github.com/cindermod/cinder/pull/219) to a disposable directory. Use an isolated home and a fresh temporary directory for the key and outputs. In that copy only, set `DIST` to the absolute fixture directory from step 1 and run the following. The empty passphrase is exclusively for the throwaway test key.

```sh
set -eu
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
ssh-keygen -q -t ed25519 -N '' -f "$scratch/fixture"
python install/sign_release.py pin "$scratch/fixture.pub"
python install/make_manifest.py --dist "$DIST" --out "$scratch/dl" --version 0.60.3 --build 0.60.3+3f115bb
python install/sign_release.py sign "$scratch/dl" "$scratch/fixture"
rm "$scratch/fixture"
(cd "$scratch/dl" && shasum -a 256 -c SHA256SUMS)
python -m pytest -q install/tests/test_release_trust.py
```

7. Before leaving the isolated shell, check the launcher and both staged scripts for the same public pin. In the launcher test harness, map the test transport to the signed local tree. Create a `test_updater.Home` at the previous version in notify mode. Call `tick` and confirm only an offer appears. Request that exact version and build, call `tick` again, confirm staging, then use `apply_update` with the simulated build returning success. Check the current version and previous app backup. Repeat in a fresh home with the build returning `EXIT_REPORTED`. Verify that the previous launcher, installer script and recorded version return. Delete the temporary checkout and test data after saving the results.

Both signatures verified, all six trust tests passed and the simulated Windows update and rollback succeeded. These checks used fixture data on macOS. PowerShell execution, native builds, the GUI installer, a live Discord session, real upgrades and the public download host still require separate evidence. No real signing key was used.


## Clean-home installer rehearsal · 22 December 2026

Use a fresh shell with the checkout as the working directory. Have Python 3 with the project's Brotli dependency and a local Node or Brotli command already available. No developer credentials are needed. All operations below use the packaged fixture script in dry-run mode.

```sh
set -eu
trial=$(mktemp -d)
export PIP_NO_INDEX=1 PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1
export HOME="$trial/home" TMPDIR="$trial/tmp"
mkdir -p "$HOME" "$TMPDIR"
python3 install/tests/make_fixtures.py "$trial/data"
export CINDER_BASE_URL="$trial/data/release" CINDER_FIXTURES="$trial/data/fixtures"
export CINDER_TEST_SCAN="$trial/data/scan-detail.txt" CINDER_TEST_OS=macos CINDER_TEST_ARCH=arm64
export CINDER_TEST_HOME="$HOME"
cd "$CINDER_BASE_URL"
sh ./install.sh --dry-run --mode alongside --yes
export CINDER_TEST_HOME="$trial/data/home-macos-installed"
sh ./install.sh --dry-run --update
sh ./install.sh --dry-run --repair --mode alongside --yes
sh ./install.sh --dry-run --uninstall --keep-phoenix --yes
```

Check the output for the separate app, retained Discord copy and retained settings. Each command is an independent simulation. Exit the shell when finished. Remove only the temporary trial folder after saving the results.

On a system-only Mac PATH the first run stopped before installation because no Brotli decoder was present. A local Node executable let the dry run complete. The Intel fixture stopped with “Not available yet”. Update, repair in both modes and removal with settings retained passed on the installed fixture. These tests left the Mac fixture homes unchanged. They did not open the native app or exercise real rollback.

For the simulated Linux run, a missing decoder caused pip to fetch Brotli into a temporary environment and write caches under the test home even in dry-run mode. Setting the fixture URL alone does not prevent package downloads. Repeating with Node already present and package index access disabled left the fresh home unchanged.
