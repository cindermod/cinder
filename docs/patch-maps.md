# Prebuilt patch maps

Part of [#173](https://github.com/InimicalPart/cinder/issues/173). Today every install runs the patcher's symbol finders locally, which takes minutes. A patch map says exactly what Cinder needs for one Discord build on one platform and arch, so a client can check and apply it in seconds. CI will produce the maps and sign them; a client applies a map only when its signature verifies and the installed build's hashes match.

So far this adds the map format, the two tools, the entry loader's edits in `build.json`, and Ed25519 signing. Publishing, the verification gate and the client side come later (see the issue).

## Format 1

One file per Discord build, platform, arch and channel. Channels don't share build files, so a canary map can't be reused for stable.

```json
{
  "format": 1,
  "status": "supported",
  "discord": { "build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable" },
  "cinder_min": "0.36.0",
  "files": {
    "Discord.exe": { "stock_sha256": "…", "patched_sha256": "…" }
  },
  "edits": [
    { "file": "Discord.exe", "patch": "crash-reports-off", "rva": "0xee76630", "offset": "0xee75a30",
      "old": "48b80100000000000080", "new": "e9230000009090909090" }
  ],
  "symbols": { "gateway_peek": { "rva": "0xd4e1c70", "head": "4157415641554154565755534881ecc8" } },
  "fields": { "row_message_id": 2040 },
  "missing": [],
  "checks": { "scans": "65/65", "smoke": "pass", "verified_by": "ci" },
  "signature": null
}
```

- `status`:
  - `supported` only once every check of the verification gate in #173 passed.
  - `experimental` otherwise. Its `missing` lists the optional symbols that weren't found, so the client can name the features that won't work.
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
python tools/patchmap.py build <patched folder> --platform win --arch x64 --channel stable --cinder-min 0.36.0 [--status experimental|verified-static|supported] [--checks '{"scans": "65/65"}'] [-o map.json]
python tools/patchmap.py verify <map.json> <install folder> [--exe Discord.exe]
python tools/patchmap.py sign <map.json> [--key FILE] [-o signed.json]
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

- **`sign`** signs the map with Ed25519.
  - The private key is a base64 32-byte seed, read from `--key FILE` or the `CINDER_MAP_SIGNING_KEY` environment variable (a CI secret later).
  - The real key: the seed is SHA-256 of the UTF-8 password of Inimi's Bitwarden item "Cinder patch map signing key (Ed25519 seed source)", and the key file or `CINDER_MAP_SIGNING_KEY` is that seed in base64. The CI secret is set straight from the vault item. The password and the seed are never written anywhere else, in the repo or out of it.
  - Its public half is `PUBLIC_KEY` in `patcher/map_pubkey.py` (`JWzcF4OamjkgA2olQrE8dghVTnYNe65knRUFEXcGUGY=`).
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
  - `files`, `missing` and `checks`: a short note each.
- The hand-written notes are in `patcher/map_notes.py`. A symbol or field with no note falls back to `used by: <runtime files>`, found by looking for its name as a string in `runtime/`.
- `debug` writes the copy for an existing map, named after its Discord build; `--folder` adds the notes from that build's `build.json` and patched files.

## Making maps: `tools/mappipeline.py`

Maps are made on one of Inimi's machines, not in GitHub Actions. The script is plain Python and runs on any host OS (Windows, Linux or macOS): no tar, 7z or other host tools, host paths through `os.path` only, map paths always with `/`. The win scan needs `patcher/requirements-scan.txt`, the linux scan needs `cinder-scan` or those same packages (below), and `fetch` needs `brotli`.

```
python tools/mappipeline.py build <stock phoenix-<build> folder> --channel stable --cinder-min 0.36.0 --out maps/
python tools/mappipeline.py build <stock phoenix-<build> folder> --platform linux --channel stable --cinder-min 0.36.0 --out maps/
python tools/mappipeline.py fetch --out maps/ --work work/ --cinder-min 0.36.0 [--channels stable,ptb,canary]
python tools/mappipeline.py sign maps/stable-win-x64-2.0.101989.json
python tools/mappipeline.py index maps/
```

- **`build`** runs the platform adapter's scan on the stock folder into a temp folder (win: `patcher/update.py`, maps off, a placeholder runtime; linux: below), then makes the map and its `.debug.jsonc` with `build_map`.
- **The static gate** then checks the map against the stock files, in memory:
  - every stock hash and every symbol's `head` must match (the adapter's `verify`: `patchmap.verify`, or for linux the binary as loaded, below);
  - every byte edit's `old` bytes must be in the stock file;
  - the map applied to each stock file (`mapapply.apply_file`) must give its `patched_sha256`.
  - If all of that passes, the status is `verified-static`. Otherwise it is `experimental`. `checks.static` says which, and why. `build` exits 1 when the gate fails.
- **Output:** `<out>/<channel>-<platform>-<arch>-<build>.json` (unsigned), its `.debug.jsonc` and `<out>/index.json`. The index lists each map's name, discord, status, cinder_min, checks, whether it is signed, and its sha256. A signed map is never overwritten.
- **`fetch`** asks Discord's manifest feed (`tools/discord_manifests.py`) for the latest build of every channel, platform and arch it serves. For each target an adapter can scan, and that has no map in `--out` yet, it:
  - downloads the full `.distro` and checks its sha256;
  - unpacks it in Python (a brotli tar; the app is under `files/`) into `<work>/stock/<platform>-<arch>/<Discord|DiscordPTB|DiscordCanary>/phoenix-<build>`;
  - builds the map.
  - A target no adapter can scan is listed as `not scannable: <why>`, and one that fails as `failed: <error>`. Neither stops the run.
- **`sign`** is Inimi's step and never automatic.
  - It asks for the password of the Bitwarden item "Cinder patch map signing key (Ed25519 seed source)", without echo. The seed is its SHA-256 and stays in memory.
  - It writes the signed map only if the key is `PUBLIC_KEY` in `patcher/map_pubkey.py` and the new signature verifies. Then it updates the index.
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
  - `win` x64 is, using `patcher/update.py`'s scan. `win` arm64 is too, symbols only, with the mac arm64 finders (below). A platform can have one adapter per arch: `ARCH_PLATFORMS` maps (platform, arch) to its adapter, and `adapter()` and the static gate pick it from the map's arch.
  - `linux` x64 is (below). `linux` arm64 isn't: there are no arm64 finders or runtime, and Discord ships no linux arm64 build.
  - `osx`, `ios` and `android` arm64 are wired in, with the mac arm64 finders (below). osx x64 isn't, because `patcher/macho.py` and the runtime are arm64-only.
- If `build.json` has a `scanner`, the map's `checks.scanner` records it (the linux adapter sets it), so the signed map says what found its symbols.
- Tests: `tools/test_mappipeline.py`, with a fake scan, feed and download; `tools/test_maplinux.py` for the linux adapter.

### The osx and ios adapters

Both scan an arm64 Mach-O with the mac finders: `patcher/mac_symbols.py`, which is the shared `native_anchors` rules plus arm64 locators, and `patcher/mac_ui_symbols.py`. Their maps are symbols and fields only: `edits` is empty, and the binary's `patched_sha256` is its `stock_sha256`. The app itself is patched on the device.
- **`read_sections`:** the Mach-O's file-backed segments, with RVAs counted from `__TEXT`'s vmaddr as `macho.py` counts them. The gate checks the heads against those segments.
- **osx:**
  - Exe: `Discord.app/Contents/MacOS/Discord`, from the osx-arm64 `.distro`; the unpack keeps it and `Info.plist`.
  - The mac runtime's required symbols (`cinder_symbols.required("m")`) must be found, as the launcher requires.
- **ios:**
  - Exe: `Payload/Discord.app/Frameworks/PhoenixFatClient.framework/PhoenixFatClient` in a decrypted IPA.
  - `unpack` reads the IPA (a zip) in Python and keeps only that binary and `Payload/Discord.app/Info.plist`.
  - The stock folder is named `phoenix-<app version>`, for example `phoenix-359.0`. The app's `CFBundleVersion` becomes the map's `discord.app_build`. A map is keyed by the app version (its name), that build, and the binary's sha256 (`files`).
  - Nothing is required, because there is no iOS runtime yet.
  - The mobile client has no gpui UI, so the desktop UI symbols are listed in `missing`.
- `macho.py` also looks for strings in `__RODATA`, where the iOS framework keeps them. `mac_symbols.build_map_binary(path, version)` scans a bare Mach-O.

### The win arm64 adapter

Discord ships Windows on ARM64 as its own build in the same feed (`arch=arm64`): the same Phoenix, compiled for AArch64 (`Discord.exe` is an `IMAGE_FILE_MACHINE_ARM64` PE, not ARM64X). The mac finders run on it through `patcher/pe_arm64.py`, which gives a PE the `MachOImage` interface:
- **Addresses** are RVAs. `Discord.exe` (515 MB) is memory-mapped, not read; `.text` and `.rdata` are numpy views of the mapping.
- **Function starts:** the `.pdata` entries (ARM64 `RUNTIME_FUNCTION`s; packed Flag 2 fragments left out), every BL target (leaf functions have no `.pdata` entry), the first instruction after a `.pdata` function's range when it isn't padding, and every code address a base-relocated pointer holds (vtable slots of leaf functions). A function ends where the next one starts.
- **Range-extension thunks:** `.text` (287 MB) is larger than a BL's reach, so the linker puts `adrp x16; add x16; br x16` thunks between functions (40,559 on 2.0.101989). `callers()`, `call_index()` and `disasm()` see through them: a branch to a thunk counts as one to its target, and the thunk's own ADRP + ADD isn't a reference.
- **Pointers** are absolute on disk; `qwords()` turns every `IMAGE_REL_BASED_DIR64` slot of `.rdata` and `.data` into the RVA it points at.
- **Section names:** `.text` answers to `__TEXT,__text`, `.rdata` to `__TEXT,__const` and `__DATA_CONST,__const`, `.data` to `__DATA,__data`.
- **Paths:** Rust source paths are Windows paths with mixed separators (`…/discord-desktop/src\platform\rpc_modals.rs`); `strings()` matches a `/`-separated `.rs` path against either.
- **The map:** symbols, fields and two edits, made by `patcher/winarm64_patch.py`, the ARM64 counterparts of x64's:
  - **crash-reports-off:** the crash gate's DSN-is-None checks (`cmn xN, #1; b.eq`, the mac finder's `crash_reports_gate_branch*`) become `b` to the same "no DSN" block. The edited branches leave the symbols, as on x64.
  - **entry-loader:** a `.vpload` section and the entry's `bl __security_init_cookie; bl __scrt_common_main_seh` replaced by `adrp x16, .vpload; blr x16` (a BL can't reach past 128 MB, and the section is at the page-aligned end of the image). The stub sets the cookie, calls `LoadLibraryExW(L"vpcore.dll", 0, LOAD_LIBRARY_SEARCH_APPLICATION_DIR)` through kernel32's IAT slot and tail-branches to `__scrt_common_main_seh`. The entry point doesn't move (CFG), the certificate is cut off, and a missing vpcore.dll leaves Discord unmodded. The patched exe is written by streaming (`write_patched`), not read whole.

  Every symbol is optional: the ARM64 runtime hasn't run on a device yet. The unpack keeps only the channel's exe (`Discord.exe`, `DiscordPTB.exe` or `DiscordCanary.exe`); the stock folder is `phoenix-<build>` as on x64. `read_sections` refuses a non-ARM64 PE.
- **win arm64 locators** (`patcher/winarm64_symbols.py`) run after the mac finders, for the names they missed:
  - `tokio_enter`, `tokio_try_current`: tokio's CONTEXT is read through the TEB's TLS slot array (`ldr xT, [x18, #0x58]`, `_tls_index`, the block, then CONTEXT's offset: 0x3940 on 2.0.101989), not a Mach-O TLV call.
  - `text_paint`, `wrapped_line_paint`, `shaped_line_paint`, `shaped_line_paint_runs`, `rich_text_glyph_runs`: gpui moved text.rs's panic Locations and paint_line lost its line.rs ones (as phxpatch's x64 finders found). text_paint is the text.rs function with the 0x38/0x5c strides at any line, paint_line its callee that both line wrappers (`cmp xN, #1` / `#0x20`) call.
  - `gateway_ws_next`: the select's branch tags start at 0x18 with 8 numbered branches (the mac finder expects 0x17 and 7); matched by the `sub`/`cmp`/`csel` shape with 6 or more branches.
  - `ws_buffer_frame_a/b`: the self+0xf8 test loads into any register.
- **Coverage on stable 2.0.101989:** 63 symbols with every `required("w")` one (21 of 21); the osx map of the same build has 66. Still missing are mac-only locators matching struct offsets and register choices that differ here (`toast_show`, `ui_field_state_text`, `click_hitbox_is_hovered`, ...).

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
  - `checks.scanner` says which one ran: `cinder-scan sha256:<the helper's sha256>` (it has no `--version`), or `python phxpatch patcher:<hash of patcher/*.py>`, the hash `linux.py` keys its scan cache by.
  - A required symbol (`cinder_symbols.required("l")`) that isn't found, or a field finder that fails, fails the scan and makes no map, as a required symbol does on Windows. An optional symbol that isn't found goes into `missing`.
- **Static gate:** the binary's stock sha256, and each symbol's `head` at its RVA in the binary as the scanners read it: each PT_LOAD at its address, and `.rela.dyn`'s `R_X86_64_RELATIVE` relocations applied for a load base of 0 (`mapplatforms.LoadedElf`, plain Python). Without the relocations, a head in the GOT (such as `gateway_utf8_got`) would read as zeros.
- The stock folder is named `phoenix-<build>` as on Windows: the binary doesn't name its build.
- **Building `cinder-scan`** on any host: `cargo build --release` in `scanner/`, which writes `scanner/target/release/cinder-scan` (`.exe` on Windows), where the adapter finds it. It needs Rust and a C compiler (the capstone crate builds capstone's C sources). `scanner/build_release.sh` makes the static musl binary the Linux release ships; the pipeline doesn't need that one.
- **The Python fallback goes away** once `cinder-scan` is confirmed on Windows (agreed with Inimi's AI). Until then a Windows map machine without a Rust build can still make linux maps.

## Installing from a map

`patcher/mapapply.py` applies a map; the installers' build step uses it before scanning.

- **Where a map comes from** (for now; a hosted map server comes later):
  1. `CINDER_MAP_URL`: a URL, a map file, or a folder of maps.
  2. The release's `maps/` folder: next to Cinder.exe on Windows, the bundle's `maps/` on Linux.
  3. `<builds>/maps` on Windows, `<data dir>/maps` on Linux.

  In a folder, a map is named `<channel>-<platform>-<arch>-<build>.json`.
- **A map is applied only when**:
  - its signature verifies against `patcher/map_pubkey.py`, with PyNaCl when it is installed, else with the bundled pure-Python RFC 8032 verifier (`patcher/ed25519.py`);
  - its `discord` build, platform, arch and channel match the installed Discord. On Windows the build comes from the `phoenix-<build>` folder and the channel from the install folder's name (`Discord`, `DiscordPTB`, `DiscordCanary`). Linux binaries don't name their build or channel, so those two aren't checked there; the binary's sha256 still ties the map to it;
  - every file it lists hashes to its `stock_sha256`, which gets patched, or to its `patched_sha256`, which means it is already patched and is left alone. The patched bytes must hash to `patched_sha256`.

  Each file is written whole to a temp file and renamed, and nothing is written until every file has passed. An unverified or mismatching map is never applied.
- **Windows** (`update.build`, run by `Cinder.exe --build-only`):
  - It copies Discord as before, patches the copy from the map, and adds `vpcore.dll`.
  - It writes `vp-symbols.json` from the map's `symbols` and `fields`. That is the only file the runtime reads (`runtime/core/symbols.cpp`), so the runtime is unchanged.
  - It writes `build.json` with `"patch_map": {...}`, which the launcher takes as a current build.
  - Maps are made without the app-access patch, so a build that asks for it (or one without the runtime) always scans.
- **Linux** (`linux.py`): maps have no edits (the binary is never patched). A map whose file entry for the Phoenix binary has the binary's sha256 as `stock_sha256` gives the symbols and fields, and the result is cached like a scan.
- **If no map applies**, the local scan runs as before.
- **What the installers report:** after their steps, both say which way was taken:
  - "Cinder used the signed patch map for this Discord build";
  - or "Cinder scanned this Discord build itself (experimental: no signed patch map for it)".

  On Linux that line comes from `<data dir>/runtime/patch-source.txt`.
