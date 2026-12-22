# Themes on Phoenix: how Cinder could support Vencord-style themes (static research)

Build: Discord Phoenix 2.0.101321 (x64). Read from `_ref/phoenix-2.0.101321/Discord.exe`. Every
function head below was checked to be byte-identical in `sandbox-phx/Discord.exe` (the patched
copy, which only adds the `.vpload` section). Nothing here was run live.

Confidence: [H] read directly from code or data, [M] strong inference, [L] guess that needs a live
check. "Head" = the first 16 bytes at the RVA. A head **verifies** a function on this build; it
does not **locate** one. For example `0x9685de0`, `0x9685f50` and `0x9684f80` (three `try_global`
monomorphs) share the same head. Locating is done by the anchors in section 5.4.

## TL;DR

- Phoenix colours come from one table per theme: **752 packed `u32` colours (`0xRRGGBBAA`)**,
  indexed by the **alphabetical position of the token name** (`background-base-lower` = 26,
  `text-default` = 685, ...). The four built-in themes (dark, light, midnight, darker) are
  parsed at first use from a JSON file embedded in the exe, in Phoenix's own "Mana theme" format,
  into a lazy static in `.data` (writable). [H]
- The active theme is the GPUI global `mana_gpui::theme::ManaTheme` (0xC0 bytes). Its field
  `+0x10/+0x18` is a handle to the live colour table. Every theme change goes through one
  resolver, `0x9570220`, which produces that handle. [H]
- UI code reads `cx.theme()` (`0x9570d30`, 5234 call sites) and converts `tokens[i]` to `Hsla`
  (`0xd907623`, 2621 call sites) **while rendering**. So an in-place write to the table shows on
  the next re-render. A small set of derived values is cached and needs a rebuild. [H]/[M]
- Phoenix's own custom theme (`desktop.appearance.custom_theme`) takes 1 to 5 arbitrary hex
  colours plus a gradient angle and an intensity. It only tints (gradient background + mix into
  the base). It cannot set individual tokens. [H]
- **Most promising approach:** hook the resolver `0x9570220` (post-call) and write the theme's
  overrides into whatever colour table it returns. Also patch the four built-in tables once.
  Theme switches, gradients, saturation and contrast all re-run the resolver, so overrides
  re-apply themselves. For a live apply, patch the current table in place on the UI thread,
  rebuild the cached derived styles (`0x95b9940`) and request an app-wide refresh
  (`0x9b8b9f0` / `0xd4b1a80`). The theme file maps `--token-name` straight to the token index;
  legacy Vencord names go through a small alias table.

---

## 1. Phoenix's own theme support

### 1.1 Built-in themes are a JSON file in Phoenix's "Mana theme" format [H]

- Blob at **RVA 0x15cb6fd0**, length **0x3693e**, starts `{\n  "name": "Mana",`. Header fields:
  `name`, `author` ("Discord"), `url` ("discord_common/js/packages/tokens"),
  `generated` ("mana-gpui/tools/gen_tokens.py; do not edit"), `themes`.
- `themes` has four entries: `Dark/dark`, `Light/light`, `Midnight/midnight` (mode dark) and
  `Darker/darker` (mode dark). Each entry has:
  - `colors`: 752 entries of `"token-name": "#rrggbbaa"`;
  - `shadows`: 16 entries, each a list of layers `{x, y, blur, spread, hsla:[h,s,l,a]}`;
  - `high_contrast`: 205 colour overrides.
- Parser chain:
  - `0xc054280` is the lazy-init closure. It calls `0xc05289f(out, blob, 0x3693e)`, then builds
    the four 0xc28-byte theme definitions with `0xd907284`. It panics with
    "built-in theme file parses".
  - `0xc05289f` parses the file. It is anchored by "no \`themes\` array".
  - `0xc05341a` parses one entry. It reads the fields `name`, `base`, `id`, `mode`, `light`,
    `colors`, `shadows` and `high_contrast` (string refs at 0xc0534a2..0xc053a6f).
- **The format supports partial themes.** An entry may carry `"base": "<dark|light|midnight|darker>"`
  and override only some colours. Error strings: ": unknown base \`...\` (dark, light, midnight,
  darker)" and "... is not a #rgb[a] / #rrggbb[aa] colour".
- That parser is only ever fed the built-in blob. `0xc05289f` has one caller. There is no file or
  setting that loads a user theme. [H for one caller; M that no other loader exists.]

### 1.2 Settings keys and the values they accept

**Where the values live.** Phoenix keeps its prefs in JSON files whose values are strings.
- Files: `device_prefs.json`, `roaming_prefs.json`, `account_prefs.json`. There is also a SQLite
  table `prefs (k TEXT PRIMARY KEY, v BLOB)`. [M]
- Log string: "prefs: dropped a value that isn't a string". [M]
- Which file holds `desktop.appearance.*` is not pinned. [L]
- Readers: load `0x801b38e`, first-frame `0x805b2cc` ("appearance: first frame's theme",
  "appearance: theme pinned by --theme"), save `0x7f481c0` ("appearance: theme now",
  "appearance prefs").

| Key | Value | Evidence |
|---|---|---|
| `desktop.appearance.theme` | `dark`, `light`, `midnight` or `darker` (built-in id 0..3). Anything else maps to 0xff and is ignored. | `0xd907ce4` compares against the name table at 0x16372038, used by `0x801b4da`. [H] Raw string vs JSON-quoted: [M] raw. |
| `desktop.appearance.gradient_preset` | Decimal `u8` preset id (table below). | `0xab719e` is `u8::from_str`. `0xd9080fd(id)` looks the id up in the preset table (lea to 0x16337f08, loop starts at +0x68, so entries at 0x16337f70: 0x9c0 / 0x68 = 24 entries, id at +0x20, ids 0..23 in non-sorted order). [H] |
| `desktop.appearance.custom_theme` | JSON `CustomTheme` (format below). | serde names "CustomTheme" "colors" "gradient_angle" "base_mix" at 0x14bc9ee8; visitor `0x7cb4154`. [H] |
| `desktop.appearance.saved_custom_theme` | Saved copy of a custom theme. | `0x8147b20` (saved_themes.rs:29). [M] |
| `desktop.appearance.mode_themes` | JSON `ModeThemes {light, dark, light_pick, dark_pick}`. | `0x7cb411c`. Field types not pinned. [M] |
| `desktop.appearance.follow_system`, `.same_as_device` | `"true"` / other. | Compared with "true" at `0x801b41c` / `0x801b609`. [M] |
| `desktop.appearance.local_theme`, `sync_theme` | Local vs synced theme. | Field names next to the custom_theme key. [L] |

**Serde `ClientTheme`.** There is also a struct `ClientTheme {theme, gradient_preset_id, custom}`
(`0x7cb418c`). It is likely the synced/shared form. [M]

**`CustomTheme` format.** Validated by `0xa50e9d0`. [H]

```json
{"colors": ["#5865f2", "#eb459e"], "gradient_angle": 90, "base_mix": 50}
```

- `colors`: 1 to 5 strings. Each is trimmed, a leading `#` is optional, and it must be exactly 6
  hex digits (no alpha).
- `gradient_angle`: i32 in 0..=360.
- `base_mix`: i32 in 0..=100 (the "Color Intensity" slider).
- Error codes from `0xa50e9d0`: 0 = no colours, 1 = more than 5, 2 = bad hex, 3 = bad angle,
  4 = bad mix.

**Gradient presets.** Each preset is a list of stops (`u32` RGBA, `f32` percent). For example,
mint_apple = `#56b69f` 6.15%, `#63bc61` 48.7%, `#9eca67` 93.07%. [H]

| id | name | id | name | id | name |
|---|---|---|---|---|---|
| 0 | mint_apple | 8 | sunset | 16 | easter_egg ("Memory Lane") |
| 1 | citrus_sherbert | 9 | chroma_glow | 17 | retro_storm |
| 2 | retro_raincloud | 10 | forest | 18 | neon_nights |
| 3 | hanami | 11 | crimson_moon | 19 | sepia |
| 4 | sunrise | 12 | midnight_blurple | 20 | strawberry_lemonade |
| 5 | cotton_candy | 13 | mars | 21 | aurora |
| 6 | lofi_vibes | 14 | dusk | 22 | blurple_twilight |
| 7 | desert_khaki | 15 | under_the_sea | 23 | hexagon |

### 1.3 Is there a built-in custom path that takes arbitrary colours?

Yes, but only the Nitro "client theme" gradient.
- **Load path** in `0x801b38e`:
  1. The preset path runs `0xd9080fd` then `0xd908046`.
  2. The custom path runs serde (`0x801f437`) then `0x83876c7`. `0x83876c7` clamps the angle to
     0..360 and the mix to 0..100, then calls `0xd908126(out, colors, n, angle_f32, mix, mode)`.
  3. Both produce the same 0x60-byte `GradientSpec`, followed by a tag byte (2 = none). That
     block is `ManaTheme+0x40..+0xa7`. [H]
- **What it changes.** The resolver mixes the gradient into the base theme
  (`0x941a080`, palette.rs). `gradient_theme.rs` draws the background
  (`mana_gpui::gradient_theme::GradientBackground` / `SurfaceFill`). [M]
- **What it cannot do.** There is no per-token control. Text colours, accents and so on are not
  settable this way.
- **Nitro gating.** None is visible on the read path (`0x801b38e` -> `0x83876c7`). The editor UI
  has an upsell ("Get Nitro", `CUSTOM_THEME_APPLY_DISABLED_TOOLTIP`). Whether the read path is
  gated elsewhere at runtime is [L]. A synced setting (`sync_theme`,
  `appearance.client_theme_settings.*` in the user settings proto) could push a Nitro-only value
  to Discord's servers. Cinder should only ever write the **local** key.
- **How Cinder could drive it.** Write `desktop.appearance.custom_theme` while Discord is closed
  (simple, needs a restart). Or, in-process, build the `GradientSpec` and call the gradient
  setter. That is not worth it: it only gives a tint.

### 1.4 `--theme` command line flag [M]

- The CLI usage string lists `--theme`. `0x805b2cc` logs "appearance: theme pinned by --theme".
- It is most likely `--theme <dark|light|midnight|darker>`, pinning a built-in for the session.
- It is a cheap way to force a base theme without touching prefs. Not needed for the design.

---

## 2. Where the active theme lives at runtime

### 2.1 `cx.theme()` = `0x9570d30` [H]

- Signature: `(app: *App) -> *const ManaTheme`. 5234 callers. Location theme.rs:372.
- Head `56 57 53 48 81 ec 80 00 00 00 48 89 ce e8 0e 52`.

The lookup order matters, because "edit the global" alone misses the first two:

1. **`mana_gpui::theme_mix::Scopes`**, a global (`try_global` monomorph `0x9685f50`, TypeId
   0x1526bb88). It holds a stack (Vec) of 0x180-byte scopes. If non-empty, the theme at the
   start of the last scope is returned. These are theme mixes for sub-trees (profile themes,
   previews). [M]
2. **`mana_gpui::window_theme::Owners`**, a global (`0x9684f80`, TypeId 0x1526bb48). It holds
   per-window themes, keyed by the current window from a TLS slot. The Vec has 0xc8-byte entries;
   the theme is at entry+0, and tag 2 means none. These are used for previews and popouts. [M]
3. **The global**: `cx.global::<ManaTheme>()` = `0x968e800`. It panics "no state of type
   mana_gpui::theme::ManaTheme exists".

**Reaching it from Cinder.** Cinder's settings dispatcher hook already does
`app = *(void**)cx`. The Appearance theme section builder does exactly this
(`0xda0c837`: `r12 = [rdx]; call 0x9570d30`). So `0x9570d30(app)` is the right call. [H]

### 2.2 GPUI global plumbing for `ManaTheme` [H]

- **Globals map.** App `+0x4c0` ctrl, `+0x4c8` mask, `+0x4d8` items, `+0x4e0` hasher.
  Buckets are 0x20 bytes `{TypeId(16), Box<dyn Any> data, vtable}`.
- **ManaTheme TypeId:** 16 bytes at RVA 0x1526bf18 =
  `af a0 35 d5 db 1a 73 3b 6d f9 d7 49 33 d2 e3 82`.
- **Box vtable:** 0x1526bf28 = `{drop 0x96c3850, size 0xc0, align 8, type_id 0x99130c0}`.
  **The size of ManaTheme is 0xC0.**
- **`set_global::<ManaTheme>` = `0x9681d50(app, *const ManaTheme)`.** 9 callers.
  1. Pushes `Effect{tag 3 = NotifyGlobalObservers, TypeId}` via `0x9b86100`.
  2. Boxes 0xc0 bytes and inserts them via `0x9b45690`.
  3. Drops the old box.
- **`try_global::<ManaTheme>` = `0x9685de0`.** 21 callers.

### 2.3 `ManaTheme` layout (0xC0)

| Offset | Field | Conf. |
|---|---|---|
| +0x00 u64 tag, +0x08 ptr | **Base theme definition.** tag 0 = `&'static ThemeDef` (built-in), tag 1 = `Arc<ThemeDef>` (data at ptr+0x10). Value 2 at +0x00 is the `Option::None` niche used by the window registry. | [H] |
| +0x10 u64 tag, +0x18 ptr | **Live colour table handle.** tag 0 = ptr *is* the table; tag 1 = `Arc<ThemeDef>`, table at ptr+0x70 (0x10 ArcInner + 0x60 header); tag 2 = `Arc<Tokens>`, table at ptr+0x10. This exact dispatch is inlined at every reader (e.g. 0x664aab, 0x7616140, 0x95b9b3e). | [H] |
| +0x20 tag (-1 = None), +0x28 ptr | Optional second table handle (same tag scheme). Purpose unknown: high contrast or pre-mix base. | [L] |
| +0x30, +0x38 | Resolver input/output (gradient palette data). The 0x30 bytes at +0x10..+0x3f are rewritten by the resolver. | [M] |
| +0x40..+0x9f, tag byte +0xa0 (2 = None), +0xa1..+0xa7 | `Option<GradientSpec>` (preset or custom theme). Accessor `0x9570980` returns `+0x40` or null. | [H] |
| +0xa8 f32 | Accessibility value (likely saturation; 1.0 = none). Setter `0x9570180`. Read by the palette builder, which compares it with 1.0. | [M] |
| +0xac u32, +0xb0 u16, +0xb2 u8 | Packed value. Setter `0x95706d0`. | [L] |
| +0xb3, +0xb4, +0xb5, +0xb6 | Bool flags. Setters: +0xb3 by `0x940b5a0` (gradient side), +0xb4 by `0x9570c40`, +0xb5 by `0x9570920`, +0xb6 by `0x9570710`. +0xb5 and the +0xb2 bit force a derived palette (contrast-like). | [M] |
| +0xb8 u8 | Copied around with the theme. | [L] |

**Setters.** All eight setters share theme.rs:133 and have the same shape:
- They are `0x9405ee0`, `0x9406c60`, `0x9407880`, `0x9408500`, `0x9409120`, `0x9409d40`,
  `0x940a980` and `0x940b5a0`.
- Each one copies the theme, changes one field, then calls
  `resolve 0x9570220` -> `set_global 0x9681d50` -> `0x95b9940` (rebuild derived styles) ->
  `0x95ae9d0` (window_theme.rs:350, re-resolves per-window themes) -> `0xd4b1a80`
  ("mana-gpui: app-wide redraw").

**Public wrappers.**
- `0x9570d10(builtin_id u8, app)` sets the base to `&BUILTIN[id]`; it tail-calls `0x9405ee0`.
- `0x9570960` tail-calls `0x9409d40`.
- `0x9570c40`, `0x9570920` and `0x9570710` early-out when the value is unchanged. The inner
  functions do not.
- At boot, `0x8073eb0` (prefs.rs:753) applies the accessibility prefs through these wrappers.

### 2.4 Colour tables [H]

- **Format.** One table is `[u32; 752]`. Each entry is `0xRRGGBBAA`.
  - **Writer:** `0xd90fe1b(table, name, len)` returns `&mut u32` by matching the name. Its arms
    are sorted. 443 arms were decoded automatically, and every one returns
    `table + 4 * sorted_index(name)`. The caller then does `mov [rax], edi` with the parsed
    colour.
  - **Packer:** `0xd90783f` (Hsla -> u32, `r<<24 | g<<16 | b<<8 | a`).
  - **Reader:** `0xd907623(out *Hsla, u32)` (u32 -> Hsla, 2621 callers).
- **Index = position of the token name in alphabetical order.** That is the same order as the
  JSON `colors` keys, which are already sorted.
  - The writer decode covers 443 match arms (index range up to 443). The upper half is confirmed
    from the reader side: code loads `dword [tokens+0xab4]` (685, text-default) and
    `[tokens+0x620]` (392, icon-status-online) where those colours are expected.
  - Name tables: two arrays of 752 `&str` at **0x11cffeb0** and **0x14e117b8**, in index order
    (first `activity-timebar-progress-background`, last `white`).
  - The names also appear concatenated at 0x1636ce58, which is used by the parser.
- **`ThemeDef` (0xc28 bytes)**, built by `0xd907b01`:
  - +0x00 (0x18): name;
  - +0x18: id `SharedString`;
  - +0x30 (Vec): shadows;
  - +0x48 (Vec): high_contrast;
  - **+0x60: the 752-entry table** (0xbc0 bytes), then one more u32;
  - +0xc24: built-in id byte (0 dark, 1 light, 2 midnight, 3 darker).
  - These are 2.0.101321's numbers. From 2.0.102086 on there are 764 colours, so a ThemeDef is 0xc58
    bytes with the id at +0xc54. The patcher reads the id's place from the build (field
    `theme_def_id`, `_win_themes` in phxpatch.py).
- **Built-ins.** `BUILTIN: [ThemeDef; 4]` is a lazy static at **RVA 0x1c725e58** in `.data`
  (RW).
  - Accessor: `builtin_theme(id) = 0xc0555f3` returns `0x1c725e58 + id*0xc28`. It runs the lazy
    init if needed; the Once word is at 0x1c728ef8.
  - Cinder must go through `0xc0555f3`, never the raw address, so that the init has run.
- **When the live table is the static one.** The palette builder `0x95ba520` returns the base
  handle unchanged, so the live table is `BUILTIN[id]+0x60` itself (tag 0), when all of these
  hold:
  - no contrast flag;
  - saturation >= 1.0;
  - no flag bit;
  - no gradient (the resolver takes a different branch when `+0x30` is set).
- **Otherwise it is a cached heap copy.** It goes through a Mutex-guarded palette cache
  (`0x941a670` / `0x941a080`, palette.rs:292/299, statics around 0x1c6dfee0) and comes back as an
  `Arc` table (tag 1/2). So a default user (no Nitro gradient, no accessibility tweaks) renders
  straight from the static table. [H] for the branch, [M] for which pref sets which flag.

### 2.5 Token names Cinder will care about (dark default values)

Total 752. Groups: control 105, mobile 51, badge 43, text 43, quest 42, background 32, chart 28,
icon 23, interactive 15, input 11, border 10, chat 14, ...

| Token | idx | Dark | Token | idx | Dark |
|---|---|---|---|---|---|
| app-frame-background | 19 | #25262a | text-default | 685 | #f3f3f4 |
| background-base-low | 25 | #36373e | text-muted | 692 | #abacb2 |
| background-base-lower | 26 | #323339 | text-strong | 699 | #ffffff |
| background-base-lowest | 27 | #2c2d32 | text-subtle | 700 | #c5c6ca |
| background-brand | 28 | #5865f2 | text-link | 691 | #76aff6 |
| background-mod-muted / normal / strong / subtle | 41 / 42 / 43 / 44 | | text-brand | 661 | #94a8ff |
| background-secondary-alt | 47 | | text-feedback-critical / info / positive / warning | 686 / 687 / 688 / 689 | |
| background-surface-high / higher / highest | 48 / 49 / 50 | #393a41 / #3c3d45 / #3f4048 | interactive-text-active / default / hover | 427 / 428 / 429 | |
| border-subtle / normal / strong / muted / focus | 109 / 107 / 108 / 106 / 105 | | interactive-icon-active / default / hover | 423 / 424 / 425 | |
| chat-background | 157 | #323339 | interactive-background-hover / selected / active | 421 / 422 / 419 | |
| chat-input-background | 164 | | interactive-muted | 426 | #4f505a |
| channels-default | 127 | #999aa1 | icon-default / muted / strong | 378 / 386 / 393 | |
| channeltextarea-background | 128 | #393a41 | message-background-hover | 440 | |
| input-background-default | 404 | | message-mentioned-background-default | 443 | |
| modal-background | 497 | #393a41 | scrollbar-thin-thumb / track | 613 / 614 | #767780 |
| control-brand-foreground | 217 | #8ca0fd | status-danger / online / warning | 628 / 629 / 634 | |

These indices hold for 2.0.101321 only. The patcher must regenerate them for every build
(section 5.4).

---

## 3. Changing colours at runtime and forcing a repaint

**Safe write.** Write `u32` values into the live table on Phoenix's UI thread. [H] for
mechanics, [M] for safety.
- The table is plain data, either `.data` or heap.
- A 4-byte aligned store never tears.
- Nothing hashes or validates the table.
- Get the pointer with `t = 0x9570d30(app)`, then pick the table by tag:

  ```c
  tag = *(u64*)(t+0x10); p = *(u8**)(t+0x18);
  tokens = tag == 0 ? p : tag == 1 ? p + 0x70 : p + 0x10;
  ```

- Wrap writes in SEH and check `VirtualQuery` for a writable page. A tag-0 pointer is expected
  to point into `.data` but nothing guarantees it.

**Repaint.** It has three parts.
1. **Re-render views.** Request an app-wide refresh:
   - `App::refresh_windows` = `0x9b8b9f0(app)`. It pushes `Effect` tag 2 (RefreshWindows) into
     `App.pending_effects` (+0x120..+0x138). [H]
   - Or call Phoenix's own wrapper `0xd4b1a80(reason u8 = 0, app, &Location)` ("mana-gpui:
     app-wide redraw", 29 callers), which is what the setters do.
   - The effect is flushed at the end of the current App update. Called from inside a render
     (Cinder's dispatcher hook), it is flushed after the frame. Called from elsewhere, follow it
     with the existing `0x405` post so a frame runs.
   - The `0x405` post alone only forces a draw. Whether GPUI's cached views re-render on it is
     unproven. Do not rely on `0x405` alone. [L]
2. **Rebuild cached derived styles.** Call `0x95b9940(app)` after patching, as the setters do.
   - It re-reads about 17 tokens into `Hsla`, the font families "gg sans" / "gg sans mono" and
     the shadow layers. These are cached outside the table and are otherwise only rebuilt on a
     theme change.
   - It is safe to call on the UI thread with no theme borrow outstanding. [M]
3. **Per-window themes.** Optionally call `0x95ae9d0` (window_theme.rs:350) so they are
   re-resolved. [M]

**Calling the setters.** The heavier alternative is to call an inner setter with the current
value, e.g. `0x940a980(app, &theme->b4)`. That runs the full pipeline: resolve -> set_global ->
derived -> windows -> redraw. But every setter first consults a TLS "current window" slot
(`+0x21f8`). Inside a window render it updates that window's theme instead of the global.
Calling from a render is therefore not equivalent. Use it only from a top-level UI-thread point
(not from inside a frame). [M]/[L]

**Persistence across theme switches.**
- An in-place patch survives as long as the patched table is the live one. It is lost when the
  theme is re-resolved into a different table: another base, a gradient, saturation or contrast,
  or a per-window theme.
- The resolver `0x9570220(out: *[u64;6], theme: *const ManaTheme) -> out` (21 callers, all
  theme setters and window-theme sync) is the single choke point. A post-call hook that patches
  the table behind `out[0]/out[1]` re-applies the overrides on every switch. [H] that all setters
  and `0x95ae9d0` call it.
- Patch the four `BUILTIN` tables once too. That covers tag-0 themes, and it makes previews of
  built-in themes (theme picker swatches) show the overrides.

---

## 4. Read each frame or cached?

**Read at render time** [H]:
- `cx.theme()` is called per element build (5234 sites, no memoisation in the function).
- Token -> Hsla is converted at each use (`0xd907623`, 2621 sites).
- Some views keep a clone of the table handle (`0x1c6f7d` clones `theme+0x10..+0x3f`). That is
  the same `Arc`, so in-place writes are visible to them too.

**Cached**:
1. The derived style state built by `0x95b9940` on each theme set. [M]
2. Derived palettes in the palette cache (palette.rs). These are the tables themselves; patching
   them in place is fine. [M]
3. GPUI's per-view caching between frames, until a refresh. [M]
4. Possibly Phoenix's own message-row snapshots ("row snapshot", `row_body::Lowered`). These are
   repainted only when invalidated. [L]

---

## 5. Proposed design for Cinder themes

### 5.1 Theme file format

Store theme files in `%LOCALAPPDATA%\Cinder\themes\`, with an enabled list in Cinder settings.
Accept two forms and compile both to `overrides[base_id] = [(token_index, 0xRRGGBBAA)]`.

**(a) Mana JSON, Phoenix's own format (preferred, exact).** The fields are the ones Phoenix's
parser already understands, so a later version could feed the file to `0xc05289f` itself.

```json
{
  "name": "Catppuccin Mocha", "author": "...",
  "themes": [
    { "name": "Mocha", "id": "mocha", "base": "dark",
      "colors": { "background-base-lower": "#1e1e2e", "text-default": "#cdd6f4", "text-muted": "#a6adc8" } }
  ]
}
```

- Colours may be `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
- `base` selects which built-ins it applies to. `dark` also applies to darker and midnight
  unless they are listed separately.

**(b) Vencord-ish CSS subset (compatibility).**
- Parse only the custom-property declarations `--name: <color>;` inside:
  - `:root` / `.theme-dark` / `.theme-darker` / `.theme-midnight` / `.visual-refresh`
    (the dark bases);
  - `.theme-light` (the light base).
- Colours: hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`, and `var(--x)` when `--x` is declared in the
  same file.
- Everything else (selectors, `@import`, layout rules) is ignored and listed in a "not supported
  on Phoenix" note in the Themes page.
- Name resolution:
  1. `--<token>` where `<token>` is one of the 752 names -> that index.
  2. Otherwise the alias table below. One alias may fan out to several tokens.
  3. Otherwise "unknown variable".

Alias table for legacy Vencord/BetterDiscord names. **All [L]: check visually.**

| CSS variable | Phoenix tokens |
|---|---|
| `--background-primary` | chat-background, background-base-lower, chat-background-default |
| `--background-secondary` | background-base-lowest, channel-background-default |
| `--background-secondary-alt` | background-secondary-alt (direct), background-base-low |
| `--background-tertiary` | app-frame-background, background-base-lowest |
| `--background-floating` | background-surface-higher, modal-background |
| `--background-modifier-hover` / `-selected` / `-active` | interactive-background-hover / -selected / -active, background-mod-subtle / -normal |
| `--text-normal` | text-default |
| `--header-primary` / `--header-secondary` | text-strong / text-subtle |
| `--interactive-normal` / `-hover` / `-active` | interactive-text-default / -hover / -active (+ interactive-icon-*) |
| `--channels-default`, `--text-muted`, `--text-link`, `--interactive-muted`, `--channeltextarea-background`, `--modal-background`, `--scrollbar-thin-thumb` | direct |
| `--brand-experiment`, `--brand-500` | background-brand, text-brand, icon-brand, control-brand-foreground |
| `--input-background` | input-background-default |
| `--text-positive` / `--text-danger` / `--text-warning` | text-feedback-positive / -critical / -warning |

Cinder's settings can also offer Phoenix's own gradient (1.2) as a "tint" option. That is
separate from overrides.

### 5.2 Hooks and calls (runtime)

1. **Hook `theme_resolve` (`0x9570220`), post-call.** Cold path; it only runs on theme changes.
   1. Call the original.
   2. Find the base id: `base = theme+0x00/+0x08`, tag 0 -> `ThemeDef*`, tag 1 -> `ptr+0x10`;
      the id is `ThemeDef+0xc24`.
   3. Write `overrides[id]` into the table behind `out[0]/out[1]`. Use the same tag dispatch,
      giving `tokens`.
   4. For tables of tag 1 or 2, bump the Arc strong count once. Keep `(table, [(idx, old)])` so
      that a revert or a theme edit can restore safely, without touching freed memory. This
      leaks about 3 KB per distinct palette, which is fine.
   5. Leave `out[2]/out[3]` alone until their purpose is known. [L]
2. **First resolve.** Also patch `BUILTIN[0..3]` through `builtin_theme(id)` (`0xc0555f3`). Keep
   a byte backup of the four 0xbc0-byte tables for revert.
   - Mana init (`0x97bd4e0`) runs the first resolve, so the startup theme already has the
     overrides. No extra call is needed.
3. **Live apply** (toggling a theme or editing a file), on the UI thread with `app`. The easy
   place is Cinder's settings dispatcher hook, because the toggle lives on Cinder's Themes page.
   1. Recompute the overrides.
   2. Restore the old values in BUILTIN and in the pinned tables, then write the new ones.
   3. Patch `0x9570d30(app)`'s current table.
   4. Call `0x95b9940(app)`.
   5. Call `0x9b8b9f0(app)` (refresh_windows), or `0xd4b1a80(0, app, &kLoc)`.
   6. Post 0x405 if not inside a frame.
4. **Keep `app`.** Optionally, a cold hook on `set_global::<ManaTheme>` (`0x9681d50`, rcx = App*)
   captures `app` at mana init. That gives Cinder an App* before the settings page is ever
   opened. App* is stable for the process lifetime. [M]
5. **Not recommended:** hooking `0x9570d30` itself. It is the hottest theme function (5234
   sites). Writing tables there would also run while callers hold `&ManaTheme`.

### 5.3 Why not the alternatives

- **Replace the global** (new ManaTheme with an `Arc<Tokens>` of our own). That means
  constructing Rust Arcs and dropping the old theme correctly. It still misses Scopes and
  Owners, and the next setter overwrites it anyway.
- **Feed a Mana JSON to Phoenix's parser** (`0xc05289f` -> `0xd917515`) and install it as an
  `Arc<ThemeDef>` base (tag 1). This is elegant, and it is the "real" custom base theme. But the
  ABI is large: `Result<Vec<ParsedTheme 0x48>, String>`, closures, Arc layout. Keep it as a
  later step; the file format above is already compatible.
- **Only use Phoenix's custom theme.** Tint only, no per-token control (1.3).

### 5.4 What the patcher must locate

Each anchor below was run with `phxpatch.Image` on `sandbox-phx/Discord.exe` (`strings()` plus
`refs()`, `_location_funcs`, `find_pattern`, and caller/callee filters) and gave exactly one
result. Every head in this document (appendix included) was compared on both
`_ref/phoenix-2.0.101321/Discord.exe` and `sandbox-phx/Discord.exe`: all 38 match.

| Symbol | 2.0.101321 | Head (16 bytes) | Anchor (Image-friendly) | Conf. |
|---|---|---|---|---|
| `theme_current` | 0x9570d30 | `56 57 53 48 81 ec 80 00 00 00 48 89 ce e8 0e 52` | `_location_funcs(theme.rs, 372)`, unique | [H] |
| `theme_global` (`global::<ManaTheme>`) | 0x968e800 | `41 57 41 56 41 55 41 54 56 57 53 48 81 ec 80 00` | only function with a `lea` to "mana_gpui::theme::ManaTheme" | [H] |
| theme setters (8) | 0x9405ee0 .. 0x940b5a0 | see appendix | `_location_funcs(theme.rs, 133)`: exactly 8 | [H] |
| `theme_resolve` | 0x9570220 | `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 48` | of the 13 callees common to all 8 setters, the only one that calls a palette.rs:292 function (`0x941a080`) | [H] |
| `theme_set_global` | 0x9681d50 | `55 56 57 48 81 ec a0 00 00 00 48 8d ac 24 80 00` | of the 13 common setter callees, the only one with a `mov ..., 0xc0` that also calls the globals insert `0x9b45690` | [H] |
| `theme_rebuild_derived` | 0x95b9940 | `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 78` | only function with a `lea` to "shadow-lowshadow-low-hover" (also a common setter callee) | [H] |
| `theme_app_redraw` | 0xd4b1a80 | `56 57 53 48 81 ec 80 00 00 00 4c 89 c7 48 89 d6` | `lea` to "mana-gpui: app-wide redraw", unique | [H] |
| `app_refresh_windows` | 0x9b8b9f0 | `55 56 48 83 ec 68 48 8d 6c 24 60 48 c7 45 00 fe` | the only callee of `theme_app_redraw` with exactly 1 caller (others have 3 to 12138) | [M] (identity), [H] (anchor) |
| `theme_window_sync` | 0x95ae9d0 | `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 48` | `_location_funcs(window_theme.rs, 350)`, unique | [H] |
| `builtin_theme` | 0xc0555f3 | `53 48 83 ec 20 89 cb 8b 05 f8 38 6d 10 85 c0 75` | pattern `53 48 83 ec 20 89 cb 8b 05 ?? ?? ?? ?? 85 c0 75 ?? 0f b6 c3 48 69 c8 28 0c 00 00 48 8d 05`, unique; also the `call` in `0x9570d10` | [H] |
| `theme_set_builtin` | 0x9570d10 | `56 48 83 ec 20 48 89 d6 e8 d6 48 ae 02 48 89 f1` | leaf pattern `56 48 83 ec 20 48 89 d6 e8 ?? ?? ?? ?? 48 89 f1 31 d2 49 89 c0 48 83 c4 20 5e e9`, unique | [H] |
| token names + defaults | blob 0x15cb6fd0, len 0x3693e | `{\n  "name": "Man` | the only `lea` to the blob is in the function with "built-in theme file parses" (`0xc054280`); length is its `mov r8d, imm32`. Or walk back from `"generated": "mana-gpui/tools/gen_tokens.py` (0x15cb702b) to `{`. | [H] |
| ThemeDef constants | 0xc28 size, +0x60 table, +0xc24 id | n/a | `imul ..., 0xc28` in `builtin_theme`; `rep movsb` of 0xbc4 from `+0x60` in `0xd907b01` | [H] |

**Patcher output.** Emit `theme_*` into `vp-symbols.json` and the 752 sorted names into
`vp-tokens.json` (the index is the position). The runtime then maps names per build. Keep all
`theme_*` symbols in `OPTIONAL_SYMBOLS` so that a miss turns themes off instead of failing the
build.

### 5.5 Risks

- **Token renames.** Discord's token set changes between builds (new tokens shift indices). The
  per-build name list removes the index risk, but renamed or deleted tokens silently stop
  applying. Log unknown names per theme.
- **Tables we do not see.**
  - Scoped mixes (`theme_mix::Scopes`, e.g. "Apply theme to other users' profiles") may compute
    tables without going through `0x9570220`. Those regions would keep profile colours. That is
    arguably correct, but a theme won't cover them. [L]
  - `out[2]/out[3]` (theme +0x20/+0x28) is unexplained. [L]
- **Hard-coded colours.** Discord code that uses literal `rgb(...)` instead of tokens (gradient
  presets, some illustrations, Rive animations) is not themable this way.
- **Partial repaint.** Cached view snapshots may lag until the next invalidation if only `0x405`
  is used. Use refresh_windows. [L]
- **Threading and re-entrancy.**
  - Write tables only on the UI thread.
  - Never call the theme setters from inside a frame (the TLS window-context branch).
  - Never call `0x95b9940` while Phoenix itself is in the middle of a theme set (our resolve hook
    runs inside one: only patch tables there, call nothing).
- **Writable memory.** Assume tag-0 tables are in `.data`, but verify with `VirtualQuery` and SEH.
- **Gradient and mix interplay.** The overrides win over the Nitro gradient tint for overridden
  tokens. Tokens a theme does not set are still tinted. That is intended.
- **Revert with derived palettes.** Once BUILTIN is patched, palettes in the palette cache
  (gradient, saturation, contrast) are computed from the patched base. The "old" values Cinder
  saves for those tables are then not Discord's originals, and the cache cannot be flushed from
  outside. So turning a theme off or editing it while such a setting is active may leave stale
  colours until restart. [L]
- **Detection.** None new. All of this runs inside vpcore.dll and touches no network path.

### 5.6 Runtime checks for the first live session

1. Log `0x9570d30(app)+0x10` tag and table pointer with the default dark theme. Expect tag 0 and
   `== builtin_theme(0)+0x60`.
2. Write `text-default` (685) to a loud colour. Confirm that chat text changes after
   `0x9b8b9f0` + 0x405. Then try 0x405 alone, to settle section 3.
3. Switch theme in Appearance (dark -> light -> dark). Confirm the resolver hook re-applies the
   overrides.
4. Enable a gradient preset (Nitro account, or by writing `desktop.appearance.gradient_preset`
   while closed). Confirm the tag becomes 1/2 and the overrides still apply.
5. Open a user profile with a profile theme. See whether `Scopes` tables bypass the hook.
6. With a gradient active, turn a theme off. Check whether derived-palette colours revert or stay
   stale until restart (5.5).

---

## Appendix: functions and data (2.0.101321)

| RVA | Head (16 bytes) | Callers | What | Conf. |
|---|---|---|---|---|
| 0x9570d30 | 56 57 53 48 81 ec 80 00 00 00 48 89 ce e8 0e 52 | 5234 | `cx.theme()` (Scopes -> Owners -> global) | H |
| 0x968e800 | 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 80 00 | 8 | `global::<ManaTheme>` (panics if absent) | H |
| 0x9685de0 | 41 57 41 56 41 55 41 54 56 57 55 53 48 83 ec 78 | 21 | `try_global::<ManaTheme>` | H |
| 0x9685f50 | 41 57 41 56 41 55 41 54 56 57 55 53 48 83 ec 78 | 4 | `try_global::<theme_mix::Scopes>` | M |
| 0x9684f80 | 41 57 41 56 41 55 41 54 56 57 55 53 48 83 ec 78 | 19 | `try_global::<window_theme::Owners>` | M |
| 0x9681d50 | 55 56 57 48 81 ec a0 00 00 00 48 8d ac 24 80 00 | 9 | `set_global::<ManaTheme>` | H |
| 0x9570220 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 48 | 21 | resolve theme -> live table handle (0x30 bytes) | H |
| 0x95ba520 | 55 41 57 41 56 56 57 53 48 81 ec 08 01 00 00 48 | 2 | palette builder (passthrough when no adjustments) | H |
| 0x941a080 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 98 | 1 | palette cache / gradient mix (palette.rs:292/299) | M |
| 0x95b9940 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 78 | 10 | rebuild theme-derived styles (fonts, shadows, ~17 colours) | M |
| 0x95ae9d0 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 48 | 8 | sync per-window themes (window_theme.rs:350) | M |
| 0xd4b1a80 | 56 57 53 48 81 ec 80 00 00 00 4c 89 c7 48 89 d6 | 29 | "mana-gpui: app-wide redraw" (reason, app, loc) | H |
| 0x9b8b9f0 | 55 56 48 83 ec 68 48 8d 6c 24 60 48 c7 45 00 fe | 1 | `App::refresh_windows` (push Effect 2) | M |
| 0x9405ee0 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec b8 | 0 (tail from 0x9570d10) | setter: base theme | H |
| 0x9409d40 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec a8 | 0 (tail from 0x9570960) | setter (base/theme variant) | M |
| 0x940a980 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec a8 | 1 | setter: flag +0xb4 (inner, no early-out) | H |
| 0x9570d10 | 56 48 83 ec 20 48 89 d6 e8 d6 48 ae 02 48 89 f1 | 3 | `set_builtin(id, app)` | H |
| 0x9570c40 | 56 53 48 83 ec 28 48 89 d6 89 cb 88 4c 24 27 48 | 1 | public setter +0xb4 (early-out if same) | H |
| 0x9570980 | 80 b9 a0 00 00 00 02 75 03 31 c0 c3 48 83 c1 40 | 1 | `theme.gradient() -> Option<&GradientSpec>` | H |
| 0xc0555f3 | 53 48 83 ec 20 89 cb 8b 05 f8 38 6d 10 85 c0 75 | 26 | `builtin_theme(id) -> &ThemeDef` (lazy) | H |
| 0xc054280 | 55 56 57 53 b8 68 61 00 00 e8 d2 32 e3 04 48 29 | 1 | built-in theme lazy init | H |
| 0xc05289f | 55 56 57 48 81 ec 10 01 00 00 48 8d ac 24 80 00 | 1 | parse Mana theme file | H |
| 0xc05341a | 55 41 57 41 56 41 55 41 54 56 57 53 b8 78 25 00 | 1 | parse one theme entry (name/base/id/mode/colors/...) | H |
| 0xd907284 | 55 41 57 41 56 41 55 41 54 56 57 53 b8 58 49 00 | 1 | build `[ThemeDef; 4]` | H |
| 0xd917515 | 56 57 53 48 81 ec 80 0c 00 00 48 89 cb 48 8b 02 | 1 | build one ThemeDef (themes.rs:230) | H |
| 0xd90fe1b | 56 57 53 48 83 ec 20 4c 89 c7 48 89 d3 48 89 ce | 3 | token name -> `&mut u32` slot | H |
| 0xd907ce4 | 41 56 56 57 53 48 83 ec 58 48 8d 74 24 48 48 89 | 21 | built-in name -> id (dark/light/midnight/darker) | H |
| 0xd907623 | 56 57 48 83 ec 78 44 0f 29 4c 24 60 44 0f 29 44 | 2621 | u32 RGBA -> Hsla | H |
| 0xd90783f | 41 57 41 56 56 57 55 53 48 83 ec 78 44 0f 29 4c | 125 | Hsla -> u32 RGBA | H |
| 0x9de89e0 | 48 89 c8 0f ca 66 0f 6e c2 66 0f ef c9 66 0f 60 | 72 | u32 -> Rgba (leaf) | M |
| 0x801b38e | 55 41 57 41 56 41 54 56 57 53 48 81 ec 90 02 00 | 2 | load appearance prefs | H |
| 0x805b2cc | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec f8 | 0 | first frame's theme (`--theme`) | M |
| 0x7f481c0 | 55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec d8 | 1 | "appearance: theme now" / save prefs | M |
| 0x8073eb0 | 55 56 57 53 48 81 ec 98 03 00 00 48 8d ac 24 80 | 16 | apply accessibility prefs to theme (prefs.rs:753) | M |
| 0xa50e9d0 | 41 57 41 56 41 55 41 54 56 57 55 53 48 83 ec 28 | 3 | validate CustomTheme | H |
| 0x83876c7 | 55 41 57 41 56 41 55 41 54 56 57 53 48 83 ec 58 | 6 | CustomTheme -> GradientSpec | H |
| 0xd9080fd | 4c 8d 05 04 fe a2 08 ba c0 09 00 00 48 85 d2 74 | 18 | gradient preset by id | H |
| 0x97bd4e0 | 55 41 57 41 56 41 55 41 54 56 57 53 b8 08 28 00 | 1 | mana_gpui init (first ManaTheme) | M |

| Data RVA | What |
|---|---|
| 0x1526bf18 | ManaTheme TypeId `af a0 35 d5 db 1a 73 3b 6d f9 d7 49 33 d2 e3 82` |
| 0x1526bf28 | ManaTheme Box vtable {0x96c3850, 0xc0, 8, 0x99130c0} |
| 0x1526e248 | "mana_gpui::theme::ManaTheme" |
| 0x1c725e58 | `BUILTIN: [ThemeDef; 4]` (.data, lazy; Once word 0x1c728ef8) |
| 0x15cb6fd0 | built-in Mana theme JSON (0x3693e bytes) |
| 0x11cffeb0, 0x14e117b8 | 752 `&str` token names in index order |
| 0x16372038 | built-in id -> name table (dark, light, midnight, darker) |
| 0x16337f70 | gradient presets, 24 x 0x68 (name &str at +0, id u32 at +0x20) |
