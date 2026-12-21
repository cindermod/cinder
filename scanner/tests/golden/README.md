# Reference symbol maps

For each Phoenix build listed, its `vp-symbols.json`. The first entries are what the old Python scan
wrote, byte for byte. The later ones (the menus and `toast_show`, and the fields `menu_ctx_message`
and `menu_user_by_kind`) came after it and are from a reviewed `cinder-scan` run.
`cinder-scan` has to write exactly these files. Each is named by its `version` (the
first 12 hex digits of the binary's sha256).

| File | Phoenix | Binary sha256 | Python patcher |
|---|---|---|---|
| linux-3eca16cabb13.json | stable 2.0.101686 (DiscordPhoenixPatcher build) | 3eca16cabb136b755d6d1ccbb3e312e0aa5070b6d3418a464cc1ac312970fa6e | 0.16.0+8c0e837 |
| linux-e2779f8468c8.json | stable 2.0.101989 (DiscordPhoenixPatcher build) | e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91 | 0.16.0+8c0e837 |

Check a build with `sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...`. It scans each
binary at 1 thread, at every CPU (`nproc`) and at 19 threads (`GOLDEN_THREADS="1 4 64"` picks other
counts): the map has to equal the reference at each, and the errors (`--errors`) have to be the same
at each. The scan's output may not depend on its thread count; how it splits the work at a given
count also depends on timing (threads share one budget), so the unit tests (`cargo test`) check
every split that can occur against one thread. Check the release binary too
(`scanner/build_release.sh`, then `scanner/out/cinder-scan`): only it uses mimalloc.

To add a build:
1. Review `cinder-scan`'s map: it finds every symbol that build has, each at the right function.
2. Add its map here.
3. Add a row to the table above.
