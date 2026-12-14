# How Phoenix draws the Account / Voice / Appearance pages, and what a mod can reuse (static research)

Build: `sandbox-phx\Discord.exe` 2.0.101321, image base 0x140000000, all addresses are RVAs. Companion to
`settings-injection-research.md` (page enum, sidebar, body dispatcher `0x2c12f7`). Static analysis only, nothing
was run. Confidence: **high** = read from code and cross-checked; **medium** = one inferred link; **guess** = not
checked.

## TL;DR

- Pages **1 (Account), 10 (Voice & Video) and 11 (Appearance)** are not drawn by the GPUI body dispatcher. They
  are **`leyline` "hosted" pages**: separate GPUI entities from the crate `discord-desktop-user-settings-view`
  (`account::MyAccountPage`, `voice::VoicePage`, `appearance::AppearancePage`). `HostState+0xa0` holds a
  3-variant `Option<HostedPage>`, and the set {1, 10, 11} is hard-coded as the bitmask `0xc02`. (high)
- **This is not a data-driven settings tree.** Each page has an imperative `view` function. The
  `*_setting` / `*_panel` key tables in .rdata look like the **search index** (key, intl key, title), not a
  render tree. Nothing found reads them to build UI. (medium)
- It **is Elm-style**, though: `leyline` is model / view / update. A control does not carry a closure. It
  carries a **pre-built message value** in an `Rc<dyn Any>`. When clicked, the message is delivered to the page's
  `update(msg)`, a `match` on the message tag. (high for Appearance)
- The Appearance toggle row is built by a **shared function `0x90da450` (55 callers)**. It takes id, title,
  description, `checked`, `disabled`, and the message as `(Rc ptr, dyn Any vtable)`. The `dyn Any` vtable is
  only `{drop, size, align, type_id}`. (high for the message part, medium for the full signature)
- **Most promising in-GPUI route (medium):** add Cinder rows to a hosted page (Appearance), using
  `0x90da450`. Each row's message is a real `AppearanceMsg` with a **custom tag** (built by `0xd9fe494`). Hook the
  update thunk `0xda57640` to catch those tags before the stock `match`, which has an **unchecked jump table**
  and would crash on unknown tags. No closure vtables, no new GPUI types.
- A **separate "Cinder" page** in this style means **borrowing page 11** while a Cinder flag is set: the
  Appearance view draws Cinder rows, and the title and highlight hooks show "Cinder". Pages 22/23/24 cannot host a
  leyline page: the hosted enum has 3 variants and the mask is in at least 5 places.
- The **native overlay (plan b3 in the earlier doc) is still the lowest-risk** way to get the full Cinder UI.
  The leyline route is the best way to get **native-looking** rows. Its open unknowns are listed in section 6.

## 1. What renders pages 1, 10 and 11

### 1.1 The hosted-page set is hard-coded (high)

| where | code | meaning |
|---|---|---|
| `0x286c00`, `0x289ba0`, `0x28c7b0`, `0x2bfbdc` (+ `0xe3872a2`, safety crate) | `movzx eax, byte [x+0x65c]; cmp eax, 0xb; ja ..; mov ecx, 0xc02; bt ecx, eax` | `page in {1, 10, 11}` (bits 1, 10, 11 of 0xc02) |
| `0x2c0bfe` (8 callers) | `rcx = [state+0xa0]; if rcx != -1: al = (0xa0b01 >> (rcx*8)); cmp [state+0x65c], al` | `HostState+0xa0` = `Option<HostedPage>`, discriminant 0 = page 1, 1 = page 11, 2 = page 10. If it matches the current page, the entity handle is cloned (`0x1342c3`) and returned. |
| `0x2bfbdc` (one of the page setters) | after the mask check: writes a 0x38-byte record to `rbx+0..0x30`, sets `+0x659 = 1` | navigating to a hosted page prepares its entity (medium) |
| `0x289330` / `0x289430` / `0x288fb0` | `cmp byte [rdi+0x65c], 0xb` / `0xa` / `1`, then `call 0x2bf6c2` | per-page entity-update closures that forward something (key or back action, guess) to the hosted page |
| body dispatcher `0x2c12f7` | jump-table entries 1, 10, 11 = `0x2c16b6` -> `0x8799e70` (Empty) | the GPUI body is empty on hosted pages (high, see the earlier doc) |

`0x2c0d82` (wraps `0x2c0bfe`) is called three times from the host render `0x2f45a7` (`0x2f67d2`, `0x2f682c`,
`0x2f6873`). This is how the host reaches the hosted entity while rendering. The exact instruction that mounts
the entity's `AnyView` into the body was **not pinned** (open item).

### 1.2 The hosted page entities (high)

Type names come from tracing / `type_name` strings (`0x16323968..0x16323a50`, `0x165b1b98..0x165b1d78`).

| page | type | `Render` wrapper | update thunk -> `update` | view root | `AnyView` render closure (TypeId check) |
|---|---|---|---|---|---|
| 11 | `appearance::AppearancePage` | `0xd9d4227` -> host `0xd9d5ca1` | `0xda57640` -> `0xda392af` (msg 0x38 bytes) | `0xda3355b` (appearance/mod.rs:570, via `0xd9d4d5d`) | `0xed37800` (vtable `0x165b2770`) |
| 10 | `voice::VoicePage` | `0xd9d4283` -> host `0xd9d6fed` | `0xda576d0` -> `0xda4acaf` (msg 0x58 bytes) | not traced | `0xed37d40` |
| 1 | `account::MyAccountPage` | `0xd9d42b1` (via thunk `0xda5514f`) | not traced | rows in `0xda4dd57` (account/rows.rs:42, status.rs:326) | `0xed37f70` (vtable `0x165b2950`) |
| ? | `view::UserSettingsFrame` (also exists) | probably `0xd9d4255` (guess) | | | |

- The `Render` wrapper passes **two plain function pointers** to a per-page host monomorph: the update thunk,
  and `0x9128fe0` (`leyline/src/gpui_backend.rs:387`, about 80 users, generic). Example:
  `0xd9d4227: [rsp+0x28] = 0x9128fe0; [rsp+0x20] = 0xda57640; call 0xd9d5ca1`. (high)
- The host `0xd9d5ca1` names the page type in its tracing spans. Each page has its own copy, so it is a
  monomorph. It builds boxed closures (vtables `0x1637e840`, size 0x28, and `0x1637e5a0`, size 0x20) that
  capture the update pointer (`0xd9d4895` takes `[rbp+0x1d0]` = the update fn). This is where the message is
  probably downcast and dispatched (medium; the downcast itself was not found).
- The `AnyView` render closures (`0xed37800`, `0xed37f70`) check the entity TypeId with `pcmpeqb` (constants
  `0x115f9d30` and `0x115f9d50`), call the page `Render` (through a jmp thunk), then `into_any_element`
  (`0xc12ba0`). These are GPUI's generic `AnyView` plumbing, one per page type. (high)

### 1.3 The view is code, not data (high)

`0xda3355b` (AppearancePage view root, 0x34bb bytes) builds the page imperatively. It calls the section
builders theme `0xda0c837`, chat box `0xda1456a`, messages `0xda196d4` and subnav `0xd9f1e94` (section titles
Theme / Search / Messages / Chat Box / App Icon / Streamer Mode / Advanced), and builds the "Advanced" rows
inline. Account (`0xda4dd57`) works the same way: intl strings, ids like `acct-edit-username`, search keys like
`account_info_username_setting`.

The view signature appears to be `fn(page: *mut AppearancePage, ctx: *const X) -> u64`. It returns a leyline
element handle in `rax`, and the page object carries the build state: `+0x388`/`+0x390` arena, `+0x420`
counter, `+0x42c` dirty flag. (medium)

### 1.4 The `*_setting` / `*_panel` tables: search metadata (medium)

Each key exists in several copies:

- sorted `&str` lists, e.g. `0x1161b1e0..` and `0x11d5eb50..`;
- records that pair the key with its intl key and English title, e.g. `0x15ebb268`:
  `"appearance_display_compact_avatars"`, `"SHOW_COMPACT_AVATARS_TITLE"`, `"Show user avatars"`;
- the code copy (`0x16381cbc`), referenced only by the view (`0xda196d4`) and the update (`0xda392af`).

No code reference to the record tables was found. The `views` crate has `settings_search/index.rs`
(`0xd8747ea` etc., called from host/search.rs `0xa5653`/`0xa586d`). So these are most likely the search index:
they let the search box find "Show user avatars" and jump to the row. The record layout is **not determined**:
records are not a fixed 0x90-byte stride, and nothing found walks them. Patching them would at best make
search find a row. It would not create one.

## 2. Anatomy of one toggle: Appearance > Advanced > "Show Game Library"

### 2.1 View side (high unless noted)

In `0xda3355b` around `0xda362ed`:

```
0xda362fe call 0xd9ff2d8(page, "show_game_library", 17, r14)      ; visible under current search? (fanin 22) -> bool
0xda36367 call 0x95b21b0(title, "USER_SETTINGS_SHOW_LIBRARY", hash, "Show Game Library")
0xda363c1 call 0x95b21b0(desc,  "USER_SETTINGS_SHOW_LIBRARY_NOTE", hash, "Turn this off to hide ...")
0xda363fd call 0xdb63edb(...)                                       ; current value -> al
0xda36447 call 0x746b7b4("set-show-game-library", 21, &title, &desc, checked=al, [rsp+0x28]=ctx)  -> rax row
0xda36486 call 0xd9e0598(page, "show_game_library", 17, row, ctx)  ; search-keyed wrapper (anchor/highlight)
0xda36499 call 0xd9b2720(list, wrapped)                             ; append child (fanin 413) -> list
```

The row call is a chain of 1-caller monomorphs that ends in a **shared** builder:

```
0x746b7b4 -> 0x7468fcb -> 0x7463bbc -> 0xd9d9f73 -> 0x90da450 (55 callers, several crates)
```

`0xd9d9f73` builds the message and the call:

```
0xd9d9fcf mov al, [checked]; xor al, 1
0xd9d9fd7 mov [msg+8], al ; mov qword [msg], 0x16      ; AppearanceMsg { tag: 0x16, value: !checked }
0xd9d9fe5 call 0xd9fe494(&msg)                          ; -> rax = Rc ptr, rdx = vtable 0x1637c9b8
0xd9da011 call 0xaefc9a9(&id, "set-show-game-library")  ; SmolStr id
0xd9da059 call 0x90da450(&id, &title, &block, checked, [rsp+0x20]=disabled, [rsp+0x28]=rc, [rsp+0x30]=vtable, [rsp+0x38]=ctx) -> rax
```

### 2.2 The message box: `Rc<dyn Any>` (high)

- `0xd9fe494(msg: *const [u8; 0x38]) -> (rax = *RcBox, rdx = &'static vtable)`: allocates 0x48 bytes
  (`0x2adfe70`), writes `{strong: 1, weak: 1, value: msg (0x38 bytes)}`, and returns the vtable `0x1637c9b8`.
  20 callers, all in this crate. In other words, it is "box this AppearanceMsg".
- vtable `0x1637c9b8` = `{drop_in_place 0xd9c3520, size 0x38, align 8, type_id 0xda333d0}`.
  - `type_id` returns the 16-byte constant at `0x1637d608`: a `dyn Any` vtable, not a `dyn Fn` vtable.
  - `drop_in_place` `0xd9c3520`: `cmp dword [rcx], 4; jne ret; add rcx, 8; jmp 0xc048681`. Only tag 4 owns
    heap data. **Any other tag drops as a no-op.**
- The next vtable, `0x1637c9d8` = `{0xd9c3530, size 0x58, align 8, type_id 0xda333f0}`, matches VoicePage's
  0x58-byte message (`0xda576d0` copies 0x58 bytes). (medium)
- `0x90da450` keeps the message by bumping the Rc count (`inc qword [rbx]` at `0x90da5f2`). If `disabled` is
  set, it drops the message (`xor ebx, ebx`). That is how the 5th argument was identified as `disabled`. (medium)

### 2.3 Update side (high)

`0xda392af(page, msg: *const AppearanceMsg, ctx)`, reached from thunk `0xda57640`, which copies the 0x38-byte
message by value:

```
0xda392fc mov r14, [msg]            ; tag (u64)
0xda39302 sub rax, 2 ; push 1; pop rcx ; cmovae rcx, rax   ; idx = tag >= 2 ? tag - 2 : 1
0xda3930d lea rax, [0x1638ba04] ; movsxd rcx, [rax+rcx*4] ; add ; jmp   ; NO upper bound check
```

Check: tag 0x16 -> idx 0x14 -> `0xda39943`, the `show_game_library` arm. It reads `[msg+8]` and writes the
setting through `0xd9f58c0(page, "show_game_library", 17)` and `0x746e490`. The table has 25 arms (idx 0..24).
**An unknown tag would jump through garbage**, so a mod must intercept before this function.

### 2.4 What this means for Q2/Q3

- Q3: rows are built imperatively, but on-change is **not** a `Box<dyn Fn>` and not a closure. It is a message
  value (`Rc<dyn Any>`). The closure monomorphs (`0x746b7b4..0xd9d9f73`) only carry arguments. The callback
  that runs is the page's `update`, a plain function reached through a plain fn pointer (`0xda57640`).
- This corrects one claim in `settings-injection-research.md`: "there is no shared toggle-row constructor" is
  true for the GPUI host pages (`0xa13da` style, one monomorph per closure). It is **not** true for leyline
  hosted pages: `0x90da450` is shared and takes data only.
- The `dyn Any` vtable is trivial to fake from C++ (`{drop, size, align, type_id}`). But a message of a
  **new** type only helps if the dispatcher routes it to us. The dispatcher (in the host monomorph
  `0xd9d5ca1` / its closures) compares TypeIds somewhere not yet found. Behaviour on a mismatch is unknown.
  Hence the custom-tag trick below.

## 3. Routes for a C++ mod, ranked

### R1. Cinder rows inside a hosted page, custom-tag messages (best in-GPUI route, medium)

| # | target | kind | what Cinder does |
|---|---|---|---|
| 1 | AppearancePage view root `0xda3355b` (or one section builder such as the Advanced section) | hook | Call the original. When Cinder rows are wanted (always as an extra section, or only in "Cinder mode", see R2), build rows and append them (section 6, item 2). |
| 2 | row: `0x90da450` | call | Per row: id SmolStr (`0xaefc9a9`), title/description SmolStr (`0xaefc9a9` or intl `0x95b21b0`), `checked`, `disabled=0`, message from `0xd9fe494`. |
| 3 | message: `0xd9fe494` | call | `AppearanceMsg { tag: 0x100 + cinder_id, payload: new value }` (0x38 bytes, plain data, so the drop is a no-op). Returns the Rc plus the **real** vtable `0x1637c9b8`, so the stock dispatcher's TypeId check passes. |
| 4 | update thunk `0xda57640` (or `0xda392af`) | hook | `if (msg->tag >= 0x100) { cinder_on_change(msg->tag - 0x100, msg->payload); return; }`, otherwise call the original. This runs before the unchecked jump table. |
| 5 | search wrapper `0xd9e0598` / filter `0xd9ff2d8` | optional | Skip them: our rows then ignore the search box. |

Notes:

- The toggle's message carries `!checked` as computed at build time, so Cinder must mark the page dirty after
  a change and let it re-render. The stock arms seem to do this after writing (`0x1343a1`, 5873 callers, guess:
  `cx.notify`). Calling the same helper from our hook is the obvious move. **Not verified.**
- Selects, sliders and text inputs presumably follow the same pattern (leyline `hosted::Select`, `Slider`,
  `TextInput`, all `Part<Msg>`-style). Only the toggle was traced. Each needs its own shared builder, found the
  same way (look for `0xd9fe494` callers).
- Cost: about 4 hooks/calls, all inside one crate that is unlikely to change shape between builds. The hard part
  is the leyline element/handle API (section 6).

### R2. A dedicated "Cinder" page, by borrowing page 11 (medium, follows R1)

Hosted pages are fixed to {1, 10, 11}: a 3-variant enum at `HostState+0xa0`, the `0xc02` mask in at least
5 places, and the `0xa0b01` byte map. Turning page 24 into a hosted page would mean patching all of these and
creating a fourth entity type. **Not realistic.** Instead:

- A click on the Cinder sidebar row (plan (a) in the earlier doc) sets a `cinder_mode` flag and selects page
  **11**.
- The R1 hook on `0xda3355b` returns a Cinder-only tree while the flag is set.
- The title hook `0x83260a5` returns "Cinder" for 11 while the flag is set. The sidebar highlight `0x832607d`
  maps 11 -> 24 while the flag is set.
- `on_page_changed` `0x2be243` clears the flag on any other navigation.

Risks: the Appearance subnav and sticky header (`0xd9f1e94`) are produced inside the view and must be left out
in Cinder mode. Appearance-specific state (`+0x42c`, scroll) is shared with the real page.

### R3. GPUI body for page 24 (the earlier doc's b1/b2)

Still valid. Static content (div, text, section `0xd511628`) is easy. Interactive rows need donor closures and
vtable swaps, because the GPUI-side rows (`0xa13da` style) are monomorphized per closure. Leyline builders
cannot be used there: they need a hosted page's build context.

### R4. Native child window over the body (b3 in the earlier doc)

Unchanged. It is the lowest-risk way to get full interactivity (lists, text inputs, buttons, scrolling) without
depending on leyline internals.

## 4. Minimum set for R1 (C++ side)

| symbol | RVA | signature as read (Win64) | conf. |
|---|---|---|---|
| `leyline_toggle_row` | `0x90da450` | `(id: *SmolStr, title: *SmolStr, block: *[u8;0x42], checked: u8, [rsp+0x20] disabled: u8, [rsp+0x28] msg_rc: *RcBox, [rsp+0x30] msg_vt: *DynAnyVt, [rsp+0x38] ctx) -> u64` handle | medium (block layout: a description SmolStr at +0, an `Option` at +0x30/+0x38, u16 at +0x40 = 0xffff from `0x746b7b4`; **guess**) |
| `appearance_msg_box` | `0xd9fe494` | `(msg: *[u8;0x38]) -> (rax *RcBox, rdx vtable)` | high |
| `appearance_msg_vtable` | `0x1637c9b8` | `{drop 0xd9c3520, 0x38, 8, type_id 0xda333d0}` | high |
| `appearance_update_thunk` | `0xda57640` | `(page, msg: *[u8;0x38], r8, r9)`: copies msg, calls `0xda392af(page, &copy, r9)` | high |
| `appearance_update` | `0xda392af` | unchecked jump table `0x1638ba04`, idx = tag-2 | high |
| `appearance_view` | `0xda3355b` | `(page, ctx) -> u64`, called by `0xd9d4d5d` | medium |
| `append_child` | `0xd9b2720` | `(parent: u64, child: u64) -> u64`, 413 callers | medium |
| `search_keyed_row` (leyline side) | `0xd9e0598` | `(page, key, len, row: u64, [rsp+0x20] ctx) -> u64` | medium |
| `search_visible` | `0xd9ff2d8` | `(page, key, len, r9) -> bool` | medium |
| `SmolStr::new` | `0xaefc9a9` | `(out*24, ptr, len)` (earlier doc) | high |
| intl `t!` | `0x95b21b0` | (earlier doc) | high |
| hosted-page lookup | `0x2c0bfe` | `(out, state) -> Option<handle>` via `[state+0xa0]` and byte map `0xa0b01` | high |

String anchors for locators: `"set-show-game-library"`, `"show_game_library"` (view and update),
`"discord_desktop_user_settings_view::appearance::AppearancePage"` (host monomorph `0xd9d5ca1`), the
location file `discord-desktop-user-settings-view/src\appearance\mod.rs` (view at line 570). Shape for
`0x90da450`: the unique non-monomorph callee of the `"set-show-game-library"` chain, with more than 50 callers.

## 5. Other findings

- `leyline` (148 source files under `leyline/src`, e.g. `hosted/select.rs`, `hosted/slider.rs`,
  `hosted/text_input.rs`, `gpui_backend.rs`) is a component layer on top of GPUI with type names like
  `leyline::hosted::Part<A>`, `Switch`, `Select`, `Slider`, `TextInput`, `Scroller`, `ListScroller`. The same
  `Part<Action>` pattern appears in the safety crate (`standing::Action`). Other hosted pages in the app could be
  used the same way.
- The Developer Options `Select` (`0xd173465`, "leyline Select" in the earlier doc) is called from GPUI code
  (`0x3332b0`). Whether its on-change there is a message or a closure was **not checked**.
- `0xd9f58c0` (20 callers) is called in every update arm with the setting key. It might be telemetry or a
  "recently changed" marker (guess).

## 6. Open items (check at runtime before building R1)

1. **The dispatcher between click and update.** Which function takes the `Rc<dyn Any>`, compares its TypeId and
   calls the update fn pointer? It is probably a closure built in `0xd9d5ca1` / `0xd9d4895`. R1 does not need
   it, because it reuses the real vtable. A foreign-TypeId variant would.
2. **The element-handle API.** What `u64` handles are (arena index?), whether `0xd9b2720` returns the parent
   (it is used as `list = append(list, row)`), and how to make a section and heading in leyline (`0xd9f1e94`
   shows the pattern: `0xd9b262e` (102 callers), `0xd9b1192`, `0xd9b0ca8`).
3. **The `0x90da450` argument block** (`r8`, 0x42 bytes). Log it at runtime from a stock call.
4. **Re-render after a change.** Which call marks the page dirty (`0x1343a1`?).
5. **The exact `AnyView` mount instruction** in the host render `0x2f45a7` (it reaches `0x2c0bfe` through
   `0x2c0d82`).

Suggested first runtime step: hook `0x90da450` and `0xda57640` read-only and log arguments while toggling
"Show Game Library". That settles 3 and confirms the message path end to end.
