# Reference symbol maps

For each Linux build listed, the `vp-symbols.json` that patcher/linux.py's Python scan wrote,
byte for byte, followed by the symbols and fields only `cinder-scan` looks for
(patcher/cinder_symbols.py `LINUX_RUST_ONLY`, `LINUX_RUST_ONLY_FIELDS`: last in "symbols" and in
"fields"). Those were added from a reviewed `cinder-scan` run, each entry Python wrote kept as it
was; `cargo test --test rust_only` with `CINDER_TEST_PHOENIX` set checks them one by one.
`cinder-scan` has to write exactly these files. Each is named by its `version` (the
first 12 hex digits of the binary's sha256).

| File | Phoenix | Binary sha256 | Python patcher |
|---|---|---|---|
| linux-3eca16cabb13.json | stable 2.0.101686 (DiscordPhoenixPatcher build) | 3eca16cabb136b755d6d1ccbb3e312e0aa5070b6d3418a464cc1ac312970fa6e | 0.16.0+8c0e837 |
| linux-e2779f8468c8.json | stable 2.0.101989 (DiscordPhoenixPatcher build) | e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91 | 0.16.0+8c0e837 |
| linux-e87f9309f5ad.json | stable 2.0.101989 (Discord's own build) | e87f9309f5ada694d488dfe31518fec4163c4619ed53185dbecbe50dd0cdf382 | none: `cinder-scan`'s own |
| linux-3c7b1c35f689.json | stable 2.0.102170 (Discord's own build) | 3c7b1c35f6898e472693a84e2f1999e67b7ea7b2eec00a4b7e053dcbd0216fa6 | none: `cinder-scan`'s own |
| osx-x64-5514f334428d.json | stable 2.0.101989 (Discord's Intel Mac build) | 5514f334428d9c0abd88d1f89b5b00f452cf4ad736265136fe54f6bf6079f9df | see below |

The Intel Mac map is `cinder-scan`'s own. The Python finders wrote the same one from #247's
`MachOX64Image` with its `base` set to 0. Since then `click_hitbox_is_hovered` has moved to the
function main's corrected finder picks: the same code as on Linux. It has 22 of the Linux map's 87 symbols: the finders know
the Linux build's code, and the Mac build is compiled differently.

The maps of Discord's own Linux builds are `cinder-scan`'s, all 222 symbols and 75 fields. Every new
finder was read against the disassembly and its hook was tried in the running client
(docs/live-checks.md). The two DiscordPhoenixPatcher maps have none of the symbols that came after
their 120: those binaries were not at hand to scan again, so `golden.sh` and `rust_only` name them as
appeared there. The 120 of linux-e2779f8468c8.json are at the same addresses as in the stock 2.0.101989.
Add the rest from a real scan of those binaries, not from the stock map.

One entry was corrected by hand: `ui_select_option_new_str` in linux-e2779f8468c8.json. Both scans had
picked the constructor's twin that takes the label as a SharedString, because it is called most often
on that build; the runtime calls the one that takes text (its head is the same as in
linux-3eca16cabb13.json, where the right one was picked).

`theme_def_id` (0xc24) was added by hand to both, when the finder came. On stock 2.0.101989 the scan gives
it; the build of linux-3eca16cabb13.json has not been scanned with it yet.

Check a build with `sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...`. It scans each
binary at 1 thread, at every CPU (`nproc`) and at 19 threads (`GOLDEN_THREADS="1 4 64"` picks other
counts): the map has to equal the reference at each, and the errors (`--errors`) have to be the same
at each. The scan's output may not depend on its thread count; how it splits the work at a given
count also depends on timing (threads share one budget), so the unit tests (`cargo test`) check
every split that can occur against one thread. Check the release binary too
(`scanner/build_release.sh`, then `scanner/out/cinder-scan`): only it uses mimalloc. While the
Python Linux finders still exist, `tests/oracle.py` also compares against a live Python run.
`CINDER_GOLDEN_BINS="<phoenix binary>..." cargo test --release --test check_golden` runs
`cinder-scan check` on them: exit 0, the `--out` map equal to the reference here, nothing moved
against it; and a copy with the gateway's anchor string broken exits 1 naming the miss.

To add a build:
1. Make sure the Python scan (or, once it is gone, a reviewed Rust scan) finds every symbol that
   build has.
2. Add its map here.
3. Add a row to the table above.
