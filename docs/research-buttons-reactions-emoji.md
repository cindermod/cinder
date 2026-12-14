# Hover-bar buttons, super reactions, emoji autocomplete (Phoenix 2.0.101321): research

Static analysis of `sandbox-phx/Discord.exe` (image base 0x140000000; every address is an RVA). Goal: find hook
points to port three Vencord plugins: **ShowAllMessageButtons**, **SuperReactionTweaks** and
**FavoriteEmojiFirst** (Vencord source: `src/plugins/favEmojiFirst`).

Confidence labels:

- **high**: read in the disassembly.
- **medium**: strong inference from the code.
- **low**: guess.

"Head" is the first 32 bytes of the function. Nothing was run or injected. The scratch scripts are in the session
scratchpad (`bre_x7/`) and were not added to the repo.

Source files were mapped to functions through panic `Location` records (path string, then the `.rdata` slot, then
the code ref). The relevant crates:

- `discord-desktop-chat-timeline-view/src/hover_bar.rs`
- `discord-desktop-chat/src/chat/pane_message_actions.rs`
- `libdiscord/crates/http/src/routes/reactions.rs`
- `libdiscord/crates/client/src/ops/reactions.rs`
- `discord-desktop-expressions/src/expression_picker_refresh/emoji/super_reaction_toggle.rs`
- `discord-desktop-features_ui/.../burst_effect.rs`
- `libdiscord/crates/expressions/src/autocomplete.rs`
- `libdiscord/crates/markup/src/emoji/search.rs`

## TL;DR

| plugin | best hook found | what to do | conf. |
|---|---|---|---|
| ShowAllMessageButtons | `HoverBar::render` **`0xa11fd35`**: the extra-button kinds come in as a `&[u8]` at `self+0x20/+0x28` (kinds 0..7 = Copy ID, Copy Link, Configure, Mark Unread, Bookmark, Pin, Thread, Reply) | append the missing safe kinds to the slice before the original runs | high for the mechanics; medium that this slice is the Shift-only set; the producer (the real Shift gate) was **not found** |
| (rejected) | `0x7e03782` "is_shift_held" | **not the hover bar**: it is the chat's file drag-and-drop handler (`"external drop on the chat"`, `upload-error`) | high (rejected) |
| superReactByDefault | the REST route for adding a reaction, **`0xa46edbc`**, gets a `type` byte (0 = normal, 1 = burst) as arg 6 and puts it in `?type=` | force `type = 1`. This is **coarser than Vencord**: it also changes pill clicks and quick reactions | high (route), low (fidelity) |
| superReactByDefault (faithful) | emoji picker render `0x34d95c3` / `Rc<BurstState>`; the "burst available" check is `0x3504fe9` | not finished: the initial value of the toggle was not located | low |
| super-reaction play limit | no counter or cap found in `burst_effect.rs` | Phoenix probably has no "max N playing" cap (partial scan). Limit 0 (disable) needs the effect spawn point, which is not mapped | low |
| FavoriteEmojiFirst | emoji autocomplete query **`0xe4b590e`** (returns the result `Vec` in `rcx`) and the result builder **`0xe4b8b58`** | post-hook `0xe4b590e` and stable-partition `out` with favourites first | medium (function), low (result layout) |

## 1. ShowAllMessageButtons

### 1.1 Phoenix has the web client's extra buttons (high; that they are Shift-gated is inferred, medium)

The hover bar has the same structure as the web client.

- **Container**: `0xa12038c` builds the `hover-bar` div with the aria label `MESSAGE_UTILITIES_A11Y_LABEL`. That is the
  same anchor as Vencord's patch (`#{intl::MESSAGE_UTILITIES_A11Y_LABEL}),children`).
- **Render**: `HoverBar::render` **`0xa11fd35`** is in `chat-timeline-view`. Its only caller is the message row
  render `0x6d6e650` at `0x6d71cfe`.
  - Signature: `(self: *HoverBarProps, window: *Window, r8d: u32)`, head
    `5541574156415541545657534881ec08010000488dac248000000048c7858000`. (high)
  - If `self+0x4c != 0`, it tail-jumps to the alternate bar `0xa11eea8` (the Delete-only variant). (high)
  - **Extra buttons**: `0x74c19d5(builder, &iter)` at `0xa11fefc` loops over a **`&[u8]` of extra kinds**
    (ptr `self+0x20`, len `self+0x28`; the Vec cap is at `self+0x18`). (high)
  - **Other `Vec`**: a second `Vec` of 0xf0-byte entries (ptr `self+0x08`, len `self+0x10`, gated by `self+0x31`)
    goes to `0x74bfded`. These are probably the quick-reaction suggestions. (medium)
  - **Fixed buttons**: they follow, each gated by a bool. The builders are tiny `when(flag, ...)` thunks:

    | flag | thunk | button | conf. |
    |---|---|---|---|
    | `self+0x44` | `0x74f662c` → `0x74f3a76` | `ADD_REACTION` "react" | high |
    | `self+0x45` | `0x74f6645` | probably Edit | medium |
    | `self+0x46` | `0x74f665e` | | |
    | `self+0x49` | `0x74f6677` | | |
    | `self+0x32` | `0x74f6690` | | |
    | `self+0x33` | `0x74f66a9` | | |
    | `self+0x61` | `0x74f66c2` | | |
    | `self+0x69` | `0x74f5c05` | Publish | |
    | `self+0x34` | `0x74f66e8` | | |
    | `self+0x35` | `0x74f6701` → `0x74f43d3` | `MORE` | high |

    The constructors in the `0x74f3xxx` block are `ADD_REACTION` (react), `EDIT`, `NOTIFICATION_REPLY`
    (`hover-bar:reply`), `MESSAGE_ACTION_FORWARD`, `CREATE_THREAD`, `VIEW_THREAD`, guild-official, `DELETE` and
    `MORE`. (high)
- **Extra-kind table**: jump table `0x145298dc` inside `0x74c19d5`. These are exactly the web client's Shift
  extras. (high)

  | kind | button (id) |
  |---|---|
  | 0 | Copy Message ID (`copy-id`, icon 0x15b) |
  | 1 | Copy Link (`copy-link`) |
  | 2 | Configure (`configure`) |
  | 3 | Mark Unread (`mark-unread`) |
  | 4 | Bookmark create/remove (reads `ctx+0x66`) |
  | 5 | Pin/Unpin |
  | 6 | Create Thread (`thread-extra`) |
  | 7 | Reply (`reply-self`) |

The props are not built in the row render. `0x6d6e650` gets them as `Option<&HoverBarProps>` from
`0x66a5b6e(&row[+0x228])` at `0x6d6e6d1`. It copies them field by field (the extras `Vec` is cloned with
`0x3b0885` from `src+0x18`), so the extras list is decided upstream. (high)

### 1.2 Where Shift comes in: not found

- **The Shift gate was not located.** The producer of the props (who writes `row+0x228` and pushes kinds 0..7 into
  the `Vec` at `props+0x18`) was not traced. Unread starting points:
  - `0xa145d6a`, called by the row render right before `0xa11fd35`, with `[rdi+0x24e]`;
  - the `pane_message_actions.rs` functions `0x68c5570`, `0x6ec4750`, `0x6b50429`;
  - the `use_state::<bool>` in `hover_bar.rs` `0xa139a60` (lines 326/337; its panic says "bool"). This could be a
    per-bar "expanded" state. (low)
- **Rejected: `0x7e03782`.** It computes `window.modifiers.shift (+0x413e bit 16) | GetKeyState(VK_SHIFT) < 0` and
  has 4 callers.
  - Its callers `0x6c2e8b0` / `0x6c2f510` / `0x6c20680` / `0x6e1c726` keep a Shift flag at `pane+0x568` next to
    `pane+0x1fea`.
  - That code belongs to the chat's **external file drag-and-drop** handler, not the hover bar. `0x6c2e8b0`
    references `upload-error`, and its callee `0xfde0460` logs `"external drop on the chat"`. Shift there probably
    means "upload without the modal". (high)
  - **Do not hook it** for this plugin.
- **Other Shift readers in the chat crate.** `0x6e5904a` and `0x6856c80` compute `shift || store[+0x1dee]`, a
  stored flag. `0x683c110` / `0x683d250` / `0x6837510` are the reply/delete click handlers covered in
  `click-actions-research.md`. None was tied to the hover bar.
- **It may not be Shift at all.** The extras may come from a setting or a hover-only state rather than Shift.
  Phoenix might show them unconditionally. Check live first (1.4 step 1).

### 1.3 What to change

- **Hook `HoverBar::render` `0xa11fd35`** (`rcx = props`) while the plugin is on. If `props+0x4c == 0` (the normal
  bar), make sure the extras slice contains the wanted kinds, then call the original.
  - **Safe kinds** (no permission): 0 Copy ID, 1 Copy Link, 3 Mark Unread, 7 Reply.
  - **Kinds that need permissions or state**: 5 Pin needs MANAGE_MESSAGES, 6 Thread needs thread permissions, 4
    Bookmark needs `ctx+0x66`, and 2 Configure is unknown. Add these only when the original slice already had them,
    or compute the permission in Cinder.
- **Ownership is unverified.** The row render passes a props copy and clears its drop flag after the call (the
  flag byte at `0x6d71d04`), so `0xa11fd35` probably owns and frees `props+0x18` (a `Vec<u8>`: cap, ptr, len). Two
  safe ways:
  - **(a)** If `cap >= wanted`, write the kinds in place and bump `len`.
  - **(b)** Otherwise allocate with Phoenix's allocator (the global `__rust_alloc`, not yet mapped), or swap in a
    static buffer **and set `cap = 0`**, so the drop does not free it. With cap 0 the allocator skips the free.
    Restore nothing after the call.
- **Better long-term fix**: find the producer (1.2) and patch its Shift or expanded condition. That keeps Phoenix's
  own permission filtering.

### 1.4 Verify live

1. Break on `0xa11fd35` and dump `props+0x18/+0x20/+0x28` while hovering a message with and without Shift held.
   - If the slice is non-empty only with Shift, the extras are Shift-gated. A write watchpoint on that `Vec` then
     leads to the producer.
   - If it never changes, Phoenix has no Shift extras, and this plugin needs the 1.3 injection.
2. Inject `{0,1,3,7}` (cap 0 trick) and check the four buttons appear and work. Moving off the message must not
   crash (the drop path).
3. Do not touch `0x7e03782`. Its Shift is drag-and-drop.

## 2. SuperReactionTweaks

### 2.1 REST routes (high)

The route templates are compact `fmt` templates in `.rdata` `0x153812f3..0x15381349`. They are:

- `{}/@me`
- `burst`
- `{}/{}/@me`
- `/channels/{}/messages/{}/reactions`
- `{}/{}/{}`

| RVA | head | route | args |
|---|---|---|---|
| **`0xa46edbc`** | `5541574156415541545657534881ecb8050000488dac248000000048c7853005` | **add reaction**: `PUT .../reactions/{emoji}/@me?type={u8}`. Method descriptor `0x15372840` | `(out, rdx, r8 = ids, r9 + [rsp+28] = emoji ptr/len (`fut+0x180/+0x188`), [rsp+30] u8 type, [rsp+38] u8 ?)`. Query key "type" (len 4) set from `[rbp+0x5a8]` (arg 6) |
| `0xa46f057` | `...ec a8 05 ...` | remove own: `.../{emoji}/{type}/@me?burst={bool}` | arg 6 = burst byte |
| `0xa46f4e0` | `...ec b8 05 ...` | remove user's: `.../{emoji}/{type}/{user}` + burst | |
| `0xa3eeee0` | | list reactors (`limit`, `type`, `after`) (`routes/reactions.rs:129`) | |

**Callers.** Each route is called from one async poll function per crate instantiation (`ops/reactions.rs`):
`0x363b48c`, `0x68a63cf`, `0x76164fa`, `0x7d29200` and `0xb468810`. (high)

**Request layout**, read in `0x68a63cf` at `0x68a70e2`. Let `req = [[fut+0x110]]`. (high)

| field | meaning |
|---|---|
| `req+0x48` / `req+0x50` | ids |
| **`req+0x58` u8** | burst/type |
| `req+0x59` | add (1) or remove (0) |
| `req+0x5b` | extra byte, passed as route arg 7 |
| `fut+0x118` | non-zero = remove another user's reaction (`fut+0x120` = user) |
| `fut+0x180/+0x188` | emoji string |

### 2.2 superReactByDefault

- **Vencord's behaviour**: only the reaction *picker's* toggle starts on (and only for Nitro users).
- **Coarse port (works, high)**: MinHook `0xa46edbc` and set arg 6 (`[rsp+0x30]` at entry) to `1`. Every add then
  goes out as a super reaction. That includes +1 on an existing normal pill and the quick-reaction suggestions,
  which Vencord does not do. Without Nitro or free super reactions, the API rejects it, or it uses up a free one.
  Gate it on premium.
  - Caveat: the type is forced *after* the op has built its request, so local/optimistic state may still show a
    normal reaction until the gateway echo arrives.
  - Better hook (next step): wherever `req+0x58` is written when the reaction op is built (see 2.1).
- **Faithful port (not done, low)**: the picker is the `ExpressionPicker` render **`0x34d95c3`** (head
  `554157415641554154565753b858110000e887df9a0d4829c4488dac24800000`). It holds `Rc<BurstState>`, whose
  `use_state` type-name panic is at `0x34dcb5e`.
  - `0x3504fe9(picker, cx) -> bool` decides whether super reactions are *available* in this picker (leaf
    function).
    - It returns false unless `picker+0x5d9 != 0` or `picker+0x18 != 0`.
    - Otherwise it goes to `0x3505457`: picker kind `picker+0x78` (bitmasks 0x192 / 0x61), then the feature gates
      `0xb487f70` / `0xb487fe0` (`"emoji_picker"`).
  - The result is cached in `picker+0x5e2` (`0x34da397`).
  - `BurstState+0x60` (u8, read at `0x34da52b`) is set to 0 by `0x34817d0` (`super_reaction_toggle.rs:114`) and
    `0x3649330` (`:227`). It is probably the toggle value, reset after a send. (low)
  - Next step: find the toggle's click closure (it writes `BurstState+0x60 = !x`) and the state init closure. Then
    hook the init to start at 1.

### 2.3 Super-reaction play limit

- Effects come from `features_ui/burst_effect.rs`:
  - `0x780dba5` (lines 268/294/296, ref'd type `burst_effect::State`, head
    `5541574156415541545657534881ec18070000488dac2480000000440f298d80`);
  - `0x7713540` (lines 176/179, called from `0x780e16f`);
  - other copies: `0x552a5bf`, `0x574ad00`, `0x7840c40`, `0x7841df0`.
- Pill animations: `expressions/.../reaction_motion.rs` (`0x351f542`, `0x3569087` ...) and `burst-fx-{}-{}` in
  `0x3524b10`.
- Coverage of the scan: the burst_effect and reaction_motion functions listed here, `0x3524b10`, `0xab4b2a0`
  (state-core reactions), `0xa14fc0b` (timeline reactions) and `0x6880650` / `0x6880fb0` / `0x687cb60`. It did not
  cover the other ~40 `ops/reactions.rs` functions.
- A scan for `cmp reg/mem, imm` with 2..64 in these functions found nothing that looks like a "playing count >=
  N" cap. Only `cmp rdi, 0x11` (a match arm) turned up. (low)
- **Conclusion (low)**: Phoenix probably has no global cap on concurrent super-reaction animations, so
  `unlimitedSuperReactionPlaying` is a no-op. `superReactionPlayingLimit = 0` (disable) needs the effect spawn point, which was
  not mapped (`0x7713540`'s signature and out-param are unknown, so do not stub it blindly).

### 2.4 Verify live

1. Hook `0xa46edbc` and only log `type` when adding a normal and a super reaction from the picker. Expect 0 and 1.
2. Force 1 and add a normal reaction: the pill should show as super (Nitro account).
3. Break on writes to `BurstState+0x60` while clicking the toggle in the picker. That confirms the toggle field.
4. Put 20 burst reactions on one message and watch whether all of them animate (no cap).

## 3. FavoriteEmojiFirst

### 3.1 Candidate functions (medium)

- **Emoji search entry**: `0xf2a5450` (head `5541574156415541545657534883ec58488d6c24500f2975f048c745e8feffff`). It
  calls the matcher `0xf2d9e40` (`markup/src/emoji/search.rs:438/444`) and has 5 callers. (high)
- **Result builder**: **`0xe4b8b58`** (`expressions/src/autocomplete.rs:1809`, head
  `5541574156415541545657534881ec38020000488dac24800000000f29b5a001`).
  - It calls the search twice (`0xe4b8e96`, `0xe4b90da`). Presumably that is guild/custom and unicode, or
    "starts with" and "contains". (medium)
  - It then merges and sorts (`0xe4a8f45`, `0xbd76c1e`, ... not read).
- **Query wrapper**: **`0xe4b590e`** (head `5541574156415541545657534881ecc8000000488dac248000000048c74540fe`).
  - Signature: `(out /*rcx, returned in rax*/, state /*rdx*/, r8, r9, [rsp+28], [rsp+30..48] query/limit/flags)`.
  - It builds a context with `0xe4bb94d`, looks something up with `0xc525450(state+0x3c50, &r8)` (probably the
    guild), and builds a second context with `0xe4bdd56`. That second context is likely the emoji
    context/favourites, dropped by `0xe4a29f0`.
  - It calls `0xe4b8b58(out, state, ...)` and returns `out` in `rax`. That `out` is the final, ordered result
    `Vec` is **unverified**: its layout and any later re-sort are unknown. (high for the flow, medium that this is
    the `:` popup)
  - **Not read**: the ordering inside `0xe4b8b58`, i.e. the sort/merge callees `0xe4a8f45` and `0x150abdaeb`
    (comparator, element stride and truncation limit should be there), `emoji_context.rs:137` `0xaf19bc0`, and the
    table `0x164f0288` passed as an argument. These are the next targets for a favourites predicate or scorer.
- **Callers of `0xe4b590e`**:
  - `0xe4b65f2`, reached through `0xe4b414b`;
  - `0xe4b83c8`, from client `ops/autocomplete.rs:228/231` `0xb499230`;
  - `0xe4ba046`, from `ops/autocomplete.rs:160/164` `0xb498100`.

  The UI side is `discord-desktop-chat/src/chat/autocomplete_query.rs`: `0x698a6fc` (big, lines 232-732) and the
  `chat/autocomplete.rs` family. That side was not traced.
- **Favourites**: the emoji picker's favourite list is `expression_picker_refresh/emoji/favorite_reorder.rs` and the
  `FAVORITE_EMOJI` menu (see `context-menus-research.md`, `0x350bb0e`). An "is favourite" predicate for the result
  type was not located. (low)

### 3.2 What to change

- **Post-hook `0xe4b590e`**: after the original returns, stable-partition the `Vec` at `out` so favourites come
  first.
  - Needed:
    - the `Vec` element stride and the emoji id/name field in each result. Read them live: dump `out` → `(cap,
      ptr, len)`.
    - the favourite set. Cinder can read the `favorite_emojis` list from the user settings proto it already sees
      in `FLUX_IN`/settings, or keep its own list.
  - Vencord also lifts `maxCount` so favourites outside the top 10 can make it in. The equivalent is to raise the
    limit argument when calling the original, then truncate after reordering. Which argument is the limit was not
    identified. (low)

### 3.3 Verify live

1. Break on `0xe4b590e` while typing `:smi` in the composer. Confirm it fires per keystroke and that `out.len`
   matches the popup row count.
2. Dump 2 or 3 elements to get the stride and the emoji id offset.
3. Swap two elements in the post-hook and check that the popup order changes. That rules out a later re-sort, e.g.
   in `autocomplete_query.rs`.

## 4. Address table

| name | RVA | head (32 bytes) | conf. |
|---|---|---|---|
| hover bar render | `0xa11fd35` | `5541574156415541545657534881ec08010000488dac248000000048c7858000` | high |
| hover bar container | `0xa12038c` | `5556574881ec90000000488dac24800000000f29750048c745f8feffffff0f28` | high |
| hover bar extras builder | `0x74c19d5` | `5541574156415541545657534881ec98000000488dac248000000048c74510fe` | high |
| message row render | `0x6d6e650` | `5541574156415541545657534881ecd8090000488dac2480000000440f298d40` | high |
| (rejected) drag-drop shift helper | `0x7e03782` | `564883ec208bb13e410000c1ee1083e601b910000000ff15ba87bb0f6685c00f` | high (not hover bar) |
| drag-over updater (not hover bar) | `0x6c2e8b0` | `5541574156415541545657534883ec78488d6c247048c74500feffffff4c89ce` | high |
| drag Shift listener (not hover bar) | `0x6c2f510` | `4156565755534883ec404c89ce4c89c74889d34c8b7108498b114c89c1e85042` | medium |
| deferred drag Shift setter | `0x6c20680` | `55415741565657534883ec58488d6c245048c74500feffffff488b014c8b3848` | high |
| drag leave/drop (not hover bar) | `0x6e1c726` | `41565657534883ec584889cb31c08881ea1f00008881680500008a8240410000` | high |
| other helper callers | `0x6bdb980`, `0x6bdead0` | `5541574156415541545657534883ec68488d6c246048c74500feffffff4584c0`, `5541565657534881ec80000000488dac248000000048c745f8feffffff4c89cf` | low |
| route: add reaction | `0xa46edbc` | `5541574156415541545657534881ecb8050000488dac248000000048c7853005` | high |
| route: remove own | `0xa46f057` | `5541574156415541545657534881eca8050000488dac248000000048c7852005` | high |
| route: remove user | `0xa46f4e0` | `5541574156415541545657534881ecb8050000488dac248000000048c7853005` (same head as add!) | high |
| reaction op poll (chat crate copy) | `0x68a63cf` | `5541574156415541545657534881ecd8050000488dac248000000048c7855005` | high |
| expression picker render | `0x34d95c3` | `554157415641554154565753b858110000e887df9a0d4829c4488dac24800000` | medium |
| burst available check | `0x3504fe9` | `80b9d9050000000f8523feffff48837918000f8518feffff31c0c35556575348` | medium |
| burst effect | `0x780dba5` / `0x7713540` | `5541574156415541545657534881ec18070000488dac2480000000440f298d80` / `5541574156415541545657534881ec680c0000488dac248000000048c785e00b` | low |
| emoji autocomplete query | `0xe4b590e` | `5541574156415541545657534881ecc8000000488dac248000000048c74540fe` | medium |
| emoji result builder | `0xe4b8b58` | `5541574156415541545657534881ec38020000488dac24800000000f29b5a001` | medium |
| emoji search entry | `0xf2a5450` | `5541574156415541545657534883ec58488d6c24500f2975f048c745e8feffff` | high |

Heads are not unique: add and remove-user share the same 32 bytes. Resolve them by RVA plus a longer pattern.
