# Windows and Linux release checklist

The release team runs the checks and prepares the files. **Inimi enters the signing passphrase locally and decides when to publish.** Stop at the handoff unless Inimi explicitly authorizes publication. A rehearsal ends before creation of any GitHub draft or public download. Keep fixtures and disposable keys out of the release directory.

## Before building · release team

- [ ] Pick a clean main commit. Fetch tags, run `git status --porcelain`, record `git rev-parse HEAD` and run `python tools/version.py --full` on each builder with version and build overrides unset. Resolve any differences. Check the proposed version against GitHub tags, drafts and releases.
- [ ] Check [compatibility data](../install/compat.json) against the builds actually tested. Decide whether this release needs a [minimum updater](updater.md). If a change is needed, land it first and select the new commit.
- [ ] Confirm release signing support is present and the same approved public key is pinned in the launcher and both installers **before** building. If the signing changes are still under review, use the isolated rehearsal below and leave the real release on hold.
- [ ] Follow the [build instructions](install.md#releasing) for each platform. Collect each builder's output with `python install/make_manifest.py --collect dist`. Use a fresh directory per platform. Copy to one empty directory outside the checkout. Record the CI run and commit for any downloaded CI artifact.
- [ ] Account for the Windows x64 launcher ZIP, runtime DLL and GUI installer EXE, the Linux x86-64 tarball and the macOS ARM64 installer ZIP. Check that the Linux bundle includes the runtime, Python installer, scanner, notices and VERSION. A missing platform needs an explicit release decision. Never fill a gap with a placeholder.

## Prepare and test · release team

- [ ] Run the following in a fresh shell from the release checkout. Choose new output paths for each pass. Use the same compatibility and minimum-updater options on every pass.

```sh
python tools/release.py --dry-run --dist ../rel/dist --out ../rel/plan --dl-out ../rel/dl
(cd ../rel/plan/assets && shasum -a 256 -c SHA256SUMS)
(cd ../rel/dl && shasum -a 256 -c SHA256SUMS)
```

- [ ] Stop on warnings, missing files, duplicate assets or mismatched hashes. Compare embedded versions against the commit. Compare each platform, role, URL, size and digest in both manifest formats. Inspect the scripts and Debian wrapper. Confirm the notes and update link point at the proposed version.
- [ ] Replace the generated commit list with reviewed [user notes](release-notes-draft.md) for the GitHub draft. Check the shorter in-app notes separately. Verify all compatibility statements and links.
- [ ] On isolated Windows x64 and Linux x86-64 machines, run the packaged scripts in dry-run mode against a local download tree first. Then test the actual release candidate on disposable machines, including GUI installation on Windows. Test Alongside and Replace, launch, plugins, an update from the last available build, rollback after a controlled failure and uninstall. Verify shortcuts, settings, the previous install and the original Discord app. Record OS, Discord version, build, mode, result and logs for each test. A first release needs a clearly labelled simulated prior version.
- [ ] Confirm that damaged downloads fail. On signed builds verify the signature checks with the test suite as well. Keep real credentials out of fixtures and test logs.

## Signing and handoff

- [ ] **Release team** prepares the final download tree on the signing machine. Compare it to the tested tree. After signing support lands, run `python install/sign_release.py sign ../rel/dl /path/to/offline-key` using the agreed local key path.
- [ ] **Inimi** enters the passphrase at the local signing prompt. Keep it out of command arguments, chat and CI.
- [ ] **Release team** confirms verification succeeded for both manifest signatures, checks the hashes again and repeats the installer checks with the signed tree. Any change to a manifest requires signing it again. Keep the two detached signatures beside the manifests.
- [ ] **Release team**, only for an authorized real release, follows the [draft procedure](install.md#releasing) with the same assets and options. Check the target SHA, uploaded files, downloaded hashes, reviewed notes and download tree against the signed candidate. Keep the signed tree intact. Stop on any difference. Prepare a private staging copy and preserve the previous download tree for rollback.
- [ ] **Inimi** reviews the evidence, publishes the GitHub draft and authorizes the public download switch. Publish versioned files before exposing the new manifests and signatures together. Keep the previous version reachable.
- [ ] **Release team** checks the public tag, release links, both signatures, checksums and install/update discovery from clean machines after publication. Report failures to Inimi immediately with the previous known-good version.

## Offline rehearsal · 22 December 2026

Main at `3f115bb8` produced `0.60.3+3f115bb`. There was no prior release tag. The generated notes spanned 676 commits. The previous version fixture `0.60.2+d575a14` came from the version history. Neither build was published.

1. In a clean checkout, derive the version as above. Use `tools/test_release.py`'s `fake_dist` with that full build string in a temporary directory. On this historical commit the Linux fixture omitted `cinder-scan`. The dry run accepted it and the installer refused it. Adding the inert ELF fixture made the installer dry run pass. The regression test now covers both file and directory inputs.
2. Run the three preparation commands above against the sample files. All five asset checksums and ten download checksums passed. The two manifests agreed on seven rows. The macOS ZIP served only to complete the layout.
3. Generate fake homes with `install/tests/make_fixtures.py`'s `installed_homes`. For Linux use its `phoenix_files` helper to create the x86-64 fixture for `2.0.101989`. Set `HOME` and `CINDER_TEST_HOME` to the temporary home, `CINDER_TEST_OS=linux`, `CINDER_TEST_ARCH=x86_64`, `CINDER_BASE_URL` to the absolute local download directory and `CINDER_FIXTURES` to an empty directory. Block network downloads. Run the packaged `install.sh --dry-run --yes --verbose --mode alongside --phoenix <fixture-directory>`. The plan succeeded. An empty ARM64 home reported no package. A single changed byte in the archive failed checksum verification.
4. Repeat with the generated Linux installed home. Set its install.conf to the previous version, Replace mode and the fixture Discord build. Match the Phoenix directory and ownership marker to that build. Run `sh install.sh --dry-run --update --yes --verbose` from the download tree. The plan moved to the new version and kept Replace mode.
5. For Windows use a disconnected sandbox, the absolute local download path in `CINDER_BASE_URL` and an empty directory in `CINDER_FIXTURES`. Set `$homeDir` to the generated home-windows directory. Run the following from the download tree. Check the ZIP and DLL hashes and confirm the plan stays under the test home. Never run the placeholder binaries.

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
