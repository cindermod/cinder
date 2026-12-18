# macOS (arm64) ABI of the UI, settings, text-paint and menu symbols

Companion to `patcher/mac_ui_symbols.py`, which finds these symbols in the Mach-O build. Every
address below is for Discord 2.0.101652 on macOS (`~/cinder-test/Discord.app`), as an RVA from the
`__TEXT` segment (image base `0x100000000`), the same convention as `vp-symbols.json`. The addresses
are only there to check the locator against. The runtime must take them from the symbol map,
never from this file.

Everything here comes from static analysis: disassembly of the call sites and of the functions
themselves. Nothing was run. Where a register's role is inferred from the Windows signature and not
seen in mac code, the entry says so.

## General rules (read first)

* **sret.** A result larger than 16 bytes is written through **x8**. Windows passes that pointer as
  the *first* argument (rcx) and shifts the rest. So a Windows `fn(out, a, b, c)` is
  `x8 = out, x0 = a, x1 = b, x2 = c` on the mac. Results of 16 bytes or less come back in x0:x1.
  The callee does not return the out pointer in x0 reliably (Windows code returns rax = out).
  Don't rely on it.
* **Floats** go in s0..s7 and take no x register (Windows counts xmm and integer slots together, so
  a float in the 3rd slot is xmm2 there and s0 here, with the integers moved up).
* **Stack arguments**: arm64 has 8 integer argument registers, so the Windows calls that put
  arguments 5..9 on the stack take them in x4..x7 here (e.g. `update_entity`'s env and vtable,
  `shaped_line_paint_runs`'s runs slice).
* **Branch islands.** `__text` is 237 MB, larger than the reach of BL (+-128 MB). Far calls go
  through 4-byte functions that are just `b target` (64751 of them). Hooking a function at its
  own address catches every caller, because islands branch to it. To count callers or follow a
  call, resolve islands first (`_Ctx.resolve` in the locator).
* **Moves.** The 0x88-byte Div is copied inline (`ldp/stp q` pairs plus `ldr/str x, [.., #0x80]`).
  Larger values go through `memcpy` with the size in w2 (`mov w2, #size; bl memcpy`).
* **SharedString** is 24 bytes, the same as on Windows: tag byte at +0 (0x18 = static &str,
  0x19 = Arc<str>, < 0x18 = inline length), ptr +8, len +0x10. **AnyElement** is 0x20 bytes. Element
  sizes are unchanged from Windows: Div 0x88, Switch 0x258 (inner part 0x1e8), Button 0x330,
  Select 0x470, SelectOption 0x138, TextInput 0x310, Entity handle 0x20.
* **Element arena.** `AnyElement::new::<T>` (every `*_into_any`) runs a TLS check, then
  `adrp x1, <T arena vtable>; add x1, ...; bl arena_alloc` (`0xa11becc`, 1660 callers), and
  stores `{arena ptr, ..., element vtable at +0x10}` to x8.

## Settings (runtime/core/settings_entry.cpp)

| symbol | mac RVA | ABI on mac | notes / Windows difference |
|---|---|---|---|
| `settings_sidebar` | 0x2fab08 | renders the sidebar; walks the category table | Same anchor as `native_anchors` ("sidebar.nitro.offer-badge"). |
| `settings_category_table` (data, new) | 0x18635028 | `[Category; 7]`, 0x40 bytes each | Exported as a symbol on the mac so the runtime doesn't have to decode adrp/add in the sidebar. Entry: +8 name `&str` (ptr, len), +0x30 pages ptr (`*const u8`), +0x38 pages len. These are the same offsets as on Windows. The sidebar's loop bound is `cmp xN, #0x1c0` (7 entries). Entry 4 (0x18635128) is Staff Only, pages `[22, 23, 24]`. A **second copy** of the table is at 0x18b10238 and is referenced by 0x683369c (its purpose was not checked). Patch both if the page lists are rewritten. Both tables sit in `__DATA_CONST` (read-only after dyld), so writes need `vm_protect`/`mprotect`. |
| `settings_page_vec` | 0x313cb8 | `x0 = &iter {cur, end, env, env}` over the category's page bytes, `x8 = out Vec<u8>` | Called right after `ldp x8, x9, [x20, #0x30]` (the entry's pages slice), with the iterator built at sp+0x1100. |
| `settings_page_icons` (data) | 0xe2329b4 | `u16[page]` | Read with `ldrh w20, [x9, x8, lsl #1]` right after the title call. |
| `settings_page_title` | 0x87421c0 | `w0 = page` (`and x9, x0, #0xff`); the result goes through **x8**, which the function passes on untouched to the intl lookup it tail-calls | A u16 jump table at 0x11f2cfde, cases at `0x87421e8 + 4*entry`. Each case loads `x0 = key/text ptr, w1 = len, x2 = hash, x3 = &args` and branches to the lookup. Checked: page 22 = "DESKTOP_EXPERIMENTS", 23 = "Build Overrides", 24 = "Developer Options". A hook must keep x8 intact. |
| `settings_page_visible` | 0x8742888 | `w0 = page, x1 = gates (u64 bit set)`, returns bool in w0. Leaf | Tests `ubfx x8, x1, #0x28, #1`, `lsr x8, x1, #0x38`, `cmp w9, #0x19`. Called from the sidebar at 0x2fbf9c with `x1 = x20`. |
| `settings_category_header` | 0x311f4c | `x0 = &category entry, x8 = out` | Starts `ldr x8, [x0], #8; cbz` (no name gives no header). Writes the tag as `str w8, [x19]` (#2 or #3) after an intl lookup. Called at 0x2fc1bc with x8 = sp+0x1100. |
| `settings_set_page` | 0x2e7950 | `x0 = state, w1 = page, x2 = cx` | `strb w1, [x0, #0x614]; strb wzr, [x0, #0x613]; strb #1, [x0, #0x611]`, then `page_changed(x0 = state, x1 = cx)`. 0x60 bytes. |
| `settings_page_changed` | 0x2e805c | `x0 = state, x1 = cx` | `ldrb w8, [x20, #0x614]; ldrb w9, [x20, #0x1c0]; cmp w8, w9`. |
| `settings_page_dispatch` | 0x2ea888 | builds the page body; result AnyElement through **x8** (kept in x19) | `ldrb w8, [x22, #0x614]; adrp/add x9 = table; adr x10, base; ldrh w11, [x9, x8, lsl #1]; add x10, x10, x11, lsl #2; br x10`. |
| `settings_page_dispatch_table` (data, new) | 0xe221a6a | `u16[page]`, target = base + 4 * entry | In `__TEXT,__const`. It is read-only and in the code signature's pages, so a patch needs `vm_protect` with VM_PROT_COPY (the same treatment as code patches). |
| `settings_page_dispatch_base` (code, new) | 0x2eabb0 | the `adr` base | An entry value of 0 lands on the base itself, the shared "Empty" case (`mov x8, x19; bl Empty (0xa00a518 via island 0x7c12ee4); b merge`). Page 1 and other unused pages use it (entries 1, 3, 10, 11, 15, 17 and 19 are 0). There is no bounds check before the `br`. The dispatcher itself compares the page byte with up to 0x1c, so the table covers at least pages 0..28. How long it is beyond that was not determined. To hide a page, as the Windows runtime does with the page-1 case, set `table[page] = table[1]` (0). |

Struct offsets (`fields(img)`):

| field | mac | Windows |
|---|---|---|
| settings state: current page byte (`PAGE_OFF`) | **0x614** | 0x65c (read from code at runtime by settings_entry.cpp) |
| settings state: previous page byte (`PREV_OFF`) | **0x1c0** | 0x1d0 on 2.0.101321 (also read at runtime) |
| set_page also writes | +0x613 = 0, +0x611 = 1 | same pattern relative to PAGE_OFF |

The Windows runtime finds PAGE_OFF and PREV_OFF by scanning x86 bytes (`88 91 ..`, `8A 8B .. 3A 8B`).
Those scans don't work on arm64. Take the values from `fields()`, or scan for `strb w1, [x0, #imm12]`
in set_page and `ldrb wA, [xS, #P]; ldrb wB, [xS, #Q]; cmp wA, wB` in page_changed.

The Developer Options switch handler is at 0x69476d0 on the mac. It is not inside the dispatcher
(on Windows 2.0.101321 it was).

## Native page builders (runtime/ui/native_page.cpp)

The receiver ("self", a Div or widget passed by pointer and moved out) is **x0**. The out pointer
is **x8**. Windows has rcx = out, rdx = self.

| symbol | mac RVA | mac ABI | Windows ABI | callers mac / Win |
|---|---|---|---|---|
| `ui_div` | 0x9fe8108 | `x0 = &'static Location, x8 = out Div` | rcx out, rdx Location | 21865 / 21855 |
| `ui_flex` | 0xa00aa70 | `x0 = div, x8 = out` (sets Style+0x277 = 1) | rcx out, rdx div | 8309 / 8311 |
| `ui_flex_col` | 0xa00ae58 | same (Style+0x278 = 1) | | 3587 / 3580 |
| `ui_style_mut` | 0x9ffaaf4 | `x0 = div` -> `x0 = &mut StyleRefinement` (`[[div+8] + 0x410]`) | rcx div -> rax | 916 / 661 |
| `ui_items_center` | 0x9b434e0 | `x0 = div, x8 = out` (Style+0x279 = 4) | | 3335 (+ identical copies) / 3882 |
| `ui_gap` | 0x94cb228 | `x0 = div, s0 = px, x8 = out` (`stp x8, x8, [style, #0x1b8]`, value `px << 32`) | rcx out, rdx div, **xmm2** px | 3951 / 3955 |
| `ui_spacing` | 0x9d25efc | `w0 = token (u8)` -> `s0` | cl -> xmm0 | 15876 / 15899 |
| `ui_div_into_any` | 0x9f19de4 | `x0 = div, x8 = out AnyElement` | rcx out, rdx div | 318 / 324 |
| `ui_child_div` | 0x9f59414 | `x0 = parent, x1 = child Div, x8 = out Div` | rcx out, rdx parent, r8 child | 7967 / 7985 |
| `ui_child_str` | 0x9f5949c | `x0 = parent, x1 = &SharedString, x8 = out` | | 446 / 445 |
| `ui_child_any` | 0x9b22b7c | `x0 = parent, x1 = &AnyElement, x8 = out` | | 4893 / 5962 (mac has an identical copy 0x9b21724 with 1052 callers; either works) |
| `ui_child_button` | 0x8c90ad8 | `x0 = parent, x1 = Button, x8 = out` | | 1052 / 1051 |
| `ui_child_text_input` | 0x7c8f56c | `x0 = parent, x1 = TextInput, x8 = out` | | 101 / 108 |
| `ui_child_switch` (new) | 0x712b8e0 | `x0 = parent, x1 = Switch, x8 = out` | not mapped on Windows | 83 |
| `ui_select_into_any` | 0x8fb9418 | `x0 = Select, x8 = out AnyElement` | | 44 / 43 |
| `ui_deferred_into_any` | 0x9ae4a30 | `x0 = &Deferred {child AnyElement (0x20), priority usize at +0x20}, x8 = out` | rcx out, rdx deferred | 21 / 15 |
| `ui_switch_new` | 0x71f7bb0 | `x0 = id ptr, x1 = id len, w2 = checked, x8 = out Switch` | rcx out, rdx/r8 id, r9b checked | 124 / 124 |
| `ui_switch_inner_label` | 0x8fdcbec | `x0 = inner, x1 = &SharedString, x8 = out inner` (by the sret rule; the body checks `ldrb w8, [x23, #0x98]!`) | rcx out, rdx inner, r8 label | 219 / 218 |
| `ui_switch_inner_description` | 0x70e9a0c | same shape, field at inner+0xb0 | | 101 / 101 |
| `ui_switch_row` | 0x126650 | `x0 = Switch, x8 = out Div (0x88)` (forms.rs row: div, gap(spacing(12)), child::<Switch>) | rcx out, rdx switch | 10 / 10 |
| `ui_button_new` | 0x8aceefc | `x0 = id ptr, x1 = id len, x2 = &SharedString label, x8 = out Button`. Leaf | | 1277 / 1272 |
| `ui_select_new` | 0x70f14dc | `x0 = id ptr, x1 = id len, x8 = out Select` | | 133 / 133 |
| `ui_select_label` | 0x70f1c0c | `x0 = select, x1 = &SharedString, x8 = out` (field +0x2f8) | | 81 / 81 |
| `ui_select_value` | 0x70f1d94 | `x0 = select, x1 = &Option<SharedString>` (tag 0xff = None), `x8 = out` (field +0x298) | | 41 / 41 |
| `ui_select_options` | 0x70f1f80 | `x0 = select, x1 = &Vec<SelectOption>, x8 = out` (field +0x1f8) | | 46 / 46 |
| `ui_select_option_new` | 0x76b6c70 | `x0/x1 = value &str (made into a SharedString at +0x28), x2 = &SharedString label (copied to +0x40), x8 = out SelectOption` | | 60 / 60 |
| `ui_text_input_new` | 0x8d8f4d0 | `x0 = &Entity<FieldState>` (cloned into out+0x298), `x8 = out TextInput` | rcx out, rdx entity | 176 / 174 |
| `ui_text_input_placeholder` | 0x569b4ac | `x0 = input, x1 = &SharedString, x8 = out` (field +0x1d8) | | 15 / 15 |
| `ui_field_state_new` | 0x47e9e04 | `x0 = App*, x1 = Window*, x8 = out Entity<FieldState> (0x20)` | rcx out, rdx app, r8 window | 18 / 18 |
| `ui_field_state_text` | 0x9512198 | `x0 = &FieldState, x1 = App*, x8 = out SharedString` | rcx out, rdx field, r8 app | 10 / 9 |
| `ui_entity_map_get` | 0xa0d0398 | `x0 = App+0x28 (EntityMap), w1 = id lo, w2 = id hi` -> `x0 = *T` or null | rcx, edx, r8d | 5776 / 5752 |
| `ui_update_entity` | 0xa0e9fdc | `x0 = App*, x1 = &Entity, x2 = type name ptr, x3 = len, x4 = env, x5 = FnMut vtable` (seen at 0x368b9ec: `adrp/add x5 = set_value vtable; add x4, sp, ..; mov w3, #0x22; bl`) | 5th/6th on the stack | 17096 / 17948 |
| `ui_field_set_value_call` | 0x362f1b8 | call_mut: `x0 = &env, x1 = any data, x2 = any vtable (type_id at +0x18), x3 = extra` | | closure |
| `ui_field_set_value_vtable` (data, new) | 0x18888188 | `{drop 0, size 0x18, align 8, call_once 0x36694f4, call_mut 0x362f1b8}` | found at runtime on Windows | |
| `rust_alloc` (replaces `ui_alloc_or_oom`) | 0x5cac3ec | `__rust_alloc(x0 = size, x1 = align)` -> ptr or **null**. Seen in the body (`mov x20, x1; mov x19, x0`, `mov x0, #0` on failure) and at call sites (`mov w0, #0x10; mov w1, #8; bl`) | alloc_or_oom(rcx = **align**, rdx = size), aborts on OOM, returns align for size 0 | 64368 |

Offsets used by native_page.cpp that were checked in mac code:

* App: pending-update counter at **+0x5e0** (Windows +0x5e8: `inc qword [rcx+0x5e8]`). EntityMap at
  App+0x28 is unchanged. Cinder doesn't write either of these directly, but anything that reads
  App fields past +0x28 must be checked again.
* `Div`: children SmallVec at +0x40 (push through `add x0, x0, #0x40; b push`, thunk 0x9f522a0 ->
  0x9f55cfc). Interactivity pointer at Div+8, and its StyleRefinement pointer at Interactivity+0x410:
  both unchanged.
* StyleRefinement flags: +0x277 flex, +0x278 column, +0x279 align-items (4 = center), +0x1b8/+0x1c0
  gap. Unchanged.
* Switch: inner part at +0 (0x1e8 bytes), id SharedString at +0x1e8 (tag 0x18), `checked` at
  +0x250, +0x251 = 0 (u16), +0x253 = 2, 0xff at +0x210/+0x228, +0x240 zeroed (on_change, as on
  Windows +0x240/+0x248). Inner label at inner+0x98 (Option, 0xff = None), description at
  inner+0xb0.
* Button: id SharedString at +0x1b0 (tag), +0x1b8 ptr, +0x1c0 len. Label at +0x1d0.
  `+0x1a8 = 2`, `+0x312 = 0xffff`. **on_click** is at **+0x2c0** (Rc ptr) / **+0x2c8** (vtable), the
  same as Windows. The setter 0x8acf008 drops the old value (`add x0, x19, #0x2c0; bl drop`) and
  then stores both words.
* Button style (fields `ui_button_variant` **0x32c**, `ui_button_scale` **0x325**, `ui_button_icon`
  **0x312**, found by `_button_style`): Phoenix's call sites write them into the Button that
  Button::new returned through x8, or into the copy a memcpy moved it to, e.g. 0x2bb2cd0
  ("conjure-patch-note-dismiss"): `bl new; mov w8, #8; strb w8, [sp+A, #0x32c]; memcpy(sp+B, sp+A,
  0x312); mov w8, #0x2c3 (XSmall); strh w8, [sp, #B+0x312]; strb w19 (1), [sp, #B+0x325]`. Icon is
  the 0xffff halfword of new that callers set most (172 stores; +0x310 none), scale the
  2-byte of new that callers set to 1 most (286; +0x1a0/+0x1a8 none), variant the byte with the
  most different small values (10: 0..9; 1 secondary 384, 0 primary 216, 7 with NitroWheel and
  BoostGem icons, 8 ghost). The text style's `white_space` is at +0xcd (field
  `style_text_white_space`, from the TextStyleRefinement Debug impl; Normal 0, Nowrap 1), as on Windows.
* Switch **on_change** is at **+0x240 / +0x248**, as on Windows (e.g. 0xefa60 stores the Rc at
  +0x240 and its vtable at +0x248 before moving the 0x258-byte Switch).
* Select: label +0x2f8, value +0x298, options +0x1f8, 0x470 total. **on_change** is at
  **+0x398 / +0x3a0**, as on Windows (0xe14a8: drop the old value, store the Rc and the vtable).
* TextInput: Entity<FieldState> at +0x298, placeholder at +0x1d8, +0x2fc set from `0x00010101`.
* FieldState: the RichTextState entity id is at +0xb0/+0xb4 (`ldp w8, w2, [x0, #0xb0]`). The
  RichTextState text {ptr, len} is at +0x38/+0x40 of the entity. Both unchanged.
* set_value closure env: `{&Option<String> value, &Entity field, &u8 done}`, the same as on Windows.
  The String is taken by reading `[env.value]` and writing `-1` over its cap (`cmn x9, #1` = None
  panics). `done` is set to 1 at the end. FieldState's TypeId on this build is
  `0x06237f22d4feac32, 0x3d868b327a2af5bd` (16 bytes at 0xe232e10). The closure compares it as
  two `mov/movk` immediates.
* `ui_switch_row` is `div(Location in discord-desktop-kit/src/forms.rs)`, then 0x9b438cc, 0xa00ac5c,
  `spacing(12)`, `0x9b226cc` (gap), `memcpy(0x258)`, `child::<Switch>`.

Checked on the mac (2.0.101652) from the `ui_style_mut` callers first, the subset tree_style keeps
when the full layout is not in the map (see "The whole StyleRefinement layout" below):

* text colour: `mov w8, #1; str w8, [x0, #0x88]; stur q0, [x0, #0x8c]` (e.g. after the call at
  0x4a35c10): Option tag 1 at **+0x88**, Hsla at +0x8c. Same as Windows.
* font size: `str wzr, [x0, #0x38]; str s8, [x0, #0x3c]` (0x988aa34, 0x9b229fc): px length at
  **+0x38**. Same as Windows.
* padding: `stp x8, x8, [x0, #0x1a8]; stp x8, x8, [x0, #0x198]` (0x94caf5c, all four sides) and
  single sides at +0x198 (0x75696b0) and +0x1a0 (0x9b20f78): Edges<Length> at **+0x198**,
  4 x 8 bytes, followed by gap at +0x1b8. The side order (top, right, bottom, left) is gpui's
  Edges and matches what the footer shows (left padding 8), but no single-side setter for
  bottom or left was read. Same offsets as Windows.

Other functions native_page.cpp uses on the mac:

| symbol | mac RVA | mac ABI | notes |
|---|---|---|---|
| `ui_app_notify` (new) | 0xa0eb220 | `App::notify(x0 = App*, w1, w2 = entity id)`; `stp w1, w2, [sp, #8]`, then the window-invalidators map at App+0x570 | 7959 callers. Redraws the settings view: native_page_mac.cpp notes the id at Context+8 in each build and calls this on the main queue |
| `ui_site_settings_footer` | 0x5d009a0 | `x8 = out AnyElement, x0, x1, x2`; reached through a function pointer (no direct callers); ends with `div_into_any` into x8 | the "settings-footer" slot (platform/mac/ui_inject_mac.cpp) |
| `settings_page_dispatch` | 0x2ea888 | `x8 = out, x0 = state, x1 = data, x2 = vtable, x3 = window, x4 = cx`; App = `[cx]`, view entity id at cx+8 (`ldp w26, w27, [x23, #8]`); page byte `[state + 0x614]` | |

The switch, select and button callbacks are called as on Windows: switch on_change (vtable
0x1861bf10, call 0x17848c) gets `x0 = self, w1 = checked, x2 = window, x3 = App`; select
on_change (vtable 0x18619d48, call 0x1767a0) gets `x1 = &value`, `x3 = App`. Button on_click: the
setter 0x8acf008 boxes the closure in an Rc whose vtable (0x18ca4ea0) call 0x9851fc0 is
`ldp x8, x9, [x0]; ldr x4, [x9, #0x28]; mov x0, x8; br x4`, so the Button passes x1..x3 through
to the closure unchanged (self in x0); native_page.cpp's (self, event, window, App) shape is
checked by behaviour (the Settings / Hide settings buttons work).

Seeing the test copy from an ssh session: the session on screen is another user's, so the window
server never updates the test window and gpui's display link does not run. platform/mac/debug_mac.mm
(only with `CINDER_DEBUG_CMD=1` in the environment) reads commands from `debug-cmd.txt` in the
Cinder folder: `settings` (the app menu's "," item), `click x y`, `scroll x y dy`, `type text`,
`key code`, `draw n` (calls the gpui view's `displayLayer:` n times) and `grab path` (reads the last
frame back from gpui's Metal drawable), `rclick x y` (a right click: gpui reads the button from
`buttonNumber`, which an NSEvent from `mouseEventWithType` leaves at 0, so it is made as a CGEvent
with the right button), `menutest` (a native message-menu item that only logs), `toast kind text`
and `notice colour text` / `notice clear`.

Opening Cinder's pages without clicks (debug_mac.mm, settings_entry_mac.cpp):
* `settings cinder` / `settings plugins` opens User Settings straight on that page, and `page cinder`
  / `page plugins` switches while it is open. My Account (page 1) is drawn without the body
  dispatcher (its count stays 0 while it shows), so the dispatcher hook alone cannot leave it.
  Instead, with `CINDER_DEBUG_CMD=1` only, a pre-hook on `settings_sidebar` (0x2fab08) writes the
  page as set_page does (page byte, page-1 = 0, page-3 = 1; no page_changed) before the sidebar's
  first frame. The sidebar's **x0 is the settings state** (`stp x0, x2, [sp, #0xe0]`, then
  `ldr x8, [sp, #0xe0]; ldrb w8, [x8, #0x614]`), and x3 is the Context (`ldr x28, [x20]`, App). Its
  one caller is 0x159630. `CINDER_DEBUG_SETTINGS_PAGE=<0|1>` does the same at start.
* `page` (no argument) logs the page byte the sidebar last drew and how long ago;
  `grabpage <path> x y w h` writes that rectangle of the frame only when a Cinder page was drawn in
  the last 500 ms. `grab <path> x y w h` crops in process too, so no full-window file is written.
* `plugsearch <text>` sets the Plugins page's search field (through FieldState's set_value at the
  next build), `plugexpand <Plugin> [0]` opens or closes a plugin's settings as its button does,
  `setopt <Plugin> <key> <json>` writes a Cinder setting (settings.json only).
* `openurl <url>` hands a URL to the app delegate's `application:openURLs:` in-process, as macOS
  does: `discord://-/channels/<guild>/<channel>` opens that channel in Phoenix (the deep link is
  never given to LaunchServices).

Note: on the mac, User Settings is a panel over the main view, not the whole window: the main
view's header and lists show above and below it. Crop inside the panel.

**Checked live** with full styles (2.0.101652, `native_tree_style_ok()` true): the Cinder page (text,
the two folder buttons, the Notification Style select with its border and chevron, Backup &
Restore with its two buttons), the Plugins page (search field, the Show select, switches with
descriptions, the brand "Settings"/"Hide settings" buttons), AnonymiseFileNames' settings (a bool
switch, the Method select, Randomised Length as a number field, a string field) and Translate's
(selects, switch, the DeepL key field and its COMPONENT setting, Vencord's full-width "Customize
translation languages" button drawn by the element tree). `plugsearch` filters the list;
`setopt` of enabled, a bool, the select and the number redrew the switches, the select's value and
the number field (an outside change pushed into the field). A real click on a switch, select or
number field was not driven (no coordinate clicks inside settings in these tests); the Settings
buttons' click path was checked earlier.

### The whole StyleRefinement layout, from the map (native_tree_style_ok)

The patcher now reads every StyleRefinement offset out of the build, so native_page.cpp writes the
full style on the mac when they match its constants (`native_tree_style_ok()` in
platform/mac/native_page_mac.cpp; log "native page: element styles full (StyleRefinement layout
checked from the map)", otherwise "element styles partial (<field> is <v> here, <want> expected)"
and the colour, size and padding subset above stays).

**Anchor**: gpui's `#[derive(Refineable)]` with `#[refineable(Debug)]` gives StyleRefinement a
`Debug::fmt` that names every field: `debug_struct("StyleRefinement")` (0xddd1918), then per
field `adrp/add x1 = "name"; mov w2 = len; x3 = &self.field; adrp/add x4 = Debug vtable;
bl DebugStruct::field` (0xddcff18). patcher/mac_ui_symbols.py `_style_debug` finds the one
function whose debug_struct name is "StyleRefinement" (0xa139154 on 2.0.101652) and
`_debug_struct` walks it path by path (registers tracked symbolically, so writeback addressing
on branch paths is followed: a linear walk got SizeRefinement wrong). The nested refinements
are read the same way from each field's vtable (`fmt` at +0x18). Enum values are checked by
name from the enums' own Debug impls (`_enum_names`: a u16/u8 offset table into a blob of
names, a pointer table with a length table, or a csel between two names). `_style_layout`
raises unless every field tree_style writes is found and the inner orders hold (SizeRefinement
width +0 / height +8; EdgesRefinement top, right, bottom, left 8 apart; overflow x, y one byte
apart; Overflow Hidden 2 / Scroll 3; Position Relative 0 / Absolute 1; JustifyContent and
AlignItems in taffy's order, Center 4, SpaceBetween 6, Stretch 6; CursorStyle PointingHand 5).
The map carries them as `style_*` fields (`interactivity_element_id` for the id).

Layout on 2.0.101652 (all equal to the Windows constants):

| field | offset | notes and setter evidence (`ui_style_mut` callers) |
|---|---|---|
| text (TextStyleRefinement) | +0x0 | color +0x88 (Option tag 1, Hsla +0x8c), font_size +0x38, font_weight +0x30 (`mov w8, #1; str w8, [0x30]; str s8, [0x34]`, 0x9b433f8), line_height +0x58 |
| padding / margin / inset | +0x198 / +0x218 / +0x1c8 | Edges (top, right, bottom, left). margin setter 0x94cb12c writes +0x218; inset is Edges<Option<Length>> (None tag -2) |
| size / min_size / max_size | +0x1e8 / +0x1f8 / +0x208 | width +0, height +8: w(px) 0x9b223e4 writes +0x1e8, h 0x9b22368 writes +0x1f0. Length tag 0 = px (setters write `px << 32`), DefiniteLength tag 2 = Fraction (Display 0xa132328 prints it x100 with "%"), Auto -1 |
| background | +0x150 | 0x9b20dd4: `str xzr, [x0, #0x150]`, Hsla at +0x158, zeroes up to +0x198 (the 0x48 bytes native_page.cpp clears); None when [+0x154] == 2 |
| corner_radii | +0x130 | top_left, top_right, bottom_right, bottom_left 8 apart; 0x9b22950 writes all four (tag wzr, value s8) |
| display / flex_direction / flex_wrap | +0x277 / +0x278 / +0x276 | Display Block, Flex, Grid, None; FlexDirection Row, Column, ... |
| align_items / align_self / align_content / justify_content | +0x279 / +0x27a / +0x27b / +0x27c | None 0xff; justify setter 0x9b43578 writes 4 (Center) |
| overflow | +0x270 (x), +0x271 (y) | 0x9b427e0 writes 2 (Hidden) |
| position | +0x275 | 0x9b42d60 writes 1 (Absolute); None 2 |
| mouse_cursor | +0x27d | 0x95ef1e8 `mov w8, #5; strb [0x27d]` (PointingHand) |
| gap | +0x1b8 | as `ui_gap` |
| flex_grow / flex_shrink / flex_basis | +0xf0 / +0xf8 / +0x238 | Option<f32> tag 1; mapped for the settings redesign (st_grow, st_no_shrink) |
| border_widths / border_color / border_style | +0x110 / +0x250 / +0x264 | Edges<Option<AbsoluteLength>> (None 2), Option<Hsla> |
| others | | visibility +0x272, scrollbar_width +0x108, aspect_ratio +0xe8, box_shadow +0xd0, opacity +0x100, grid_cols +0x268, grid_rows +0x26c, grid_location +0x240 |

**Element id** (Interactivity +0x390, Option<ElementId>, 0xff = None, 2 = Name with an inline
SmolStr at +8): anchored on mana's Scroll component, which names its div "mana-scroll" when it
has none. The three functions referencing that string (0x97cdd08, 0x8efd28c, 0x97ce8c0) call the
Interactivity accessor 0x9ffb30c (`ldr x8, [x0]; ...; ldr x0, [x0, #8]; ret`) and test
`ldrb w8, [x0, #0x390]; cmp w8, #0xff` right after it (`_element_id`, one offset required).

The check in `native_tree_style_ok()` covers the fields native_page.cpp writes, including the
settings redesign's flex and border fields; one missing or different field keeps the partial
style (and hover off).

## Text paint (runtime/core/vpcore.cpp, plugins/messageLogger/render.cpp)

| symbol | mac RVA | mac ABI | Windows |
|---|---|---|---|
| `text_paint` | 0x9fad744 | `x0 = TextLayout state (RefCell; borrow count at +0x10), w1 = pass, x2 = Window*, x3 = App*` | rcx, dl, r8, r9. Line stride 0x38, run stride 0x5c (both checked) |
| `wrapped_line_paint` | 0x9f94d2c | `x0 = self (WrappedLine), x1, x2 (option-like ptr, [x2] tested), x3, x4, s0..s2` | wrap-boundary SmallVec compared with `cmp x11, #1` (Windows `cmp rcx, 2`) |
| `shaped_line_paint` | 0x9f76a54 | `x0 = self (ShapedLine), w1 (bool), w2 (u32), x3, x4, s0..s3` | runs SmallVec<[_; 32]>: capacity at **self+0xba0** (`ldr x9, [self+0x20, #0xb80]; cmp x9, #0x20`), the same as Windows |
| `shaped_line_paint_runs` | 0x9f8529c | `x0 = self, w1, w2, s0..s3, **x3 = runs ptr, x4 = runs len**, x5 = Window*, x6 = App*` | Windows: runs slice at entry **rsp+0x40/+0x48** |
| `rich_text_glyph_runs` | 0x8d8d53c | `x0 = span self`: +0x20 Arc<LineLayout>, +0x28 SmolStr text (`add x0, x25, #0x28`) | the same layout |
| `icon_names` (data) | 0xe42709c | space-separated icon names from variant 1 | the same |

paint_line (`text_system/line.rs` :834/:835) is 0xa02b2c0. render.cpp's `entry_rsp + 0x40/+0x48`
read for kind 3 must become a read of x3/x4 at the hook on the mac.

## Message context menu (context_menu)

| symbol | mac RVA | mac ABI | Windows |
|---|---|---|---|
| `message_menu_item` | 0x55acab8 | `x0 = &&ctx` (`ldr x24, [x0]`), `w1 = kind (u8)`, `w2 = flag`, `x8 = out item` (0x218 bytes; `[out] == -1` means none) | rcx out, rdx &&ctx, r8b kind, r9b flag. Jump table on the kind: `ldrh w11, [0xe576128, x8, lsl #1]` |
| `message_menu_collect` | 0x556d7f4 | `x0 = iter, x8 = out Vec<Item> {cap, ptr, len}`. Pairs `(kind, flag)` read from `[iter+8]` up to `[iter+0x18]`, ctx = iter+0x20. Empty result `{0, 8, 0}` | rcx out, rdx iter. The same iterator layout |

The other caller of `message_menu_item`, 0x53191c8, is `Vec::extend` (`x0 = &mut Vec, x1 = iter`).
Items are moved with `memcpy(0x210)` plus the tag word.

Field `menu_ctx_message` (`fields()`): **0x40**, as on Windows 2.0.101652. message_menu_item loads
the context with `ldr x24, [x0]`; `[x24, #0x40]` is its most loaded field (27 loads, next is
+0x10 with 10) and is dereferenced at +0 in several cases. **Checked live**: a right click on a
message in a test channel gave the id of that message (compared with the channel's messages
over REST).

The item layout is learned at runtime by core/context_menu.cpp (`discover`, as on any
non-baseline build). Seen live on the mac: label (static SmolStr) **+0xb0**, id (inline SmolStr)
**+0xc8**, icon u16 **+0x1f0**, the danger-variant byte found after it. Kinds seen: 3 reply,
4 forward, 5 thread, 6 copy-text, 8 pin, 11 bookmark, 15 mark-unread, 17 copy-link,
18 share-link, 19 tts, 24 delete, 25 report, 28 copy-id. A plugin item (kind 0xc0 + n, answered
by the builder hook from a converted donor item) shows at the end of the main group with its icon,
and its click reaches the plugin's action with the message id (checked live).

The runtime's hooks enter through `mac_sret_entry` (x8 -> first argument) and call the originals
through `mac_sret_thunk`, so `build_hook(out, arg, kind, flag)` and `collect_hook(vec, iter)` keep
the Windows shape. Phoenix does not zero-extend `kind`/`flag` (the builder masks `x1` itself), so
the mac entry takes them as full registers and narrows them in C.

## Toasts (platform/mac/toast_mac.cpp)

| symbol | mac RVA | mac ABI | Windows (2.0.101652) |
|---|---|---|---|
| `toast_show` | 0x86ee77c | `x0 = target {u64 tag, a, b}, x1 = App*, x2 = &SmolStr (moved), w3 = kind`, no result. Copies the text, `Toast::new` (0x893a2a0: `x0 = &text, x8 = out`), `strb w3, [toast, #0x7b]`, then show(`x0 = target, x1 = app, x2 = &toast`) (0x87657f4) | 0x8e353e9, same shape and the same +0x7b kind byte. 5 direct callers here, 7 there; the 228-caller wrapper 0x86ee874 builds a target `{1, x0, x1}` itself |
| `theme_current` | 0x95460f4 | `x0 = App*` -> `x0 = &Theme`. The global lookups are inlined (Windows calls them); the ThemeDef indexing `mov w10, #0x180; madd; subs x20, x8, #0x180` and the 0xd0 table stride are the same | 0xa0e75a0. 5385 callers here, 5380 there. Its theme.rs:389 panic Location has no record on the mac (only line 134 is in the data) |
| `smolstr_new` | 0xa149cac | `x8 = out SmolStr, x0 = ptr, x1 = len`. Inline try (an Option, tag 0xff = None), else Arc<str>: alloc, memcpy to +0x10, tag 0x19 | 0xa7ba007 (rcx out, rdx ptr, r8 len). 11740 callers |

Target `{0, _, _}` (every window) is what Phoenix's own callers pass on the mac too (0x408c82c,
0x5cab8ac: `str xzr, [sp, #N]; add x0, sp, #N`). **Checked live**: `toast 1 <text>` (heap SmolStr)
and `toast 2 <text>` (inline) from the test driver show Phoenix's toast with the CircleCheck and
CircleError icons. The toast is shown from the theme_current detour, inside a frame that
`native_page_request_redraw` forces (see Frames below), so it appears at once on any page.

## Notices (platform/mac/notice_mac.cpp)

The core/notice.cpp design (Phoenix's one free-text "shown notice" per account scope (a, b)), with
the arm64 calls below. ShownNotice (0x30: String text, Option<String> key, String = {cap, ptr,
len}), Option<ShownNotice> (None = first word -1) and MessageNotice (0x98) have the Windows layouts.

| symbol | mac RVA | mac ABI | anchor |
|---|---|---|---|
| `shown_notice_clear` | 0x60ea8f0 | `x0 = &{u64 1, a, b}, w1 = flag, x2 = App*` | as on Windows: the one function (at most 8 callers) called from both the shown_notice.rs and the platform/rpc_modals.rs Location users |
| `shown_notice_get` | 0x60ea7b8 | `x0 = a, x1 = b, x2 = App*`, result Option<ShownNotice> through x8 | a small function loading the slot table clear loads, keeping x8 and storing -1 (None) |
| `shown_notice_set` | 0x60ea748 | `x0 = a, x1 = b, x2 = &ShownNotice (moved), x3 = App*` | a small slot-table user keeping x0..x3 (`mov x19, x3` ... `mov x22, x0`); lookup, assign, tail call to the window refresh |
| `shown_notice_render_ret` | 0x5cdde64 | return address of the renderer's get call (not a function) | renderer = the "shown-notice" user (0x5cdde28) that calls get |
| `message_notice_new` | 0x5a1479c | `x0 = id, x1 = id_len, w2 = colour, x3 = &String, x4 = &SmolStr label`, MessageNotice through x8 | the renderer's callee passed `w1 = 12` (len of "shown-notice"); writes +0x58 = 0xff, +0x80 = 0, +0x90 = colour |
| `shown_notice_dismiss` | 0x60ea814 | `x0 = a, x1 = b, x2 = App*` | the Dismiss click closures (0x5b31928, 0x5b566a0) are 16 bytes, `mov x2, x3; ldp x8, x1, [x0]; mov x0, x8; b 0x60ea814`. The closure's target is hooked (Windows hooks the closure, `shown_notice_dismiss_click`) |

MessageNotice on the mac: +0x40 Dismiss label, +0x58 second button (SmolStr label, 0xff = none)
with its `Box<dyn Fn>` at +0x70/+0x78, +0x80/+0x88 the close handler (`0x5a148b4` stores Box{a, b}
there), +0x90 colour. Strings for set are allocated with `rust_alloc(len, 1)`.

**Checked live**: `notice 2 <text>` from the test driver shows the brand-coloured bar with
Cinder's text and a "Test" button; clicking Test fires the listener ("button"), the close button
clears it without Phoenix's dismiss ("close"); no crash. The notice appears, and `notice clear` removes
it, at once on the Friends page with the settings never opened (forced frames, below).

## Frames (platform/mac/frame_mac.mm)

The mac counterpart of the Windows runtime's `0x405` post (gpui's "force update window" message,
which draws with `force_render`).

| symbol | mac RVA | mac ABI | anchor |
|---|---|---|---|
| `window_request_frame` | 0xa0b1100 | call_mut of the per-frame closure Window::new gives the platform window (`on_request_frame`): `x0 = &mut env` (0x120 bytes), `x1 = &RequestFrameOptions` (moved in; 0x18 bytes) | the one function referencing both "deferring window draw request while the App is borrowed" and "frame duration"; checked to sit after its call_once shim 0xa0b9554 (which copies the options `ldr q0, [x1]; ldr x8, [x1, #0x10]` and calls it) in the FnMut vtable {drop 0xa043a5c, 0x120, 8, call_once, call_mut} at 0x18dc8c50 |

RequestFrameOptions in Discord's fork: a time at +0 (u64) / +8 (u32), then bytes at +0x10
(require_presentation: it decides the present path, `w25`), **+0x11 (force_render)** and +0x12.
Field `request_frame_force` = 0x11, read from the code: when the App is borrowed the closure logs
"deferring ..." and keeps the byte in the env (`ldrb w8, [x24, #0x11]; ldrb w9, [x21, #0x118];
orr; strb w8, [x21, #0x118]`, x24 = options, x21 = env); the next call takes it back (`ldrb w8,
[x21, #0x118]; strb wzr, [x21, #0x118]; ldrb w9, [x24, #0x11]; csinc` into `[sp, #0x4f]`). The draw
test (0xa0b19d0..0xa0b1a30) draws when an atomic request flag (`swpalb` on
`[[env+0x100]+0x10]+0x10`), the invalidator's dirty byte (`[[env+0xe8]] + 0x71`, behind a RefCell
check) or `[sp, #0x4f]` is set: upstream gpui's `invalidator.is_dirty() || force_render`.

frame_mac.mm hooks the call_mut: while a redraw is wanted (3 frames per request) it sets the byte
in the caller's options and calls the original, so the draw runs in the closure's own App update
(with its borrow check and effect flush). If frames don't come on their own within 50 ms (no
display link: the window is hidden, or the session is not on screen as in the ssh tests), it calls
`[layer setNeedsDisplay]` on the GPUI view of each visible window (AppKit then calls
`displayLayer:`, which calls the closure), up to 8 times per request.

**Checked live** (ssh session, display link not running, settings never opened, Friends page):
`toast 1 <text>` gave one kick, one forced frame, "toast: shown", and the toast was in the next
grabbed frame without any input; `notice 2 <text>` and `notice clear` likewise. Not checkable
here: whether gpui's display link ticks while an on-screen window is idle (then no kick is needed);
either way the forced byte is used by the next closure call.

## Inline decorations (platform/mac/decor_mac.cpp)

What PlatformIndicators (and any MessageDecorations / MemberListDecorators plugin) needs: text
after a message header's time, text after a member list name, and the `<svg>` icons in that text.
decor_mac.cpp ports ui/message_header.cpp (time only), ui/member_row.cpp and the icon half of
core/inline_icons.cpp (images are not ported). Its hooks are **pre-hooks**: an entry stub saves
x0..x8 and q0..q7, calls the C side with the saved registers and a pointer to the caller's stack
arguments, restores everything and branches to the original, so sret, float and stack arguments
pass through whatever the full signature is.

| symbol | mac RVA | mac ABI | how it was checked |
|---|---|---|---|
| `header_time_build` | 0x5040798 | x0 = message id, x6 = the 0x88-byte struct (Windows argument 7), **stack[1] = &String visible time** (argument 10, moved), 19 arguments | Of the two "message-time-text" builders, the one reading 11 stack arguments (the other reads 8): 19 against 16, the Windows counts on 2.0.101652, so the argument numbering is the Windows one. Its caller (0x506e388) stores a stack address (`add x8, sp, #0x258`) in stack slot 1. Live: the text there is the time ("12/15/26, 5:18 PM"). |
| `member_row_a/b/c` | 0x30e6e9c / 0x30e92c8 / 0x6c27288 | x0 = &MemberRowProps, x8 = out; as on Windows only b is changed (a and c log once when drawn) | The Windows rule (the "member-row" functions calling both helpers): a has one caller; b and c two, c reading one more register (5 against 4: 6 against 5 with sret on Windows). All three read `ldr q0, [x0, #0x240]` (name SmolStr), `ldr x8, [x0, #0x270]` (user id), `ldrb w8, [x0, #0x29e]` (is_owner). Live: variant b is the server member list, guild id at +0x08. |
| `dm_row_render` | 0x11809a8 | x0 = &DmRowView (+0x18 DM channel id), x1 = &row (+0x48 name Arc<str> {ArcInner*, len}, owned and dropped by the render), x2 = Window*, x3 = Context (`ldr x0, [x3]`), x8 = out | Already in the map (anchor rule: the one function with "dm-wave-sending" and "CLOSE_DM", as on Windows). Disassembly: the render keeps x0..x3 (`mov x28, x0; mov x19, x1; mov x27, x2; mov x26, x3`) and reads the name as `ldr x20, [x19, #0x48]; ldr x21, [x19, #0x50]`. The view's +0x18 is not read in the render itself (it passes the view on), so it is checked at run time: only the channel id is passed to JS, which looks the channel up (recipient included); a wrong id finds no DM and draws nothing. Live: "dm row: decorators on a DM name" and an icon drawn in the DM list column (log only; the DM list was not looked at). |
| `paint_svg` | 0xa1182f8 | the Windows signature: x0 = Window*, x1 = &Bounds<f32>, x2 = &SharedString path (moved), x3 = svg bytes or NULL, x4 = len, x5 = &[f32; 6] transform, x6 = &Hsla, x7 = App* -> x0 anyhow::Error* | The function `elements/svg.rs`'s paint calls three times; its svg.rs callers pass an identity transform (`{1, 0, 0, 1, 0, 0}` at sp+0x58) in x5 and an Arc's bytes (`add x3, x8, #0x10`) or 0 in x3; it reads the window's scale factor (`ldr d6, [x0, #0x4130]`) and rounds with frintp. |
| `text_paint` | 0x9fad744 | see Text paint | The icon pass reads what text_paint itself reads directly: +0x7c bounds valid, +0x80 origin, +0x90 line height, and the lines SmallVec (`ldr x9, [x19, #0x38]!; ldur x10, [x19, #-8]; ldr x11, [x19, #8]; cmp x10, #1; csel ptr/len, hi`: capacity at +0x30, inline at +0x38 when it is < 2, else {ptr, len} at +0x38), stride 0x38, and each line's text SmolStr at +0x18 (to look for a marker). Deeper reads (the line's wrapped layout at +0x30, whose wrap SmallVec is `ldp x8, x9, [wl, #0x28]; cmp x9, #1` as in text_paint, glyph runs, decoration runs) go through `mac_safe_read`, and only for lines whose text holds a marker. |

Phoenix's own `rust_alloc(size, align)` and `rust_dealloc(ptr, size, align)` allocate the new time
String and free the old, so ownership stays as Phoenix expects; names are new SmolStrs from
`smolstr_new`. **Checked live** in cinder forge #general with PlatformIndicators on: Inimi's
message header reads "12/15/26, 5:18 PM · [desktop icon]" and the member list row "Inimi [desktop
icon]", both icons tinted the idle colour; no faults or crashes. Not ported yet: the user popout,
inline images. (Plugin author names and role colours: see the next section.)

The pre-hook table has **16 slots** (it had 8); `decor_pre_hook(name, fn)` lets other files
(colors_mac.cpp) use it. text_paint is now always hooked: the icon pass and the recolouring share
the one pre-hook.

## Author names and name colours (platform/mac/decor_mac.cpp, colors_mac.cpp)

What ShowMeYourName (`messageAuthorName`), RoleColorEverywhere (mentions, member list role
headers, voice user names) and TypingTweaks (typing names) need. Ports ui/message_header.cpp's name
hook, ui/role_colors.cpp and the recolouring half of plugins/messageLogger/render.cpp.

| symbol | mac RVA | mac ABI | how it was checked |
|---|---|---|---|
| `header_author_name` | 0x503e4b8 | x0 = message id, x1 = the name's ArcInner<str>, x2 = its length (both moved in), 10 arguments (8 in registers, 2 on the stack), result in x0, **no sret** | Of the functions both "message-time-text" builders call and nothing else calls, the one reading the most arguments (10, the next has 4). Its head: `stp x1, x2, [sp, #0x1d0]; add x0, x1, #0x10; mov x1, x2; (str x4, ..); bl` (copies the name out of the Arc), and later releases the Arc (`ldaddl`). The Windows rule's "no string references" does not hold here (7 adrp pairs), so argument count plus this shape check replace it. Live: "inimidev (Develini)" above a faked message in forge. |
| `voice_user_row` | 0x413fbb4 | x8 = out, x0, w1/x2 = Option<GuildId> {tag, id} (callers pass `mov w1, #1`), x3 = a record whose +0x48 is the user id | The one function referencing "voice-user-name-leaf" (it also references "voice-user-name-box"), which reads `ldr x8, [x3 copy, #0x48]` early. Equals the value mac_symbols had already. |
| `voice_name_leaf` | 0x3f36234 | x8 = out Div, x0 = Div (moved, 0x88 bytes), x1 = env {&u8 speaking, &u32 speaking colour, &theme, ..} | Of the functions only the row calls (at most 0x200 bytes), the one branching twice to a single function with 50+ callers: a tail `b` when speaking (`ldr w1, [env[1]]`), a `bl` with the theme's +0x1fc otherwise, as Windows' leaf calls Div::text_color twice. |
| `role_text_color` | 0x95ef5c4 | x8 = out Div, x0 = Div (moved), w1 = 0xRRGGBBAA | The function the leaf calls twice; it copies the Div (`ldr x8, [x0, #0x80]` in its first ops). |

* **Author names** (decor_mac.cpp `name_pre`, a pre-hook): asks JS `messageAuthorName` (3 s cache
  per message; "\x01" = not known yet), and when the name changes builds a new ArcInner (counts
  1/1, `rust_alloc`), puts it in x1/x2 and releases the old one (both counts to zero: dealloc).
* **Voice names** (colors_mac.cpp): a pre-hook on the row keeps the guild and user for the thread;
  the leaf is hooked with its own asm post-hook (the sret hook table in native_page_mac.cpp is
  full). After the original, when not speaking and JS `userColor("voice", {guildId, userId})` gives a
  colour, the Div is restyled by `role_text_color(out, copy of out, rgb << 8 | 0xff)`.
* **Paint recolouring** (colors_mac.cpp): pre-hooks on text_paint (through decor_mac.cpp),
  wrapped_line_paint, shaped_line_paint, shaped_line_paint_runs (runs in x3/x4) and
  rich_text_glyph_runs (the span's layout `arc + 0x10` is the runs paint's self; checked live: "runs
  paint: self X, span layout X"). The run colours are changed in place as render.cpp does: "@" text
  in the mention colour, "Name is typing..." names (bright grey runs), short grey texts (member list
  role headers). The mac mention colour is **hsl 0.637, 0.966, 0.771** (Windows 0.632, 1.0, 0.831),
  read live. Reads go through `mac_safe_read` for each hook's first 200 calls (a bad layout turns
  that hook's recolouring off with a log line). After that they are direct, but only inside
  `mac_guarded` on a thread the fault guard is armed on (the UI thread; ui_inject_mac.cpp arms it
  too): a fault turns that hook's recolouring off instead of crashing. On a thread the guard cannot
  arm, every read stays on `mac_safe_read`.

**Checked live** in cinder forge #general with faked, local-only frames (`gwfake`: MESSAGE_CREATE,
TYPING_START, VOICE_STATE_UPDATE, GUILD_MEMBER_LIST_UPDATE for Develini, who has the hoisted "cinder
pink" role): `@Develini` in pink in two messages, "Develini is typing..." with the name in pink,
the voice row "Develini" in pink, the member list header "cinder pink" in pink (the " — 1" count
is a separate text and stays grey), and the header "inimidev (Develini)" (ShowMeYourName). No
faults. Note for faked frames: Cinder's gateway hook finds `"t":"` only in compact JSON (as Discord
sends it); a frame with spaces still reaches Phoenix but not Cinder's JS.

## Message rows (platform/mac/ui_inject_mac.cpp)

MessageAccessories: the slot "message:<id>" is drawn under a message row's content, as on Windows
(ui_inject_message from click_actions.cpp's row hook).

| symbol / field | mac | how it was checked |
|---|---|---|
| `click_row_render` | 0x55fb4b0 | x8 = out element, x0 = &row, x1..x7, s0 (`mov v8.16b, v0.16b`), one stack argument (`ldr x8, [x29, #0x10]`). The largest function (0xf74c bytes) with a panic Location in discord-desktop-message-row's `chat/row_body.rs`, the file of the Windows anchor; the anchor rule in the map gives the same address. One caller (0x5616d90), which sets x8 = out, x0..x7, s0 and one stack slot. |
| `row_message_id` (field) | 0x7e0 | The render keeps x0 at sp+0x230 (`str x0, [sp, #0x230]`, before x0 is reused) and reads `ldr x8, [sp, #0x230]; ldr x1, [x8, #0x7e0]`, passing the id on; 0x7e0 is also the Windows value on 2.0.101652. Run-time check: the value is a snowflake. |

The row is too wide for mac_sret_entry (8 register arguments and a stack one), so its entry stub
calls the original with every register and the caller's first four stack slots copied below its
own frame, then `cinder_row_post(out, row)`, which wraps the element with the slot
(`native_tree_wrap`, after) when there is one, under mac_guarded. **Checked live** in cinder forge
#general with a local test plugin (an accessory under the message "nine"): the text is drawn under
the message, lined up with its text; when the plugin changed the accessory every 15 s, the row
showed the new text 0.2 s later without any input (ui_inject_set's forced frames rebuild the row:
no cached-row staleness).

**With full styles, checked live** (cinder forge #general, opened with `openurl`; the rows built
were the newest ids of the REST page Cinder's MessageStore holds for that channel): a local test
accessory (a flex row with background, corner radius, padding and gap, a bold red label, grey
12 px text and a link-coloured span) is drawn under each of the two newest messages, below their
embeds, with every style applied. Found on the way: Cinder's MessageStore kept messages in arrival
order, and a REST page arrives newest first, so `getMessages()` was not oldest first (Discord's
order: MessageAccessories' "newest 80" and `last()` read the wrong end) and the 100-per-channel cap
dropped the newest. js/cinder/stores.js now orders by id and drops the oldest.

### Above the message text (platform/mac/message_top_mac.cpp)

The port of runtime/ui/message_top.cpp (docs/ui-inject-research.md section 11): `{ top: true }`
accessories (MessageLogger's edit history) are drawn between the author header and the text.
Log: "message top: text builder hook: on (message id at props+0x1f8)", then "element added above
message <id>" and "drawn above message <id>", which also sets `__native.messageTopSlot()` (the
MessageAccessories JS falls back to the slot under the message until then, and again after a
fault).

| symbol | mac RVA | ABI | anchor (patcher/mac_ui_symbols.py) |
|---|---|---|---|
| `msg_text_build` | 0x506ca8c | `x0 = parent node, x1 = &env` -> x0 node (no sret). If bit 0 of `[[env]]` is clear it drops the Rcs at env+0x38/+0x40 and returns the parent | the one callee of the "age-verification-retry" function (0x50f1110) holding the font sizes 16.0/22.0 as `mov xN, #0x41800000; movk xN, #0x41b0, lsl #48` (Windows: one x86 immediate) |
| `content_props_message_id` (field) | 0x1f8 | env is copied to the stack; `[sp]` (env+8) is MessageContentProps; the id is `ldr x1, [xP, #0x1f8]` (0x506cc4c) | `_content_props_message_id`: the copy of env+8 and the one `ldr x1, [props, #K]` |
| `ui_node_new_node` | 0x8ea9cec | `() -> x0` node (an Rc of 0x110 bytes, `mov w0, #0x110`) | from the reaction bar (below): the call whose result is stored in the 8-byte box |
| `ui_node_keyed_element` | 0x6ae3594 | `x8 = out (0x160 bytes), x0 = &key String, x1 = RcBox env, x2 = closure vtable, x3 = &block (0xf8 bytes, moved)` | the call in the reaction bar's wrapper 0x5026168 taking its vtable in x2 (`adrp/add x2`) and out in x8 |
| `ui_node_add_cached` | 0x85c457c | `x0 = node, x1 = &element` -> x0 node (stores child tag 0xa) | the call right after the wrapper |

The reaction bar (0x51a6a80, the only function referencing the format piece "\rreaction-bar-")
does, at 0x51a7164..0x51a71c4: `node = new_node(); box = rust_alloc(8, 8); *box = node;
block = {5, box}`, then the wrapper (which boxes the env into an Rc of 0x148 bytes and calls
keyed_element with vtable 0x189f20a8) and `add_cached(parent, &out)`. Cinder calls keyed_element
directly through `mac_sret_thunk` with its own RcBox {1, 1, id} (0x18 bytes) and closure vtable
`{drop, size 8, align 8, call_once, call_mut, call}`. Phoenix calls the closure body as
`x8 = out AnyElement, x0 = &env, x1 = window, x2 = cx` (the reaction bar's body 0x50f045c keeps x8
in x19 and ends with `mov x8, x19; bl 0xa00a518`), so the vtable entries are an asm stub
(`cinder_mtop_call_entry`) that moves x8 to the first argument. The calls into Phoenix run under
`mac_guarded`; a fault turns the feature off (the history then stays under the message).

**Checked live** (2.0.101652, cinder forge #general, CINDER_REST_GET_ONLY=1): a gwfake
MESSAGE_CREATE of a local test message and two MESSAGE_UPDATE edits drew the two earlier texts,
grey with "(edited)", between the "Cinder Test" header and the current text, with no fault or
crash. With `CINDER_DEBUG_CMD=1` the hook logs the ids whose text is built ("message top: debug:
text of <id> built"), which shows which channel is on screen.

## Chat bar buttons (platform/mac/ui_inject_mac.cpp)

ChatBarButton API: the slot "chatbar-buttons" goes to the left of the first chat bar button drawn
in a pass, as on Windows (ui/ui_inject.cpp's chat_hook).

| symbol | mac | how it was checked |
|---|---|---|
| `ui_site_chatbar_gift` | 0x141e7a0 | kind 0; the only function referencing "gift-button.wrap" |
| `ui_site_chatbar_gif` | 0x28500a8 | kind 1 |
| `ui_site_chatbar_sticker` | 0x28510a8 | kind 2 |
| `ui_site_chatbar_emoji` | 0x28507a8 | kind 3 |
| `ui_site_chatbar_apps` | 0x36f07c4 | kind 4 (new on the mac; the only function referencing "apps-button", with the composer_apps_button.rs Location) |
| `ui_site_chatbar_send` | 0x51c3830 | kind 5 |

The builders are registered at startup by `register(x0 = registry, x1 = builder, w2 = kind, x3)`
(0x52b7db4, six callers in four crates). Each site is `adrp/add x1, builder; adrp/add x3, Location;
mov x0, x19; mov w2, #kind; bl register`. The locator starts from the gift builder, takes the first
BL after its adr as register, and reads (x1, w2) at every register site: kinds 0..5 exactly once,
kind 0 the gift builder. No builder has a BL caller; each is only referenced by its registration.
The five that were already in the map had the same addresses.

Builder ABI: x8 = out `Option<AnyElement>` (None = first qword 0: sticker and apps
`str xzr, [x19]` with x19 = x8 when hidden), x0 = &ChatPaneView (emoji reads `[x0, #0x1590]`),
x1 = props (each builder tests a visibility bit at +0x2b..+0x2f), x2 = Window*, x3 = &Context with
`[x3]` = App* (gif: `ldr x23, [x3]; mov x0, x2; mov x1, x23; bl`). There are no stack arguments
(`_arm_args`), so Windows' (rcx out, rdx, r8, r9, stack 0) is x8, x0..x3 in the same order. The
hooks enter through mac_sret_entry and call the original through mac_sret_thunk (six of the 16
entries). A kind not above the last one seen on the thread starts a new pass, so the placement
does not depend on gift being called first. The draft reading and writing of Windows' chat_hook
(DraftStore, insertTextIntoChatInputBox) and modal_capture are **not ported**.

## Clicks on plugin elements (ui_inject_add_press, platform/mac/ui_inject_mac.cpp)

| symbol / field | mac | how it was checked |
|---|---|---|
| `click_hitbox_is_hovered` | 0xa0f0998 | `Hitbox::is_hovered(x0 = &Hitbox, x1 = Window*) -> bool`: `ldr x8, [x0]; ldr x9, [x1, #0x1c00]; cbz x9; ldr x9, [x1, #0x1c08]; cmp x9, x8`, the Windows body (`cmp [rdx+0x1c00],1 ... [rdx+0x1c08]`). Of the functions with that start, it has the most callers (890). Listeners call it with `mov x0, x3; mov x1, x4`. |
| `listeners_mouse_down` (field) | 0x198 | Interactivity's mouse-down `Vec<Box<dyn Fn>>` {cap, ptr, len}. Phoenix pushes inline: `ldr x24, [x0, #0x1a8]; ldr x8, [x0, #0x198]; cmp; b.ne; add x0, x22, #0x198; bl grow_one; ldr x8, [x22, #0x1a0]; add x8, x8, x24, lsl #4; adrp/add vtable; stp data, vtable, [x8]` (e.g. 0x95eca84). The listeners that read the button (`ldrb [x1, #0x10]`) are pushed to 0x198 and 0x1b0 only, the Windows mouse-down and mouse-up offsets. |
| `app_propagate` (field) | 0x5e8 | `cx.stop_propagation()`: `strb wzr, [app, #0x5e8]` in 231 listeners (Windows +0x5f0). |
| `listeners_mouse_move` (field) | 0x1e0 | Interactivity's mouse-move `Vec<Box<dyn Fn>>`. gpui keeps down, up, pressure, move and scroll-wheel listeners in that order, 0x18 apart. Of the is_hovered listeners, those reading the event position (`ldp s0, s1, [event]`) and no button (4 closures) are pushed to 0x1e0 and 0x1f8 (the same closures to both): move is the lower one, and the locator also requires it to be mouse-up + 0x30. Windows: 0x1e0. |

Listener ABI, from the listener bodies: `call(x0 = data, x1 = &MouseDownEvent, w2 = phase (Bubble
0: `tbnz w2, #0, skip`), x3 = &Hitbox, x4 = Window*, x5 = App*)`. Event button at +0x10
(`ldrb w8, [x1, #0x10]; sub w9, w8, #2; cmp w8, #1; csel`: Left 2, Right 3, Middle 4, as on
Windows). The vtable is `{drop, size, align, call_once, call_mut, call}` (Phoenix's ZST closures
have drop 0, size 0, align 1). Cinder pushes a zero-sized closure whose data pointer is the click
id, growing the Vec with `rust_alloc`/`rust_dealloc` (cap 4, then doubling). Interactivity is at
Div+8, as in the native page. Hovers (onMouseEnter/Leave): a zero-sized closure on the mouse-move
list, called with the same arguments, that reports when `is_hovered` changes for its id (to JS as
buttons 3 and 4), as Windows' ui_move.

**Checked live** in cinder forge #general with a local test plugin that rendered the
"chatbar-buttons" slot with a ChatBarButton ("CT"). The button was drawn left of the gift button,
and a left click ran its onClick: "ui: press on plugin element 67", the plugin's log line and a
toast. A second click worked once a frame had been drawn. In the ssh test session the display link
does not run, so hitboxes stay from the last drawn frame until `draw`. Phoenix's gift button,
next to it, did not react (propagation stopped).

**Right click, checked live** with Translate's chat bar button (its onContextMenu toggles Auto
Translate): "ui: press on plugin element 45 (button 3)", the icon turned green, and a second right
click (after a `redraw`) turned it off again. A left click after it worked too ("button 2"). The old
"no press" came from the debug command, not the hook: its CGEvent-made NSEvent had no window, so
its locationInWindow was the screen position (window 0, 981,41 for a wanted 865,-35), and an
NSEvent made with mouseEventWithType has buttonNumber 0 (GPUI reads Right from buttonNumber 1).
`rclick` now checks candidates and sends one with button 1 at the wanted window position (a
window-less CGEvent placed where its screen position equals that window position) straight to the
window. Note: the grab is 2 px per point here (2560x1600 for a 1280x800 window).

**Hover, checked live**: a synthetic mouse move reaches GPUI only through its view's `mouseMoved:`
(posting it, or `[window sendEvent:]`, gave no move listener call), so the debug `move` does that.
"ui: hover on plugin element 9" over the button, "hover off" away from it, and Tooltip's bubble
("Open Translate Modal") appears while hovered. JS drops a hover when `plat::pointer_inside()`
says the real pointer is outside the window (checked every 200 ms), so for the test the debug
command `pointer 1` pins that answer (`pointer -1` unpins). **On by default** when
`native_tree_style_ok()` (or with `CINDER_MAC_HOVER=1`): with only colour, font size and padding
written, Tooltip's zero-size layer lost its width, height and margin and the bubble pushed the icon
down and left, so hover waited for the full style. **Checked live** with the full style
(SilentMessageToggle in cinder forge #general, `pointer 1` and `move` over the button): the
bubble "Enable Silent Message" is drawn centred above the button, and the button stays where it
was without hover (within 2 px, measured in two differently cropped grabs).

ChatButtons.js itself (`chatBarButton` / `addChatBarButton`) works on the mac now that the
IDENTIFY rewrite runs there (see Gateway): `chatProps()` needs the channel from ChannelStore, which
only gets the cached guilds' channels from the full READY. **Checked live**: with SilentMessageToggle
enabled, its button is drawn left of the gift button in cinder forge #general.

## Gateway (platform/mac/gateway_mac.cpp)

Inbound frames go through `gateway_parse_a/b` as before. Added: the outgoing websocket send
(IDENTIFY rewrite, op 14/37 interceptors) and event injection (frames Cinder makes, decoded as if
the server sent them), the two Windows features of core/gateway_out.cpp and core/vpcore.cpp.

| symbol | mac (2.0.101652) | how it was checked |
|---|---|---|
| `gateway_decode` | 0xc1ed680 | the one function that calls both `gateway_parse_a` and `gateway_parse_b` (mac_symbols.gateway_parsers) |
| `gateway_decode_text` | 0xc1ed064 | the small caller of decode that stores (ptr, len) with `stp x1, x2, [x29, #-0x10]` (the other wrapper, 0xc1f015c, takes &Vec) |
| `gateway_on_message` | 0xc1eee20 | the decode caller over 0x60 bytes with `add x0, x0, #0x3xx` before its first bl (structural; its anchor was already in the map) |
| `gateway_poll` | 0xb55ba40 | the one caller of on_message |
| `gateway_ws_next` | 0xb6fb5a0 | the bl in gateway_poll whose result is compared with -2 (`cmn xN, #2`) and then mapped `sub x8, xN, #0x17; mov w9, #7; cmp xN, #0x16; csel` (Windows: `sub rax, 0x17; mov ecx, 7`); its only caller is gateway_poll |
| `ws_buffer_frame_a` / `_b` | 0x7b7ad28 / 0xc208a80 | the two tungstenite codecs reference "Bug: can't write to vector"; buffer_frame is the unique caller of each that tests `ldrb w8, [x0, #0xf8]` in its first 16 instructions |
| `bytes_static_clone` | 0xd8505f4 | (already mapped) STATIC_VTABLE is decoded from its `adrp/add x9` at +4: 0x19103708, drop (vt[4]) is a bare `ret` |

ABIs (arm64: results over 16 bytes come back through x8, so every hook enters through
mac_sret_entry and calls the original through mac_sret_thunk):

* `buffer_frame(x8 out, x0 self, x1 stream, x2 &Frame)`: the Frame's payload is a bytes::Bytes
  `{vtable, ptr, len, data}` at +0. Cinder reads the op from the first bytes, calls
  cinder_js_gateway_send, and on a rewrite drops the old payload through `vt[4](&data, ptr, len)`
  and puts `{STATIC_VTABLE, buf, n, 0}` in its place (the buffer stays in a ring of the last 8, wiped
  before reuse). **The token:** the log holds only the opcode, the lengths and which capability bits
  changed, e.g. "gateway out: op 2 rewritten, 2119 -> 1358 bytes, capability bits changed: 0".
* `on_message(x8 out, x0 transport, x1 ptr, x2 len, x3, x4)`: None is -1 in out[0]. Queued frames are
  decoded here first through `gateway_decode_text(x8 out, x0 transport, x1 ptr, x2 len, x3, x4)`
  with the same transport and x3/x4.
* `ws_next(x8 out, x0 &state (gateway_poll's state + 0xa10), x1 cx)`: the Windows layout. out[0]
  Pending -2; a websocket message is 26 (branch 3), out[1] its kind (Binary 3), out[2..4] its Vec<u8>
  {cap, ptr, len}, which gateway_poll moves to state+0x5f8 and hands to on_message as (ptr, len).
  When frames are queued and the poll is Pending, Cinder returns an empty binary message whose ptr is
  its own static byte (cap 0, never freed); on_message recognises that pointer, decodes the queue and
  returns None. The task is woken through the Waker in cx (RawWakerVTable {clone, wake, wake_by_ref,
  drop}; Cinder keeps its own clone). A 4-way select at 0xb6f1590 (mapped with `#3`) looks similar
  but only runs until HELLO; it is not the steady-state poll.

**Checked live** (main account, CINDER_REST_GET_ONLY=1, view only): all five hooks MH_OK; IDENTIFY
rewritten (2119 -> 1358 bytes) and READY full (1.45 MB instead of the partial one). Debug
`gwfake <frame>` injected a local-only MESSAGE_CREATE in cinder forge #general: decoded in the same
millisecond it was queued and drawn at once. `gwfake` of its MESSAGE_DELETE went through
MessageLogger (rewritten to MESSAGE_UPDATE, red "deleted" label), and `msglogclear <id>` (what the
"Clear Message History" menu item runs) injected the MESSAGE_DELETE that removed it from the chat.
The menu itself showed MessageLogger's items on that message. CINDER_GW_PROBE=1 logs on_message's
first calls (pointer and length only).

Debug click coordinates are window points (top left); `grab` images are drawable pixels, 2560x1600
for a 1402x876 point window here (about 1.826 px per point, not 2). A computed click on a menu row
once landed on a different row (Report Message; closed with Escape, nothing sent), so menu actions
are tested through debug commands, not coordinates.

## Cinder page: folders and Backup & Restore (platform/mac/backup_mac.mm)

No Phoenix symbols. native_page.cpp's Windows code (ShellExecute, IFileDialog) has `#else` branches
that call `mac_open_dir(which)` and `mac_backup_start(export)`. The page itself is the same on
every platform (laid out like Vencord's "Vencord" tab: Quick Actions grid, Settings switches,
Notifications, Backup & Restore); its styles follow `native_tree_style_ok()` like everything else,
and the status line comes from `mac_backup_status()` on the mac. Folders open in Finder (`NSWorkspace openURL:`).
Export uses `NSSavePanel` and import uses `plat::pick_file` (`NSOpenPanel`), both `runModal` in a
main-queue block after the click, then the same JSON handling as Windows: Cinder backups replace
settings.json, Vencord backups go through `cinder_import_vencord`. **Checked live**: "Open user
plugins folder" opened it ("open folder ...: ok"); the test build's `backup export <path>` /
`backup import <path>` (the same functions without the panels) wrote `{"cinder": 1, "settings":
...}` and read it back ("Settings imported." on the page); "Export Settings" opened the save panel
("backup: export clicked"; the debug commands sent after it were not run, which fits the modal
panel holding the main queue, but the panel itself was not observed). Choosing a file in the
panels was not checked: the panels cannot be driven from the ssh test session.

## Themes: not ported

Blockers, besides the symbols:
* **No page.** settings_entry_mac.cpp borrows only two pages of the staff category (Cinder,
  Plugins); the third (Developer Options) keeps Phoenix's own visibility, so a Themes page needs
  another page source.
* **Shared file.** ui/themes.cpp is Win32 (FindFirstFileW, VirtualQuery, `__try`). PR #1
  (linux-native-ui) rewrites those same lines (core/seh.h `SEH_TRY`, core/wpath.h), so compiling it
  on the mac should build on that PR rather than fork it.

Symbols (none verified): `theme_current` is mapped (toast_mac.cpp hooks it; call it through
`toast_theme_current_orig()`). `theme_tokens_json`: the built-in theme blob (`{\n  "name": "Man...`)
is at 0x1293b1be (one match). `theme_rebuild_derived`: no function references all of
"gg sans mono", "shadow-high" and "shadow-low" on the mac (3, 2 and 1 referencing functions), so the
Windows string rule does not carry over as is. `theme_builtin` (Windows: `base + id * 0xc28` after a
lazy init): small functions with `#0xc28` and a multiply-add are 0x98c1a3c, 0x9d23e94, 0x9d23ee8 and
0x9d25e7c, none checked. `theme_resolve` and `app_refresh_windows` were not searched. The ThemeDef
offsets (table +0x60, id +0xc24) and whether resolve returns through x8 are unchecked.

## Settings footer text (platform/mac/ui_inject_mac.cpp)

Phoenix's build line ("stable 693288 (5d078b9) · 0.0.421 arm64") is the design system's Text:
`Text::new(w0 = typography variant 0x18, &String, Location)` (0x71e9740) followed by
`mov w8, #3; str w8, [text + 0x2d8]` (colour 3). Variant 0x18 in the typography table (0x18c7fd28,
stride 0x28) is 10 px font, 12 px line height, weight 400. Text's render (0x9882cc0) maps colour 3
through a byte jump table to the palette word at +0xad0 (u32 0xRRGGBBAA) of
`theme_current(app)->[+0x18]` (+0x10 when `[+0x10]` is 2, +0x70 unless it is 0). The fields
`footer_text_size` (10) and `footer_text_colour` (0xad0) carry these to the runtime, which draws
the "settings-footer" slot's text in them. **Checked live**: the Cinder line's glyphs are the build
line's colour, 0x81828aff in the dark theme, at the same left edge and size. The rows keep their
own pitch: Phoenix's rows are 12 px lines with a 4 px gap, the slot follows the last row directly.

## Startup order (platform/mac/main_mac.cpp, init_last.cpp)

dyld runs a dylib's initialisers in link order (`__TEXT,__init_offsets`), and a file's
`__attribute__((constructor))` runs before that file's own dynamic initialisers. The old build
ran `cinder_ctor` 7th of 18, ahead of `__GLOBAL__sub_I_` of main_mac, minhook_arm64, native_page,
settings, symbols, toast_mac and ui_inject_mac, and started `cinder_main` on a thread from it. That
thread raced the rest. When it won, `cinder_settings_init` loaded settings.json and settings.cpp's
initialiser then reset `g_path`/`g_settings`: every plugin read as its default (PlatformIndicators
off although settings.json enabled it; touching the file did not help, the path was empty). It was
intermittent, and it is what made a test user plugin look like the cause. A test build with a
300 ms sleep after the thread start crashed on every launch (minhook's `unordered_map` used before
its constructor ran). Now the constructor only prepares the start, and `cinder_init_last` in
init_last.cpp, which build.sh links after every other object, starts the thread. Check with
`__init_offsets`: `cinder_init_last` must be the last entry. With the same 300 ms sleep the fixed
build started PlatformIndicators on 3 of 3 launches, with no crash. Windows is not affected: the CRT
runs all initialisers before `DllMain`, and the thread `DllMain` creates cannot run before the
loader lock is released.

## Not on the mac, or not mapped

| Windows symbol | why |
|---|---|
| `ui_gpui_wndproc` | It is the Win32 WndProc. gpui's macOS platform layer has none. native_page.cpp uses it to find the redraw token offset (`find_token_offset`) for the 0x405 post; the mac runtime forces frames through `window_request_frame` instead (see Frames). |
| `ui_alloc_or_oom` | Not found: a search for its shape (`cbz size; bl alloc; cbz x0; bl handle_alloc_error`) found nothing on the mac build. It is probably inlined, but that was not confirmed. `rust_alloc` is mapped instead: `__rust_alloc(size, align)`, the function before `__rust_dealloc` that uses the same allocator static (0x192edac0; it is a byte-counting wrapper). Note the **swapped argument order**. The runtime must not call it with size 0 (return `align` as the dangling pointer instead, as alloc_or_oom did) and must handle null (OOM). |
| `ui_switch_label`, `ui_switch_description` | Inlined into callers, as on Windows 2.0.101652. native_page.cpp already falls back to `ui_switch_inner_label`/`_description`. |
| `message_menu_next` | No Iterator::next over the menu pairs: it is inlined into `message_menu_collect` and Vec::extend, as on Windows 2.0.101652. |

## Windows symbols not attempted here

These Windows map names are in neither the mac map Cinder had (`~/cinder-test/vp-symbols.json`,
41 names) nor `mac_ui_symbols.build()`. The other mac locator work may already cover some of them.
They were out of this task's three priority groups and were **not attempted**:

* UI injection / composer: `entity_handle_clone`, `entity_read_rich_text`, `entity_weak_drop`
  (ui_inject.cpp), `rich_text_set_text`, `reset_composer`, `smol_str_new`, `smolstr_new`,
  `string_clone`. Hint: `entity_handle_clone` is probably 0xa0d8db4 (28721 callers; the set_value
  closure calls it as `ldr x0, [env, #8]; add x8, sp, ..; bl`, matching Windows' clone of
  `env.field`), but this is unverified.
* Icons and menus: `context_menu_open`, `context_menu_open_fn`,
  `modal_open`, `modal_open_fn`, `modal_close`, `modal_close_fn`, `modal_opts_vtable_lea`,
  `user_profile_open`, `slider_new`. (`toast_show`, `theme_current`, `smolstr_new`, `paint_svg` and the
  notice symbols are mapped now: see Toasts, Notices and Inline decorations; `header_time_build`
  and `member_row_a/b/c` too.)
* Chat / messages: `autocomplete_enter`, `chat_pane_type_id`,
  `click_msg_edit_handler`, `click_msg_reply_handler`, `emoji_query`,
  `relative_time_bucket`, `submit_classify`, `dm_order_update`, `workspace_lookup`.
  (`click_hitbox_is_hovered` and the `ui_site_chatbar_*` builders, apps included, are mapped now:
  see Chat bar buttons.)
* Members / profile / voice: `profile_roles_count`, `rtc_status_label`. (`header_author_name`,
  `role_text_color` and `voice_name_leaf` are mapped now: see Author names and name colours.)
* Theme: `theme_builtin`, `theme_current`, `theme_rebuild_derived`, `theme_resolve`,
  `theme_tokens_json`, `app_refresh_windows`.
* Transport: `client_mods_false`. (`gateway_decode`, `gateway_decode_text`, `gateway_ws_next` and
  `ws_buffer_frame_a/b` are mapped now: see Gateway.)
* `ui_aux_*` (13 names): helper functions that native_patterns.py uses only to check its Windows
  byte patterns (`calls` entries). The mac locators don't use byte patterns, so they are not needed.

## How each symbol is anchored

The docstrings in `patcher/mac_ui_symbols.py` are the reference. In short:

* Strings: sidebar ("sidebar.nitro.offer-badge"), page_changed ("account_paneldata_and_privacy_panel"),
  message_menu_item ("add-reactionreactions"), icon_names, category table
  ("USER_SETTINGS_USER_SECTION" in a qword run referenced by the sidebar), update_entity and
  field_state_new ("mana_gpui::field_state::FieldState").
* Panic Locations: text_paint (text.rs:857 + :878), paint_line (line.rs:834 + :835), switch_row
  (forms.rs), deferred_into_any (element vtable methods reach elements/deferred.rs).
* Struct writes, found by scanning instruction words: Div::new (`mov w2, #0x4f0`), flex/flex_col
  (`strb .., #0x277/#0x278`), style_mut (`ldr x0, [x8, #0x410]`), items_center, gap, switch_new
  (+0x250, memcpy 0x1e8), button_new (+0x1b0/+0x1b8), select setters (+0x2f8/+0x298/+0x1f8 with
  memcpy 0x470), select_option_new (+0x130/+0x134), text_input_new (+0x298 in the first
  instructions), field_state_text (+0xb0, App+0x28, +0x38), set_page/page_changed/dispatch (the
  page byte).
* Call graph: page_vec/title/icons/visible/header (callees of the sidebar), spacing (4th call of the
  Switch row), Div::child family (callers of the children push, which is found from the Switch
  row's `child::<Switch>`, classified by what their into_any moves), entity_map_get (1st call of
  field_state_text), select_new (call sites of select_label), the line-paint wrappers (callers of
  paint_line), rich_text_glyph_runs (caller of shaped_line_paint_runs), message_menu_collect
  (caller of message_menu_item), rust_alloc (via mac_symbols.rust_dealloc's allocator static).
* Debug impls: the StyleRefinement layout and its enums (`_style_layout`, see "The whole
  StyleRefinement layout"); the element id from the "mana-scroll" functions.
* Message top: msg_text_build (the "age-verification-retry" function's callee holding the
  16.0/22.0 immediate), the node API from the reaction bar ("\rreaction-bar-"), the message id
  from msg_text_build's `ldr x1, [props, #K]` (see "Above the message text").
* Ties between identical monomorphised copies are broken by caller count (the same rule as
  phxpatch). A locator raises when the top candidate doesn't clearly beat the next one.
