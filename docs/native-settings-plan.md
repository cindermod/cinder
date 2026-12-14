# Native settings pages: implementation recipe (Discord Phoenix 2.0.101321)

Goal: draw real GPUI/Mana content (Phoenix's own Switch, Text, Button, Select widgets) into the
User Settings body for Cinder's borrowed pages (22/23/24 = Cinder / Plugins / Themes), in place
of the GDI overlay panel (`runtime/ui/settings_ui.cpp`).

- Binary: `sandbox-phx/Discord.exe`, image base 0x140000000. Every address here is an RVA.
- Technique source: Sunbird (EUPL). We took facts about Discord's binary from it, not code.
  Every RVA below was found or checked by disassembling our Discord.exe with capstone, using
  scratch scripts that are not part of the repo.
- Confidence tags:
  - **[H]** high: read directly from the disassembly of this build.
  - **[M]** medium: an inference from the disassembly, or a Sunbird fact cross-checked only
    partly.
  - **[G]** guess: needs a runtime check.

Conventions:
- Win64 ABI. A Rust function that returns a struct takes the out pointer (sret) in rcx, and the
  real arguments shift right by one. Floats go in xmmN at the same position as the integer
  argument they replace.
- "moved" means the callee memcpy's the struct out of the pointer you pass. After the call the
  source is dead: never drop it and never pass it twice.

---

## 1. How content gets into the settings body

### 1.1 The hook point: `host::section` = 0x2c12f7 [H]

0x2c12f7 is our existing `settings_page_dispatch` (vp-symbols.json). Sunbird hooks the same
function and calls it `host::section`. How it is identified on this build:

- It is the only function that loads both `privacy-loading` and `notifications-loading`.
- It also builds the Developer Mode switch (it loads `set-devmode` at 0x2c1fe4).
- It has one caller, 0x89d52.

Signature (the "direct" form; the packed closure form Sunbird also supports is NOT used on this
build) [H]:

```
AnyElement* __fastcall section(AnyElement* out,      // rcx, kept in [rbp+0x5f8]
                               void* host_state,     // rdx (r15)
                               void* host_data,      // r8
                               const void* host_vt,  // r9
                               void* window,         // [rsp+0x28]
                               void* cx);            // [rsp+0x30] (r13), App* app = *(void**)cx
```

- The page byte is `*(uint8_t*)(host_state + 0x65c)` (`PAGE_OFF`; decode_offsets in
  settings_entry.cpp already reads it from code). [H]
- The jump table sits at 0x11652ed4, indexed by `movzx eax, byte [r15+0x65c]`. [H]
- Every case writes exactly one `AnyElement` into `out` and returns `out`. The Empty case calls
  0x8799e70 (a thunk to 0x9cd4c90), which builds an empty element through the element arena and
  writes `{ptr, ptr, vtable, 0}`. [H]

### 1.2 What Sunbird does (technique, in our words)

1. Detour `section`.
2. If the selected page is its own, build a whole element tree with Discord's builders, convert
   the root to an `AnyElement`, write it into `out`, and return `out` without calling the
   original.
3. Otherwise forward all six arguments unchanged.

It also uses the call to grab `App = *(void**)cx` and the `window` pointer, for redraws later.

### 1.3 Mapping onto Cinder

- Replace the jump-table approach with a real detour on `settings_page_dispatch` (entry
  0x2c12f7), installed through `cinder_hook("settings_page_dispatch", ...)`:

```
AnyElement* detour(out, hs, data, vt, window, cx):
    page = hs[PAGE_OFF]
    if page is one of g_pages (22/23/24) and native_ui_ready:
        if build_native_page(page, out, window, cx) succeeded: return out
    return orig(out, hs, data, vt, window, cx)   // our pages: still hits the Empty case
```

- **Keep the jump-table patch to Empty.** It becomes the fallback: if the builder refuses (a
  locator failed or a size check failed), the original still renders an empty body instead of
  the staff page.
- In `hook_changed`, stop calling `settings_panel_show(i)` for pages that render natively. Keep
  the GDI panel behind a flag until milestone 1 is proven.
- `AnyElement` is 0x20 bytes `{data*, arena/aux*, vtable*, 0}`. Only ever produce it with
  Discord's `into_any` functions (section 2). Never hand-craft it. [H]

---

## 2. Builder functions (RVAs, signatures, layouts)

All builders below run on the UI thread, inside a render, while the element arena is live
(section 4).

### 2.1 Location (track_caller) [H]

`Location` is 24 bytes `{const char* file, size_t len, u32 line, u32 col}`. `div()` and the
`into_any` functions take a `Location*`.

- Reuse Discord's own `Location` records, e.g. 0x11620ad8 or 0x11620af0 (those used next to
  `phoenix-upload-logs`).
- Or put a static one in our DLL. It is only used for debugging and inspector ids.

### 2.2 Div (layout container)

`Div` is 0x88 bytes. Every Div builder copies 0x88 bytes out. [H]

Layout [H]:

| Offset | Field |
|---|---|
| +0x00 | arena ref (0 when heap-allocated) |
| +0x08 | Interactivity* (0x4f0 bytes; Box<StyleRefinement> at Interactivity+0x410) |
| +0x40 | children: SmallVec<[AnyElement; 2]>, inline capacity checked by `cmp [sv+0x40], 3` |

Builders:

| Function | RVA | Signature | Notes |
|---|---|---|---|
| `div()` | 0x9df0510 | `Div* (Div* out, const Location*)` | 23011 callers. [H] |
| `.flex()` | 0x9e16740 | `Div* (Div* out, Div* self /*moved*/)` | Writes style+0x277 = 1. [H] |
| `.flex_col()` | 0x9e16ae0 | same | [H] |
| `.style()` (style_mut) | 0x9e02830 | `StyleRefinement* (Div*)` | Panics if the arena was cleared. 639 callers. [H] |
| `.gap(px)` | 0x94dd3f0 | `Div* (Div* out, Div* self, float xmm2)` | Writes style gap +0x1b8/+0x1c0. [M] |
| `.py(px)` | 0x9a42b50 | `Div* (Div* out, Div* self, float xmm2)` | Writes padding +0x198..+0x1a8. [M] |
| `.items_center()` | 0x9a68ea0 | `Div* (Div* out, Div* self)` | Writes align_items +0x279 = 4. [M] |
| `.flex_1()` | 0x9a69310 | `Div* (Div* out, Div* self)` | grow +0xf0 = Some(1.0), shrink +0xf8, basis +0x238. [M] |
| spacing token | 0xd90866c | `float (u8 token)` in xmm0 | Discord passes 4 and 0xc. Feed the result to gap/py. [M] |
| `.child(Div)` | 0x9d6a570 | `Div* (Div* out, Div* parent, Div* child)` | Both moved. Calls into_any 0x9cd5020, then SmallVec push 0x9d664c0 on parent+0x40. [H] |
| `.child(AnyElement)` | 0x9a432b0 | `Div* (Div* out, Div* parent, AnyElement* child)` | Identity convert 0xc12ba0, then push 0x9d62b30. 6260 callers. [H] |
| push onto children | 0x9d664c0 / 0x9d62b30 | 0x9d664c0: `void (SmallVec* children = div+0x40, AnyElement* moved)`. 0x9d62b30: `void (Div* div, AnyElement*)`, a thunk doing `add rcx,0x40; jmp 0x9d664c0`. **Different first arguments.** [H] |
| `.child(SharedString)` | 0x9d6a600 | `Div* (Div* out, Div* parent, SharedString* s)` | **Plain text child.** Uses str_into_any 0x9cd4e10. 458 callers. [H] |
| `Div::into_any` | 0x9cd5020 | `AnyElement* (AnyElement* out, Div* self)` | Arena path when TLS[+0x2a70] is set, else heap (0x113f19d0 path). 311 callers. [H] |
| `SharedString::into_any` | 0x9cd4e10 | `AnyElement* (AnyElement* out, SharedString*)` | [H] |

StyleRefinement offsets come from `<StyleRefinement as Debug>::fmt` at 0x9e0a120 [H]. For direct
pokes after `style_mut`:

- **Text style block at 0:**

  | Offset | Field |
  |---|---|
  | +0x30 | font_weight |
  | +0x38 | font_size |
  | +0x58 | line_height |
  | +0x60 | font_family |
  | +0x88 | color |
  | +0x9c | background_color |
  | +0xcc | font_style |
  | +0xcd | white_space |
  | +0xce | text_align |

- **Box and size fields:**

  | Offset | Field |
  |---|---|
  | +0xf0 | flex_grow |
  | +0xf8 | flex_shrink |
  | +0x100 | opacity |
  | +0x110 | border_widths |
  | +0x130 | corner_radii |
  | +0x150 | background |
  | +0x198 | padding |
  | +0x1b8 | gap |
  | +0x1e8 | size |
  | +0x1f8 | min_size |
  | +0x208 | max_size |
  | +0x218 | margin |
  | +0x238 | flex_basis |
  | +0x250 | border_color |

- **Single-byte flags:**

  | Offset | Field |
  |---|---|
  | +0x270 | overflow |
  | +0x275 | position |
  | +0x277 | display |
  | +0x278 | flex_direction |
  | +0x279 | align_items |
  | +0x27c | justify_content |
  | +0x27d | mouse_cursor |

- **Value encodings (from Sunbird, consistent with the writes above) [M]:**
  - Length: px = `(f32bits<<32) | 0`, rems = `| 1`, fraction = `| 2` (full width =
    0x3F800000_00000002).
  - `Some(f32)` = `{u32 1, f32}`.
  - `Some(Hsla)` = `{u32 1, h, s, l, a}`.
  - Prefer calling the builder functions over raw pokes wherever one exists.

### 2.3 SharedString (24 bytes) [H]/[M]

- **Byte 0 is the tag.** Every drop site does `cmp tag,0xff (None) ; cmp tag,0x19 ; jb no-drop`.
  So tags below 0x19 need no drop. [H]
  - 0..0x17: inline, with the length = tag and the bytes following. [M]
  - 0x18: `&'static str`, `{tag, pad, ptr@+8, len@+16}`. Button::new and Switch::new store
    exactly this shape for static ids. `SharedString::as_str` (0x2eed70, 6217 callers) maps
    tag 0x18 to kind 1 and returns `(ptr@+8, len@+16)`. [H]
  - 0x19: `Arc<str>`, refcounted and freed via 0xa4d01f2 on the last ref. [H]
- **For Cinder, always use tag 0x18 (static).**
  - For literals, point at DLL .rdata.
  - For dynamic text (plugin names, descriptions, option labels), intern the UTF-8 into a
    never-freed pool, e.g. a `std::deque<std::string>` that is only appended to, and keyed by
    content so it does not grow per frame. Then pass static.
  - Never build tag 0x19 ourselves.

### 2.4 Text (Mana label) [M]

| Function | RVA | Signature | Notes |
|---|---|---|---|
| `Text::new` | 0x9665e00 | `Text* (Text* out, u16 variant /*dx*/, SharedString* s /*moved*/, const Location*)` | Size 0x310. String at +0x2e0, variant at +0x308, u32 tone at +0x2d8 (0 default). Callers set tone to 1 or 6 right after. 3232 callers. |
| `Text::into_any` | 0x99cce90 | `(AnyElement* out, Text*, const Location*)` | Copies 0x310. |
| `Div::child<Text>` | 0x94de1a0 | `Div* (Div* out, Div* parent, Text* t)` | 3197 callers. |

- Variants seen: 0x13 (title in the text_block helper 0x220167), 0xf (button-area text).
- The variant-to-style mapping is **[G]**. Try 0x13 for titles and 0xf for body text, then
  adjust by eye.
- `text_block(out Div, SharedString* title, SharedString* sub)` = 0x220167 (5 callers) builds a
  flex-col title/subtitle stack. [M]
- **Simplest text path for milestone 1:** `Div::child<SharedString>` 0x9d6a600 [H]. It needs no
  Text struct and is unstyled, inheriting the parent's text style.
- Section heading 0x223ba9 [M]: `Div* (Div* out, const char* p, size_t n)`.
  - It builds a Text-like label via 0xcf0f1bf (variant 8, tone 1, Location 0x1162bbb0), then
    0x9810f30 (mode 2).
  - It then applies gap(token 4) via 0x300b95 / 0x776baaf.
  - Check the arg pair at runtime before relying on it.

### 2.5 Switch (leyline hosted Switch) [H]

Type name string: `leyline::hosted::Switch`. Size **0x258**. Every setter copies 0x258.

| Function | RVA | Signature |
|---|---|---|
| `Switch::new` | 0xcf20c8e | `Switch* (Switch* out, const char* id, size_t id_len, u8 checked /*r9b*/)` (135 callers) |
| `.label(s)` | 0x1fe1f4 | `Switch* (Switch* out, Switch* self, SharedString* s)` (44 callers; s at +0x98) |
| `.description(s)` | 0x1fe050 | `Switch* (Switch* out, Switch* self, SharedString* s)` (35 callers; s at +0xb0, clears the rich-text slot at +0x30 and +0x140) |
| `.on_change(f)` | none to call | write the slots directly, see below |
| row wrapper | 0x227776 | `Div* (Div* out, Switch* sw)`: div() + padding + `child<Switch>` (13 callers) |
| `Div::child<Switch>` | 0xd1bb29f | `Div* (Div* out, Div* parent, Switch* sw)` (89 callers) |
| `Switch::into_any` | 0x8b72380 | `AnyElement* (AnyElement* out, Switch*)` |

Fields [H]:

| Offset | Field |
|---|---|
| +0x98 | label SharedString |
| +0xb0 | description |
| +0x1e8 | ElementId: `{u64 2, tag 0x18, ptr, len}` |
| +0x240 | on_change Rc data ptr (0 = None) |
| +0x248 | on_change vtable |
| +0x250 | checked u8 |

`new` copies the id pointer: **the id must be a static string** [H].

**on_change.** Discord's setters (0x1ffb6a, which captures 16 bytes, and 0x2004a0, which captures
nothing) all do the same thing [H]:

1. `rc = alloc_or_oom(8, 0x10 + capture_size)`.
2. `rc[0] = 1` (strong), `rc[1] = 1` (weak), captures at `rc+0x10`.
3. Drop the old Option at +0x240 via 0x64510.
4. Store `+0x240 = rc`, `+0x248 = vtable`.

For Cinder, write those two slots the same way after `Switch::new`. Switch::new leaves +0x240 =
0, so there is no old value to drop.

### 2.6 Button [H]/[M]

| Function | RVA | Signature | Notes |
|---|---|---|---|
| `Button::new` | 0x84898bf | `Button* (Button* out, const char* id, size_t id_len, SharedString* label /*moved*/)` | Leaf, size 0x330, 1355 callers. [H] |
| `Button::into_any` | 0x9a2e0f0 | `(AnyElement* out, Button*, ...)` | Type `mana_gpui::components::button::Button`. [H] |
| `Div::child<Button>` | 0x8702b00 | `Div* (Div* out, Div* parent, Button* b)` | 1130 callers; calls 0x9a2e0f0 then push 0x9d62b30. [H] |
| ActionRow | 0xa51a6 | `Div* (Div* out, SharedString* title, SharedString* sub, Button* b)` | [M] |
| on_click call ABI | e.g. 0xce200 (vtable 0x115fe870) | `call(self, const ClickEvent* /*rdx*/, Window* /*r8*/, App* /*r9*/)` | [H] |

- Writes the id at +0x1b0 (tag 0x18) / +0x1b8 / +0x1c0, and the label at +0x1d0.
- on_click: Rc at **+0x2c0**, vtable at **+0x2c8**. Discord's setter 0x2b265 allocates
  `alloc_or_oom(8, 0x30)`. [H]
- Variant/scale bytes: Sunbird says variant u8 (Primary 0, Secondary 1, Critical 3) and scale u8
  (Small 1, Medium 2), written after new. The offsets were not pinned on this build. **[G]**
  Leave the defaults.

### 2.7 Select (leyline hosted Select) [H]/[M]

Read off the devtools Krisp picker (anchor `devtools-krisp-model-override`, inside 0x5a4601d)
and a profile picker (0x15211bf). Type `leyline::hosted::select::Select`, size **0x470**.

| Function | RVA | Signature | Notes |
|---|---|---|---|
| `Select::new` | 0xd173465 | `Select* (Select* out, const char* id, size_t id_len)` | 133 callers; id must be static. [H] |
| `.label(SharedString)` | 0xd173c4b | `(out, self, SharedString* moved)` | Label at +0x2f8. 85 callers. [H] |
| `.label(&str)` | 0xd173d3f | `(out, self, const char* p, size_t n)` | Same slot. [H] |
| `SelectOption::new` | **0x78a57d7** | `SelectOption* (SelectOption* out, const char* value, size_t value_len, SharedString* label /*moved*/)` | Size **0x138**. Value at +0x28, label at +0x40. 56 callers. [H] |
| `SelectOption::new(&str, &str)` | 0xd171150 | `(out, value ptr, value len, label ptr, [stack] label len)` | [M] |
| `.options(vec)` | 0xd1740a3 | `(out, self, Vec<SelectOption>* {cap, ptr, len} moved)` | Elements stride 0x138. [H] |
| `.value(Option<SharedString>)` | 0xd173e4d | `(out, self, SharedString* or tag 0xff = None)` | Selected value at +0x298. 36 callers. [H] |
| `.value(Option<String>)` | 0x668fd47 | `(out, self, String*)` | Converts and stores at +0x298. [M] |
| on_change slot | +0x398 rc, +0x3a0 vtable | written by 0x5b58c3c | [M] |
| second closure slot | +0x3b8 rc, +0x3c0 vtable | written by 0x5b56f5f, call ignores args | Likely on open/close. [M] |
| `Select::into_any` | 0x937be50 | `(AnyElement* out, Select*, ...)` | Copies 0x470. [H] |

- Building the options Vec:
  1. `buf = alloc_or_oom(8, n*0x138)`.
  2. Construct each option in place with 0x78a57d7 (`out = buf + i*0x138`).
  3. Pass `{cap = n, ptr = buf, len = n}`.

  Discord frees `buf`, so it must come from 0x14f126.
- On_change call ABI, from the Krisp closure 0x5cd1190 [M]:
  `call(self, SharedString* value, Window*, App*)`. The closure reads the value with
  `as_str` and then drops it (0x8200, the SharedString drop), so **the callee owns the value**.
  For Cinder: copy the text out; dropping it is optional (if tag >= 0x19, leaking it is only a
  small leak).
- Which slot is on_change: +0x398 is the one whose closure consumes a value; the +0x3b8 one
  takes no value. Confirm at runtime by logging which one fires on a pick.

### 2.8 Text input (search, string/number options) [H]/[M]

Pinned on 2.0.101321 from our own binary (Sunbird used only as a pointer to which functions
exist). The input is a `leyline::hosted::text_input::TextInput` (size **0x310**) that holds a
clone of an `Entity<mana_gpui::field_state::FieldState>`. The entity owns the text; the
TextInput element is rebuilt every frame from it.

**Pieces.** All RVAs below have Win64 sret in rcx where an `out` is listed.

| Function | RVA | First 16 bytes | Signature | Conf |
|---|---|---|---|---|
| `cx_new(FieldState::new)` (single line) | 0x5c2b8bc | `5541565657534881ecb0020000488dac` | `Entity* (Entity* out /*0x20*/, App* app, Window* window)` (14 callers) | H |
| `FieldState::new` thunk, single line | 0x956eab0 | `564883ec204d89c14989d04889ce31d2` | `FieldState* (FieldState* out /*0xe8*/, Window*, Context<FieldState>*)` (185 callers) | H |
| `FieldState::new` thunk, multiline | 0x956d7e0 | `564883ec204d89c14989d04889ceb201` | same, multiline = 1 (58 callers) | H |
| `FieldState::new` inner | 0x956ead0 | `5541574156415541545657534881eca8` | `(out, u8 multiline /*dl*/, Window* /*r8*/, Context* /*r9*/)` | H |
| `TextInput::new` | 0x8f83040 | `564883ec204889ce4881c198020000e8` | `TextInput* (TextInput* out, const Entity* field)` (190 callers). Clones the handle into +0x298 via 0x9c26b40; the caller keeps its own handle. | H |
| `.label(s)` | 0xd16d678 | `555657534883ec48488d6c244048c745` | `TextInput* (out, TextInput* self, SharedString* s)` (98 callers; +0x160) | H |
| `.label(&str)` | 0xd16d713 | `555657534883ec78488d6c247048c745` | `(out, self, const char* p, size_t n)` (14 callers) | M |
| `.placeholder(s)` | 0x6679e5b | `555657534883ec48488d6c244048c745` | `(out, self, SharedString* s)` (18 callers; +0x1d8) | M |
| `.aria_label(s)` | 0x6679dc0 | `555657534883ec48488d6c244048c745` | `(out, self, SharedString* s)` (36 callers; +0x1f0) | M |
| `.description(s)` | 0xd16d011 | `555657534883ec48488d6c244048c745` | `(out, self, SharedString* s)` (+0x190, also resets +0x38) | M |
| `.error(s)` | 0xd16d34c | `555657534883ec78488d6c247048c745` | `(out, self, SharedString* s)` (+0x1a8 Option; empty string = None) | M |
| `TextInput::into_any` | 0x9309980 | `564881ec900600004889ce488d4c2430` | `AnyElement* (AnyElement* out, TextInput* self /*moved*/)`. Callers pass a Location in r8 but it is never read. | H |
| `Div::child<TextInput>` | 0xd1bb565 | `555657534883ec78488d6c247048c745` | `Div* (Div* out, Div* parent, TextInput* ti)` (120 callers). Supplies its own Location (0x1608f418), calls 0x9309980 then push 0x9d62b30, copies 0x88. | H |
| `EntityMap::get` | 0x9b5a4a0 | `5556574883ec30488d6c243048c745f8` | `(rax = T* data, rdx = Any vtable) (EntityMap* map = app+0x28, u32 id_lo, u32 id_hi)`. Returns 0 if the slot is gone or leased; panics if the map RefCell (map+0x48) is borrowed. Records the entity as accessed (0x9b46810). | H |
| `FieldState::text` (live) | 0x952f3f0 | `55415741565657534881ec8800000048` | `SharedString* (SharedString* out, FieldState* field, App* app)` (9 callers). Reads the RichTextState entity at field+0xb0 through EntityMap::get, copies text (ptr +0x38, len +0x40) into a new owned SharedString. Panics if the RichTextState is missing. | H |
| `FieldState::value` (cached) | 0x956f8c0 | `564883ec404989d04889c84881c29800` | `SharedString* (SharedString* out, FieldState* field)` (542 callers). Clones field+0x98 (Arc clone via 0x11424fa7 when tag 0x19). | H |
| `SharedString` drop | 0x8200 | `8039197301c34883c108e951f6ffff55` | `void (SharedString*)`; Arc release only when tag >= 0x19. Do not call on an Option tag 0xff. | H |
| `FieldState::set_value` | 0xcac3c93 | `5541574156415541545657534881eca8` | `void (FieldState* field, String* value /*moved*/, Context<FieldState>* ctx)`. Converts with 0x18425 (copy, then drops the String: frees only if cap != 0), compares with the live text, stores +0x98, clears +0x40 to 0xff, pushes into RichTextState through update_entity, notifies via 0x9b8e350. Must run inside an update of this entity. | H |
| `FieldState::set_value(SharedString)` | 0x9405a50 | `5541574156415541545657534881eca8` | `void (FieldState*, SharedString* value /*moved*/, Context*)` (10 callers). Same idea, no String. | M |
| `App::update_entity` (dyn) | 0x9b8cef0 | `5541574156415541545657534883ec68` | `void (App* app, const Entity* e, const char* type_name, size_t name_len, [rsp+0x20] void* env, [rsp+0x28] const FnMutVtable* vt)` (16612 callers). Leases the entity, calls `vt->call_mut(env, T* data, AnyVtable*, App*)` through CFG, then flushes (0x9b86770). | H |
| Discord set_value closure call_mut | 0x45a7a10 | `555657534881ec88000000488dac2480` | vtable **0x11b56348** = `{drop 0, size 0x18, align 8, call_once 0x45f1de0, call_mut 0x45a7a10}`. env = `{String* value, const Entity* field, u8* done}`. Takes the String (writes cap = -1; panics if it already was), checks the FieldState TypeId, builds `ctx = {App*, downgrade(field)}`, calls 0xcac3c93, drops the Weak, sets `*done = 1`. | H |
| `Entity::clone` | 0x9c26b40 | `5541565657534881ec80000000488dac` | `Entity* (Entity* out, const Entity* src)` (7266 callers) | H |
| `Entity::downgrade` | 0x9b656e0 | `f20f1002488b42084883f8ff7407f048` | `WeakEntity* (WeakEntity* out, const Entity*)` (24757 callers) | H |
| Entity strong release | 0x9c26e10 | `5541565657534881ec80000000488dac` | `void (Entity*)` (2042 callers). Discord pairs it with 0x1596910 on `entity+8` to fully drop a handle. | M |
| Weak drop | 0x1596910 | `488b094883f9ff7417f048ff49087510` | `void (Weak** p)`: pass `&entity.weak` (offset +8), never the entity. | H |
| `App::notify` (candidate) | 0x9b8e350 | `5541574156415541545657534881ecf8` | `void (App* app, u32 id_lo, u32 id_hi)` (1052 callers). Last call of set_value. | M |

Many heads repeat (the setters and `Div::child<TextInput>` share the Rust prologue), so the
head is not a fingerprint. Check these immediates instead:

- `lea rcx,[rdx+0x160]` at 0xd16d698, `[rdx+0x1d8]` at 0x6679e7b, `[rdx+0x1f0]` at 0x6679de0;
- `mov ecx,0x310` at 0xd16d6bf (TextInput size);
- `add rcx,0x298` in the head of 0x8f83040 (entity slot);
- `mov ecx,0xe8` at 0x5c2ba70 (FieldState size).

**Layouts [H].**

- `Entity<T>` handle, 0x20 bytes:
  - +0: `u32 id_lo`, +4: `u32 id_hi` (passed as edx/r8d to EntityMap::get);
  - +8: `Weak<EntityRefCounts>*` (-1 = dangling);
  - +0x10: TypeId (16 bytes). FieldState TypeId = `32acfed4227f2306bdf52a7a328b863d` (at 0x115f9d90).
- `Context<T>` = `{App* app, WeakEntity weak /*0x20*/}`, 0x28 bytes.
- FieldState, 0xe8 bytes:
  - +0x40: Option, 0xff = None (cleared by set_value);
  - +0x98: cached value SharedString (starts as static empty);
  - +0xb0: `Entity<RichTextState>`;
  - +0xd0: subscription to the RichTextState events (0x968e6b0);
  - +0xe0: multiline u8.
- App: +0x28 = EntityMap, +0x5e8 = pending-updates counter.
- Type name for update_entity: `"mana_gpui::field_state::FieldState"` at 0x11b48788, length 0x22.

**Which `cx_new`.** 0x956eab0 has 170 generic `cx.new` copies. Use 0x5c2b8bc (or the identical
0x2506fc2). They are the plain 0x22a-byte form:

1. bump `app+0x5e8`;
2. reserve a slot;
3. call the thunk with `(Window*, &Context)`;
4. insert the 0xe8 value;
5. flush (0x9b86770);
6. return the handle.

The larger copies capture extra state from their caller and are not callable on their own.

**Placeholder vs aria label [M].** The poll editor calls both on one input:
`CREATE_POLL_ANSWER_INPUT_LABEL` goes to 0x6679dc0 (+0x1f0) and "Type your answer" goes to
0x6679e5b (+0x1d8). So +0x1d8 is the visible placeholder and +0x1f0 the accessible label. Some
devtools inputs put placeholder-style text into +0x1f0, so confirm by eye on the first build.

**No on_change on TextInput [M].** The setter cluster (0xd16c000-0xd16e200) has no Rc-closure
setter, and TextInput::new only zeroes two 16-byte pairs at +0x00/+0x10 plus a Vec at
+0x20 (`{0, 8, 0}`). Whether one of those pairs is a callback slot is [G]. Cinder does not need
one: it polls the text every render.

**Re-render on typing [M].** Typing updates the RichTextState entity. FieldState subscribes to its
events (0x968e6b0, boxed handler vtable 0x1526dc48), and the handler (0x96ddcb0) updates the
FieldState. The TextInput element redraws itself either way. Our settings view should re-render
too, because EntityMap::get records every entity it reads. Reading the text through 0x952f3f0
reads the RichTextState, so a notify on it invalidates our view. Verify at runtime by counting
detour calls while typing; the fallback is the 0x405 redraw (section 3.4), sent from a timer while the page is open.

**Build sequence.**

Create state once (first render of the page, inside the `section` detour):

1. `app = *(void**)cx`; `window` is the detour's fifth argument.
2. `cx_new(&g_search /*static, 0x20 bytes*/, app, window)` via 0x5c2b8bc.
3. Keep `g_search` for the life of the process. Never drop it. Dropping would need 0x9c26e10
   plus 0x1596910 on `&g_search+8`, on the UI thread.
4. Optional initial value: run the set sequence (step 9) once.

Build the input each frame (inside the detour):

5. `TextInput::new(&ti, &g_search)` (0x8f83040). This clones the handle, so `g_search` is untouched.
6. `.placeholder(&ti2, &ti, &ss)` (0x6679e5b) and/or `.label` (0xd16d678). Each one moves `ti`
   into `ti2`, so alternate two 0x310 buffers. Use static tag 0x18 SharedStrings (section 2.3).
7. `Div::child<TextInput>(&row2, &row, &ti2)` (0xd1bb565), or `into_any` (0x9309980) followed by
   `Div::child<AnyElement>` (0x9a432b0).

Read the text each frame (same detour, before the filtered list is built):

8. Read the text:
   1. `field = EntityMap::get(app+0x28, g_search.id_lo, g_search.id_hi)` (0x9b5a4a0). If `rax`
      is 0, skip filtering this frame.
   2. `text_get(&ss, field, app)` (0x952f3f0).
   3. Decode `ss`:
      - tag < 0x18: inline, len = tag, bytes at +1;
      - tag 0x18: ptr at +8, len at +16;
      - tag 0x19: `Arc<str>`, data at `*(ptr@+8) + 0x10`, len at +16 [M].
   4. Copy the text into Cinder memory, then `0x8200(&ss)`. Without the drop, every frame leaks
      one Arc when the text is 24 bytes or longer.
   5. Compare with the last seen text; refilter only on change.
   6. `0x956f8c0(&ss, field)` (cached +0x98) is a cheaper alternative. It needs the same drop,
      and it only works if FieldState syncs +0x98 on every keystroke. That is likely, since
      Discord's forms read it, but it is [M]. Prefer 0x952f3f0, which reads the live text.

Set the text (only on an explicit action such as "clear", never every frame, because set_value
notifies and would loop):

9. Set the text:
   1. `String s = {cap = 0, ptr = utf8, len = n}`. cap 0 means 0x18425 copies the bytes and
      never frees ours. cap must not be -1, which is the "taken" sentinel.
   2. Set `u8 done = 0`.
   3. Build `env = {&s, &g_search, &done}`.
   4. Call `update_entity(app, &g_search, "mana_gpui::field_state::FieldState", 0x22, &env,
      0x11b56348)` (0x9b8cef0).
   5. Check `done == 1`.
   6. This reuses Discord's own closure (0x45a7a10). We pass no code pointer of ours, so CFG
      is not involved.
   7. Discord does exactly this at 0x461be14.

**Risks.**

- Never call `update_entity` on `g_search` while it is already leased (from inside its own
  update or its render). Our detour runs in the settings view's render, which is safe.
- A `field` pointer from EntityMap::get is only valid until the next update. Fetch it again
  after step 9.
- Window lifetime: the RichTextState is tied to the window passed in step 2. If settings live in
  a different `Zed::Window` later, or the window is recreated, create a new entity. Key
  `g_search` by the window pointer and leak the old one.
- `cx_new` flushes effects (0x9b86770) inside a render. Discord does the same lazily, but log the
  first creation.

### 2.9 Icons, theme colors, scroll [G]

- Icons: the Svg/Img builders are not pinned. Anchor: `features_ui/platform-spotify.svg`
  (0x11783b60), loaded only by 0x1468cf0; the svg builder is called next to that load. Not needed
  for the milestones.
- Colors: use Text tone (+0x2d8) values Discord already uses (0, 1, 6) rather than raw Hsla. Raw
  Hsla goes into StyleRefinement text color +0x88 as `{1, h, s, l, a}`. Theme lookup is not
  pinned. Anchor: type name `mana_gpui::theme::ManaTheme` (0x1526e248), loaded only by
  0x968e800; that is the global accessor's neighbourhood.
- Scroll: the Developer Options body is long and scrolls inside the host, so the host very
  likely wraps section output in a scroll container. **Verify at runtime** with 40 rows. If it
  does not scroll, the fallback is `overflow_y_scroll` on our root (style +0x270), which needs
  an element id on the Div.

### 2.10 Allocator [H]

- `alloc_or_oom(align, size)` = **0x14f126** (14978 callers): rcx = align, rdx = size. It returns
  `align` (a dangling pointer) if size is 0, else `__rust_alloc(size, align)` (0x63e4100), and
  aborts through 0x113f0960 on OOM.
- `__rust_dealloc(ptr, size, align)` = **0x63e4150**.
- Anything Discord will free (Rc boxes we hand over, Vec buffers we move in) **must** come from
  0x14f126. Never use our CRT malloc for those.

---

## 3. Callbacks and re-render

### 3.1 Closure representation [H]

`Option<Rc<dyn Fn(...)>>` is stored as two words `{RcBox*, vtable*}`. The pointer is null for
None.

RcBox layout:
- +0 strong
- +8 weak
- +0x10 captures. The data offset is `round_up(16, align)`, so it is 0x10 for align 8.

Vtable (example: Discord's switch closure at 0x11629d10):

| Word | Field | Value in the example |
|---|---|---|
| 0 | drop_in_place | may be **NULL** |
| 1 | size | 0x10 |
| 2 | align | 8 |
| 3 | call_once | 0x2b6310 |
| 4 | call_mut | 0x2a19e0 |
| 5 | call | 0x2a19e0 |

Discord's own zero-capture closure vtable 0x11629ec0 is `{0, 0, 1, f, f, f}`.

Drop path [H]: 0x64510 tests for null, then 0x6d330 decrements strong. On zero, 0x88905f0:
1. Calls drop_in_place **only if non-null**.
2. Decrements weak.
3. On zero, frees the box via `__rust_dealloc(rc, round_up(0x10 + size, max(8, align)), align)`.

So NULL drop is safe, and the box must come from `alloc_or_oom`.

### 3.2 Our closure

```
struct CinderCb { uint64_t action_id; };            // the capture
vtable (static, in our .rdata): { nullptr, 8, 8, &cb_call, &cb_call, &cb_call }

// Switch on_change. ABI read from Discord's 0x2a19e0:
// rcx = &capture (RcBox+0x10), dl = new checked value, r8 = Window*, r9 = App*
void __fastcall cb_call(CinderCb* self, uint8_t checked, void* window, void* app);
```

- Install: `rc = alloc_or_oom(8, 0x18)`, set `rc[0] = rc[1] = 1` and `rc[2] = action_id`, then
  `sw+0x240 = rc` and `sw+0x248 = &vtable`. [H]
- Button on_click: `call(self, const ClickEvent*, Window*, App*)` [H, read from 0xce200]. Same vtable shape.
- `action_id` must be **stable across frames**, such as a hash of `plugin_name + option_key`, or
  an index into a registry that is never reordered. The element tree is rebuilt every frame, and
  a click is delivered to the closure of the frame the user saw.
- Captures hold no pointers into per-frame memory.

### 3.3 Toggling

- The Switch is **controlled**: it shows whatever `checked` was passed to `Switch::new` in the
  latest render. [M]
- In `cb_call`:
  1. Look up `action_id`.
  2. Flip or set the value in Cinder's store (`checked` is the new value).
  3. Persist it asynchronously; no file IO on the UI thread if avoidable.
  4. Request a redraw.
- The next render calls `Switch::new(..., checked = store value)`.
- Do NOT touch the GPUI App/Window from another thread, and do not re-enter render from inside
  the callback.

### 3.4 Redraw via 0x405 [H]

The GPUI WndProc is **0xd4361f0** (class `Zed::Window`, UTF-16 string at 0x160efe30, registered
in 0xd3ff580). Steps:

1. `GetWindowLongPtrW(hwnd, GWLP_USERDATA)` gives `p`, and `rc = *(uintptr_t*)p` is a
   `Weak<WindowsWindowInner>` pointer (-1 = dangling). The WndProc upgrades it after checking
   `rc != -1` and `*(size_t*)rc != 0`.
2. For `msg - 0x401 <= 0x13` with bit set in mask 0x81cd1, it requires
   **`wParam == *(uint64_t*)(rc + 0x1ac8)`** (the validation token). If it does not match, the
   message goes to the default handling.

   Accepted messages: 0x401, 0x405, 0x407, 0x408, 0x40b, 0x40c, 0x40d, 0x414.
3. **0x405** dispatches through the table to 0xd437504, which calls
   **0xd40c070(inner = rc + 0x10, hwnd, force = 1)**. This is the window draw with force set.
   The same function is called with flag 0 at 0xd437569 (after msg 5). WM_PAINT itself goes to
   a different function, 0xd40d9c0.

The force flag makes GPUI re-run the view render. That re-enters the settings view, which calls
`section` (0x2c12f7), so our detour rebuilds with the new state. This is the same mechanism
Sunbird uses as its fallback. [M on the re-render semantics; H on the dispatch and the token]

Thread rule: dereferencing the window Rc is only safe on the UI thread. Read `hwnd` and the
token on the UI thread (in the `section` detour: enumerate once, then cache). Posting the cached
pair works from any thread.

```
void cinder_request_redraw():        // UI thread (or use the cached hwnd+token pair elsewhere)
    for each top-level window of our process with class L"Zed::Window":
        p = GetWindowLongPtrW(h, GWLP_USERDATA); if !p: continue
        rc = *(uintptr_t*)p; if rc == 0 || rc == ~0ull || *(size_t*)rc == 0: continue
        PostMessageW(h, 0x405, *(uint64_t*)(rc + 0x1ac8), 0)
    fallback: InvalidateRect(h, nullptr, FALSE)
```

- Use **PostMessage**, never SendMessage, from inside a callback. The App is borrowed during
  event dispatch, so a synchronous draw would re-enter.
- `0x1ac8` comes from the code (`cmp rdx, [rcx+0x1ac8]` at 0xd436a00). For update safety,
  re-derive it at startup by scanning the WndProc for `lea eax,[r?-0x401]` ... `cmp r?, [r?+disp32]`
  and taking the disp32.
- Better later [G]: a targeted entity notify (Sunbird's preferred path).
  1. Capture the current view entity id during the section render.
  2. On click, post a private message to our own message-only window.
  3. In its handler, call `App::notify(entity)` plus the update flush.
  These RVAs are not pinned. 0x405 is enough for settings, which is a single view.

---

## 4. Lifetimes and thread rules

- **UI thread only.** The detour, all builders and the callbacks run on the GPUI main thread.
  Plugin state touched from other threads needs a lock or a marshal.
- **Element arena.** While a render is active, TLS byte `[tls + 0x2a70]` (TLS index at
  0x1c7ea580) is set:
  - `Div::into_any` and `str_into_any` allocate in the per-frame element arena.
  - `div()` puts Interactivity in the arena.
  - Arena refs die when the frame ends.

  Consequences:
  - Build every element **inside the `section` call** and consume it the same call. Never cache
    a `Div` or `AnyElement` across frames.
  - `style_mut`/`into_any` on a stale Div panics with "attempted to dereference an ArenaRef after
    its Arena was cleared".

- **Moves.** Every builder memcpy's `self` out. Keep each intermediate in its own stack buffer:
  - Div: 0x88 bytes. Use a 0x100 buffer for slack.
  - Switch: 0x258. Text: 0x310. Button: 0x330. Select: 0x470. AnyElement: 0x20.
  - Align the buffers to 16.
  - The chain is `out_b = f(out_b, &a)`, and then `a` is dead.
- **Ownership handed to Discord:** Rc closure boxes, Vec buffers and Arc strings are freed by
  Discord via `__rust_dealloc` (0x63e4150). So allocate them with 0x14f126. Static strings
  (tag 0x18) and Location records are never freed, so our .rdata or interned pool is fine.
- **Panics.** A Rust panic inside a builder unwinds through our C++ frame. Treat that as fatal
  and avoid every panic precondition:
  - a stale arena;
  - a zero-length id (unverified; just don't).
- **Version safety.** Gate the native path on the build number (2.0.101321) or on locators
  re-finding every RVA. Before the first use, verify each builder's prologue bytes against a
  saved copy.

---

## 5. Build order

### Milestone 1: static text plus one working toggle on "Plugins" (page 23)

1. **Detour.** Hook `settings_page_dispatch` (0x2c12f7) with the 6-argument signature. For
   page 23 only, build the tree; otherwise call the original. Keep the jump-table Empty patch.
   Gate on a global `g_native_enabled`.
2. **Root.** `div(&root, LOC)` 0x9df0510, then `flex` 0x9e16740, then `flex_col` 0x9e16ae0.
   Optional: `gap(root, spacing_token(4))` (0xd90866c, then 0x94dd3f0).
3. **Text.** `SharedString s = {0x18, ptr="Cinder plugins", len}`, then
   `Div::child<SharedString>` 0x9d6a600 (`root = child(root, &s)`).
4. **Toggle.**
   1. `Switch::new(&sw, "cinder-test-toggle", 18, g_test_flag)` 0xcf20c8e
   2. `.label` 0x1fe1f4 with "Test toggle"
   3. `.description` 0x1fe050 with "Proves callbacks work"
   4. Install the on_change Rc at +0x240/+0x248 (alloc via 0x14f126).
   5. `row = 0x227776(&row, &sw)`, then `root = Div::child<Div>(root, &row)` 0x9d6a570.
5. **Finish.** `Div::into_any(out, &root)` 0x9cd5020, then return `out`.
6. **Callback.** `cb_call` flips `g_test_flag`, logs via `vp_log`, and calls
   `cinder_request_redraw()` (0x405 plus the token).
7. **Acceptance:**
   - the page shows the text and the switch with Discord's styling;
   - clicking flips it;
   - the log shows one detour call after the click;
   - no crash when switching pages back and forth 50 times.

### Milestone 2: plugin list

For each plugin, in a stable order (sorted by name):

- **Name, description and enable switch.**
  - `Switch::new(id = interned "cinder-pl-<name>", checked = enabled)`
  - `.label(name)` / `.description(desc)`
  - on_change with `action_id = hash("enable:" + name)`
  - Wrap with 0x227776 and append to root.
  - Optionally wrap with Discord's search-keyed section row 0xd511628:
    `AnyElement* (out, key ptr, key len, Div* moved, App*)`, appended with
    `child<AnyElement>` 0x9a432b0, to get Discord's row chrome. [M]
- **Options** (shown when the plugin is enabled). Indent them with a child Div that has
  padding-left:
  - **boolean:** a Switch, exactly as above. `action_id = hash("opt:" + name + key)`.
  - **select:** Select::new 0xd173465, then `.label` 0xd173c4b, then `.options` 0xd1740a3
    (options built with SelectOption::new 0x78a57d7 into a buffer from 0x14f126, stride 0x138),
    then `.value` 0xd173e4d (current value, static string), then on_change Rc at +0x398/+0x3a0,
    then into_any 0x937be50, then `child<AnyElement>` 0x9a432b0.
  - **number:** until TextInput is pinned, render `Text`/`child<SharedString>` with the value
    plus two Buttons, "-" and "+" (`Button::new` 0x84898bf, on_click Rc at +0x2c0/+0x2c8,
    `child<Button>` 0x8702b00). Step by `option.step`.
  - **string:** show the current value as text, with an "Edit" Button that opens the existing
    GDI/JS prompt. Swap in TextInput later.
- **Section headers** (e.g. "Enabled", "Available"): heading via 0x223ba9, then 0x94de1a0 [M].
  Or use a Text with variant 0x13.

### Milestone 3: search

- Option A [G], cheapest: rely on Discord's settings search if rows are wrapped with 0xd511628
  (search key = plugin name). Check whether the sidebar search filters them.
- Option B [G]:
  1. Pin TextInput (section 2.8).
  2. Keep one `Entity<FieldState>` alive in a static across frames. Create it once, inside a
     render, with `cx_new`.
  3. Each render, read its text via `text_get` and filter the plugin list (case-insensitive
     substring on name, description and tags).
  4. Typing re-renders the view by itself, because the entity notifies.

---

## 6. Risks, and what to verify at runtime first

1. **Detour signature and page byte.** Log `page`, `window`, `cx` and `*(void**)cx` on entry,
   for every page. Confirm page values 22/23/24 for our pages and that `orig` still renders the
   other pages. [H expected]
2. **The arena flag is set during `section`.** Read TLS `[+0x2a70]` in the detour and expect 1.
   If it is 0, `into_any` takes the heap path. That still works, but log it.
3. **Struct sizes.** Before writing to `out`, assert the copy sizes by reading the immediates in
   the builder prologues once at startup:
   - 0x88 in 0x9d6a570;
   - 0x258 in 0x1fe1f4;
   - 0x330 in 0x9a2e0f0;
   - 0x310 in 0x99cce90.

   If any differs, disable the native UI.
4. **0x405 actually re-invokes our detour.** Count detour calls before and after a post. If the
   settings view is cached, the force draw may not re-render it. The fallback is then the
   targeted entity notify (section 3.4), so pin `App::notify` next.
5. **Which `Zed::Window` hosts settings.** Settings may be an overlay in the main window or a
   separate window. Posting to all of them in-process covers both.
6. **Closure drop.** After closing settings, confirm no crash once Discord drops our Rc boxes.
   That proves they came from the right allocator and that the NULL drop_in_place is fine.
7. **String lifetime.** Grow the interned pool only on new content. Log its size every 100
   renders to catch per-frame growth.
8. **Click while switching pages.** The callback may fire after the page has changed. It must
   only touch Cinder state, never cached elements.
9. **Scroll.** Render 40 dummy rows and confirm the body scrolls (section 2.9).
10. **Text variants and colors** are guesses (0x13 / 0xf, tones 0/1/6). Tune by eye.
11. **Control Flow Guard.** Discord.exe has `IMAGE_DLLCHARACTERISTICS_GUARD_CF` set
    (DllCharacteristics 0xc160). Its closure calls go through the guard dispatch slot
    `[rip] -> 0x179b6910`, used in 0x88905f0 and 0x2c12f7. So Discord's call into our `cb_call`
    is CFG-checked.
    - A Cinder DLL loaded normally and built without `/guard:cf` gets all its pages marked as
      valid targets.
    - Built with `/guard:cf`, `cb_call` is address-taken and so is in its GFIDS table.
    - Manually mapped code in `VirtualAlloc` executable memory is valid by default (no
      `PAGE_TARGETS_INVALID`).
    - Symptom of a problem: fast-fail 0xC0000409 on the first click. Treat that as CFG, not ABI.
12. **`checked` semantics.** Log `dl` on the first click to confirm it is the NEW value
    (expected: the inverse of what was rendered).
13. **Unwinding.** A Rust panic in a builder (e.g. a stale arena) aborts or unwinds through C++.
    Wrap the native build in a "first frame succeeded" latch. If the process restarts after a
    crash inside the build (detect via a crash marker file), fall back to the GDI panel
    automatically.

---

## Appendix: RVA quick list (2.0.101321)

| What | RVA | Conf |
|---|---|---|
| host::section / dispatcher | 0x2c12f7 | H |
| Empty element | 0x8799e70 (then 0x9cd4c90) | H |
| div() | 0x9df0510 | H |
| flex / flex_col | 0x9e16740 / 0x9e16ae0 | H |
| style_mut | 0x9e02830 | H |
| gap / py / items_center / flex_1 | 0x94dd3f0 / 0x9a42b50 / 0x9a68ea0 / 0x9a69310 | M |
| spacing token | 0xd90866c | M |
| Div::child<Div> / <AnyElement> / <SharedString> | 0x9d6a570 / 0x9a432b0 / 0x9d6a600 | H |
| Div::into_any / SharedString::into_any | 0x9cd5020 / 0x9cd4e10 | H |
| children push: (SmallVec* = div+0x40, any) / (Div*, any) | 0x9d664c0 / 0x9d62b30 | H |
| Text::new / into_any / Div::child<Text> | 0x9665e00 / 0x99cce90 / 0x94de1a0 | M |
| text_block(title, sub) | 0x220167 | M |
| Switch::new / label / description | 0xcf20c8e / 0x1fe1f4 / 0x1fe050 | H |
| Switch row wrapper / Div::child<Switch> / into_any | 0x227776 / 0xd1bb29f / 0x8b72380 | H |
| Switch on_change slot | +0x240 rc, +0x248 vtable | H |
| Button::new / into_any / Div::child<Button> | 0x84898bf / 0x9a2e0f0 / 0x8702b00 | H |
| Button on_click slot | +0x2c0 rc, +0x2c8 vtable | H |
| ActionRow(title, sub, button) | 0xa51a6 | M |
| Select new / label / options / value / into_any | 0xd173465 / 0xd173c4b / 0xd1740a3 / 0xd173e4d / 0x937be50 | H |
| SelectOption::new(value, len, &label) | 0x78a57d7 (size 0x138) | H |
| Select on_change slot | +0x398 rc, +0x3a0 vtable | M |
| settings search-keyed row | 0xd511628 | M |
| alloc_or_oom(align, size) | 0x14f126 | H |
| __rust_alloc / __rust_dealloc | 0x63e4100 / 0x63e4150 | H |
| Rc<dyn> drop (Option) / drop_slow | 0x64510 / 0x88905f0 | H |
| GPUI WndProc / draw(force) | 0xd4361f0 / 0xd40c070 | H |
| validation token | `*(u64*)(Weak ptr from GWLP_USERDATA + 0x1ac8)` | H |
| cx_new(FieldState) (out, App*, Window*) | 0x5c2b8bc (twin 0x2506fc2) | H |
| FieldState::new thunk single / multiline / inner | 0x956eab0 / 0x956d7e0 / 0x956ead0 | H |
| TextInput::new(out, &Entity) / into_any / Div::child<TextInput> | 0x8f83040 / 0x9309980 / 0xd1bb565 | H |
| TextInput label / label(&str) | 0xd16d678 (+0x160) / 0xd16d713 | H / M |
| TextInput placeholder / aria label / description / error | 0x6679e5b (+0x1d8) / 0x6679dc0 (+0x1f0) / 0xd16d011 / 0xd16d34c | M |
| EntityMap::get(app+0x28, id_lo, id_hi) | 0x9b5a4a0 | H |
| FieldState text (live) / value (cached +0x98) | 0x952f3f0 / 0x956f8c0 | H |
| SharedString drop / from(&str) / from(String) | 0x8200 / 0xaefc9a9 / 0x18425 | H |
| FieldState::set_value(String) / (SharedString) | 0xcac3c93 / 0x9405a50 | H / M |
| App::update_entity (dyn) | 0x9b8cef0 | H |
| set_value closure vtable / call_mut | 0x11b56348 / 0x45a7a10 | H |
| FieldState type name (len 0x22) / TypeId | 0x11b48788 / 0x115f9d90 | H |
| Entity clone / downgrade / strong release / weak drop | 0x9c26b40 / 0x9b656e0 / 0x9c26e10 / 0x1596910 | H / H / M / H |
| App::notify (app, id_lo, id_hi) | 0x9b8e350 | M |
