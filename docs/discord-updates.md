# When Discord updates

Cinder hooks and calls Phoenix's own (Rust, stripped) functions and reads its structs. Function
addresses move with every build, and struct fields move with many. This is how both are found,
what happened on the first real update (2.0.101321 to 2.0.101652, December 2026), and what to do
when a new Phoenix build comes out: start with [Checking a build](#checking-a-build).

## How addresses are found

`patcher/update.py` copies the newest installed Phoenix build, patches it, and writes
`vp-symbols.json` next to `cindercore.dll`: the build's version, every function and data address the
runtime asks for (`cinder_symbol` / `cinder_symbol_opt`, each with the first 16 bytes found there),
and the struct offsets found for that build (`"fields"`). The runtime checks a function's bytes
before it uses the address, so a wrong or stale entry is skipped, never called.

The addresses come from `patcher/phxpatch.py`:

- **Scans** (`sym_*` finders): string references, call graphs and instruction shapes, for the
  gateway, REST client, text painting, settings sidebar and similar. They describe the shape of
  the code, not its bytes, but compiler changes still break some (see below).
- **Patterns** (`patcher/native_patterns.py`, made by `patcher/gen_native_patterns.py`): the start
  of each function with everything that moves between builds masked out, long enough to fit one
  function only, pinned by calls, data or a neighbour when it also fits others. Each pattern also
  carries what the function references (`refs`: the Discord source files named by its panic
  Locations, the start of its string literals); a hit must share one of them, so a short prologue
  cannot land on an unrelated function.
- **Derived symbols**, checked two ways where a wrong answer would be called (`modal_open`,
  `modal_close`, `context_menu_open` through Phoenix's workspace hook table;
  `modal_opts_vtable_lea`; `chat_pane_type_id`; `theme_tokens_json`).
- **A check only** `client_mods_false`: not used by the runtime. update.py prints a WARNING if it isn't found.
- **Discord's own elements for people** (`patcher/look_elements.py`: `look_*`, Windows): the avatar and the display name that
  `runtime/ui/user_look.cpp` puts into Cinder's trees. The runtime writes fields into them, so an address alone isn't enough: the
  whole constructor, the setters and what the render reads have to be those of one known layout. The map gets the size of the struct
  (`look_avatar_size`, `look_name_size`; a second layout of the same size has a 1 above it, 0x10118), and `runtime/ui/user_look_layout.h` has the offsets for each size. After an update that changed
  one of them the finder refuses it, people stand still in Cinder's windows, and nothing else is lost. For a new layout, add its
  constructor and offsets to both files (`patcher/tests/test_look_elements.py` compares them).

## Adding a symbol

Every symbol is declared once in `patcher/cinder_symbols.py`: its name, the platforms whose
patcher finds it (`w`, `l`, `m`) and where a map without it is refused. The optional sets each
platform uses (`phxpatch.OPTIONAL_SYMBOLS`, `LINUX_OPTIONAL_SYMBOLS`, `cinder_mac.REQUIRED`) come
from there. To add one:

1. A line in its feature's group in `cinder_symbols.py`.
2. A finder in each platform's patcher, registered under the same name (`phxpatch.SYMBOLS`,
   `LINUX_SYMBOLS`, `mac_ui_symbols.SYMBOLS` or `mac_symbols.build_map`).
3. The runtime lookup (`cinder_symbol_opt("name")`, or a name table).
4. `python patcher/tests/test_symbol_decls.py`. It checks that each registry holds exactly the
   declared names, and that every name the runtime looks up is declared and not one typo away from
   one.

### Changing the Mac finders

The Mac launcher takes a signed map only when exactly its own finders made it. It compares one hash
over `mac_symbols.py`, `macho.py`, `native_anchors.py` and `mac_ui_symbols.py` (`buildinfo.MAC_FINDERS`)
with the one in the map. Any change to them, even to a comment, puts every Mac back to scanning until there are new
maps. Nobody sees an error: only `launcher.log` says "made by other Mac finders". So say in the pull request that it
changes one of these four files.

## Struct offsets

The runtime was written against 2.0.101321 and reads about 260 fixed struct offsets. 2.0.101652
moved many of them: message menu items grew from 0x210 to 0x218 bytes, the message pointer in the
menu context went from +0x38 to +0x40, settings window fields moved (+0x65c to +0x614), the gateway
transport grew by 0x10, the app state's DM list moved (+0x4d90 to +0x4800).

So the runtime knows which build its constants were checked on (`kCinderBaseline` in
`runtime/core/symbols.h`). On any other build every subsystem that still uses fixed offsets stays
off and says so in the log (`... off: its struct offsets are checked on phoenix-2.0.101321, not on
...`); the Cinder settings window still opens. A subsystem comes back on a new build once its
offsets come from `cinder_field(name, baseline)` instead of constants.

Plugins' native sides (`plugins/<name>/native.cpp`) do the same through `NativePatch`'s `portable`
flag: a portable patch takes its offsets from `cinder_field` (off on `kNoField`) and starts on
every build; the rest wait for the checked build, and the log and `health.json` name them (`native
plugin hooks waiting for a checked build: ...`). All of Cinder's own are portable by now. On
2.0.101652 these start this way:

- ReplyTimestamp (fields `reply_ref_id`, `reply_author_name_len`) and TypingTweaks (no offsets).
- CallTimer: no offsets. Its `rtc_panel_text` pattern spells out a frame size that grew; the
  finder takes the function in `voice\rtc_panel_text.rs` that calls `rtc_status_label` and is
  called from the voice panel (`voice\panel.rs`; the overlay has a copy).
- ShowAllMessageButtons: fields `hover_bar_extra_kinds`, `hover_bar_delete_only`. The finder takes
  the "msg-bar-" render that tests the delete-only flag first (the "rule" string its pattern
  referenced is merged into another literal on 2.0.101652).
- CharacterCounter: fields `char_counter_*`. 2.0.101652 inlines `char_counter_state` into its
  caller, `char_counter_props` (the chat composer's counter props, found there and on
  2.0.101321), which the plugin hooks instead, counting the draft's UTF-16 units as Phoenix does.
  The edit field and the forum and forward composers have their own copies there, left alone
  (2.0.101321's `char_counter_state` served the chat composer only).
- PinDMs: fields `dm_key_flag`, `dm_key_channel`, `dm_update_changed`. `dm_order_rebuild` is
  `dm_order_update`'s first call; `dm_sort_key` is the key builder its `dm_order.rs` helper calls.

- Styled display names (`ui/display_name.cpp`): no fields. The icons of a styled name painted in
  its canvas are drawn under the content mask the effect painter was entered with: gpui Window's
  mask stack (`Vec<Bounds<Pixels>>`, ptr +0x2cd0, len +0x2cd8, read by `Window::content_mask`) is
  lowered for the draw and restored. The field `window_content_masks` has the pointer's offset on
  newer builds (0x2e68 on 2.0.101989, 0x4200 on 2.0.102086 and 2.0.102113, read where the painter
  pushes a mask); without it the masks are left alone and an icon outside the painter's bounds stays
  clipped. On these builds a glyph of a styled name is 0x40 bytes instead of 0x38 (`{dx, dy}` at +0x10 is
  new, the rest moved up by 8), so their painter is the symbol `display_name_paint_40`: a Cinder that
  knows only the old glyphs doesn't find `display_name_paint` and leaves these names alone.
- BetterUploadButton: field `composer_plus_bounds`. 2.0.101652 inlines the upload and menu calls
  into `composer_plus_clicked`, so its pattern no longer fits; the finder follows the composer
  "+" button's click listener, a leaf thunk that reads the click count from the ClickEvent and
  jumps to it.
- VolumeBooster: no offsets. Both its places are found from the user menu's volume item (the
  function keying "user-volume"): `volume_to_slider_position` is its small callee with the
  curve's constants (6.0, 20.0, cap 200.0; an extra `xorps` on 2.0.101652 broke the pattern), and
  `volume_slider_call_ret` follows its one `slider_new` call with min 0 and max 200.0 (it was a
  hard-coded 2.0.101321 address before).

`patcher/fields.py` finds offsets like functions: an anchor is an instruction in a known function
that uses the offset; it becomes a window of instructions around it with registers,
displacements and immediates dropped, grown until it is unique in that function. On another build
the same window is found in the same (matched) function and the operand is read there. Fields
that live only in stack-built values (for example the menu item's label and id) have no such
instruction; the runtime learns those from the values themselves (a known id such as "reply" is
an inline SmolStr, a label is a static SmolStr) and stops when they do not fit.

## Finding functions on a new build

`patcher/port_symbols.py old.exe old-map.json new.exe new-map.json out.json [names.json]` finds
the functions the new build's map lacks:

- candidates from independent sources (functions referencing the same source files or strings,
  callers of known callees, callees of known callers; a source naming more than 50 functions is
  dropped), ranked by how many sources name them, then by a score (instruction sequences with
  registers and offsets dropped, shared references, size, constants, and whether the known
  callees are called at their new addresses);
- the bar is calibrated on the pairs both maps already have; callee pairs of matched functions
  (aligned call sites, scored themselves) feed the next round;
- each match is then checked independently: run in reverse (the new function's candidates on the
  old build must rank the old one first) and the old callers whose new addresses are known must
  call the new one; a match failing either is "doubtful".

It is a ranker for review, not an auto-porter: "found" pairs still go through the generator's
own check before they ship.

## What happened on 2.0.101652

- 13 scans failed, each for a compiler or code change: an extra wrapper above the REST future,
  a moved field the gateway scan keyed on (+0x338 to +0x348), the tokio context getter and the
  menu iterator thunk inlined into their callers, `and [rcx+0x18], 0` becoming `mov`, the menu
  item-id list gaining "edit", the settings gate byte moving (`shr rdx, 0x30` to `0x38`). All 13
  now describe a shape that holds on both builds.
- 87 of 197 symbols resolved before those fixes, 100 after. Two pattern hits were wrong
  (dm_row_render on the Nitro trial upsell, ui_site_chatbar_emoji on a devtools panel); the
  `refs` check removes both.
- port_symbols.py found 31 of the 51 functions the runtime uses that were still missing, every
  one passing both checks; 8 more are ranked but undecided and 12 have no candidates (mostly small
  helpers inlined or merged on the new build).
- The user, channel, group DM and server menus changed shape: items grew (0x210 to 0x218, server
  records 0x488 to 0x498), both Vec::push functions were inlined into the builders, and the u64
  item constructor lost its (out, label, u64) wrapper. phxpatch now finds the finishing functions,
  the user menu's collector, the server menu's record constructor and click dispatcher, each
  list's grow_one and the constructor itself from the builders' code (same answers on 2.0.101321,
  where the old map is unchanged). The runtime pushes as the builders do and reads back the label
  and the captured u64 of every item it makes before using it; the emoji, role, profile and search
  result menus stay baseline-only.

## What happened on 2.0.101989

- gpui was updated and moved from `vendor/gpui-pre` to `vendor/gpui`. Source paths are looked up
  under both names (`SRC_RENAMES` in phxpatch.py and macho.py) and refs are compared under the old
  one, so patterns and anchor rules made on older builds still match. gpui's line numbers moved,
  so text_paint is now the text.rs function with the 0x38/0x5c strides, and paint_line (moved to
  Discord's line_layout/discord_bidi.rs) is the callee of text_paint that both line wrappers call.
  A pattern hit must share a Discord-specific ref when the function had one; gpui's app.rs alone
  matched an unrelated function for click_row_render.
- 7 required symbols failed at first; all resolve now. Windows: 132 of 219 symbols before the
  fixes, 146 after (0 required missing). 2.0.101321 and 2.0.101652 give the same maps as before.
- The gateway stream's item enum grew: its dispatch is `tag - 0x18` over 8 kinds (was `- 0x17`
  over 7), so Ready(Message) is 27 (was 26). The patcher reads it from the case that reaches
  gateway_decode_text (field `ws_message_tag`) and the runtime writes that tag when it injects.
  The Message case itself is the same code: Pending -2, then a 3-entry `tag - 2` jump table whose
  cases are in the same order with the same String/Vec reads (Binary 3 is its second case).
- RequestOpts grew from 0x2a0 to 0x2b8 bytes: one more None at +0x210 and every field from the
  old +0x210 on 0x18 bytes later. Field `rest_opts_size` (from the routes' copies before
  rest_request); RestAPI is off for a size that core/request_opts.h doesn't know.
  Canary 2.0.102155 has 0x2e0 bytes: only what starts as 0, from +0x280 on, moved or is new. The
  defaults of all three sizes, and where they were read, are in that file.
- The message context menu builder now takes a 16-byte menu entry by reference: (out, &ctx,
  &entry), kind at +0, flag at +1 and a payload at +8 that only copy-project-id reads; the item ids
  sit in a separate leaf (`id(&entry) -> &str`) and items are 0x220 bytes. The kinds moved too
  (kind 0 is add-reaction). message_menu_item (the by-value builder) is refused there, and the
  patcher finds this one as `message_menu_entry_item`: the one function calling the id leaf, which
  sits right before the item-id blob. message_menu_collect is Vec::from_iter over the entries as on
  2.0.101652 (`add r, 0x10` per entry), and the context is read as there (`menu_ctx_message`
  +0x40, through fields.py FUNC_ALIASES). core/context_menu.cpp hooks the pair with 16-byte
  entries: Phoenix's entries pass on as they are, Cinder's and the donors' as {kind, flag, 0...}.
- The user menu is built from a list of 0x28-byte item kinds. menu_user_build (0x1264bc0) keeps
  2.0.101652's arguments (out, user, Option<guild> as tag and id, &options of 0xb8 bytes, ...): it
  builds its context, has the list builder (0x1264771) make the items, kind by kind with the
  per-kind builder (0x1260b26), and hands the Vec to the collector 0xa0587cd(out, &Vec), the
  menu_user_collect hook. With no server and a DM it takes a shortcut, dm_menu.rs (0x125d5f9), which
  collects with the same function. The per-kind builder also collects its submenus with it, so
  nav_menus.cpp counts the per-kind builder's depth (`menu_user_kind_build`) and adds plugin items
  only at depth 0. Two more builders loop over the kinds themselves, (out, user, guild, ...):
  `menu_user_build_guild` (0x1265530) and `menu_user_build_members` (0x1265cd2, the guild settings
  members page); both are hooked as the user menu, with a context only when the user id is a
  snowflake. Nothing calls menu_user_build_guild directly: it is the entry after menu_user_build in
  an .rdata table of user menu builders (RVA 0x14260c20, registered by 0x14052a5 with `lea` at
  0x140554a), which also holds 0x14d54a0, a `jmp` thunk to the members builder (0x14d4420 calls it
  directly too). The patcher finds all of them from the per-kind builder (builders.rs, "Mark As
  Read"), which calls the list builder and is called back by it; it takes the server builder only
  where it stores {1, its r8} on its stack and hands that to the per-kind builder as r8. The field
  `menu_user_by_kind` says which shape a build has (0 on 2.0.101321 and 2.0.101652, 1 here); off
  the baseline nav_menus.cpp needs the per-kind builder unless it is 0. menu_item_new_u64,
  menu_items_push, menu_guild_items_push and rc_alloc stay absent as on 2.0.101652. ui_alloc_or_oom,
  which stood in for rc_alloc there, is gone too: the emoji menu's click boxes come from `rust_alloc`
  (size, align; null when out of memory), as Discord's own do.
- menu_profile_actions_build (the profile "..." menu, 0x14d54b0) is the one user_menu.rs function
  naming full_profile_overflow_menu, as on 2.0.101321 and 2.0.101652; its arguments and output (a
  Vec of 0x220-byte items) are as there.
- The channel, group DM and server menus' items grew (0x220, server 0x4b0): the item template only
  grew at its end (label +0xb0, id +0xc8, click +0x10/+0x18, server id +0x1a0 and label +0x1b8 as
  before, and each item is read back off the baseline), so nav_menus.cpp takes those sizes, and
  ContextMenuApi.openContextMenu (the same items) works. The disabled flag of a 0x220 item is
  +0x203 (the template's `mov word [item+0x1e3], 0`, 8 bytes on from 2.0.101652's); a server
  record's is +0x49e (the inverted flag is stored there before the 0x4b0-byte copy, at three sites,
  as +0x486 of 0x498 at three sites on 2.0.101652).
- The settings host was refactored: no `sidebar.nitro.offer-badge` string, and set_page stores the
  page through a conversion call (a navigation id at state + 0x3e0, then the page
  at + 0x3e8) instead of one byte store. The sidebar, page list, icons, visibility, header
  and title resolve; settings_set_page does not, so the patcher writes the page and previous-page
  offsets as fields (`settings_page_off` 0x3e8 from the body dispatcher, `settings_prev_off` 0x1e0
  from on_page_changed's compare of the page with the previous one), as on Linux and macOS.
  The body dispatcher's empty case (Account) now returns on its own instead of jumping to a shared
  tail; the runtime accepts it as the case several pages share.
- The Switch, Button and Select grew: Switch 0x260 bytes (inner part 0x1f0, checked +0x258,
  on_change +0x248), Button 0x360 (label +0x1e0, on_click +0x2e8, icon/scale/variant +0x33a/
  +0x350/+0x357), Select 0x478 (label/value/options setters +0x300/+0x2a0/+0x1f8, on_change
  +0x3a0; SelectOption still 0x138). The patcher finds the builders by shape (Switch::new by its
  stores, Button::new by its label move, Select::new as the most called &str constructor of
  hosted/select.rs with its setters after it, Button's and Select's into_any by their type names)
  and writes the sizes and slots as fields (`ui_switch_size` ... `ui_select_option_size`,
  `ui_button_icon/scale/variant`), read on every build: 2.0.101652 gives the constants the
  runtime had (0x258/0x1e8/0x240, 0x330/0x2c0, 0x470/0x398, 0x138). With the widgets and
  Div::child::<TextInput> found, the settings pages, text fields and plugin modals (whose backing
  entity is a FieldState) are on again.
- Plugin elements (chat bar buttons, the other ui_inject slots) need only the Div builders. Before
  2.0.101989 they started with the settings entry; now vpcore starts them on their own. gpui moved
  Interactivity's boxed style from +0x410 to +0x448 (field `ui_style_box`, from Div's style()); the
  StyleRefinement inside is unchanged (every style() caller writes the same set of offsets on
  2.0.101652 and 2.0.101989). Div::flex is found by its store (display +0x277 = 1); Div::flex_col and
  alloc_or_oom were inlined everywhere, so Cinder writes flex_direction (+0x278 = 1) itself and
  wraps `rust_alloc` (Div::new's allocation). Interactivity's element id (for scrolling) moved with it,
  0x390 to 0x3c8 (field `ui_element_id`, from mana's Scroll as on Linux: the accessor's result is tested at +X against 0xff before it names its div "mana-scroll", the same accessor and X in
  every such function); without it element trees neither scroll nor clip. Only the baseline keeps
  0x390 when the map lacks the field; other builds then leave scrolling off.
- Redraws (a wheel or a key over a Cinder modal, a click's settle frames): Cinder posts GPUI's
  "force update window" message with the window's validation token, and that message moved from
  WM_USER + 5 (0x405) to WM_USER + 4 (0x404). The token check also moved out of the window
  procedure into the function that handles the validated WM_USER messages (`cmp r9, [rcx + T]`,
  rcx the window inside its RcBox), and the token from RcBox+0x1ac8 to +0x1b20. The runtime's old
  byte scan found nothing, so nothing redrew: a View Raw body clipped but did not move under the
  wheel until something else drew. The patcher now reads both off the window procedure (fields
  `ui_redraw_msg`, `ui_redraw_token`: the validated case that, before its first branch, calls the
  draw with force set, the draw being the function the same code also calls unforced);
  without them only the baseline scans for itself.
- Plugin element clicks: Hitbox::is_hovered is the same code (new Window offsets) and is found by
  its shape. The mouse-down listener Vec is still at Interactivity+0x198 and the button at event
  +0x10; App's propagate byte moved from +0x5f0 to +0x5f8 (fields `listeners_mouse_down`,
  `app_propagate`, read from the listeners as on Linux). The mouse-move Vec is still +0x1e0
  (field `listeners_mouse_move`, found as on macOS: the hovered listener reading the event's
  position and no button is pushed to it and to +0x1f8, and it must be mouse-down + 0x48).
  Plugin element clicks need only Hitbox::is_hovered and a push; message clicks, hover and
  keybind commands each turn on only where their own symbols and fields are found (one log line
  for each that is off). Window's modifier block moved from +0x413e to +0x43c8
  (field `window_modifiers`: the offset every gpui Shift test `bt dword [r + M], 0x10` uses); Shift
  is its third byte. The row hook (click_row_render), the row's message id (+0x7f8) and the
  Reply/Edit handlers are found as on 2.0.101652; they run fault-guarded, and a fault turns message
  clicks off.
- The message body builder was split: the function using "age-verification-retry" is only the
  second half of 2.0.101652's and is called through a closure (0x6572ae0, no direct callers); the
  half that called msg_text_build (the text sizes 16/22) is elsewhere. So msg_text_build is found by
  itself now (`_message_text`): the one function that starts by asking whether there is any text,
  sets the sizes 16, 22 and 14 and hands the message's id on. The row above the text
  (ui/message_top.cpp) is on again with it, not yet seen live on Windows.
- Every TSX plugin's native side is portable (NativePatch/NativeHelper `portable`), so only
  the debug probes (`build.cmd probes`) are left to 2.0.101321. The five plugin symbols whose patterns stopped
  fitting have scans that find them on 2.0.101321, 2.0.101652 and 2.0.101989 alike
  (patcher/tests/test_build_scans.py checks them against the builds named in
  CINDER_TEST_PHOENIX):
  - char_counter_render (CharacterCounter): the render has six copies, one per composer kind, and
    the "char-count-host" builders now reach it through the "char-count" builder and a small
    wrapper; the scan follows each host's calls (up to four down) to its nearest render, and all
    hosts agree (0x11f3ca32). It reads the kind and the remaining count before testing the kind,
    so char_counter_remaining has a new window (ALT_WINDOWS); the other props offsets and
    counter_props are unchanged, and the first SmolStr::new is still the number.
  - dm_order_update (PinDMs, 0xbe12da0): the caller of the dm_order.rs sort helper that reports a
    change with the values 0xff at +0 and 8 at +0x18. Same arguments, same rebuild
    calls; dm_order_rebuild and dm_sort_key still fit their patterns (the _dm_order scan for the
    key finds nothing on this build).
  - profile_roles_section (AlwaysExpandRoles, 0x116921c): the call after the role-count helper's
    to a function keying "pb-roles-last-"; the expanded byte is still the helper's 6th argument
    and the toggle the section's 10th.
  - rtc_panel_text (CallTimer, 0xa2da2d9): same code; the voice panel moved to its own crate
    (discord-desktop-voice-view/src/voice_panel.rs), which the scan now accepts as the caller.
  - spotify_auto_pause_poll (SpotifyCrack, 0x11d3e4e0): the future grew, its state byte moved
    from +0x330 to +0x3f0. New field `spotify_poll_state` (from the poll's `movzx eax, byte ptr
    [rcx + S]`); the runtime reads the same instruction itself when a symbol map lacks the field.
- paint_svg gained a 9th argument (an Option by reference, None = -1 at +8); the patcher takes the
  8-argument wrapper Phoenix itself uses, so the runtime's call is unchanged. A LineLayout's
  ShapedRun grew from 0x20 to 0x40 bytes (font id +0x18 to +0x38; glyphs still at +8/+0x10), field
  `text_run_size`. Linux's runs grew too (0x28 to 0x30, seen on Linux 2.0.101989): inline_icons.cpp
  still uses 0x28 there. TextLayout::paint lost its App argument (paint(state, pass, window); r9 is
  left over from the caller), and paint_svg needs the App: inline icons use the App Cinder
  captured (modal_app) where field `text_paint_app` is 0. Passing the stale r9 crashed Discord in
  its first icon paint.
- RenderImage's fields all sit 8 bytes later: it starts with a new field, an Arc of nothing (0x10
  bytes, counts 1 and 1) that RenderImage::new (inlined; 0xb813d80, 0xea4de15) always sets. The
  patcher reads the shift from those constructors (field `render_image_shift`, 0 before) and
  checks paint_image against it; inline_icons.cpp builds Cinder's images with the shift, an Arc of its
  own first, and the constructor's other fields (+0x50 byte 2, +0xe4 -1, +0x138 1.0, plus the shift).
  Linux has the same layout on 2.0.101686, 101989, 102170 and 102204 (scanner/src/finders/pictures.rs reads it).
  The Arc says whether the image is alive: a window keeps a Weak of it with the image's id, and takes
  the image out of its sprite atlas once the Arc is gone. So each image has its own, and Cinder ends it
  when it gives the image's memory back. One that is shared and never ends leaves every picture in the
  atlas for as long as the window is open. Until this every plugin `<img>` was blank on 2.0.101989. The display-name canvas paint, member rows, theme rebuild_derived (so
  themes) and several plugin helpers have no finder on this build yet. The window's redraw token
  is not found in the new window procedure, so a plugin element changes on Phoenix's next redraw.
- The composer clear closure has two look-alikes; the composer's is the one ChatPaneView's
  reset_composer builds (it starts with the pane's Option<ChannelId> check). pane_composer is
  +0x1aa8. The closure, Entity::read, the handle clone (TypeId at +0x10) and the weak drop are
  the same instructions as on 2.0.101652, and set_text still reads the text String at +0x30, so
  DraftStore, the chat pane's channel read and insertTextIntoChatInputBox can start (not
  live-tested yet).
- Unchanged and checked by code comparison: text paint (line 0x38, run 0x5c, ShapedLine +0xba0),
  ThemeDef (0xc28, table +0x60), toast_show, the notice functions and MessageNotice,
  submit_classify, header_time_build's arguments, the DM row's name Arc at row+0x48, the hover
  bar's extra-kinds Vec (+0x18..+0x30), tungstenite's buffer_frame. Moved and read per build
  (fields.py): channel_item_name/id +0x78/+0xd8, row_message_id +0x7f8, rail_items +0x380,
  hover_bar_delete_only +0x6c, composer_plus_bounds +0x478.
- macOS and Linux were not ported: gateway_mac.cpp still writes Message 26 and rest_mac.cpp the
  0x2a0 RequestOpts layout.
- The account panel moved from discord-desktop's ui/user_panel.rs to discord-desktop-workspace's
  frame_regions/user_panel.rs, as on Linux 2.0.101686: an absolutely placed frame region. A column
  wrapped around it moved the panel up (about 65 px, leaving channel-list space under it) and drew
  the accountpanel-above slot over the server list, so the patcher gives this build no
  ui_site_account_panel (the finder keeps to the old file). Off here with it: SpotifyControls'
  player above the panel and AccountPanelServerProfile's right-click menu (stock Phoenix has no
  menu on the panel). Both are back through the panel's card call (user_panels_child_call): the
  player as a card of its own, the menu as a layer over the account row. The hover
  tooltips' host is the server list's Home button on every build.
- gpui's AnyElement::new::<Deferred> (ui_deferred_into_any, the layer CSS zIndex and the hover
  tooltips' bubble are drawn on) no longer fits its pattern. Its scan finds it from Deferred's vtable,
  whose methods call the functions with a gpui-pre elements/deferred.rs Location (0xb10ed10 here).
  Without it the native page logged "deferred not found, zIndex ignored" and hover tooltips stayed
  off ("no layers").
- The guild being viewed comes as INITIAL_GUILD before READY, and READY then carries it without
  its channels. A gateway handler that needs who you are (UserStore.getCurrentUser) has no user
  yet for it, and Phoenix keeps what that frame carries: a channel update after READY doesn't
  change it (live, 0.35.3). ShowHiddenChannels changes the frame itself as the account of the last
  login (kept in its settings) when the guild's members include it, and otherwise hands that
  guild's hidden channels over from the stores once READY is through (showhiddenchannels_test.mjs
  covers both). Discord sends hidden channels obfuscated (channel flag 1 << 17). With the
  overwrite alone (0.35.5) they stayed out of Phoenix's list, through READY too, so Phoenix
  probably leaves obfuscated channels out whatever their overwrites say: ShowHiddenChannels passes
  them on without the flag (live, 0.35.6: the channel shows). With two accounts signed in, each
  sends its own INITIAL_GUILD and READY, and the stores follow the last READY.

## What changes on Linux after 2.0.102204

Canary 2.0.102218 (built on 25 December 2026) is what the next stable build of Discord for Linux is made from. The
finders for 2.0.102204 missed 29 of its 128 functions and 17 of its 47 fields; now nothing is an error on either, nor on the
newer Canary builds up to 2.0.102335. This list is about Linux only.

- **Settings pages with a view of their own.** Experiments, Build Overrides and Developer Options, the pages Cinder
  borrows, have become views (`experiments::ExperimentsPage` and so on), as Account and Voice were before. A map from page to
  view holds them; for a page in it Discord never calls the body dispatcher, whose cases for them are the empty one. With
  every hook in place, "Cinder" in the sidebar would still open Discord's own page. `settings_page_has_view` is the lookup
  in that map, `(&views, &page) -> bool`: Cinder answers no for its pages. The function is left out of the map of a build whose
  dispatcher draws these pages. Without it on a build that has the views, there is no Cinder category, and the log says so.
- on_page_changed takes the names of the panels from a function of its own (`name(page) -> &str`).
- **Switch rows.** The function for a row with a switch is built into each page. `ui_child_switch` stands in for `ui_switch_row`:
  the runtime makes the row itself, a box as wide as its parent with the switch in it. A build has one of the two.
- **Buttons and text fields.** A Button is 0x378 bytes (0x360 before), which did not fit the runtime's buffer, and a
  TextInput 0x328, as on Windows since 2.0.102155. The state of a text field has its text at +0x58/+0x60 (+0x38/+0x40 before).
- **The settings footer** is drawn with nodes that all systems share, not with gpui's texts. `ui_site_settings_footer` is
  found through them; the five `footer_*` functions do not exist. Cinder's lines go under the footer.
- **User menu.** A fourth function loops over the kinds of items, and the list builder has a second caller, for the menu
  of one page. menu_user_build is the caller that hands the list to the collector the other menus use. The page's
  menu and the fourth loop are not hooked, so they get no items from plugins.
- The server list's items no longer hold the code of `rail/pending.rs`.
- Moved, and read from each build: `app_pending_updates`, `app_propagate`, `tokio_context`, `rest_future_size`,
  `theme_def_id`, `settings_page_off`, `ui_window_viewport`, `window_modifiers` and the button's fields. Unchanged: the style
  box, element ids, the sizes of Switch and Select, message rows, and up to 2.0.102220 the items of the channel, group and
  server menus. Of their builders, the channel's no longer gets the menu's name (4 arguments, before 6), and the group's has
  a flag as a new third one (4, before 3). Cinder reads the first two, which are the same, and hands on all others as they are.
- **Themes, since 2.0.102220** (the only change that mattered from 2.0.102218 to it). Discord's setters of a theme first ask
  for the theme of a window, with a function that looks just like the one for the theme of the app. `theme_current` is the one
  after which a setter falls back to the built-in theme. The setters are a sixth smaller, and a handle to a colour table can
  lead to another handle (tag 3), which the runtime follows before it writes a theme's colours.
- **Menus, since 2.0.102221.** An item of a menu can have a second icon, and everything that holds one grew. Cinder makes items
  of these sizes itself, so it reads the sizes and places from the build: the `menu_item_*`, `menu_record_*` and `menu_chain_*`
  fields. A build with one of the layouts that the runtime knows has none of them.
  - An item of the message, user, channel, group, role, profile and search menus is 0x270 bytes (0x220 before): label +0xf8,
    id +0x110, icon +0x240, second icon +0x246, disabled +0x251, red +0x25c. Discord's own items carry the same icon in both
    places, and so do Cinder's.
  - The builder of the message menu gets the context itself, not a pointer to it. Read the old way, every message id is wrong
    without an error. So the function that walks the entries is `message_menu_collect_direct` in such a map, and not
    `message_menu_collect`: a Cinder that doesn't know about it leaves its entries out.
  - An item of the server menu is 0x500 bytes (0x4b0 before): id +0x1e8, label +0x200, disabled +0x4ec, red +0x4f8. By
    2.0.102237 the function that ends this menu ends other menus too. The server menu reaches it through a jump, which is
    `menu_guild_finish`. Nothing that the builder calls gets there, so a list that arrives while it runs is the server menu's.
  - The emoji picker's menu is a list of those same items, with the icon at +0x4de and a second one at +0x4e2. Cinder adds
    to it with `menu_emoji_open` and `menu_emoji_click`, as on Windows. 2.0.102204's picker shows such a list too, with the
    records of 0x4b0 bytes. A map of it that lacks the two was made by an older Cinder: plugins' entries don't show there.
  - An item of that older kind of emoji menu is 0x130 bytes (0xe8 before) and the place for its element is at +0xd8
    (+0x38 before).
  - The arguments of the builders of all other menus and what a click hands on are as on 2.0.102220, and so are the
    functions for a click on a message.
- **Modals, since 2.0.102240.** There is one more way to open a modal: a hook with a slot of its own (0xb98 on 2.0.102247),
  whose opener gets a key that is already made. `smol_str_new` was the one call that all openers without options share, and
  this one doesn't make it, so none was left. Now only openers of the same slot are compared, and the function has to look
  like one that makes a SmolStr. The slots of open and close moved (0x668 to 0x648 and 0x6b0 to 0x690) and are read from each
  build. The code of `modal_open`, `modal_close`, `workspace_lookup` and `smol_str_new` is the same as before.
  The one miss took eight other names with it, those for redraws and the text of toasts among them. Each has a search of its
  own now, and so has each part of `modal_install`: without the lookup or the key there are no modals, but redraws go on, and
  so do toasts without the lookup (their text needs `smol_str_new`).
- **Cinder's own requests.** RequestOpts has the 0x2e0 bytes that Windows' Canary has since 2.0.102155 (`core/request_opts.h`), on
  2.0.102220 already. `rest_encode_body` reads both newer layouts alike, and the finder said 0x2b8: the first request of a
  plugin ended in a fault and turned Cinder's requests off. `rest_opts_size` now also reads how many bytes a
  request future copies when it makes its own copy of the opts.
- Moved between 2.0.102220 and 2.0.102247 without a change for Cinder: a Theme has 8 more bytes at +0x40, behind the two handles
  the runtime reads, and keeps a second set of resolved colour tables; the state of a text field is 8 bytes longer at its end;
  `ui_field_set_value_call` takes a plain String (the 8 bytes behind it are no longer read); the rows of the server list's
  view moved behind +0x728, not its list (+0x370/+0x380).
- **Since 2.0.102251.** Eight names were lost or wrong with the finders for 2.0.102247, and no field has another value.
  - No panic location of `user_menu/builders.rs` is left in the function that makes a user menu's items of one kind, and it
    took the other user menus with it. It is found as the one function with both "Mark As Read" and "make-dm-owner".
  - The send button is made of nodes, and `composer_buttons.rs` is gone from its code. Each button of the message box is
    handed to one function with a number for its kind. The apps button (4) says which function that is, and the builder
    with number 5 is the send button's.
  - The typing row is made of nodes too. The function with its strings still exists but gets the view as its first argument
    and gives a node back, where before it wrote an element to that argument. The finder still found it, without
    an error, and Cinder would have written to the view as soon as a plugin added something there. `ui_site_typing` is now the
    function further up that turns the node into an element.
  - So that this can't happen unseen again, every `ui_site_*` function has to give back its first argument, the place it
    writes the element to. If one doesn't, that is an error.
- **Since 2.0.102253.** The function that draws a settings page makes parts of it of nodes, but still takes and gives the
  same. Nothing in it names `host/section.rs` any more, and all of Cinder's settings pages hung on that name. The place of
  the page in the settings' state now comes from the function that compares it with the page of the last time, and the
  drawing function is the one that jumps by that place.
- **Since 2.0.102305.** The finders for 2.0.102253 missed 42 functions and 20 fields, most of them because of `ui_div` alone.
  - `ui_div` is the call right before most calls of `Div::flex`. A setter of the width is now called there more than a third as often,
    which was too close to be sure. A setter copies the whole Div it is given, so setters are no longer counted.
  - `rail.rs` is gone from the function that builds an item of the server list, and the typing row moved to a crate of its
    own, `discord-desktop-chat-composer-view`, with a new name for the component. What both functions take is the same.
  - The server menu's builder has its list at the very bottom of its stack (`mov rdi, rsp`, no `lea`). Its records are 0x548
    bytes (0x500 before): everything from the id on is 0x48 further down, and the map says so as before.
  - The painter of a span of rich text gets the span's text with another instruction.
  - A second short function names the type of a button. The one Cinder needs is the one that also makes an AnyElement of it.
  - Hardly anything calls `ui_text_input_placeholder` any more, as most text fields have it built in. It is there with the same
    code, and is found by that now. `ui_update_entity` gets its arguments in another order.
  - **The server list's render** no longer writes to a place its caller gives it. It was (out, view, window, cx) and is
    (view, window, cx), and returns what it made. The function itself was found without an error, so a hook with the old
    arguments would have looked for the list inside the window. It has another name in such a map, `rail_render_direct` in
    place of `rail_render`, and a hook of its own. An older Cinder finds neither, and its own windows wait for the first
    chat. The finder reads from the code which argument the list, the window and the App come from and what is returned, and
    any other mix is an error.
  - The builder of the channel menu has one argument more, in front of the last one (5 now).
  - The settings' state has 0x60 more bytes in front of the page (`settings_page_off`, `settings_prev_off`).
- **Since 2.0.102310.** An item of the server menu has one more byte in front of its red one, which is at +0x541 now (+0x540
  on 2.0.102305). The item is as large as before, so its size alone says nothing. The map has the place, read from the build.
  What was at +0x541 and is "none" (0xff) in a new item is at +0x542. The other functions Cinder uses take and give the same as
  on 2.0.102305.
- **A theme's background for chats and the Friends page** is not there on these builds (`chat_column`, `chat_column_background` and
  `friends_page` are missing). Since 2.0.102247 at the latest, the chat area no longer gets its colours through a setter that hands the
  Div back, and on 2.0.102344 the Friends page is drawn without one. Since 2.0.102318 `ui/chat_column.rs` is in the crate
  `discord-desktop-shell-view`. Cinder needs other hooks for both, not only other finders.
- **Since 2.0.102346** (not on 2.0.102344) the views of the settings' pages are at +0x50 of their struct, +0x48 before.
  `settings_page_has_view` is found with either. Without it there is no Cinder category in the settings.
- `ui_div` also has to make the box that a Div's style lies in (it allocates and moves the same number of bytes, and the style's
  place is inside). Being called most often before `Div::flex` is no longer enough.
- **Changed, but not used on Linux.** These are in no map for Linux. Who adds a finder for one has to give the newer form the
  name it has on Windows, with Linux's own numbers (2.0.102204, then 2.0.102305):
  - The time of a message (`header_time_build_21`): 19 arguments, then 20. The visible time is the tenth in both, the date for
    the tooltip the 17th, then the 18th.
  - A DM's row (`dm_row_render_view`): 5 arguments, then 4, (out, &view, window, app).
  - The typing dots' animation (`typing_dots_anim_r9`): what it plays is the second argument (rsi), then the fourth (rcx).
  - The GIF tab (`gif_tab_new_cx6`): 4 arguments, then 6.
  - The settings' sidebar: 5 arguments, then 6, with a flag as the new fourth one.
- It needs the same libraries and versions of them as 2.0.102204 (glibc up to 2.35), and says when it was built in the
  same way: 2.0.102218 stops connecting on 8 January 2027, and each newer build 14 days after it was made.

## What changes on Windows in canary 2.0.102307

Discord's interface moved into new crates (`desktop-user-settings-view`, `desktop-shell-view` and more), so the source files that
some finders go by have other names or are gone. Not everything is found yet.

- **Settings.** `host/section.rs` is gone: the page's offset (0x428, before 0x3e8) comes from on_page_changed, and the body
  dispatcher from its jump table. The staff pages are views of their own now, as on Linux since 2.0.102218:
  `settings_page_has_view` is the same question there, and Cinder answers it the same way. Older Cinders have no settings on such
  a build, and say so in the log.
- **Buttons, switches and text fields.** A Button is 0x378 bytes, as on Linux, with its icon, size and look at 0x352, 0x369 and
  0x370. Two more constructors start like Button::new, of much smaller values. The row around a switch is gone here too
  (`ui_child_switch`). The closures that make a text field are the same code, each with its own copy of a TypeId.
- **The settings footer** is found as since 2.0.102219, its last call now goes through two jumps.
- **Message menu.** An item is 0x270 bytes, and its builder gets the menu's context itself, not a pointer to where that is. Read
  the old way, every message id is wrong without an error. So the function that walks the entries has another name in such a
  map, `message_menu_collect_direct`: a Cinder that doesn't know about it leaves its entries out.
- **Menu items and server menu records** (0x270 and 0x548 bytes) have every part somewhere else and a second icon. The map says
  where (`menu_item_*`, `menu_record_*`); up to 0x220 and 0x4b0 bytes `runtime/core/menu_layout.h` knows it. Items: Discord has
  a small function for each part. Records: what the functions that make them write.
- **The box of several lines.** A TextArea is 0x1c0 bytes (0x1b0 before), with one more number at +0x58, so all behind it is
  8 bytes further on. The runtime writes the numbers of rows itself: the map says where, `ui_text_area_rows`.
- **DM row.** `dm_row_render` is `(out, &view, window, app)`: the row and the DM are one struct, which the render only borrows
  (name at +0x80, channel +0x90, user +0x38). Before it was `(out, &DmRowView, &row, window, cx)`. The older hook would take
  the window for the row, so its finder refuses fewer than 5 arguments, and this form is `dm_row_render_view`.
- **Names in voice channels.** `voice_name_leaf` and `role_text_color` change the element in its place: `(div, env)` and
  `(div, rgba)`, with the element back in rax. Before they were `(out, in, env)` and `(out, in, rgba)`. The older hook would
  take the env for the element, so these are `voice_name_leaf_in_place` and `role_text_color_in_place`. The row is the same.
- **Reply previews.** `reply_quote` is there twice: the crate that draws the timeline has a copy of its own. Both write the
  same, and the second is `reply_quote_b`.
- **Server list items and the send button.** Both take the same arguments as before, but name fewer source files: the items only
  `rail/items.rs` (found with "rail-home" and the bounds check it begins with), the send button none (found by what it hands back).
- **GIF tab.** `GifTab::new` has its context as argument 6 instead of 4. The older hook hands on argument 4, so this form is
  `gif_tab_new_cx6`.
- **Typing dots.** The animation driver has two more arguments before its spec, which is now in r9 instead of rdx. The
  older hook reads the spec from rdx, so this form is `typing_dots_anim_r9`.
- **Opened spoilers.** The lookup has two more callers, which compare two whole sets of opened spoilers. They don't count.
- **Time of a message.** `header_time_build` takes 21 arguments: the date for the tooltip is argument 18 (17 before), the
  visible time still argument 10. The older hook passes on 20, so this form is `header_time_build_21`.
- **Server list.** Its render has no `out` argument any more: `(RailView, window, cx)`, and it returns what it made. It is still
  found the same way, so the finder reads from its code which argument is which, and calls it `rail_render_direct`.
- **Server menu.** The builder made some items itself that now come from functions of their own.
- **User menu.** Built as since 2.0.101989, and the arguments are the same, but the per-kind builder no longer names
  `builders.rs`. It is the function with "Mark As Read" that the list builder calls back; the menu's builder still names the file.
  The short menu of a DM (`dm_menu.rs`) is inside the menu's builder now and hands its list to the same collector.

## What changes on Windows in canary 2.0.102318

Two more places are made of nodes (`f(node, ..) -> node`, docs/ui-inject-research.md) instead of Divs that a function fills in, and some
names and files that finders go by are gone.

- **Above the account panel and the member list.** The first card and the list go in through `child(node, child) -> node`. These calls are
  `user_panels_child_node_call` and `member_list_child_node_call`, and what they call has the name without `_call`. The slot goes in as
  a keyed element before, as above a message. The account panel's right-click layer needs a Div and is off there.
- **Quick reactions.** The selector is called without a closure. In the hover bar's step the message's id goes through two registers.
- **Secret ringtone.** The same roll with a third set of bytes, which the runtime has to know (`kRolls`).
- **Attachment links.** The click checks the link through a small function of its own.
- **Emoji autocomplete.** The search takes 13 arguments and has a second caller, so `emoji_search` is absent. `emoji_query` takes the same
  eight arguments and has the same three callers.
- **GIF picker.** The handler uses the insert flag's register for something else after the callback has the flag, on a path that never
  gets to the flag's test.

## What changes on Windows in canary 2.0.102335

- **Emoji autocomplete.** The search takes what to search for, (0, channel id) or (1, server id), where it took a channel's id, so all
  arguments behind it are one further: the row limit is the 11th. `emoji_query` passes a channel. The second caller (since 2.0.102318)
  passes a server and is left alone. The older hook would clear the wrong argument, so this form is `emoji_search_scoped`.
- **Emoji menu.** The picker's menu is made of the server menu's records, as since 2.0.101989 (`menu_emoji_open`, `menu_emoji_click`).
  The older chain (`menu_emoji_build`, `menu_chain_*`) is not found any more, and isn't needed there.
- **The author's name.** What makes the name above a message gets the name and its colour in other structs. The colour and plugins'
  author names stay off there (`kComparedNameColor` in `runtime/core/compared_builds.h`).
- **Avatar and DisplayName.** An Avatar is 0x1c8 bytes, 8 more from +0x88 on. A DisplayName still has 0x118, but the last flags are in
  other places, so its key in the map is 0x10118 and a Cinder that knows only the older layout leaves it alone. There is a second
  `into_any` of the Avatar, which leaves the element in `out` instead of boxing it; the finder takes only the one that boxes it.
- **Styled names.** The canvas and the effect painter are one function now (0x109227a1), so the letters of a styled name can't be reached
  where they were: `display_name_*`, `paint_glyph*` and `window_content_masks` are absent, and icons in styled names stay off.
- **PinDMs.** The order of the DM list is one large function now, which works on the whole state, for an event. The key of a channel is made
  the same way (0xdfde3a0). No function was found that sorts the list again and says whether it changed
  (`dm_order_rebuild`), so after a pin nothing would move the channel. `dm_sort_key`, `dm_order_update` and `dm_order_rebuild` are
  absent and the plugin stays off.

## What changes on Windows in canary 2.0.102344

Nearly all of it is 2.0.102335's code: of the 240 functions in both maps, 194 are the same to the instruction. What finders had to learn:

- **Message menu.** `message_menu_collect_direct` reads the menu's context once before the first entry, not for each one.
- **Quick reactions.** One of the functions on the way to the hover bar's selector has 141 instructions (90 before).
- **PinDMs.** `dm_order_rebuild` and `dm_order_update` are functions of their own again, with 2.0.102170's arguments, key and way to
  say that the order changed, so the plugin works there.
- **Friend requests.** The cached counts are used only after one more check, else they are counted as before, in the same way.
- **Author's name, styled names.** As on 2.0.102335.

## Discord's own updates

Discord installs each new Phoenix build as `%LOCALAPPDATA%\Discord\phoenix-<ver>` (the Electron
host's updater does it; a copy outside that folder logs "updater: selected none ... This is the
integrated build, which updates only inside an Electron install", so Cinder's patched copies never
update themselves and never change the official install). Cinder follows Discord instead:

- The launcher patches the newest installed build (the one `install-state` points at) on every
  start, so an update can never leave Cinder running an old build or drop the user into stock.
- `Cinder.exe --watch` starts when Discord opens and ends about two minutes after it is closed. Nothing
  starts at sign-in. The watcher looks at the Discord folder every two minutes and patches a new build
  as soon as Discord installs it, in a child launcher at below normal priority, so the next start
  of Cinder is instant. A build that failed is retried only when the Discord build, the runtime or
  the patcher changes.

## Checking a build

One command per OS says whether a Phoenix build has everything Cinder needs, and what changed
since the last one:

```sh
# Linux: the Rust scanner (cinder-scan, scanner/), ~1.3 s at 4 threads
python3 tools/fetch_phoenix.py linux-x86_64 2.0.NEW phx --only bin/discord-phoenix
cinder-scan check phx/bin/discord-phoenix --baseline old-map.json --out new-map.json

# Windows and macOS: the Python finders the installers use (patcher/, ~1 min; needs numpy,
# pefile and capstone)
python3 tools/fetch_phoenix.py windows-x86_64 2.0.NEW phx --only Discord.exe
python3 patcher/check.py phx/Discord.exe --baseline old-map.json --out new-map.json
python3 tools/fetch_phoenix.py macos-arm64 2.0.NEW phx --only Discord.app/Contents/MacOS/Discord --only Discord.app/Contents/Info.plist
python3 patcher/check.py phx/Discord.app --baseline old-map.json --out new-map.json
```

- `tools/fetch_phoenix.py <os-arch> [version] <dest>` downloads a build `install/compat.json`
  lists (the pin when no version is given) from Discord's own servers, checks its size and
  sha256, and unpacks it (`--only`: just those files). A build installed on this machine can be
  checked where it is, without fetching it.
- `--baseline` takes the previous build's map: the `--out` of its own check, a launcher's
  `vp-symbols.json`, or a reference map in `scanner/tests/golden/`.
- `--json` prints the machine report instead of the text one.
- `patcher/check.py` also reads a Linux binary (with the Python Linux finders, the Rust scan's
  oracle: same report, ~45 s); on 2.0.101989 both print the same text and JSON byte for byte.
- No scan covers two of libc's functions that Cinder stands in front of on Linux: `_exit()` (`runtime/platform/linux/exit.cpp`:
  the last changes are written when Discord quits) and `flock()` (`first.cpp`: Discord opened again right after a quit gets
  Cinder). On a new Linux build `nm -D bin/discord-phoenix` has to list both, `grep -c app.lock` has to find that name in the
  program, and when you quit Discord and open it again at once, ten times, Cinder has to be in it each time.
- Exit codes:
  - 0: every required symbol was found;
  - 1: a required symbol is missing;
  - 2: the build could not be checked (bad arguments, a binary the finders cannot read, a bad
    baseline, or no symbol to look for).

What is required comes from `patcher/cinder_symbols.py`, the same declarations the launchers use.
`cinder-scan` reads them from `scanner/src/decls.rs`, which `scanner/gen_decls.py` generates;
`patcher/tests/test_symbol_decls.py` fails when the file is stale. Fields are listed with their
values; one not found is listed under "Field errors" but does not fail the check (its feature
turns off). On Windows the check also lists the patches update.py makes in Discord.exe, as
required, and gen_native_patterns.py's pattern helpers, as optional.

The text report, from 2.0.101989 against the 2.0.101686 map (cut):

```
check: discord-phoenix
linux elf, linux-e2779f8468c8, sha256 e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91

Startup safety (4 of 6 found)
  found    0x141d7b7c  required  crash_reports_gate_branch
  found    0x141d7c46  optional  crash_reports_gate_branch_2
  missing  -           optional  crash_reports_gate_branch_3: crash gate: no branch 3
  missing  -           optional  crash_reports_gate_branch_4: crash gate: no branch 4
  found    0x18c59ef0  required  gateway_peek
  found    0x18c5a2d0  required  gateway_parse_a
...
Fields (35)
  settings_page_off = 0x3e8
...
Against scanner/tests/golden/linux-3eca16cabb13.json (linux-3eca16cabb13): 87 moved, 0 appeared, 0 vanished, 0 unchanged; fields: 10 changed, 0 appeared, 0 vanished, 25 unchanged
  moved     crash_reports_gate_branch  0x138b5d15 -> 0x141d7b7c
...
  field     settings_page_off  0x3d0 -> 0x3e8
  field     ui_button_size  0x358 -> 0x360
  field     text_run_size  0x28 -> 0x30

17 of 17 required found, 2 optional missing
```

A symbol line is `found <rva> required|optional <name>`, or `MISSING` (required) / `missing`
(optional), `-` and `<name>: <why>`. Groups are cinder_symbols' groups, by the first words of their
headings. After the groups: the fields (`name = value`), then "Field errors" and "Notes" (what the
finders reported besides a symbol's own miss) when there are any, then the baseline, then the
summary. The baseline compares symbols by address and fields by value; on a new build nearly every
address moves, and the fields that changed are the struct layouts to look at first.

The JSON report (`--json`), schema `cinder-check/1`. New keys may be added; a key that changes
meaning or goes away raises the number.

```
{
  "schema": "cinder-check/1",
  "binary": "<path as given>",
  "format": "elf" | "pe" | "macho",
  "platform": "linux" | "windows" | "mac",
  "version": "linux-<sha256[:12]>" | "windows-<sha256[:12]>" | "mac-<CFBundleShortVersionString>",
  "sha256": "<the binary's sha256>",
  "ok": true,                                  // every required symbol found (exit 0)
  "summary": {"required", "required_found", "optional", "optional_found", "optional_missing",
              "fields", "field_errors", "text": "N of M required found, K optional missing"},
  "groups": [{"title": "Startup safety", "heading": "<cinder_symbols heading>",
              "symbols": [{"name", "required": bool, "found": bool,
                           "rva": int | null, "head": "<16 bytes, hex>" | null, "why": str | null}]}],
  "fields": {"<name>": int},                   // in the order the finders give them
  "field_errors": [{"name", "why"}],
  "notes": [{"name", "why"}],
  "baseline": null | {"path", "version",
      "symbols": {"unchanged": int, "moved": [{"name", "from", "to"}],
                  "appeared": [{"name", "rva"}], "vanished": [{"name", "rva", "required"}]},
      "fields": {"unchanged": int, "changed": [{"name", "from", "to"}],
                 "appeared": [{"name", "value"}], "vanished": [{"name", "value"}]}}
}
```

The timing and peak memory go to stderr, so the same build always gives the same stdout.

### Looking inside a Linux build

`cinder-scan` also answers the questions the old `tools/q*.py` scripts did, on the scanner's own
indexes (each well under a second on 2.0.101989):

- `cinder-scan strings <binary> <text>... [--limit N]`: where each text is in `.rodata`, and the
  code that loads it (rip-relative lea/mov, or a pointer to it in the data sections and the code
  that loads that). A reference points at the start of a literal: look for its first words.
- `cinder-scan refs <binary> <addr>`: everything referring to an address: lea/mov, calls and jumps
  (direct and through the GOT), pointers.
- `cinder-scan callers <binary> <func> [--depth N] [--limit N]`: the functions calling it (and
  tail-jumping to it), and theirs up to N levels.
- `cinder-scan dis <binary> <addr> [--len N | --func]`: the code at an address, N bytes (0x40 by
  default) or the whole function, with the strings, functions and sections its operands point at.

Addresses are 0x-prefixed hex or decimal, as RVAs (the map's `rva`).

```
$ cinder-scan callers discord-phoenix 0x18c61fa0 --depth 2     # gateway_decode
fn 0x18c61fa0 (0x2824 bytes)
3 call sites in 3 functions
  fn 0x18c619b0 (0x3d bytes)  at 0x18c619df
    fn 0x17a68b50 (0x112ba bytes)  at 0x17a711a7
  fn 0x18c647d0 (0x45e bytes)  at 0x18c64a58
    fn 0x17a68b50 (0x112ba bytes)  at 0x17a714a4
  fn 0x18c65d70 (0x52 bytes)  at 0x18c65db4
    fn 0x17a68b50 (0x112ba bytes)  at 0x17a713f7
```

## On a new Phoenix build

0. Check it (above): `check` with `--baseline` on the previous build's map names every symbol
   that went missing and every field that moved.
1. Copy the new `Discord.exe` next to the old one under `_ref/` (gitignored) and run the symbol
   finders on both (`phxpatch.symbols`). On the old build they must still give the old map.
2. Fix failing scans one root cause at a time; keep each finder correct on both builds.
3. Run `port_symbols.py` for what is still missing; check every "found" by hand where it is a
   hook target (a hook must sit on the copy Phoenix calls, not an identical twin).
4. Put the confirmed addresses into the generator's per-build function list and regenerate
   `native_patterns.py`; each pattern must resolve on both builds.
5. Compare struct offsets: align each matched function pair and list the displacements that
   changed; port the fields each runtime subsystem uses (`fields.py` anchors or runtime
   learning), then let that subsystem start on the new build.
6. Check the runtime log after a start: `... off: its struct offsets are checked on ...`,
   `field ...: not found`, `bytes ... do not match this build` name what is still off.
7. Linux: make the build the pin, so that new installs download it. A build stops connecting 14 days
   after it was made, so this cannot wait for the next Cinder feature.
   - `install/compat.json`, "linux-x86_64": an entry with the package's `url`, `size` and `sha256`,
     a status and a note for users, then `pin`. `python3 patcher/linux_discord.py <discord-phoenix>`
     prints when the binary was made (`built`) and its `release`. Keep the older builds while
     Discord still lets them in: for people who have one, it then still counts as tested.
   - `scanner/tests/golden/`: the build's map and its row in the README.
   - The docs that name the build. `python3 install/tests/test_linux_pin.py` says what is left.
