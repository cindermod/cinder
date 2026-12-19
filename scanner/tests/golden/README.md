# Reference symbol maps

For each Phoenix build listed, the `vp-symbols.json` that patcher/linux.py's Python scan wrote,
byte for byte. `cinder-scan` has to write exactly these files. Each is named by its `version` (the
first 12 hex digits of the binary's sha256).

| File | Phoenix | Binary sha256 | Python patcher |
|---|---|---|---|
| linux-3eca16cabb13.json | stable 2.0.101686 (DiscordPhoenixPatcher build) | 3eca16cabb136b755d6d1ccbb3e312e0aa5070b6d3418a464cc1ac312970fa6e | 0.16.0+8c0e837 |
| linux-e2779f8468c8.json | stable 2.0.101989 (DiscordPhoenixPatcher build) | e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91 | 0.16.0+8c0e837 |

Check a build with `sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...`. While the Python
Linux finders still exist, `tests/oracle.py` also compares against a live Python run.

To add a build:
1. Make sure the Python scan (or, once it is gone, a reviewed Rust scan) finds every symbol that
   build has.
2. Add its map here.
3. Add a row to the table above.
