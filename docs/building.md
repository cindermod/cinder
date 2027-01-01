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
  The syntax it lowers in plugin code (async/await, see `docs/writing-plugins.md` "Timers belong
  to their plugin") is in `tools/plugin_syntax.mjs`, which the test harness uses too; it is part
  of the options, so changing it rebundles every plugin.
  `tools/embed_js.py` rewrites `out/gen/js_bundle.cpp` only when its content changed (the version
  and commit it embeds are part of it, so a new commit recompiles that one file).
- **C and C++.** Each object has a dependency file (`-MMD -MP`) and is recompiled when its source
  or a header it includes is newer than the object, or one of them is gone. An object is written
  under a temporary name and renamed when complete, so a stopped build leaves nothing that looks
  up to date.
- **Flags.** `out/obj/flags` records the compilers (path and version) and every flag; when they
  differ, everything is rebuilt. Switching `CINDER_SANITIZE` on or off is such a change.
- **Linking.** Only the objects of the current source list are linked, in the order the build
  always used (static initialisers run in link order), so the object of a deleted source is never
  linked. `platform/linux/init_last.cpp` always comes last: it starts Cinder's own thread, once every global is there
  (`test/init_last_test.sh`). Before that it hooks Discord's session, so that no event can come first (`test/first_events_test.sh`).
  The link is skipped when no object is newer than `libcinder.so` and the link command is
  the same.

On a 4-core machine a clean build takes about a minute, a rebuild with nothing changed a quarter of a
second, and touching a header recompiles only the files that include it.

On Windows, `runtime\build.cmd` compiles every file again, several at a time (`CINDER_JOBS=n`, by default
as many as the cores and free memory allow). `runtime\build.cmd dev` keeps the objects and compiles only
what changed. Both reuse QuickJS while its sources, the compiler and the flags are the same.
`runtime\build.cmd probes` builds `runtime\out\probes\cindercore.dll` with the research probes (`core/probe.cpp`), which write
pieces of memory into the log. Only for your own research: the installer and the release tool refuse it.

### The release build, and reading an address in a crash report

A local `libcinder.so` has its debug data inside, 9 of 10 bytes. `runtime/tools/build_linux_release.sh` takes it out into
`libcinder.so.debug`, so that nobody downloads it. Both stay in `runtime/out`; `make_manifest.py --collect` and `tools/release.py`
refuse a library with debug data inside and one whose debug file is missing or from another build, and the GitHub release
gets `libcinder.so.debug` as a file of its own. Before the library leaves the container it is started once, with every
plugin (`linux_start_test.sh`, below).

`coredumpctl info` and other crash reports name a place in Cinder as `libcinder.so + 0x1f3c40`. To see what is there, get
`libcinder.so.debug` from the release that the person has (`cinder --status`) and ask binutils:

```
addr2line -Cfipe libcinder.so.debug 0x1f3c40        # function, file and line; also those it was inlined into
```

An address of another build gives a wrong answer without any warning. The build id says whether the file fits:
`readelf -n libcinder.so.debug` and `readelf -n ~/.local/share/cinder/app/libcinder.so` show the same one. gdb finds the debug
data by itself when `libcinder.so.debug` lies in the same folder as the library.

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
- **Ported hooks.** `runtime/platform/win_arm64/` holds the ports, starting with the gateway
  (`gateway_arm64.cpp`, from `platform/mac/gateway_mac.cpp`) and the REST traffic hooks
  (`http_arm64.cpp`, from `http_mac.cpp`), then Cinder's own REST requests (`rest_arm64.cpp`, from
  `rest_mac.cpp`; only with `on`, and only with the map's `rest_opts_size`), and the "Cinder Settings"
  category in the settings sidebar (`settings_entry_arm64.cpp`, from `settings_entry_mac.cpp`; its pages
  are empty until Cinder's own pages are ported). Their call and hook thunks
  (`abi_arm64.asm`, assembled with `armasm64`: a result pointer goes to x8, the arguments from x0)
  let the detours keep the Windows shape. `CINDER_ARM64_HOOKS` chooses what they do: unset or
  `off` installs nothing; `passthru` hooks the same functions, only forwards, and logs counts and
  kinds ("arm64 passthru:" lines: event names, op numbers, lengths, result tags, never contents);
  `on` is the full behaviour. Offsets come only from the map: a part whose field is missing turns
  itself off.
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
`xdg-open`); an ASan build also takes libasan out, so they run uninstrumented.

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
launchers), `install/install.sh` and `install/install.ps1`. Their cases are in one list, `runtime/test/log_cases.json`. On
Linux the first three also take out the user's own home folder as it is, because its name can have a space in it. A change goes into
all four, and the number in the first line of a log goes up with it (`Cinder's log (3).`): the logs from before are started again.

Logging never waits for the disk: `vp_log` puts the line in memory, and one thread writes it, usually at once
(`runtime/core/log_queue.h`). If the disk is stuck, the oldest waiting lines go and the log says how many are missing. Code that
ends the process calls `cinder_log_flush()` first. A crash does that too.

Discord's threads and code under the JS lock don't write files either: plugins' data goes through
`runtime/core/file_writer.h`, settings through `runtime/core/settings.cpp`. `runtime/test/disk_waits_test.mjs` has the list of
who may wait for the disk.

That first line says what isn't in the log. Whichever of Cinder's programs starts first empties every log that begins with
another line, with the older half beside it (`.log.1`), so the line is true for all of it.

Only a plain file with one name is a log. A link, a second name of another file (a hard link), a folder or something that can't
be written stays exactly as it is, and that log isn't written: whatever went into it would change somebody's own file. There is
no other file instead, because nobody would look for it, and it would need the same care everywhere. The other logs, the log
viewer, `cinder --status` and the installers say so. Cinder's folder itself may be a link, for example to another disk, if it
belongs to the user. A channel's folder in it (`ptb`, `canary`) may not: behind such a link can be any folder, and names like
`install.log` exist in many. It is left alone and named once, like a linked log. So a log is opened with `cinder_log_open` (`runtime/core/log_file.h`) or `open_log` (`patcher/buildinfo.py`)
and never in another way: they open it without following a link, look at the open file, and use that same handle for everything.
The two installers can't do that in their languages. They write a new file and give it the log's name, which never follows a link.

To see ids while debugging, make an empty file `log-ids.txt` in Cinder's folder, beside the log, and restart Discord. The first
line then says not to share it.

## Tests

| What | Command |
|---|---|
| JS plugin tests (Node 26; `npm install` in `runtime/tools` once) | `node runtime/test/run_all.mjs` |
| C++ tests (Linux; `qjs_smoke`, `linux_start_test`, `init_last_test`, `linux_early_hooks_test` and `first_events_test` after a build) | `sh runtime/test/<name>.sh`, each |
| Native tests on Windows (after `runtime\build.cmd`) | `python runtime\test\run_all.py` |
| Python tests | `python3 -m pytest launcher/tests patcher/tests tools/test_testguard.py tools/test_own_cinder.py tools/test_version.py` |
| Installer dry runs | `python3 install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT` |
| The Linux bundle on real distributions (docker or podman) | `sh install/tests/distros/run.sh --bundle dist/cinder-linux-x86_64.tar.gz all` |

The Windows run without `--vm` works on any PC. It leaves out the seven tests that delete or strain something, and only builds
two others. Those run with `--vm`, in a virtual machine for tests only (`installer\tests\only_vm.cmd` says which one counts).

`install/tests/distros/run.sh` installs a finished Linux bundle (`make_manifest.py --collect dist`, see [Releasing](maintaining.md#releasing))
in containers of Ubuntu, Debian, Fedora, Arch and openSUSE (Tumbleweed and Leap), as a normal user, and removes it again: missing packages, status and
doctor, an update, one that fails and is rolled back, an expired Discord, `wget` without `curl`, Python's `brotli` from PyPI, a
data folder with a space and letters outside ASCII in its path, Discord opened at login, and what an uninstall leaves. On Debian and Ubuntu it also installs
the package `cinder-setup` with apt, starts its command without a desktop, and removes it. On Alpine, where Discord can't run,
it has to stop and say so. The servers and Discord are stand-ins, and the releases are signed with
a made-up key. Real are the distribution's packages, its shell, `curl`, `ssh-keygen` and Python, and Cinder's own files. So it doesn't
show that Discord's window opens. Give one or more names instead of `all` for some of them, `DOCKER=podman` for podman, and
`--discord FILE` to also scan a real Discord (its `bin/discord-phoenix`). It removes its containers and the images it had to download.
Some images are the distribution's `latest`, which changes: the log names the digest and the date of each. When a run that was green
is red without a change in Cinder, compare them first.

`linux_start_test.sh [LIBRARY]` starts the finished `libcinder.so` as the launcher does, in a small program in Phoenix's
place: once without a symbol map, twice with every plugin on and one of the user's own, once with broken settings, and three
times while another program has Cinder's lock (the last Discord still ends, it doesn't end, or it is a second one with its own
folder). It looks at how far the log gets. The program has none of Phoenix's functions, so the hooks, pages and themes only show there that they
stay off. Whether they work, only Discord shows. The data folders have a space and letters such as "ö" and "日" in their path, and
one more has a name that isn't UTF-8: there Discord has to start without Cinder.

It also fails when the library has code that turns a path into wide text or back, which `wide_paths_test.mjs` looks for in the
sources. Built with the compiler of a release, such code ends Discord when the path has a letter outside ASCII. `core/wpath.h`
has what to use instead.

A JS test is its fakes and its checks; `runtime/test/harness.mjs` bundles the plugin, boots
`js/cinder.js` with a fake native side and counts the checks (see `docs/writing-plugins.md`).

The JS and Python tests can change files in a temporary folder of their own only. The home, app data
and temporary folders they see are in there, and a test that reaches outside fails, also when the code
it tests caught the error. For Python that is `tools/testguard.py`, started by `conftest.py`
(`CINDER_KEEP_TEST_DIR=1` keeps the folder to look at); for JS `runtime/test/test_folder.mjs`, with
Node's permission model. A test file that also runs by itself imports `keep_in_folder` first
(`testguard` in `tools/` and `install/tests/`), as does a JS test without `harness.mjs`. Programs a test
starts get the same folders in their environment, but nothing stops them from writing elsewhere.

You can run the tests on a PC with Cinder installed. On Linux and macOS `tools/testguard.py` also takes the folders in your
home (`~/.local/bin` and so on) off `PATH`, and any other folder with a Cinder in it. It starts no program with your home, your
XDG folders or such a `PATH`. For the shell tests `install/tests/own_home.sh` does the same: a new one that runs the
installer, the launcher or an uninstall calls `own_home` before anything else. Tools you have only in your home (Node,
say) stay in reach when they are in the list `TOOLS`, which both files have. `tools/test_own_cinder.py` starts tests beside
a made-up installed Cinder and fails when one of them can reach it.

The patcher tests that can check a real Discord build look for it in `_ref/` or where
`PHX_EXE_<build>` says, never at the installed one.

GitHub runs them (`.github/workflows/`). Its logs and files are public, so a test must not print anything private:
- **checks** runs for pull requests and pushes to main and develop. The first job compares the commits, checks GitHub YAML
  and, on a pull request, checks the title, commit messages and private details. It starts only the jobs the change needs.
  GitHub templates need no Cinder tests. The website has its own tests, examples and export check.
  Its theme examples also go through Cinder's theme reader. Changes to shared inputs such as the plugin catalogue test both.
  The plan includes type checks and linters, runtime builds and installer dry runs when needed. The last job checks that
  every planned job passed and that only the others were skipped. A change to the checks themselves runs the full set.
  When only the description of a pull request changes, the last job waits for the full run on the same commit and gives
  its answer (`tools/checks_answer.py`). If the full run fails and then passes on a rerun, rerun the description
  check too.
  Run `python tools/checks.py plan --base origin/develop` to see the jobs, or use `--files website/build.py` to try a path.
  Replace `plan` with `pick` for the tests and the reasons, or `run` to run those that your computer can run.
- **nightly**: every test that a GitHub runner can run, on Windows x64 and ARM64, Linux and a Mac, and the C++ tests with the
  sanitizers. The tests of `cinder-scan` run on Linux and Windows x64, because Linux maps can be made on both. On ARM64 it also builds the ARM64 test programs for ARM64 and runs them (`runtime/test/arm64_programs.py`). It also
  builds Linux's release files with the scripts of a release, because their compiler (g++ 11) is older than the one of the other
  Linux jobs. It also starts by hand (Actions, nightly, Run workflow).

A picked Python test file in which every test is skipped fails, and so does a picked test that no job runs. If that is right, a
list at the top of `tools/checks.py` needs an entry with the reason. `tools/lint_known.json` may only get shorter.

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
| `patcher/requirements-scan.txt` | https on Windows and Mac (`net.py`: truststore) and the Python scanner (`phxpatch.py`: the Windows and macOS scans, and the reference `scanner/tests` compares the Rust Linux scanner with) | `patcher/requirements-test.txt`; `installer/requirements-build.txt` has to name the same packages (Linux installs need none of it: their scanner is `cinder-scan`) |
| `patcher/requirements-test.txt` | the Python tests and installer dry runs | GitHub's checks (`pip install -r`) |
| `installer/requirements-build.txt` | `installer/build.py` (Cinder.exe, scanner frozen in), each with its exact version and hashes | `installer/build.py`, which checks it before building |
