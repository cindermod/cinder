# Reference symbol maps

For each Linux build listed, the `vp-symbols.json` that patcher/linux.py's Python scan wrote,
byte for byte, followed by the symbols and fields only `cinder-scan` looks for
(patcher/cinder_symbols.py `LINUX_RUST_ONLY`, `LINUX_RUST_ONLY_FIELDS`: last in "symbols" and in
"fields"). Those were added from a reviewed `cinder-scan` run, each entry Python wrote kept as it
was; `CINDER_GOLDEN_BINS="<phoenix binary>..." cargo test --release --test rust_only -- --include-ignored`
checks them one by one.
`cinder-scan` has to write exactly these files. Each is named by its `version` (the
first 12 hex digits of the binary's sha256).

| File | Phoenix | Binary sha256 | Python patcher |
|---|---|---|---|
| linux-3eca16cabb13.json | stable 2.0.101686 (DiscordPhoenixPatcher build) | 3eca16cabb136b755d6d1ccbb3e312e0aa5070b6d3418a464cc1ac312970fa6e | 0.16.0+8c0e837 |
| linux-e2779f8468c8.json | stable 2.0.101989 (DiscordPhoenixPatcher build) | e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91 | 0.16.0+8c0e837 |
| linux-7d70c30ec215.json | stable 2.0.102204 | 7d70c30ec215a367b9d26ff42e056910eb0b14a915b7a792a805abf2cc7bd14f | see below |
| linux-b34fed1a93b2.json | Canary 2.0.102247 | b34fed1a93b2c38404414070b53445ae88e9867b9e3a3966823ef419388a96d2 | see below |
| linux-58c369145a16.json | Canary 2.0.102253 | 58c369145a16c41a280bf0c8a231ca466e67f162a51922054cc6ff7adfee0e77 | see below |
| linux-e06c7d9298bb.json | Canary 2.0.102305 | e06c7d9298bb69d344af5eff03584b017c9f653092bd1627cfde3666b01cd9f2 | see below |
| osx-x64-5514f334428d.json | stable 2.0.101989 (Discord's Intel Mac build) | 5514f334428d9c0abd88d1f89b5b00f452cf4ad736265136fe54f6bf6079f9df | see below |

The Intel Mac map is `cinder-scan`'s own. The Python finders wrote the same one from #247's
`MachOX64Image` with its `base` set to 0. Since then `click_hitbox_is_hovered` has moved to the
function main's corrected finder picks: the same code as on Linux. It has 22 of the Linux map's 87 symbols: the finders know
the Linux build's code, and the Mac build is compiled differently.

The map of 2.0.102204 is `cinder-scan`'s own too. It has the same symbols and fields as the one of
2.0.101989, and the same offsets: only addresses differ. No function a symbol points at changed between
the two builds. The row is of the binary in Discord's own package; the two above are of patched
copies, so Discord's own 2.0.101989 has another sha256.

The maps of Canary 2.0.102247, 2.0.102253 and 2.0.102305 are `cinder-scan`'s own as well, of the binaries in Discord's own packages. They
stand for the stable build that comes after 2.0.102204: docs/discord-updates.md says what is different in them. The user
menu, the send button, the typing row and the settings pages are found in another way in the second than in the first.
In the third the server list's render returns what it makes, so it is `rail_render_direct` there and not `rail_render`.

One entry was corrected by hand: `ui_select_option_new_str` in linux-e2779f8468c8.json. Both scans had
picked the constructor's twin that takes the label as a SharedString, because it is called most often
on that build; the runtime calls the one that takes text (its head is the same as in
linux-3eca16cabb13.json, where the right one was picked).

`theme_def_id` (0xc24) was added by hand to the first two, when the finder came. The scan gives it on both builds.

The six places of themes' page backgrounds and pictures (`settings_body` to `asset_embedded_get`), `paint_quad`, what a theme's
sounds, boost animations, tray icons and Home button need (`voice_sound_play` to `tile_paint`, field `voice_sound_bytes`),
`app_access_answer`, `context_menu_open`, `deep_link_open`, `gateway_ws_next` (field `ws_message_tag`) and `window_view_stack`
aren't in the map of 2.0.101686: that program wasn't at hand when their finders came. The maps of 2.0.101686 and 2.0.101989 both
lack `menu_emoji_open`, `menu_emoji_click`, `tile_paint`, what came after `app_access_answer` up to `sound_send`, and the field
`content_props_message_id`. `cinder-scan` may find them there too, so those two maps need them before the next check.

The Canary maps lack what isn't found there: the chat column and the friends page, the counts of friend and message requests,
the sounds' functions, in the first two what makes a message's text, and in the map of 2.0.102305 the Home button's tiles.

Check a build with `sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...`. It scans each
binary at 1 thread, at every CPU (`nproc`) and at 19 threads (`GOLDEN_THREADS="1 4 64"` picks other
counts): the map has to equal the reference at each, and the errors (`--errors`) have to be the same
at each. The scan's output may not depend on its thread count; how it splits the work at a given
count also depends on timing (threads share one budget), so the unit tests (`cargo test`) check
every split that can occur against one thread. Check the release binary too
(`scanner/build_release.sh`, then `scanner/out/cinder-scan`): only it uses mimalloc. While the
Python Linux finders still exist, `tests/oracle.py` also compares against a live Python run.
`CINDER_GOLDEN_BINS="<phoenix binary>..." cargo test --release --test check_golden -- --include-ignored`
runs `cinder-scan check` on them (a plain `cargo test` lists these tests as ignored): exit 0, the
`--out` map equal to the reference here, nothing moved against it; and a copy with the gateway's
anchor string broken exits 1 naming the miss.

To add a build:
1. Make sure the Python scan (or, once it is gone, a reviewed Rust scan) finds every symbol that
   build has.
2. Add its map here.
3. Add a row to the table above.
