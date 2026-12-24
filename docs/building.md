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

The library shows the process only what `platform/linux/exports.map` lists: it is preloaded, so everything else would come
before Discord's own libraries. `runtime/tools/check_linux_abi.py` fails for another list, for a release that needs a newer
system than Phoenix does, and for one over 8 MB. A release has no debug information. `runtime/tools/strip_lib.sh` puts it into
`libcinder.so.debug` beside it.

The build is incremental, and a rebuild gives the same `libcinder.so` as a clean build:

- **JS.** `tools/build_plugins.mjs` rebundles a plugin only when something its bundle came from
  changed: the esbuild version or options, the content of a file it read, or a file added to or
  removed from a folder it read from (a new file can change what an import resolves to). It keeps
  that in `out/gen/plugin-stamps/<name>.json`, and removes the bundles of plugins that are gone.
  The syntax it lowers in plugin code (async/await, see `docs/writing-plugins.md` "Timers belong
  to their plugin") is in `tools/plugin_syntax.mjs`, which the test harness uses too; it is part
  of the options, so changing it rebundles every plugin.
  `tools/embed_js.py` rewrites `out/gen/js_bundle.cpp` only when its content changed (the version
  and commit it embeds are part of it, so a new commit recompiles that one file).
- **Bytecode.** `tools/js_bytecode.cpp`, a small tool linked from this build's own QuickJS and `js_bundle.cpp`,
  compiles the bundled JavaScript to QuickJS bytecode (`out/gen/js_bytecode.cpp`), with which the plugins
  load in less than half the time. It runs here also with `CINDER_SKIP_JS=1` and in the release container. Bytecode only fits the engine
  that made it, so it carries a hash of QuickJS's sources and of the bundle, and the library reads the source when either
  differs; it always does for user plugins and for what is in `CINDER_JS_DIR`. Where the tool can't run (a cross
  compiler) the build says so and the library reads the source. The Windows and macOS builds have no bytecode yet.
- **C and C++.** Each object has a dependency file (`-MMD -MP`) and is recompiled when its source
  or a header it includes is newer than the object, or one of them is gone. An object is written
  under a temporary name and renamed when complete, so a stopped build leaves nothing that looks
  up to date.
- **Flags.** `out/obj/flags` records the compilers (path and version) and every flag; when they
  differ, everything is rebuilt. Switching `CINDER_SANITIZE` on or off is such a change.
- **Linking.** Only the objects of the current source list are linked, in the order the build
  always used (static initialisers run in link order), so the object of a deleted source is never
  linked. `platform/linux/init_last.cpp` is linked last: it starts Cinder, once the globals of every
  other file exist (`runtime/test/preload_test.sh` checks the order). The link is skipped when no object is newer than `libcinder.so` and the link command is
  the same.

On a 4-core machine a clean build takes about a minute, a rebuild with nothing changed a quarter of a
second, and touching a header recompiles only the files that include it.

On Windows, `runtime\build.cmd` compiles every file again, several at a time (`CINDER_JOBS=n`, by default
as many as the cores and free memory allow). `runtime\build.cmd dev` keeps the objects and compiles only
what changed. Both reuse QuickJS while its sources, the compiler and the flags are the same.
`runtime\build.cmd probes` builds `runtime\out\probes\cindercore.dll` with the research probes (`core/probe.cpp`), which write
pieces of memory into the log. Only for your own research: the installer and the release tool refuse it.

## Windows on ARM64: `runtime\build.cmd arm64`

```
runtime\build.cmd              x64: runtime\out\cindercore.dll (MinHook)
runtime\build.cmd arm64        ARM64: runtime\out\arm64\cindercore.dll (Detours)
runtime\build.cmd x64-detours  x64 with the ARM64 hook layer: runtime\out\x64-detours\cindercore.dll
```

- **Tools.** The ARM64 build needs the Visual Studio component "MSVC Build Tools for ARM64/ARM64EC
  (Latest)" (`Microsoft.VisualStudio.Component.VC.Tools.ARM64`; it brings the ARM64 CRT), and the
  Windows SDK's ARM64 libraries (installed with the SDK). An x64 machine cross-compiles
  (`vcvarsamd64_arm64.bat`), an ARM64 one builds natively (`vcvarsarm64.bat`). Without the
  component the build stops and names it. To add it (an admin terminal):
  `"C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe" modify --installPath "C:\Program Files\Microsoft Visual Studio\18\Community" --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --quiet --norestart`
- **Without changing Visual Studio.** Set `CINDER_MSVC_ARM64` to an ARM64 MSVC folder of the same version as the installed x64 tools (it needs `bin\Hostx64\arm64` and `lib\arm64`, e.g. copied from a machine that has the component). On an x64 machine, `build.cmd arm64` then takes the compiler and libraries from there, and the headers and the SDK from `vcvars64.bat`.
- **Hooks.** MinHook is x86/x64 only. The ARM64 build links Microsoft Detours
  (`runtime/third_party/detours`, a submodule: `git submodule update --init`) behind MinHook's
  API: `runtime/platform/win_arm64/include/MinHook.h` and `minhook_detours.cpp`, so the rest of
  the runtime calls the same functions. Detours patches a target when its hook is created; to keep
  MinHook's create-then-enable model, the detour is a per-hook gate (a jump through x16)
  whose pointer cell holds the trampoline while the hook is off and the detour while it is on, and
  enabling or disabling swaps that pointer. `runtime\test\minhook_detours_test.cmd` runs the
  layer's tests on x64 (only in a virtual machine for tests); `minhook_detours_test.cmd arm64` builds them for ARM64 (and runs them on an
  ARM64 machine), the only check of the gate's ARM64 encoding. The nightly run builds it and the other ARM64 test programs for
  ARM64 and runs them on GitHub's ARM64 runner (`runtime\test\arm64_programs.py`).
- **What runs.** Every Phoenix hook is written for the x64 Rust ABI (a result pointer as the
  first argument, where AArch64 Rust passes it in x8, and x64 code stubs), so on ARM64
  `core/vpcore.cpp` loads the symbol map, starts the hook library, settings, the settings window
  and the crash log, and installs no Phoenix hook (`cindercore.log`: "Windows ARM64: Phoenix hooks
  are not ported yet"). JS plugins run: each native that reaches Phoenix waits for its part's
  install and answers "not available" until it is ported. Plugins' `native.cpp` (patches and
  helpers) stays off entirely ("native plugin code off"). The ports start from the macOS arm64
  ones in `runtime/platform/mac/`.
- **The patch map.** A win arm64 map's entry loader (`.vpload`, `patcher/winarm64_patch.py`)
  loads `cindercore.dll` from Discord's folder; see `docs/patch-maps.md`.
- **Checking without the tools.** `x64-detours` builds the same sources with the ARM64 build's
  hook layer, on x64. An ARM64 front-end check of a file is clang-tidy's parse (Visual Studio's
  LLVM): `clang-tidy -checks=-*,cert-dcl58-cpp core\crashlog.cpp -- --target=aarch64-pc-windows-msvc -std=c++20 -fms-compatibility -fms-extensions -I. -Iplatform\win_arm64\include -Ithird_party\json -Ithird_party\quickjs`
  from `runtime`, after `vcvars64.bat` (for the headers).

## Sanitizers: `CINDER_SANITIZE`

```
CINDER_SANITIZE=address sh runtime/build.sh             # AddressSanitizer (with LeakSanitizer)
CINDER_SANITIZE=undefined sh runtime/build.sh           # UndefinedBehaviorSanitizer
CINDER_SANITIZE=address,undefined sh runtime/build.sh   # both
```

Every object, QuickJS and MinHook's included, is compiled with `-fsanitize=... -fno-omit-frame-pointer`
and linked with the sanitizer runtime. The next build without the variable rebuilds everything plain.

**Starting Discord with it.** ASan refuses to run unless its runtime is the first library loaded
("ASan runtime does not come first in initial library list"), and Phoenix is not built with it, so
`libasan.so` has to come before `libcinder.so` in `LD_PRELOAD`. The launcher (`cinder`, written by
`patcher/linux.py --install`) does that: when it rescans after a runtime change, `write_preload`
finds libasan among the runtime's libraries (`ldd`) and records its path in
`~/.local/share/cinder/runtime/preload`, and the launcher puts it first. A plain build removes the
file again. With `--dev` the launcher loads `runtime/out/libcinder.so` itself, so a sanitizer build
is picked up at the next start; a normal install copies the runtime, so install the sanitizer build
with `CINDER_SANITIZE=address ./install-linux.sh` (and plain again with `./install-linux.sh`).

The runtime takes its own entries out of `LD_PRELOAD` for the programs Phoenix starts (helpers,
`xdg-open`, `notify-send`); an ASan build also takes libasan out, so they run uninstrumented.

Reports go to stderr, which a start from the menu loses, and LeakSanitizer reports every leak of
Phoenix itself when it exits. Start it from a terminal with, for example:

```
ASAN_OPTIONS=detect_leaks=0:log_path=$HOME/cinder-asan UBSAN_OPTIONS=print_stacktrace=1:log_path=$HOME/cinder-ubsan cinder
```

(one `cinder-asan.<pid>` file per report). Tested on the launcher and the C++ tests; Phoenix itself
under ASan has not been tried.

**The C++ tests under the sanitizers.** Every `runtime/test/*.sh` reads `CINDER_SANITIZE` too
(`runtime/test/sanitize.inc`): the test is compiled with the sanitizers, a UBSan report is fatal, and
LeakSanitizer fails the test on a leak. `relaunch_test` preloads its library after libasan, as the
launcher does. `qjs_smoke` links the QuickJS objects of the last runtime build, so without the
variable it takes that build's setting.

```
CINDER_SANITIZE=address,undefined sh runtime/build.sh
for t in runtime/test/*.sh; do CINDER_SANITIZE=address,undefined sh "$t" || echo "FAILED: $t"; done
```

## The log

People share `cindercore.log` (`cinder.log` on a Mac), `launcher.log` and `install.log` when they ask for help. A line may have
kinds, counts, lengths, times, versions, the names of Cinder's own plugins, status numbers and routes, and never a name, a
link or anything somebody typed or received. `runtime/test/private_core_logs_test.mjs` and `private_logs_test.mjs` read every
line in the sources; a new text in one has to go on the list there.

Ids, what follows the site in an address, and the user's name in a path are taken out of each line as it is written, so a line
can have an id. Four places do that the same way: `runtime/core/log_clean.h`, `patcher/buildinfo.py` (`clean_log`, for the
launchers), `install/install.sh` and `install/install.ps1`. Their cases are in one list, `runtime/test/log_cases.json`. A change
goes into all four, and the number in the first line of a log goes up with it (`Cinder's log (2).`).

That first line says what isn't in the log. Whichever of Cinder's programs starts first empties every log that begins with
another line, with the older half beside it (`.log.1`), so the line is true for all of it.

On Linux and macOS a log of 2 MB or more becomes the older half at the next start. On Windows and Linux one run writes at most
5 MB into `cindercore.log`, and then one line that says so. Only a crash is still written after that.

Only a plain file with one name is a log. A link, a second name of another file (a hard link), a folder or something that can't
be written stays exactly as it is, and that log isn't written: whatever went into it would change somebody's own file. There is
no other file instead, because nobody would look for it, and it would need the same care everywhere. The other logs, the log
viewer, `cinder --status` and the installers say so. Cinder's folder itself may be a link, for example to another disk, if it
belongs to the user. A channel's folder in it (`ptb`, `canary`) may not: behind such a link can be any folder, and names like
`install.log` exist in many. It is left alone and named once, like a linked log. So a log is opened with `cinder_log_open` (`runtime/core/log_file.h`) or `open_log` (`patcher/buildinfo.py`)
and never in another way: they open it without following a link, look at the open file, and use that same handle for everything.
The two installers can't do that in their languages. They write a new file and give it the log's name, which never follows a link.

A crash of Discord on Linux leaves lines that begin with `crash:` in `cindercore.log` (`runtime/platform/linux/crash_log.cpp`): the
signal, the thread, and where it was and what called it as offsets (`Phoenix+0x1234`, `libcinder.so+0x56`). Nothing from memory
is in them. Some of the callers can be left from earlier calls. They are written in the signal handler, so only system calls are
allowed there, and then the crash goes on to whoever else handles it. With the `libcinder.so.debug` of the same build,
`addr2line -Cfe libcinder.so.debug 0x56` says which function an offset into Cinder is.

To see ids while debugging, make an empty file `log-ids.txt` in Cinder's folder, beside the log, and restart Discord. The first
line then says not to share it.

## Tests

| What | Command |
|---|---|
| JS plugin tests (Node 26; `npm install` in `runtime/tools` once) | `node runtime/test/run_all.mjs` |
| The real Linux client against a made-up Discord on this machine, offline and without an account ([live rig](../runtime/test/live/README.md)) | `python3 runtime/test/live/run.py --phoenix DIR` |
| C++ tests (Linux; `qjs_smoke`, `preload_test`, `release_lib_test`, `perf_bench`, `js_native_test` and `js_bytecode_test` after a build) | `sh runtime/test/<name>.sh`, each |
| Native tests on Windows (after `runtime\build.cmd`) | `python runtime\test\run_all.py` |
| Python tests | `python3 -m pytest launcher/tests patcher/tests tools/test_testguard.py tools/test_version.py` |
| Installer dry runs | `python3 install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT` |

`runtime/test/perf_bench.sh` measures what Cinder costs on the objects of the last build (the plugins' start, READY of 3.6 and
12 MB, 50 messages of history, the message menu, the message cache, the library's size) and prints one line of JSON. It fails
only when something became several times slower. For before and after, build `main` in a worktree of its own and give the script
that `runtime` folder: `sh runtime/test/perf_bench.sh ../cinder-main/runtime`.
`runtime/test/bench_compare.py` compares two builds over many runs, starts through the launcher included, and
`runtime/test/live/bench.py` the real client with and without Cinder: [benchmarks.md](benchmarks.md). `runtime/test/live/soak.py` starts the real client over and
over or walks through it for as long as you say, and fails on a crash, a hang or an error in Cinder's log.

Every Windows release also needs `python runtime\test\run_all.py --vm`, run in a virtual machine for tests
(`installer\tests\only_vm.cmd` says which one counts). It builds and runs each native test and fails on one that is red, doesn't
build or isn't in its lists. The run without `--vm` works on any PC and is for everyday work. It is not enough for a release: it
leaves out the seven tests that delete or strain something, and only builds two others. With `--vm` one of these two runs as
well; the other, the settings window's, needs somebody to look at it.

A JS test is its fakes and its checks; `runtime/test/harness.mjs` bundles the plugin, boots
`js/cinder.js` with a fake native side and counts the checks (see `docs/writing-plugins.md`).

The JS and Python tests can change files in a temporary folder of their own only. The home, app data
and temporary folders they see are in there, and a test that reaches outside fails, also when the code
it tests caught the error. For Python that is `tools/testguard.py`, started by `conftest.py`
(`CINDER_KEEP_TEST_DIR=1` keeps the folder to look at); for JS `runtime/test/test_folder.mjs`, with
Node's permission model. A test file that also runs by itself imports `keep_in_folder` first
(`testguard` in `tools/` and `install/tests/`), as does a JS test without `harness.mjs`. Programs a test
starts get the same folders in their environment, but nothing stops them from writing elsewhere.
The patcher tests that can check a real Discord build look for it in `_ref/` or where
`PHX_EXE_<build>` says, never at the installed one.

GitHub runs them (`.github/workflows/`). Its logs and files are public, so a test must not print anything private:
- **checks**, on every pull request to main or develop and every push to them: type checks and linters (`tools/lint.py`, only new findings count),
  commit titles, the tests that the changed files can affect, on Linux and Windows x64, and the dry runs of the install scripts
  (`install.ps1` with PowerShell 7 and with Windows' own). A pull request whose description alone changed isn't checked again.
  `python tools/checks.py pick --base
  origin/main` shows which ones and why; `run` instead of `pick` runs those that your computer can run.
- **nightly**: every test that a GitHub runner can run, on Windows x64 and ARM64, Linux and a Mac, and the C++ tests with the
  sanitizers. On Linux it also measures what Cinder costs (`runtime/test/perf_bench.sh`). On ARM64 it also builds the ARM64 test programs for ARM64 and runs them (`runtime/test/arm64_programs.py`). It also starts by hand (Actions, nightly, Run workflow).
- **before-release**, by hand: builds the unsigned files for Windows and Linux, installs, updates and uninstalls on a fresh
  Windows with stand-ins for Discord, and scans the files with Windows Defender. For Linux it also makes the release plan and
  installs the packages in containers ([Releasing](install.md#releasing)).

The live rig isn't among them: Discord's client never goes to GitHub. Its made-up server is tested there without one
(`runtime/test/live_rig_test.mjs`).

A picked Python test file in which every test is skipped fails, and so does a picked test that no job runs. If that is right, a
list at the top of `tools/checks.py` needs an entry with the reason. `tools/lint_known.json` may only get shorter.

Nothing that GitHub builds is signed today. Before that ever changes, everything the build downloads has to be pinned by its
hash: the packages in `installer/requirements-build.txt`, and the container images, their packages and the Rust version of the
Linux build.

## Linux: the scanner, `scanner/` (cinder-scan)

```
cargo build --release --locked --manifest-path scanner/Cargo.toml   # scanner/target/release/cinder-scan
sh scanner/build_release.sh                                         # the release one: scanner/out/cinder-scan
```

The Linux scan (which of Discord's functions are where) is `cinder-scan`, in Rust; `linux.py` runs it
and needs only Python's standard library. `./install-linux.sh` builds it with the first command and
copies it into `~/.local/share/cinder/app`. It needs Rust 1.85 or newer (`rust-version` in
`scanner/Cargo.toml`); Debian and Ubuntu LTS ship an older one, so there it comes from
https://rustup.rs. It reads an Intel Mac Phoenix too (an x86-64 Mach-O, or a fat file's x86_64
slice) with the same finders, and names that map `osx-x64-<sha256, 12 digits>` instead of
`linux-<...>`; nothing on Linux uses that. The release build is a static musl binary made in an
Alpine container (docker), so it runs on any x86-64 Linux; `make_manifest.py --collect` refuses one
that is dynamically linked or not x86-64. Its licenses (the crates it links, mimalloc, Capstone,
musl) are in `THIRD_PARTY_NOTICES.md`, which goes into the release bundle with it;
`patcher/tests/test_notices.py` checks that every crate in `scanner/Cargo.lock` that the binary links
is named there.

## Python packages

One list per role, read by every place that installs or checks them:

| File | For | Read by |
|---|---|---|
| `patcher/requirements-scan.txt` | https on Windows and Mac (`net.py`: truststore) and the Python scanner (`phxpatch.py`: the Windows and macOS scans, and the reference `scanner/tests` compares the Rust Linux scanner with) | `installer/requirements-build.txt`, `patcher/requirements-test.txt` (Linux installs need none of it: their scanner is `cinder-scan`) |
| `patcher/requirements-test.txt` | the Python tests and installer dry runs | GitHub's checks (`pip install -r`) |
| `installer/requirements-build.txt` | `installer/build.py` (Cinder.exe, scanner frozen in) | `installer/build.py`, which checks it before building |
