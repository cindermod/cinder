# Prebuilt patch maps

A patch map saves setup time by recording what Cinder needs for a particular Discord build.
Cinder can use a signed map after checking that it matches your installed files.
If the map is missing, unavailable or fails those checks, Cinder can scan the build locally.
Some Windows installations always scan locally. You can let setup finish without choosing or downloading a map.

On the [Builds page](https://cinder.inimi.dev/builds), check your operating system, processor
and Discord channel. **Signed map** means a map is listed for that build. Check the separate
compatibility rating to see whether features may be missing. On Linux, `cinder --status`
shows which source the launcher used.

See [After a Discord update](install.md#after-a-discord-update) for the choices you may see
during setup. The format and verification details below track
[#173](https://github.com/cindermod/cinder/issues/173).

## Format 1

One file per Discord build, platform, arch and channel. Channels don't share build files, so a canary map can't be reused for stable.

```json
{
  "format": 1,
  "status": "supported",
  "discord": { "build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable" },
  "cinder_min": "0.96.0",
  "files": {
    "Discord.exe": { "stock_sha256": "…", "patched_sha256": "…" }
  },
  "edits": [
    { "file": "Discord.exe", "patch": "crash-reports-off", "rva": "0xee76630", "offset": "0xee75a30",
      "old": "a0b1c2d3e4f5a6b7c8d9", "new": "d9c8b7a6f5e4d3c2b1a0" }
  ],
  "symbols": { "gateway_peek": { "rva": "0xd4e1c70", "head": "00112233445566778899aabbccddeeff" } },
  "fields": { "row_message_id": 2040 },
  "missing": [],
  "not_in_this_build": { "menu_items_push": "Cinder uses menu_items_grow instead" },
  "made": 1797800000,
  "checks": { "scans": "65/65", "smoke": "pass", "verified_by": "ci" },
  "signature": null
}
```

- `status`, lowest to highest:
  - `experimental`: the static gate failed or didn't run. Its `missing` lists the optional symbols that weren't found, so the client can name the features that won't work (every status has `missing`).
  - `verified-static`: the pipeline's static gate passed (below): the bytes and heads match the stock build, but nothing has run it.
  - `verified`: verified-static, plus a recorded live launch passed (the live launch gate, below). Only `mappipeline.py promote` sets it.
  - `supported` only once every check of the verification gate in #173 passed.
- `files`: each patched file's stock and patched sha256. Paths use `/`.
  - The installer checks the build before and after patching, and after a restore.
- `edits`: the exact bytes the patcher writes, at an RVA and its file offset.
  - `old` doubles as the unpatch and delta-restore record.
  - Edits that aren't byte-for-byte have a `kind`. The patcher's entry loader (`add_entry_loader`) records them in `build.json`, and `build` copies them into the map:
    - `{"kind": "strip_cert", "offset", "size", "file_size", "blob_sha256"}`: the Authenticode certificate (10,680 bytes on Discord.exe) is cut off the end of the file.
    - `{"kind": "append_section", "name": ".vpload", "rva", "offset", "raw_size", "characteristics", "body"}`: the loader stub, written at `offset` and zero-padded to `raw_size`.
  - The loader's PE header changes (NumberOfSections, SizeOfImage, CheckSum, the security directory and the new section header) and its entry tail `jmp` are ordinary byte edits with patch `entry-loader`. Header offsets equal their RVAs.
  - `mapapply.apply_file(stock, edits)` (patcher/mapapply.py) is the reference for applying them: strip_cert first, then the byte edits (whose old bytes must match), then append_section. A test checks that it rebuilds `add_entry_loader`'s exact output from a real Discord.exe (`patcher/tests/test_entry_loader_record.py`, given `CINDER_TEST_PHOENIX`).
- `symbols`: the RVA and the first 16 bytes (`head`) of each function. The runtime already refuses an address whose bytes don't match.
- `fields`: the numbers `vp-symbols.json` carries.
- `missing`: the symbols the finders looked for and didn't find in this build, and that Cinder has nothing else for there. What needs one stays off.
- `not_in_this_build` (optional): the symbols the finders didn't find either, but that Cinder doesn't need in this build, each with the reason: it uses another function or field that the map has, or the name only helps the scanner. The reasons come from one table, `map_notes.INSTEAD` in `patcher/`, and count only when the map really has what the table names; without that, or without an entry, the symbol stays in `missing`. The text is for people: Cinder reads only the names, and takes a good map whatever is written there. `mappipeline.py sign` refuses a reason that isn't the table's, and `publish` one with a strange form.
- With `symbols` these two hold every name the finders knew when the map was made, so a name in none of them was never looked for ([stale maps](#stale-maps)). The gates after the first (`crash_reports_gate_branch_2` and up) are the exception: a build has as many as it has, so one that isn't listed says nothing.
- `removed` (optional): symbols and fields that an older map or a scan got wrong, by name. They are not in `symbols` or `fields`, and a symbol is in `missing` too. A Windows build normally keeps every symbol and field it has, so a newer map without one of them is refused; one that names it here takes it away ([stale maps](#stale-maps)). `patchmap.py build --removed NAME` writes it. A symbol Cinder can't do without can't be removed. Every later map for the same build repeats the names, for those who missed this one: `mappipeline.py build` and `allmaps.py` take them over from the map before (`--before DIR` when that is in another folder, `--restore NAME` once a finder has it right).
- `made`: when the scan behind the map was done (`build.json` written), in seconds since 1970. It is signed, and says which of two maps for one build is newer. Maps from before it existed have none and count as the oldest; a Cinder from before it existed ignores it.
- `signature`: `"ed25519:<base64>"` over `signing_bytes(map)`: the map without `signature`, as canonical JSON (UTF-8, sorted keys, no whitespace; `mapapply.canonical_json`). It is `null` until signed.

**Canonical JSON rule:** a map holds only objects with ASCII string keys, lists, ASCII strings, integers and `null`. No floats, no booleans, no non-ASCII text. With only these, any JSON library that sorts keys and drops whitespace writes the same bytes, so a signature checked in another language matches. `patchmap build` refuses a map that breaks the rule (`mapapply.check_plain`).

## `tools/discord_manifests.py`

Polls `https://updates.discord.com/distributions/phoenix/manifests/latest?platform=&arch=&channel=` for every channel (stable, ptb, canary), platform (win, linux, osx) and arch (x64, arm64).

```
python tools/discord_manifests.py --state manifests-state.json [--download DIR]
```

It prints JSON `{"builds": [...], "skipped": [...]}`.
- **Each build:** `channel`, `platform`, `arch`, `build`, `package_sha256`, `size`, `url` and `deltas`, plus `new`: true when the state file hadn't seen that package. A build is keyed by channel, platform, arch, build number and package hash.
- **`skipped`:** combinations the feed doesn't serve (404 or another HTTP error).
- **`--download`:** downloads each new build's `full.distro` and checks `package_sha256`. A mismatch deletes the file and fails the run, and the state file is only updated when the run succeeds.

Pure stdlib.

## `tools/patchmap.py`

```
python tools/patchmap.py build <patched folder> --platform win --arch x64 --channel stable --cinder-min 0.96.0 [--status experimental|verified-static|supported] [--checks '{"scans": "65/65"}'] [--removed NAME] [-o map.json]
python tools/patchmap.py verify <map.json> <install folder> [--exe Discord.exe]
python tools/patchmap.py sign <map.json> [--key FILE] [-o signed.json] [--unchecked]
python tools/patchmap.py verify-signature <map.json> [--pubkey BASE64]
python tools/patchmap.py debug <map.json> [--folder <patched folder>] [-o out.debug.jsonc]
```

- **`build`** reads a patcher output folder: its `build.json`, `vp-symbols.json` and the patched files.
  - The files' stock hashes come from `build.json`'s `sources`; the patched hashes are taken from the folder.
  - Each edit's file offset is computed from the section table.
  - `missing` lists the optional symbols in `build.json`'s warnings.
  - A build whose status isn't `ok` makes no map.
  - The default status is `experimental`; pass `--status supported` only after the gate.
- **`verify`** checks a map against an installed build.
  - Every file must hash to its stock or its patched sha256. It reports which of the two each file is.
  - Every symbol's `head` must be at its RVA in the executable.
  - It exits 0 when everything matches.
  - **Linux maps:** `verify` reads symbol heads from the raw file, but the scanners record them as loaded, with `.rela.dyn`'s relocations applied. A head in relocated data (on 2.0.101989, `gateway_utf8_got` in the GOT) reads as zeros in the file, so `verify` reports a mismatch there and exits 1 on a good map. Check Linux maps with the pipeline's static gate (`tools/mappipeline.py`), which uses the Linux adapter's `verify`, until this CLI uses the same verifier.

- **`sign`** signs the map with Ed25519, after the same check as the pipeline's `sign` (below); `--unchecked` leaves it out.
  - The private key is 32 random bytes in base64, read from `--key FILE` or the `CINDER_MAP_SIGNING_KEY` environment variable (a CI secret later).
  - The real key is the maintainer's, who signs by hand. It is stored only if the automatic signer gets one, and then protected for that signer's user (`key-setup`, [map-schedule.md](map-schedule.md#a-stored-key)). The job that makes maps never has it, and it is never written anywhere in the repo.
  - Its public half is `PUBLIC_KEY` in `patcher/map_pubkey.py` (`Z6CsQxL7msTuKwDgB92shKBDCxy3uMSSJnKfOOeID6Y=`).
- **`debug`** writes the commented debug copy of a map (below); `build -o <name>.json` writes it too.
- **`verify-signature`** checks the signature against `--pubkey`, or by default against `PUBLIC_KEY` in `patcher/map_pubkey.py`. It exits 0 when the signature is valid, 1 when it isn't, and 2 when there is no key.

`build` and `verify` are pure stdlib, with small PE and ELF section readers of their own. Only signing needs PyNaCl (`tools/requirements-maps.txt`, also pulled in by `patcher/requirements-test.txt`). Tests: `tools/test_patchmap.py` and `tools/test_discord_manifests.py`, on made-up files with no network.

### The debug copy (`<name>.debug.jsonc`)

`build -o <name>.json` also writes `<name>.debug.jsonc` next to the map, for people reading it.
- It is never signed, and Cinder never reads it: the installer only uses `<name>.json`. Its first line says so.
- It holds the same data as the map (strip the `//` comments and it parses to the map as built, `"signature": null`), one entry per line, each with a comment:
  - each edit: what its patch does and, from `build.json`, what that edit changes (for the PE header edits, which header fields);
  - each symbol: what the Discord function is (`patcher/progress_text.py`) and which runtime files name it;
  - each field: which struct and member it is;
  - `files`, `missing`, `not_in_this_build` and `checks`: a short note each.
- The hand-written notes are in `patcher/map_notes.py`. A symbol or field with no note falls back to `used by: <runtime files>`, found by looking for its name as a string in `runtime/`.
- `debug` writes the copy for an existing map, named after its Discord build; `--folder` adds the notes from that build's `build.json` and patched files.

## Making maps: `tools/mappipeline.py`

To make the maps of every build at once, with one table at the end, use [`tools/allmaps.py`](all-maps.md). It is built on this script.

Maps are made on a build machine, not in GitHub Actions. The script is plain Python and runs on any host OS (Windows, Linux or macOS): no tar, 7z or other host tools, host paths through `os.path` only, map paths always with `/`. The win scan needs `patcher/requirements-scan.txt`, the linux scan needs `cinder-scan` or those same packages (below), and `fetch` needs `brotli` 1.2 or newer.

```
python tools/mappipeline.py build <stock phoenix-<build> folder> --channel stable --cinder-min 0.96.0 --out maps/
python tools/mappipeline.py build <stock phoenix-<build> folder> --platform linux --channel stable --cinder-min 0.96.0 --out maps/
python tools/mappipeline.py fetch --out maps/ --work work/ --cinder-min 0.96.0 [--channels stable,ptb,canary] [--platforms win,linux]
python tools/mappipeline.py sign maps/stable-win-x64-2.0.101989.json
python tools/mappipeline.py index maps/
python tools/mappipeline.py status --out maps/ [--channels stable,ptb,canary] [--json]
python tools/mappipeline.py stale <maps folder or published tree> [--json]
```

`status` polls only the latest desktop manifests. It reads matching local files directly, without
downloading packages or changing the index. Each row gives the build and local map state
(`missing`, `unreadable`, `invalid-map`, `unsigned`, `invalid-signature` or `signed`) or a feed error.
`signed` means the signature verifies with the bundled public key. This inventory does not test
launches or compare installed binaries. Feed errors appear in the report and do not stop the command.

`stale` lists the maps in a folder that are stale for this checkout's finders ([below](#stale-maps)), with
the symbols each one lacks: the maps to rebuild. It reads only the maps and `patcher/cinder_symbols.py`.

- **`build`** runs the platform adapter's scan on the stock folder into a temp folder (win: `patcher/update.py`, maps off, a placeholder runtime; linux: below), then makes the map and its `.debug.jsonc` with `build_map`.
- **The static gate** then checks the map against the stock files, in memory:
  - every stock hash and every symbol's `head` must match (the adapter's `verify`: `patchmap.verify`, or for linux the binary as loaded, below);
  - every byte edit's `old` bytes must be in the stock file;
  - the map applied to each stock file (`mapapply.apply_file`) must give its `patched_sha256`.
  - no [must-have](#must-haves) may be missing.
  - If all of that passes, the status is `verified-static`. Otherwise it is `experimental`. `checks.static` says which, and why. `build` exits 1 when the gate fails.
- **Output:** `<out>/<channel>-<platform>-<arch>-<build>.json` (unsigned), its `.debug.jsonc` and `<out>/index.json`. The index lists each map's name, discord, status, cinder_min, checks, whether it is signed, and its sha256. A signed map is never overwritten.
- **`fetch`** asks Discord's manifest feed (`tools/discord_manifests.py`) for the latest build of every channel, platform and arch it serves. For each target an adapter can scan, and that has no map in `--out` yet, it:
  - downloads the full `.distro` and checks its sha256 ([what it doesn't trust](all-maps.md#what-it-doesnt-trust));
  - unpacks it in Python (a brotli tar; the app is under `files/`) into a new folder of this run, `<work>/run-<random>/<channel>-<platform>-<arch>-<build>/stock/<Discord|DiscordPTB|DiscordCanary>/phoenix-<build>`;
  - builds the map.
  - A target no adapter can scan is listed as `not scannable: <why>`, and one that fails as `failed: <error>`. Neither stops the run.
  - `--platforms` limits the run to some platforms. Packages stay in `<work>` and are used again while their sha256 still matches the feed. Nothing in `<work>` is deleted; [Disk space](map-schedule.md#disk-space) says how to free it.
- **Timing:** `fetch` and `build` print one stderr line per phase as it ends, `time: <channel>-<platform>-<arch>-<build> <phase> 12.3 s`, for the feed poll, `download` (with its size in MB, or `cached`), `unpack`, `scan`, `map + static gate` (with the symbol and field counts) and each target's `total`. The run ends with `time: fetch total … s, peak RAM … MB`: the peak working set of the process on Windows (with psutil installed; the win scan runs in that process), elsewhere the larger of the process's and its largest child's (cinder-scan) peak RSS.
- **On a schedule:** `tools/mapjob.py` runs fetch as a user without the signing key, and leaves the maps unsigned. Signing is done by hand. `tools/mapsign.py` can do it, and is switched off: see [map-schedule.md](map-schedule.md).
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
- **Platforms** are adapters in `tools/mapplatforms.py`, one per OS. Each adapter has:
  - `arches` and `check(arch)`, which raises `NotScannable` with the reason for an arch it can't scan;
  - `available()`, which says whether this host has what its scan needs (Python packages, a native helper such as `cinder-scan`) and why not;
  - `unpack(distro, dest)` with `wants(rel)`. Only the files it needs are written: regular files only, so links are skipped, and nothing outside the folder;
  - `exe(stock)`, the main executable, relative to the stock folder;
  - `read_sections(path)`, which defaults to PE or ELF;
  - `verify(m, stock)`, the gate's hash and head check, which defaults to `patchmap.verify` with `exe` and `read_sections`;
  - `scan(stock, work)`, which returns a folder with `build.json` and `vp-symbols.json`. A symbols-only platform may leave the edits empty; its files then keep their stock hash as the patched one;
  - `apply_file(stock, edits)` and `old_bytes_ok(data, edit)` for the gate.
- **Which targets are wired in:**
  - `win` x64 is, using `patcher/update.py`'s scan. `win` arm64 is too: symbols, fields and two edits (crash-reports-off and the entry loader), with the mac arm64 finders (below). Its maps are checked statically only. There is no Windows ARM64 runtime yet (no ARM64 `cindercore.dll`, hooks not ported) and no map has been checked on a device, so a win arm64 map doesn't make Cinder run on Windows ARM64. A platform can have one adapter per arch: `ARCH_PLATFORMS` maps (platform, arch) to its adapter, and `adapter()` and the static gate pick it from the map's arch.
  - `linux` x64 is (below). `linux` arm64 isn't: there are no arm64 finders or runtime, and Discord ships no linux arm64 build.
  - `osx`, `ios` and `android` arm64 are wired in, with the mac arm64 finders (below). osx x64 isn't, because `patcher/macho.py` and the runtime are arm64-only.
- If `build.json` has a `scanner`, the map's `checks.scanner` records it (the linux adapter sets it), so the signed map says what found its symbols.
- Tests: `tools/test_mappipeline.py`, with a fake scan, feed and download; `tools/test_maplinux.py` for the linux adapter.

### Must-haves

A map can pass every check of its bytes and still leave Cinder's settings pages empty. `tools/mapneeds.py` lists, by feature and system, the symbols and fields that must be there. Some fields must also have a value that the runtime takes: a widget of Discord that got larger than the runtime's buffer for it stops the map, and the message says that the runtime has to change. Without one of them the map is `experimental`, and no command signs it, `--unchecked` or not. Maps that are signed already stay as they are.

- **See what is missing:** `python tools/mapneeds.py MAP.json`.
- **An exception** is an entry in `tools/map_exceptions.json`, for one map and one feature, with the reason: `{"<channel>-<platform>-<arch>-<build>.json": {"toasts": "why this map may go without them"}}`. Every report shows it. An entry that isn't right allows nothing, and stops no other map.
- **When the runtime asks for a new symbol or field** in one of these features, `tools/test_mapneeds.py` fails until it is in the list.
- **A value that only a newer runtime takes** is in `SINCE` with the first Cinder that takes it. A map with that value needs that version or a later one as its `cinder_min`, so no older Cinder uses it. While the version is `None`, no map with the value is signed. `SINCE_SYMBOL` is the same for a function in a form that only a newer runtime hooks: it has a name of its own, so an older Cinder finds nothing there. After the change is on main, `python tools/version.py` at that commit has to say the number that is there.
- **After a start on a real machine:** `python3 tools/startcheck.py LOG` says for each feature whether it came up (`LOG`: `cindercore.log` in Cinder's folder, `cinder.log` on a Mac). Make it the last step of every test build: it exits 1 when a feature is off, and 2 when there is no start in the log or the build is too old for this check. It is one file, so it can be copied to a Mac or a VM. Then look at the three things it names: a log can't show how it looks.

### The osx and ios adapters

Both scan an arm64 Mach-O with the mac finders: `patcher/mac_symbols.py`, which is the shared `native_anchors` rules plus arm64 locators, and `patcher/mac_ui_symbols.py`. Their maps are symbols and fields only: `edits` is empty, and the binary's `patched_sha256` is its `stock_sha256`. The app itself is patched on the device.
- **`read_sections`:** the Mach-O's file-backed segments, with RVAs counted from `__TEXT`'s vmaddr as `macho.py` counts them. The gate checks the heads against those segments.
- **osx:**
  - Exe: `Discord.app/Contents/MacOS/Discord`, from the osx-arm64 `.distro` (`Discord PTB` and `Discord Canary` in both places on those channels); the unpack keeps it and `Info.plist`.
  - `checks.scanner` also has the hash of the Mac finders, which the launcher compares with its own ([Installing from a map](#installing-from-a-map)).
  - The mac runtime's required symbols (`cinder_symbols.required("m")`) must be found, as the launcher requires.
- **ios:**
  - Exe: `Payload/Discord.app/Frameworks/PhoenixFatClient.framework/PhoenixFatClient` in the app's IPA, readable program file needed.
  - `unpack` reads the IPA (a zip) in Python and keeps only that binary and `Payload/Discord.app/Info.plist`.
  - The stock folder is named `phoenix-<app version>`, for example `phoenix-359.0`. The app's `CFBundleVersion` becomes the map's `discord.app_build`. A map is keyed by the app version (its name), that build, and the binary's sha256 (`files`).
  - Nothing is required, because there is no iOS runtime yet.
  - The mobile client has no gpui UI, so the desktop UI symbols are listed in `missing`.
- `macho.py` also looks for strings in `__RODATA`, where the iOS framework keeps them. `mac_symbols.build_map_binary(path, version)` scans a bare Mach-O.

### The win arm64 adapter

Discord ships Windows on ARM64 as its own build in the same feed (`arch=arm64`): the same Phoenix, compiled for AArch64 (`Discord.exe` is an `IMAGE_FILE_MACHINE_ARM64` PE, not ARM64X). The mac finders run on it through `patcher/pe_arm64.py`, which gives a PE the `MachOImage` interface:
- **Addresses** are RVAs. `Discord.exe` (515 MB) is memory-mapped, not read; `.text` and `.rdata` are numpy views of the mapping.
- **Function starts:** the `.pdata` entries (ARM64 `RUNTIME_FUNCTION`s; packed Flag 2 fragments left out), every BL target (leaf functions have no `.pdata` entry), the first instruction after a `.pdata` function's range when it isn't padding, and every code address a base-relocated pointer holds (vtable slots of leaf functions). A function ends where the next one starts.
- **Range-extension thunks:** `.text` (287 MB) is larger than a BL's reach, so the linker puts thunks (a jump through x16) between functions (40,559 on 2.0.101989). `callers()`, `call_index()` and `disasm()` see through them: a branch to a thunk counts as one to its target, and the thunk's own ADRP + ADD isn't a reference.
- **Pointers** are absolute on disk; `qwords()` turns every `IMAGE_REL_BASED_DIR64` slot of `.rdata` and `.data` into the RVA it points at.
- **Section names:** `.text` answers to `__TEXT,__text`, `.rdata` to `__TEXT,__const` and `__DATA_CONST,__const`, `.data` to `__DATA,__data`.
- **Paths:** Rust source paths are Windows paths with mixed separators (`…/discord-desktop/src\platform\rpc_modals.rs`); `strings()` matches a `/`-separated `.rs` path against either.
- **The map:** symbols, fields and two edits, made by `patcher/winarm64_patch.py`, the ARM64 counterparts of x64's:
  - **crash-reports-off:** the crash gate's DSN-is-None checks (`cmn xN, #1; b.eq`, the mac finder's `crash_reports_gate_branch*`) become `b` to the same "no DSN" block. The edited branches leave the symbols, as on x64.
  - **entry-loader:** a `.vpload` section and the entry's two calls (`__security_init_cookie`, `__scrt_common_main_seh`) replaced by one call into it through x16 (a BL can't reach past 128 MB, and the section is at the page-aligned end of the image). The stub sets the cookie, calls `LoadLibraryExW(L"cindercore.dll", 0, LOAD_LIBRARY_SEARCH_APPLICATION_DIR)` through kernel32's IAT slot and tail-branches to `__scrt_common_main_seh`. The entry point doesn't move (CFG), the certificate is cut off, and a missing cindercore.dll leaves Discord unmodded. The patched exe is written by streaming (`write_patched`), not read whole.

  Every symbol is optional: there is no ARM64 runtime yet, and no map has been checked on a device. `verified-static` on a win arm64 map means only what the static gate checks: the stock hashes, each edit's old bytes, the symbol heads, and that the edits give the patched hash. It doesn't mean the patched Discord starts or that Cinder loads in it. The unpack keeps only the channel's exe (`Discord.exe`, `DiscordPTB.exe` or `DiscordCanary.exe`); the stock folder is `phoenix-<build>` as on x64. `read_sections` refuses a non-ARM64 PE.
- **win arm64 locators** (`patcher/winarm64_symbols.py`) run after the mac finders, for the names they missed:
  - `tokio_enter`, `tokio_try_current`: tokio's CONTEXT is read through the TEB's TLS slot array (`ldr xT, [x18, #0x58]`, `_tls_index`, the block, then CONTEXT's offset: 0x3940 on 2.0.101989), not a Mach-O TLV call.
  - `text_paint`, `wrapped_line_paint`, `shaped_line_paint`, `shaped_line_paint_runs`, `rich_text_glyph_runs`: gpui moved text.rs's panic Locations and paint_line lost its line.rs ones (as phxpatch's x64 finders found). text_paint is the text.rs function with the 0x38/0x5c strides at any line, paint_line its callee that both line wrappers (`cmp xN, #1` / `#0x20`) call.
  - `gateway_ws_next`: the select's branch tags start at 0x18 with 8 numbered branches (the mac finder expects 0x17 and 7); matched by the `sub`/`cmp`/`csel` shape with 6 or more branches.
  - `ws_buffer_frame_a/b`: the self+0xf8 test loads into any register.
- **Coverage on stable 2.0.101989:** 63 symbols, including all 21 of x64's `required("w")` (a static match by the finders, not a runtime check); the osx map of the same build has 66. Still missing are mac-only locators matching struct offsets and register choices that differ here (`toast_show`, `ui_field_state_text`, `click_hitbox_is_hovered`, ...).

Malformed input fails with `PeError` (a `MachOError` and a `ValueError`); `patcher/tests/test_pe_arm64.py` has a made-up ARM64 PE, the malformed cases and a seeded mutation fuzz.

### The android adapter

Android's Phoenix is the same Rust core, built as an arm64 ELF: `lib/arm64-v8a/libapp.so` in the arm64 split APK (`config.arm64_v8a.apk`). The mac finders run on it through `patcher/elf_arm64.py`, which gives an ELF the `MachOImage` interface:
- **Function starts** come from the FDEs in `.eh_frame` and in `.gnu_debugdata`, plus the FUNC symbols in `.dynsym`. `.gnu_debugdata` is Android's MiniDebugInfo, an xz-compressed ELF whose `.eh_frame` covers the functions the shipped one leaves out. A function ends where the next one starts.
- **Pointers:** the ones in `.data.rel.ro` and `.data` are `R_AARCH64_RELATIVE` relocations, read from `.rela.dyn` (plain RELA, or Android's packed `APS2`) or from RELR.
- **Section names:** `.text`, `.rodata`, `.data.rel.ro` and `.data` answer to the Mach-O names the finders use.
- **The map:** symbols only, with nothing required. `unpack` reads the APK (a zip) in Python and keeps only `libapp.so`. The stock folder is named `phoenix-<versionCode>`, for example `phoenix-359020`.
- **Coverage:** the mobile clients ship only Phoenix's Rust core (gateway and REST); their UI is React Native. So a mobile map has the core symbols, and the desktop UI ones are in `missing`.

### The linux adapter

Linux never patches the Phoenix binary (the runtime is preloaded), so a linux map is symbols and fields only: `edits` is empty, and `files` has one entry, `bin/discord-phoenix`, whose `patched_sha256` is its `stock_sha256`. `patcher/linux.py` takes such a map for a binary with that sha256 (it matches the entry by the file's name, `discord-phoenix`).

- **Unpack:** the linux-x64 `.distro` is a brotli tar like Windows'. Only `files/bin/discord-phoenix` is written, matched exactly (so a case variant never lands on it on a case-insensitive host). Links are skipped and never followed: a binary that is a symlink or hardlink in the tar leaves no binary, and the scan says so. Absolute paths, `..`, empty parts and drive letters are never written.
- **Scan:** `cinder-scan scan bin/discord-phoenix --out … --errors … --sha256 … --progress` when the host has it, else `patcher/phxpatch.py`'s Linux finders in this Python, as `linux.py` runs them (they need numpy, capstone and pefile: `patcher/requirements-scan.txt`). The two write the same map for a build (`scanner/tests/golden.sh`).
  - `cinder-scan` is looked for in `$CINDER_SCAN`, then on `PATH` (`cinder-scan`, or `cinder-scan.exe` on Windows), then in `scanner/target/release`. As in `linux.py`, a `$CINDER_SCAN` that isn't a file is passed over; `checks.scanner` shows what ran.
  - A `cinder-scan` that was built from other source than this checkout's is passed over too, because it has other finders. The program carries a checksum of its source (`cinder-scan --version`; `scanner/build.rs`), and one from before it did counts as other source. `allmaps.py doctor` says so, and `doctor --install` builds it again.
  - `checks.scanner` says which one ran: `cinder-scan sha256:<the helper's sha256>`, or `python phxpatch patcher:<hash of patcher/*.py>`. That hash covers every patcher module, because the Python finders made the map. The one `linux.py` keys its scan cache by covers only the modules of the Linux app (`linux.app_modules`) and `cinder-scan`.
  - A required symbol (`cinder_symbols.required("l")`) that isn't found, or a field finder that fails, fails the scan and makes no map, as a required symbol does on Windows. An optional symbol that isn't found goes into `missing`.
- **Static gate:** the binary's stock sha256, and each symbol's `head` at its RVA in the binary as the scanners read it: each PT_LOAD at its address, and `.rela.dyn`'s `R_X86_64_RELATIVE` relocations applied for a load base of 0 (`mapplatforms.LoadedElf`, plain Python). Without the relocations, a head in the GOT (such as `gateway_utf8_got`) would read as zeros.
- The stock folder is named `phoenix-<build>` as on Windows: the binary doesn't name its build.
- **Building `cinder-scan`** on any host: `cargo build --release` in `scanner/`, which writes `scanner/target/release/cinder-scan` (`.exe` on Windows), where the adapter finds it. It needs Rust and a C compiler (the capstone crate builds capstone's C sources). `scanner/build_release.sh` makes the static musl binary the Linux release ships; the pipeline doesn't need that one.
- **The Python fallback goes away** once `cinder-scan` is confirmed on Windows. Until then a Windows map machine without a Rust build can still make linux maps.

## The live launch gate (`verified`)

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

## Installing from a map

`patcher/mapapply.py` applies a map; the installers' build step uses it before scanning.

- **Where a map comes from**, in this order:
  1. `CINDER_MAP_URL`, when it names one map (a URL ending in `.json`, or a file) or a folder of maps.
  2. The release's `maps/` folder: next to Cinder.exe on Windows, the bundle's `maps/` on Linux.
  3. `<builds>/maps` on Windows, `<data dir>/maps` on Linux, `maps` in Cinder's folder on a Mac. Maps taken from the hosted tree are cached here.
  4. The hosted map tree (below), `https://cinder.inimi.dev/maps` (`mapapply.DEFAULT_MAP_BASE`), or the base URL `CINDER_MAP_URL` names (an https URL not ending in `.json`; http only for 127.0.0.1 and localhost, for tests). `CINDER_MAP_URL=off` (or `none`, `0`) turns remote maps off; the local folders are still read.

  In a folder, a map is named `<channel>-<platform>-<arch>-<build>.json`. A map `CINDER_MAP_URL` names is taken as it is. Otherwise the best local map is compared with the hosted one, which is taken only when it supersedes the local map ([below](#stale-maps)). If the index gives the local map's own sha256, nothing is downloaded; if the server can't be reached, the local map is used. Both installers look for a map only when a Discord build or the patcher is new to them (Windows: the build step; Linux: when the binary's symbols aren't cached), so the hosted tree is asked once per Discord or Cinder update, and now and then for a newer map ([below](#stale-maps)).
- **A map is applied only when**:
  - its signature verifies against `patcher/map_pubkey.py`, with PyNaCl when it is installed, else with the bundled pure-Python RFC 8032 verifier (`patcher/ed25519.py`);
  - its `discord` build, platform, arch and channel match the installed Discord. On Windows the build comes from the `phoenix-<build>` folder and the channel from the install folder's name (`Discord`, `DiscordPTB`, `DiscordCanary`). Linux binaries don't name their build or channel, so those two aren't checked there; the binary's sha256 still ties the map to it;
  - every file it lists hashes to its `stock_sha256`, which gets patched, or to its `patched_sha256`, which means it is already patched and is left alone. The patched bytes must hash to `patched_sha256`.

  Each file is written whole to a temp file and renamed, and nothing is written until every file has passed. An unverified or mismatching map is never applied.
- **Windows** (`update.build`, run by `Cinder.exe --build-only`):
  - It copies Discord as before, patches the copy from the map, and adds `cindercore.dll`.
  - It writes `vp-symbols.json` from the map's `symbols` and `fields`. That is the only file the runtime reads (`runtime/core/symbols.cpp`), so the runtime is unchanged.
  - It writes `build.json` with `"patch_map": {...}`, which the launcher takes as a current build.
  - Maps are made without the app-access patch, and a map that has it is refused: `check_map` accepts the patch names in `mapapply.MAP_PATCHES` alone, spelled exactly so, and refuses that patch's 3 bytes under those names too, also when several edits make the change together. It knows those bytes, not every other way to get the same effect: that is what the signature is for. Only the user's own setting turns it on. With the setting on, `update.access_edits` looks for that patch alone in Discord's program (mapped, a few seconds) and `build` makes those edits after the map's own files passed their hashes. They are in `build.json`'s `edits` too, with `gate_open: true`. Where the patch isn't possible, or looking for it fails in any other way, the build is the map's alone (`gate_open: false`); with `--app-access` it fails instead.
  - A build without the runtime always scans.
- **Linux** (`linux.py`): maps have no edits (the binary is never patched). A map whose file entry for the Phoenix binary has the binary's sha256 as `stock_sha256` gives the symbols and fields, and the result is cached like a scan. A map that was made before this Cinder looked for some functions only stands in when the scan fails ([below](#stale-maps-on-linux)).
- **Mac** (`cinder_mac.signed_map`): maps have no edits here either, and the file they name must be Discord's program, with its sha256. A map that fits means no scan. It must also come from exactly the finders this Cinder has: `checks.scanner` of an osx map ends in `finders:<hash>`, `buildinfo.mac_finders_hash` over `buildinfo.MAC_FINDERS` (line endings don't count). A scan takes seconds on a Mac, so a map made by other finders, which could lack something, is passed over and Cinder scans. That includes every osx map from before this hash. `launcher.log` says whether a map (with its file's SHA-256) or a scan was used, and why a map was passed over. **Changing one of those four files puts every Mac back to scanning until there are new maps** ([discord-updates.md](discord-updates.md#the-mac-finders-are-frozen-between-maps)).
- **On Windows a map that fits is also the permission to patch.** A Discord version that the release's list (`install/compat.json`) doesn't have is patched without a question when a signed map fits it exactly. `install.ps1 -CheckUpdate` asks `Cinder.exe --map-check <version>` (`update.map_fits`, `mapapply.check_fit`): the map passes every check above, all its files hash to `stock_sha256`, each symbol's first bytes are at its place in the program, and nothing Cinder can't do without is missing. Without such a map it asks what to do, and trying it with a scan is one of the answers. A version the list calls `bad` stays off, whatever maps there are. A build that is allowed only because of a map is never scanned: when no map applies any more as it is built, Cinder is paused for that version until a map does, or until the user picks another answer ([install.md](install.md#discord-update-gate---check-update)). Linux tries every version, and a Mac still needs the list.
- **If no map applies**, the local scan runs as before. A hosted tree that is down, slow, or has no map for the build only adds a `patch map refused: hosted maps: …` line to the log; it never fails the install.
- **What the installers report:** after their steps, both say which way was taken:
  - "Cinder used the signed patch map for this Discord build";
  - or "Cinder scanned this Discord build itself (experimental: no signed patch map for it)".

  On Linux that line comes from `<data dir>/runtime/patch-source.txt`, and `cinder --status` and `cinder --doctor` show it too. It also says when a map was passed over for a scan because it is older than Cinder, or used although it is, with what kept Cinder from scanning.

## Stale maps

A map is a snapshot of what the finders knew when it was made. When a later Cinder adds a plugin that needs a new symbol, the map has no word about it: the symbol is in none of `symbols`, `missing` and `not_in_this_build`. `mapapply.not_looked_for(map)` lists these names (`cinder_symbols.declared` for the platform, less the map's `symbols`, `missing` and `not_in_this_build`), and a map with any is **stale**. A symbol in one of the last two was looked for and isn't in the build, so it doesn't make a map stale. This needs nothing new in the map, so it also holds for the maps made before this check.

- **On Windows a stale map is used at once.** (On a Mac only a map from this Cinder's own finders is used, and Linux scans: [below](#stale-maps-on-linux).) Everything the map does have works, and only what needs the new symbols is off. Cinder doesn't scan for them: a scan takes minutes and several GB of RAM on every user's PC, and gives one optional feature a few hours earlier than the one rebuild that serves everybody. The exception on Windows is a symbol Cinder can't do without (`cinder_symbols.required`): a map whose finders never looked for one is refused, and the scan runs.
- **It says so.** The patcher's log (`launcher.log`) names each symbol and what it is for, and says why the feature is off. `build.json` has them in `patch_map.not_looked_for`; on Linux `cinder --status` lists them. The plugin settings page doesn't show it, and `cindercore.log` still says "not in symbol map".
- **A newer map is picked up**:
  - when Cinder builds or prepares for any reason (a Cinder or Discord update), by comparing with the hosted map as above;
  - on Windows by looking at most every 6 hours (`mapapply.REFRESH_EVERY`) in the background, whether the map in use is stale or not, and also when the build came from Cinder's own scan. The sign-in watcher does it, and the launcher once Discord has started. On Linux only while the map in use is stale: the launcher runs `linux.py --refresh-map`. Not on a Mac. It works from Discord's next start on.
  - On Windows only `vp-symbols.json` and `build.json` are rewritten (`mapapply.refresh_build`), so Discord may be running. The new map must have every symbol and field the build has, but for the ones it names in `removed`. One that also changes the byte edits waits in the cache for the next full build. A build from a scan takes a map that is at most 7 days older than the scan (`mapapply.OLDER_THAN_SCAN`). A build from a map of the user's own (`own_map` in `build.json`) is left alone.
- **An older map never replaces a newer one.** `mapapply.supersedes`: a map takes another's place only if its `made` isn't earlier, it doesn't lack a symbol the other's finders looked for, and it is better in one of the two. Without `made` in either map, the one whose finders looked for more wins.
- **What this doesn't see:**
  - A **field** finder that is new. Maps don't record the fields that weren't found, so a missing field can't be told from an unknown one. When a release adds a field for a plugin and no symbol, rebuild the maps by hand.
  - A **better finder** for a symbol in `missing`. The map isn't stale, so on Linux nobody looks in the background, but a rebuilt map is newer and is taken at the next Cinder or Discord update. The check [before a release](#before-a-release) does see it, and a new field too.

### Stale maps on Linux

A scan takes seconds there (`cinder-scan`), so Cinder doesn't go without the new functions. It scans when the map is stale and uses the scan. What is used when:

| | Used |
| --- | --- |
| The map lacks nothing | the map, no scan |
| The map is stale, the scan works | the scan |
| The map is stale, the scan fails, hangs, is killed or can't run | the map; what it lacks is off |
| The scan misses a symbol Cinder can't do without (`cinder_symbols.required("l")`), and the map has it | the map |
| `CINDER_MAP_URL` names a map or a folder of maps | that map, as it is |

- **One source, never a mix.** Nobody has checked the answers of two versions of the finders together. For an optional symbol that only the map has, the scan counts: its finders are newer, and give no answer when they aren't sure.
- **What the map says about scans still counts.** Symbols and fields in its `removed` are taken out of the scan, except those Cinder can't do without. A revoked map is refused before all this, so it isn't there when the scan fails either.
- **A failed scan is tried once more,** at Discord's next start. After two failures in a row the map stays until Cinder, its scanner or Discord changes, or until you run `cinder --rescan`. The second try uses the map saved before and needs no network.
- **A scanner that can run again** is used at the next start that has something to prepare, or by the look in the background every 6 hours, for the start after it.
- **A saved scan stays.** No map takes its place while Cinder and Discord are the same: this Cinder's finders made it from this very file, so a map has nothing to add, and looking for one would cost a request at every start. After an update of Cinder, and with `cinder --rescan`, maps are looked at again, and one that lacks nothing saves the scan.

Tests: `patcher/tests/test_linux_stale_map.py`.

To see which published maps to rebuild, run `mappipeline.py stale <tree>`; the job writes the same list to `last-run.json`. How to rebuild one is in [map-schedule.md](map-schedule.md#rebuilding-stale-maps).

### Before a release

A release must not go out while its maps are behind its finders: its new features would stay off for everybody. `tools/release.py --draft` therefore reads the published maps and stops when one is behind (`tools/mapbehind.py`). Both ways to be behind count: a symbol the map's finders never looked for, and finders that got better, which only a new scan shows.

1. Make the maps again from the release's commit, for the builds below: `python tools/allmaps.py --root <a new folder>`, which puts them into `maps/` there, or `mappipeline.py build` or `fetch`. `finders.txt` beside the maps says which finders made each map. Maps made by another commit's finders don't count, unless the finders are the same. A map with an AI's fix in it ([ai-maps.md](ai-maps.md)) doesn't count either: the fix has to be in the release's finders first.
2. `python tools/release.py --dist DIST --maps https://cinder.inimi.dev/maps --new-maps <the folder with the maps>` compares them with the published ones. This is a dry run that reads the maps from that server. It says what would stop a draft, and ends with exit code 0 also then. `--maps` can name another address or a folder to try something out. `--draft` doesn't take it: a draft always looks at the maps users get.
3. A map that says the same stays as it is, with its signature. Each one that differs is signed and published first, then the release.

| Map | Behind, or not there |
| --- | --- |
| The newest stable build, for every system the release has a file for | no draft |
| The newest PTB build of those systems | no draft, unless `--allow-ptb-behind` is given |
| Canary, and systems the release has no file for | only a note |

On Linux, stable can be the same program as an earlier PTB and use its map. Without a map of its own, the newest PTB map up to the stable build of the other systems counts as stable's. The check knows only builds that have a map. It can't tell that Discord has released a newer one since.

Any change to a finder file asks for a new scan, also one that changes nothing in the maps. If a map can't be read from the server, there is no draft either.

Tests: `patcher/tests/test_stale_maps.py`, `tools/test_mapbehind.py`.

## Hosted maps

The map server serves a static tree at `https://cinder.inimi.dev/maps`:

```
maps/index.json
maps/<channel>-<platform>-<arch>-<build>.json      signed maps only, byte for byte as signed
```

- **Making the tree:** `python tools/mappipeline.py publish <maps folder> [<more folders>] --out <tree> [--min-status verified-static] [--to user@host:/path]` (`tools/mappublish.py`).
  - A map is published only when its signature verifies against `PUBLIC_KEY` in `patcher/map_pubkey.py` (an unsigned map, or one signed with another key, never is), its file name is its `map_name`, and its status is at least `--min-status` (default `verified-static`; the order is experimental, verified-static, verified, supported). `.debug.jsonc` files never go out.
  - A map older than the one in the tree (`made`) is not copied over it, so the job's `maps/` folder can't undo a rebuild.
  - Maps already in the tree stay, so clients on older Discord builds keep finding theirs; a map in the tree that no longer passes those checks is left out of the index.
  - `index.json` is written last, and `--to` copies the maps first and `index.json` last (rsync when the host has it, else scp), so the server never has an index naming a map it doesn't have. It sends only `index.json` and the maps it lists, each checked again (sha256 as indexed, signed with the key) into a staging folder first; anything else left in the tree, such as a map `publish` refused, stays behind, and an index that doesn't check stops the upload before anything is sent. Nothing is deployed unless `--to` is given.
  - `index.json` (format 1): `{"format": 1, "maps": [{"name", "discord", "status", "cinder_min", "checks", "signed", "sha256", "files": {file: stock_sha256}}]}`. The pipeline's own `<out>/index.json` has the same entries.
- **The client** (`mapapply.find_map(..., hosted=True, cache_dir=…)`, used by `update.try_map` and `linux.map_symbols`):
  - It reads `<base>/index.json`, then the map for this Discord: on Windows `map_name` of the build, channel, platform and arch, if the index lists it as signed; on Linux, which doesn't know the build or channel, the signed entries for its platform and arch whose `files` give the binary's sha256 (at most 3, newest first).
  - The index isn't signed and is only a hint. Map names are rebuilt from the index entry's `discord` values (lowercase letters, digits, `.` and `_` only), never taken as paths; the downloaded map's sha256 must be the index's; and the map is then checked exactly like a local one (signature, `discord` block, and for Linux the binary's hash), and its `discord` block must give the name it was served under.
  - Everything is read in a background thread that is given up after `HOSTED_DEADLINE` (5 s, on Windows 20 s, where a scan takes minutes) in all, DNS included, with at most 1 MiB for the index and 16 MiB for a map. Any error (no network, DNS, TLS, HTTP 404/500, a bad index) just means no hosted map.
  - A hosted map that passes, and supersedes the local one if there is one, is written to the local cache (`<builds>/maps` or `<data dir>/maps`) as `map_name`, where the next lookup finds it. Only the verified bytes are written.
- Tests: `patcher/tests/test_hosted_maps.py` and `tools/test_mappublish.py` serve their tree from 127.0.0.1; `patcher/tests/conftest.py` turns the default server off for every other test.
