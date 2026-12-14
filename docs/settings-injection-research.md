# Putting Cinder inside Phoenix's User Settings (static research)

Build: `sandbox-phx\Discord.exe` 2.0.101321 (same .text/.rdata layout as `_ref`), image base 0x140000000, all
addresses are RVAs. **Plan (a) is implemented** (`runtime/core/settings_entry.cpp`, locators in
`patcher/phxpatch.py` as `settings_*`) and works in the sandbox; the rest is still static research. Confidence: **high** = read from code and cross-checked;
**medium** = one inferred link; **guess** = not checked.

## TL;DR

- The sidebar is **data-driven**: a static `[Category; 6]` table in .rdata, each category holding a `&[Page]`
  byte slice. `Page` is a `u8` enum with **31 variants (0..30)**. (high)
- Every per-page lookup (title, icon, visibility, body dispatch, panel key) is an exhaustive `match`/table over
  0..30. **A new id (31+) would index past jump tables and crash**, so Cinder must **borrow an existing id**
  that normal users never see. Best candidate: **24 = Developer Options** (staff-gated). (high)
- Page bodies are **pluggable fn pointers** ("user_settings_pages_hooks", one TypeId-keyed global per page,
  registered at startup by the user-settings crate). Page 24's body is a plain function, `0x3332b0`. (high)
- Every page change goes through one handler, `on_page_changed` `0x2be243`, which also keeps the
  previous page. That one hook is enough to turn a click on our row into "open the Cinder window". (high)
- Recommended: ship **(a)** first (4 hooks/patches, all string-anchored, ~1 day). Then, if wanted, **(b)**:
  let page 24 render a Cinder page built from Phoenix's shared builders, or as a native child-window overlay.
  **(c)** (our own GPUI element types) is not worth it.

## 1. How the sidebar is defined

### Page enum (u8, 0..30)

From the title function's jump table (31 cases) and the per-page icon table:

| id | page | icon | id | page | icon |
|---|---|---|---|---|---|
| 0 | Profiles (card, not a row) | User | 16 | Phoenix | Fire |
| 1 | Account | User | 17 | Developer | AngleBrackets |
| 2 | Data & Privacy | ShieldLock | 18 | Activity Privacy | UserPlatform |
| 3 | Messaging Permissions | ChatShield | 19 | Connected Apps | Link |
| 4 | Logged-in Devices (sub of 1) | Laptop | 20 | Registered Games | GameController |
| 5 | Multi-Factor Auth (sub of 1) | ShieldLock | 21 | Game Overlay | WindowTopOutline |
| 6 | Account Standing (sub of 1) | CircleCheck | 22 | Experiments (staff) | Beaker |
| 7 | Family Center (sub of 1) | Group | 23 | Build Overrides (staff) | Refresh |
| 8 | Notifications | Bell | 24 | **Developer Options (staff)** | StaffBadge |
| 9 | Clips | Clips | 25 | Phoenix Dev | Fire |
| 10 | Voice & Video | Microphone | 26 | Nitro | NitroWheel |
| 11 | Appearance | PaintPalette | 27 | Server Boost | BoostGem |
| 12 | Accessibility | Accessibility | 28 | Subscriptions | Subscription |
| 13 | Party Mode | Trophy | 29 | Gift Inventory | Gift |
| 14 | System | Keyboard | 30 | Billing | CreditCard |
| 15 | Language & Time | Language | | | |

Pages 4..7 are sub-pages: `0x832607d` maps them to 1 for the sidebar highlight
(`and cl,0x1c; cmp cl,4; mov eax,1; cmovne eax,edx`).

### Category table (data) - `0x1163ace0`, 6 x 0x40 bytes (high)

```
+0x00 u64   flag (1 for General and Other; meaning not checked)
+0x08 &str  intl key        e.g. "USER_SETTINGS_USER_SECTION"
+0x18 &str  fallback label  e.g. "General"
+0x28 u64   intl key hash
+0x30 &[u8] pages (ptr, len)
```

| # | key | label | pages |
|---|---|---|---|
| 0 | USER_SETTINGS_USER_SECTION | General | 1 2 3 8 |
| 1 | BILLING | Billing | 26 27 28 29 30 |
| 2 | USER_SETTINGS_EXPERIENCE_SECTION | Experience | 10 11 12 13 14 15 16 |
| 3 | USER_SETTINGS_GAMES_AND_APPS_SECTION | Games & Apps | 20 18 9 21 19 |
| 4 | USER_SETTINGS_STAFF_ONLY_SECTION | Staff Only | 22 23 24 |
| 5 | USER_SETTINGS_UTILITY_SECTION | Other | 17 25 |

A byte-identical copy at `0x1451e618` feeds the gear-button quick menu "UserSettingsMenu" (`0x7495495`, caller
`0x7494836`). A third candidate at `0x15ed0848` has no direct code refs (not followed up).

### Sidebar render - `0x2f45a7` (host/sidebar.rs, 15 KB fn, one caller) (high)

The loop over categories and pages:

```
0x2f5dba cmp rsi, 0x180                       ; 6 categories x 0x40
0x2f5dce lea rcx, [0x1163ace0]                ; category table
0x2f5dd5 mov rax, [rsi+rcx+0x30]              ; pages.ptr
0x2f5dda mov rcx, [rsi+rcx+0x38]              ; pages.len
...      (begin, end, &closure env) -> iterator at rbp+0xc60
0x2f5e1d call 0x340707                        ; Vec<Page> = pages.filter(visible).collect()
0x2f5e3f cmp qword [rbp+0x1738], 0            ; empty -> skip the whole category (header too)
0x2f5eb5 call 0x33db00                        ; category header from the table entry
0x2f5f1a mov al, [rax] ; mov [rbp+0x19d1], al ; for page in vec
0x2f5f55 mov cl, [rax+0x65c] ; call 0x832607d ; selected page (for the highlight)
0x2f629b call 0x83260a5                       ; row label = title(page)
0x2f62a8 lea rcx, [0x11652638]
0x2f62af mov si, word [rcx+rax*2]             ; row icon = ICONS[page]
```

- `0x340707` = `Vec<u8>::from_iter(Filter<slice::Iter<u8>, F>)`, one caller. Output `Vec {cap, ptr, len}`;
  when non-empty, `cap = max(8, size_hint+1) = 8` (`cmp rdx,9; push 8; pop rcx; cmovae rcx,rdx`). Categories have
  at most 7 pages, so **there is always room to append one byte without reallocating**. The iterator it reads is
  `{cur, end, env}` (`0x37db85`: `[rcx]`, `[rcx+8]`). (high)
- Filter predicate `0x37cef8`: `search_match(page)` (`0x2a4ea4` -> `0x16cd9b`, which uses the title) **and**
  `page_visible(page, gates)` (`0x832687e`). (high)
- `page_visible` `0x832687e(page: u8, gates: u64)`: page 0 is hidden; 22/23/24 need gate byte 6 bit 0, 25 needs
  byte 4, 16 (Phoenix) needs byte 5, 9 and 13 need byte 1 or 2 or byte 6, 20 has its own rule; all others are
  visible. The gate bytes come from `0x8393fdf`. Byte 6 is presumably staff/developer (guess). The same check
  runs in the deep-link resolver `0x2bf805` (route aliases `account_standing_panel`->6,
  `family_center_panel`->7 at `0x1163aba0`, then a lazy slug map) and in the gear menu `0x335b70`.
- Title `0x83260a5(out: *SmolStr, page: u8) -> out`: 31-entry jump table at `0x14d85ee8`. Most cases call intl
  `0x95b21b0` (key, hash, fallback). Case 23 calls `SmolStr::new` `0xaefc9a9(out, "Build Overrides", 15)`.
  20 callers: sidebar, search filter, gear menu, page header, ... (high)
- Icons: `u16 ICONS[31]` at `0x11652638` (values = icon enum index, the same enum `context_menu.cpp` uses via
  `icon_names`). Only the sidebar reads it. (high)
- Search-node keys follow Discord web's settings tree: `*_section`, `*_sidebar_item`, `*_panel`, `*_category`,
  `*_setting` (e.g. `developer_options_sidebar_item`, `developer_options_panel`, `dev_overrides`,
  `premium_type_override`). `0x2be243` maps page to panel key (`account_panel`, `data_and_privacy_panel`, ...).

## 2. How the selected page is rendered

### Page state and the single change handler (high)

`HostState` (`discord_desktop_user_settings::nav::settings::user::host::state::HostState`) holds the selected page
at **+0x65c** and the last processed page at **+0x1d0**.

- Five functions write `+0x65c`: `0x2bda41` (`set_page(state, page: dl, cx)`: `mov [rcx+0x65c], dl;
  mov byte [rcx+0x65b],0; mov byte [rcx+0x659],1`), the deferred closure `0x28c220` (`mov [rdi+0x65c], al`
  with al taken from a captured `Box<Page>`, which looks like the sidebar click), and `0x28b9b0`, `0x2bfbdc`,
  `0x2c04e9` (probably routing/restore, guess). **All five, and nothing else, call `0x2be243` right after the write.**
- `on_page_changed` `0x2be243(state, cx)`:
  ```
  0x2be29f mov cl, [rbx+0x65c]   ; ... call 0x8255cdb (page viewed)
  0x2be2f5 mov cl, [rbx+0x65c]
  0x2be2fb cmp cl, [rbx+0x1d0]   ; unchanged -> skip
  0x2be301 je  0x2be499
  0x2be30a mov [rbx+0x1d0], cl   ; remember; then sub-nav / panel-key work (31-entry tables)
  ```
  So on entry, `+0x1d0` is still the **previous** page.

### Body dispatch - `0x2c12f7` (host/section.rs) (high)

```
0x2c169e movzx eax, byte [r15+0x65c]
0x2c16a6 lea rcx, [0x11652ed4]         ; 31-entry jump table
0x2c16ad movsxd rax, [rcx+rax*4] ; add rax, rcx ; jmp rax
```

Typical case (8 = Notifications): `call 0x22eaf7` (get the page's hook global) -> `call 0x2b99e5` (invoke it) ->
`call 0x9b8cef0(..., "discord_desktop_app_api::nav::settings::user::view::UserSettings", 0x40)`. Case 24
(Developer Options):

```
0x2c1d65 call 0x22ea25            ; hook global {0x3332b0, 0x332b90} (shared with 23)
0x2c1d7d call 0x1d52b0            ; pick this page's fn
0x2c1da4 call 0xb82d600           ; bool flag
0x2c1dcc call [guard_dispatch]    ; rax = 0x3332b0(out=[rbp+0x5f8], dl=flag, r8, r9, [rsp+0x20]=cx)
0x2c1dd3 jmp 0x2c171e
```

Cases 1, 10 and 11 just call `0x8799e70(out)`, a thunk to `0x9cd4c90` that arena-allocates a zero-field element
and returns a 0x20-byte `AnyElement` (an `Empty`, 405 callers). Those pages are drawn by another path.

### Page hooks registry (high)

`0x2b8df6` (user-settings `lib.rs`, lines 363..419) registers one global per page under the name
`"user_settings_pages_hooks"`: `register::<H>(app, name, ctor, &Location)` (one monomorph each, such as
`0x41416`). The global is keyed by a 16-byte TypeId (`0x11600020` for Notifications). `ctor` is a leaf that
returns the fn pointers:

| leaf | returns | page |
|---|---|---|
| `0x3bd2e0` (lib.rs:383) | `0x3332b0`, `0x332b90` | Developer Options / Build Overrides |
| `0x3bd300` (lib.rs:391) | `0x344666`, `0x351e64` | Notifications |
| `0x3bd330` | `0x168800` | Phoenix (phoenix.rs) |

The getter (`0x22eaf7` -> `0x3fc33`) looks up the TypeId in the app's global map and returns `{fn0, fn1}`.
Cinder can replace a page body either by MinHooking the real body function, which is what we use, or by
rewriting the fn pointer in the heap global (more fragile).

### Developer Options body - `0x3332b0` (the page to borrow) (high)

670 bytes, built from shared builders only:

```
0x3332fe "premium-type-override" -> 0xd173465   leyline Select::new(out, id, len)   (hosted/select.rs, 133 callers)
0x333318 "Premium Type Override" -> 0xd173d3f   .label(out, self, ptr, len)          (20 callers)
0x333334 description              -> 0x1dec9c   (2 callers)
         options / value / on_change -> 0x1e0e9a, 0xd173f0d (32), 0x1e1e3f, 0x1e0f07 (1-caller monomorphs)
0x3333ba 0x2472d1(out, "premium_type_override", 21, &row, cx)   search-keyed row -> AnyElement
0x3333d4 0x9df0510(out Div, &Location)                          div()       (23011 callers)
0x3333f6 0x9e16740 / 0x9e16ae0 (out, self)                      style chain (8949 / 3874 callers)
0x333430 0x223ba9(out, "Overrides", 9) + 0x94de1a0(out, div, &text)   section heading (3197 callers)
0x3334a1 0xd90866c(cl=0x10) -> f32 ; 0x9a42a20(out, div, xmm2)  spacing token + gap (675 callers)
0x3334e1 0x9a432b0(out, div, &AnyElement)                       Div::child::<AnyElement> (6260 callers)
0x33350a 0x9d6a570(out, div, &Div)                              Div::child::<Div>        (8662 callers)
0x333531 0xd511628(out AnyElement, "dev_overrides", 13, &Div, cx)  settings section (63 callers)
```

`Div` is 0x88 bytes in this fork (every Div method copies 0x88 bytes to `out`). `AnyElement` is 0x20 bytes.

### Reusable components (as far as can be told)

| what | fn | signature (Win64, out-pointer first) | callers | conf. |
|---|---|---|---|---|
| intl `t!` -> SmolStr | `0x95b21b0` | `(out*24, key, key_len, hash u64, &{ptr,len,1,0} fallback)` | 18439 | high |
| `SmolStr::new(&str)` | `0xaefc9a9` | `(out*24, ptr, len)`; inline if <= 23 bytes (tag = len), else Arc (tag 0x19) | 6414 | high |
| `Empty` -> AnyElement | `0x8799e70` | `(out*0x20)` | 405 | high |
| `div()` | `0x9df0510` | `(out Div*0x88, &'static Location)` | 23011 | high |
| `Div::child::<AnyElement>` | `0x9a432b0` | `(out Div, self Div*, child AnyElement*)` | 6260 | medium |
| `Div::child::<Div>` | `0x9d6a570` | `(out Div, self Div*, child Div*)` | 8662 | medium |
| settings section | `0xd511628` | `(out AnyElement, key, key_len, content Div*, [rsp+0x28] cx)` | 63 | medium |
| search-keyed row | `0x9beb5` | `(out AnyElement, key, key_len, row*, [rsp+0x20] cx)` | 11 | medium |
| dropdown | `0xd173465` / `0xd173d3f` | `Select::new(out, id, len)` / `.label(out, self, ptr, len)` | 133 / 20 | medium |
| switch | `0x99fc0c0` | mana `Switch` render (switch.rs:126..213) | 3 | high |
| toggle row | e.g. `0xa13da` | 9 args (id, title, description, checked, disabled, entity handles); **one monomorph per on-change closure** | 1 | high |

Notifications rows show the pattern: `0xa13da(out, "notif-desktop", 13, &title, ..., checked, 0, ...)` then
`0x9beb5(out, "desktop_notifications", 21, &row, cx)` then `0x9a432b0` (child). **There is no shared,
data-driven toggle-row constructor.** Each switch's callback type is its own monomorph. So "feed Cinder's data
into an existing toggle page" does not exist as such. Interactive rows need a donor closure plus a vtable swap,
the technique `context_menu.cpp` already uses for menu items. The text-input component (mana `copy_input.rs`
etc.) was not followed up.

## 3. Plans, ranked

All of them borrow page id 24. The patcher derives the id at build time (the title-fn case that references
"Developer Options"), so a renumbered enum cannot hijack the wrong page.

### (a) Sidebar row "Cinder" that opens the Cinder window - recommended first

| # | symbol | kind | what Cinder does |
|---|---|---|---|
| 1 | `settings_page_vec` `0x340707` | hook | Read `iter.end` before calling the original. If it equals the end of the "Other" slice, after the call append 24: `if (len < cap) ptr[len++] = 24`. Staff Only (category 4) is built before Other (5): if its Vec already held 24, the user sees the real page, so Cinder mode stays off (log it) and hooks 2 and 4 pass through. |
| 2 | `settings_page_title` `0x83260a5` | hook | `if (page == 24 && cinder)`: write an inline SmolStr "Cinder" into `out` (byte0 = 6, bytes 1..6, rest 0) and return `out`. Otherwise call the original. |
| 3 | `settings_page_icons` `0x11652638` | data, patched at runtime | `VirtualProtect` + `ICONS[24] = phoenix_icon("PuzzlePiece")` (506 in this build). Only the sidebar reads it. |
| 4 | `settings_page_changed` `0x2be243` | hook | `if (state[0x65c] == 24) { state[0x65c] = state[0x1d0]; post settings_ui_show(); }` then call the original. The selection snaps back to the previous page, so the body never renders page 24. |

Risks and notes:

- The row ignores the search box (it is appended after the filter). Optional fix: append only when the stock
  "Other" list still contains 17 (Developer), which is visible for everyone and only disappears under a search.
- The gear quick menu does not list Cinder. Same trick on `0x7495495` and table copy `0x1451e618` if wanted.
- Staff accounts (gate byte 6) see the real Developer Options page. Hook 1 detects that and stays out.
- The setters reset some per-page state before `on_page_changed` runs (`set_page` clears `+0x1b8`, sets
  `+0x659`). Clicking Cinder may therefore reset the current page's sub-state (scroll or sub-nav, guess).
- Effort: about 1 day including locators and a sandbox run. All four symbols resolve uniquely in this build
  (prototype script below).

### (b) Cinder page inside the settings body

Same as (a), except hook 4 lets page 24 stay selected, so the sidebar highlight and page header ("Cinder", via
hook 2) work. A fifth hook goes on `settings_devopts_body` `0x3332b0` (unhook = stock page), with signature
`(out *AnyElement, flag bool, r8, r9, [rsp+0x28] cx) -> out`. Content options:

- **b1. Static page from shared builders**: `div()`, `SmolStr` text and headings, `0xd511628` section, plus one
  "Open Cinder settings" row. The builders are high fan-in, so their signatures are stable, but Div/AnyElement
  layouts and moved-from semantics must be matched exactly. Medium risk, 3 to 5 days.
- **b2. Interactive plugin list in GPUI**: rows need on-change closures. Donor approach: let the original body
  (or a captured row monomorph) build a real Select/Switch row, then swap its closure vtable for ours, as in
  `context_menu.cpp convert()`. Each control type needs its own layout study. High risk, 1 to 2 weeks.
- **b3. Native overlay (hybrid)**: the body returns `Empty` (`0x8799e70`), and Cinder's existing GDI panel
  (`settings_ui.cpp`) is shown as a borderless child/owned window over the settings content rect while page 24
  is selected. Gets the full current Cinder UI "inside" Discord with no GPUI work. Open problems: the content
  rect (GPUI does not expose it; derive it from the client rect and the sidebar width at the current zoom, or
  find an element that reports its bounds), hiding the overlay on navigation and close (hook 4 and the dispatcher
  tell us), and z-order/DPI. Phoenix already hosts WebView2 for payments/Conjure, so child-window content over
  GPUI is plausible (guess). 2 to 4 days.

### (c) Our own GPUI element types

This would mean implementing `Element` vtables (request_layout/prepaint/paint against Taffy and the text system)
in C++, against a forked, monomorphized GPUI. Weeks of work, and it breaks on every GPUI change. Not recommended.

## 4. Proposed phxpatch locators

All of these were prototyped against this build and resolve uniquely (3 s total). The throwaway prototype is
`C:\Users\inimi\AppData\Local\Temp\claude\s\616033715693\scratchpad\sir\loc_test.py` (temp dir, may be
cleared; this table is the spec). Port it to `patcher/phxpatch.py`.

| symbol | anchor | shape check |
|---|---|---|
| `settings_categories` (data) | .rdata slots holding `&str "USER_SETTINGS_USER_SECTION"` (len 26) followed by a len-7 `&str` and a page slice; table = slot - 8. Three copies: pick the one referenced by the function that also references `"sidebar.nitro.offer-badge"` | 6 entries, every key `USER_SETTINGS_*`/upper-case, page bytes < 31 |
| `settings_sidebar` | the function in both sets above | `cmp rsi, 0x180` loop |
| `settings_page_vec` | in the sidebar: first `call` after `mov rax,[rsi+rcx+0x30]; mov rcx,[rsi+rcx+0x38]` | callee < 0x100 bytes, `cmp al, 0xff` after its first call |
| `settings_page_title` | `funcs_referencing("DESKTOP_PHOENIX_DEV") & funcs_referencing("USER_SETTINGS_PROFILES")` | called by the sidebar; `movzx eax, dl` + jump table at entry |
| `settings_page_icons` (data) | in the sidebar: `lea rcx,[rip+T]` directly before `mov si, word ptr [rcx + rax*2]` | `T[8] == icon("Bell")`, `T[11] == icon("PaintPalette")` |
| `settings_page_dispatch` | function with Locations in `...\host\section.rs` (`_location_funcs`; do not pin a line, use any) | `movzx eax, byte [r+OFF]; lea; movsxd; add; jmp` with 31 in-function targets. Gives `PAGE_OFF` (0x65c) |
| `settings_set_page` | small fn (< 0x80) containing `88 91 <PAGE_OFF>` (`mov [rcx+OFF], dl`) | exactly 1 |
| `settings_page_changed` | the function `settings_set_page` calls right after the write; it is also one of the two functions referencing the panel-key blob `"account_paneldata_and_privacy_panel"` | `cmp cl, byte ptr [rbx + PREV_OFF]` after `mov cl, byte ptr [rbx + PAGE_OFF]`. Gives `PREV_OFF` (0x1d0) |
| `settings_devopts_body` (b only) | `funcs_referencing("premium-type-override") & funcs_referencing("dev_overrides")` | exactly 1 |
| `gpui_empty_element` (b only) | dispatcher jump-table entry 1 (Account): its first `call` | target is a `jmp` thunk |
| `settings_borrowed_page` (const) | title-fn case that references `"Developer Options"` | value < 31; not in categories 0..3 |

`vp-symbols.json` only carries `{rva, head}` today. The constants (`PAGE_OFF`, `PREV_OFF`, borrowed id) need a
small `"value"` field, or the runtime re-derives them by decoding the instructions at the hooked symbols.
