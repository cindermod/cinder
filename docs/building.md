# Building and testing the runtime

## Linux: `runtime/build.sh`

```
sh runtime/build.sh           # build what changed: runtime/out/libcinder.so
sh runtime/build.sh clean     # remove runtime/out first
```

Needs g++ (C++20), gcc, node + npm (the plugin bundler; `npm install` in `runtime/tools` runs by
itself the first time) and python3. `JOBS=n` sets the parallel compiles (default: `nproc`).
`CINDER_SKIP_JS=1` takes the JS bundle already in `out/gen` (the release build,
`runtime/tools/build_linux_release.sh`, bundles on the host and compiles in an Ubuntu 22.04 container).

The build is incremental, and a rebuild gives the same `libcinder.so` as a clean build:

- **JS.** `tools/build_plugins.mjs` rebundles a plugin only when something its bundle came from
  changed: the esbuild version or options, the content of a file it read, or a file added to or
  removed from a folder it read from (a new file can change what an import resolves to). It keeps
  that in `out/gen/plugin-stamps/<name>.json`, and removes the bundles of plugins that are gone.
  `tools/embed_js.py` rewrites `out/gen/js_bundle.cpp` only when its content changed (the version
  and commit it embeds are part of it, so a new commit recompiles that one file).
- **C and C++.** Each object has a dependency file (`-MMD -MP`) and is recompiled when its source
  or a header it includes is newer than the object, or one of them is gone. An object is written
  under a temporary name and renamed when complete, so a stopped build leaves nothing that looks
  up to date.
- **Flags.** `out/obj/flags` records the compilers (path and version) and every flag; when they
  differ, everything is rebuilt.
- **Linking.** Only the objects of the current source list are linked, in the order the build
  always used (static initialisers run in link order), so the object of a deleted source is never
  linked. The link is skipped when no object is newer than `libcinder.so` and the link command is
  the same.

On a 4-core machine a clean build takes about a minute, a rebuild with nothing changed a quarter of a
second, and touching a header recompiles only the files that include it.

Windows (`runtime\build.cmd`) still rebuilds every object.

## Tests

| What | Command |
|---|---|
| JS plugin tests (Node 26; `npm install` in `runtime/tools` once) | `node runtime/test/run_all.mjs` |
| C++ tests (Linux; `qjs_smoke` after a build) | `sh runtime/test/<name>.sh`, each |
| Python tests | `python3 -m pytest launcher/tests patcher/tests tools/test_version.py` |
| Installer dry runs | `python3 install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT` |

A JS test is its fakes and its checks; `runtime/test/harness.mjs` bundles the plugin, boots
`js/cinder.js` with a fake native side and counts the checks (see `docs/writing-plugins.md`).

`.github/workflows/ci.yml` runs all of them, after the Linux build.

## Python packages

One list per role, read by every place that installs or checks them:

| File | For | Read by |
|---|---|---|
| `patcher/requirements-scan.txt` | the scanner (`phxpatch.py`) | `patcher/linux.py` (the Linux venv; copied into the install and the release bundle) |
| `patcher/requirements-test.txt` | the Python tests and installer dry runs | CI (`pip install -r`) |
| `installer/requirements-build.txt` | `installer/build.py` (Cinder.exe, scanner frozen in) | `installer/build.py`, which checks it before building |
