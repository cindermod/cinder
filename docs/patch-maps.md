# Prebuilt patch maps

Part of [#173](https://github.com/InimicalPart/cinder/issues/173). Today every install runs the patcher's symbol finders locally, which takes minutes. A patch map says exactly what Cinder needs for one Discord build on one platform and arch, so a client can check and apply it in seconds. CI will produce the maps and sign them; a client applies a map only when its signature verifies and the installed build's hashes match.

This first step adds the map format and two tools. Signing, publishing, the verification gate and the client side come later (see the issue).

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
  - Edits that aren't byte-for-byte will need entries of their own, for example `{"kind": "append_section", ...}` for `.vpload` and `{"kind": "strip_cert", "blob_sha256": ...}` for the Authenticode blob. These are still to come.
- `symbols`: the RVA and the first 16 bytes (`head`) of each function. The runtime already refuses an address whose bytes don't match.
- `fields`: the numbers `vp-symbols.json` carries.
- `signature`: `null` for now. The signer will sign `signing_bytes(map)`: the map without `signature`, as canonical JSON (UTF-8, sorted keys, no whitespace; `patchmap.canonical_json`).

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
python tools/patchmap.py build <patched folder> --platform win --arch x64 --channel stable --cinder-min 0.36.0 [--status experimental|supported] [--checks '{"scans": "65/65"}'] [-o map.json]
python tools/patchmap.py verify <map.json> <install folder> [--exe Discord.exe]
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

Both are pure stdlib, with small PE and ELF section readers of their own. Tests: `tools/test_patchmap.py` and `tools/test_discord_manifests.py`, on made-up files with no network.
