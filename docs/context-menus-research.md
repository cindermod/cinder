# Guild, user and channel context menus (Phoenix 2.0.101321): research

Static analysis of `sandbox-phx/Discord.exe` (image base 0x140000000; every address is an RVA). Goal: extend
Cinder's message-menu patches (`runtime/core/context_menu.cpp`) to the guild (server icon), user and channel
menus. Each claim is marked **high** (read in the disassembly), **medium** (strong inference) or **guess**.

## TL;DR

- The other menus are **not** built like the message menu. None of them has a `(kind, flag)` iterator. User,
  channel and group-DM menus are **monolithic builders** that push the same 0x210-byte `MenuItem` as the message
  menu (type A) into a `Vec` and then collect it. The guild right-click menu uses a **different 0x488-byte record
  (type B)** without per-item closures; clicks go to one dispatcher keyed by the item's id string. (high)
- Target ids are reachable as builder arguments: user id `rdx`, guild id `(r8b, r9)` as `Option<GuildId>` in the
  user menu, channel id `rdx`, guild id `r8`. (medium-high, see each section)
- Cinder's current code would break on these menus in three ways (section 5): click closures with a **NULL
  drop slot**, channel items with **no id at all** (tag 0xff), and the Copy User ID item whose id is a **heap
  SmolStr**.

## 0. The two item types

**Type A, `MenuItem`, 0x210 bytes** (kit `menus.rs`), used by the message, user, channel and group-DM menus. (high)

- The offsets match Cinder's: tag +0 (2 = plain, 4 = separator, -1 = none), `Rc<dyn Fn>` data at +0x10 and
  vtable at +0x18, label SmolStr +0xb0, id +0xc8, icon u16 +0x1e8 (0xffff = none), variant u8 +0x1fd.
  On other builds Cinder learns icon and variant from the menu itself: any two stock items whose icons are
  known by name prove the icon (`runtime/core/menu_item_style.h`), a red one the variant. The 0x220-byte item
  of 2.0.101989 has them at +0x1f8 and +0x20e. A plugin item without an icon gets 0xffff, not its donor's.
  - Source: the default template `0x81f846f` writes these fields relative to item+0x20.
  - **Default id is `None`**: the tag byte at +0xc8 is 0xff, not an inline length. (high)
- Id setters: `0x6aaf818(out, item, ptr, len)` (message crate) and `0x135d621(out, item, String*)` (profile crate).
  Both go through `0x87254a(item)`, which returns item+0x20, then write at +0xa8, so the id lands at item+0xc8.
  (high)
- The icon setter `0x13e71c3` / `0x71edd6e(out, item, r8w=icon)` is not unique. All "Copy … ID" items use icon
  **0x15b**. (high)
- `Vec<MenuItem>::push` exists in several copies that start with the same bytes (not unique!):
  - `0x14c47bf` in the profile crate;
  - `0x403a8cb` in the channel-list crate;
  - `0x2f283d3` for group DMs (that one is medium).
- Labels come from the intl lookup `0x95b21b0(out, key, keylen, hash, [rsp+20]=&default)`. The message menu's
  `0xa145141` also ends there, so plain labels should be static SmolStrs (tag 24) as in the message menu
  (medium). Formatted labels (`0x95b4140`, e.g. "Kick {user}") may not be static. (guess)

**Type B, 0x488 bytes** (`channel-list-view/src/guild_menu.rs`), used by the guild menus. (high)

- Ctors:
  - `0x828488b(out, id_ptr, id_len, &label)` for a plain item. The id SmolStr goes to +0x1a0 (via
    `SmolStr::new` `0xaefc9a9`), the label (0x18 bytes) to +0x1b8. The ctor stores no closure.
  - `0x8285438` for a submenu and `0x8284a11` for a checkbox/toggle. These are inferred from use (medium).
- Push: `0x73fc2d0(vec, item)` (`imul 0x488`).

## 1. Builders

| menu | function | RVA | signature (Win64) | conf. |
|---|---|---|---|---|
| user (every kind) | builder | `0x152e280` | `(out, u64 user_id, bool has_guild /*r8b*/, u64 guild_id /*r9*/, [rsp+28] ctx*, [rsp+30] cx/window, [rsp+38] provider*)` | high (rdx, r8, r9), medium (stack) |
| user | Copy User ID section | `0x1533d56` | `Vec<MenuItem>* (out, u64 user_id, const u8 cap[0x18]*, cx)` | high |
| user | collect section into menu | `0x152dd21` | `(out_menu, Vec<MenuItem>*)` | medium |
| channel (guild channel list) | builder | `0x40485e5` | `(out, u64 channel_id, u32 flags, window*)` | medium-high |
| channel | finish | `0x72eb266` | `(out, Vec<MenuItem>*)` | medium |
| group DM | builder | `0x2f63540` | `(out, u64 channel_id, window*)` | medium |
| guild (server icon) | builder | `0x740398b` | `(out, cx*, u64 guild_id, u32 flag)` | medium-high |
| guild | wrapper | `0x1000ac7e` | `(out, u64 guild_id, u32 flag, window*)`, the only caller of `0x740398b` | medium |
| guild | finish | `0x7402650` | `(out, Vec<TypeB>*)` (also called from `0x7404d3d`) | medium |
| guild | click dispatcher | `0x740290e` | see section 2.3 | medium |
| guild header dropdown | action -> record | `0x7406e16` | `id()` `0x73f0c9d`, `label()` `0x73f0ea0`, `icon()` `0x73f0df4` on an action enum | high |

Notes on the table:

- **User**:
  - All user menus funnel through `0x152e280`. Its ten callers are thin wrappers ("dm user menu", "member list",
    `OverlayDMUserContextMenu`, …). (high)
  - The builder itself handles `GuildUserContextMenu`, `GuildChannelUserContextMenu`, `GroupDMUserContextMenu`,
    `GuildVoiceUserContextMenu`, `ThreadUserContextMenu` and `DMUserContextMenu`. (high)
  - Kick/Ban/Timeout/Mod View come from `0x15345e5`, "Edit Per-server Profile" from `0x1534dc4`. (high)
- **Channel**: the channel id is the key of the store lookup `0xc525450(store+0x3c60, &id)`, and
  `[chan+0xbc]` is its kind. (medium-high)
- **Guild**:
  - The live server-icon items (Mark As Read, Invite, Mute, Notification Settings, Hide Muted, Server Settings,
    Privacy, Edit Per-server Profile, Create …, Leave, Copy) match `0x740398b`. (medium-high)
  - The guild rail (`guild-rail/src/rail/menus.rs`) was not traced to it. It probably reaches it through a
    registered provider (`0x402f5f0`, vtable use at `0x4005c4c`). (medium)
- **Not found**: the builders of the live user items "Mention", "Apps" and "Role".
  - They are neither in `0x152e280`'s label keys nor in those of its direct callees.
  - "Role" is the plural label `{numRoles, plural, … one {Role} …}` (string `0x11791338`).
  - Candidates: the caller-provided object in arg 7 (indirect calls via `[r14+0x20]`/`[r14+0x28]`) and `0x84542f3`
    (no `.pdata`, next to "AppsAPPS" users `0x84540f7`). (guess)

## 2. Item ids and where the target id is

### 2.1 User menu (`0x152e280`)

- **Ids**:
  - Ids seen in the builder: `mark-channel-read`, `user-profile`, `user-profile-overlay`, `message-user`, `note`,
    `close-dm`, `try-display-name-style`, `try-display-name-style-row`. (high, read from the setter call sites)
  - **Copy User ID**: id is `format!("devmode-copy-id-{}", user_id)`, the label key is `COPY_ID_USER`, icon
    0x15b. It is only built when developer mode is on (`0x823fcad(cx)`). `0x1533d56` returns
    `[separator(tag 4), item]` or an empty Vec. (high)
  - In DMs, the Copy Channel ID item uses the same `devmode-copy-id-{}` pattern (`0x153248c`, key
    `COPY_ID_CHANNEL`). (high)
  - Kick/ban/friend/mod-view items: ids not decoded.
- **Target id**:
  - The user id is `rdx` of the builder, saved at `[rbp+0x15c0]` and passed to every sub-builder. (high)
  - The **guild id is reachable**: `r8b` = has-guild and `r9` = guild id, i.e. `Option<GuildId>` by value. It is
    copied to `[rbp+0x13e8]` only when `r8b != 0`. It is passed to Mod View (`0x15345e5`) and Edit Per-server
    Profile (`0x1534dc4`, as `rdx`). (high)
  - The ctx struct (arg 5) holds more `Option<u64>` pairs at +0x00..+0x78. For example, +0x40/+0x48 go to Mod
    View. Their meaning was not decoded. (medium)
  - Inside a click: the Copy User ID closure data (Rc payload, item+0x10 -> +0x10) is `{u64 user_id, 0x18-byte
    capture}`. (high)

### 2.2 Channel menus

- **Guild channel list (`0x40485e5`)**:
  - Items: Mark As Read, Mark Unread (`0x40122c5`), Collapse Category, Collapse All Categories, Edit/Delete
    Category, Edit Channel, Resolve Flag, Open Chat, Re-hide Spoiler Channel, the mute/notify submenu
    (`0x824195a`, ids `mute-channel`, `unmute-channel`, `mute-channel-for-*`, `mute-thread`, …), and in dev mode
    separator + Copy Channel/Category/Thread ID (label `0x740808e(out, kind)`, ctor `0x4005850`, icon 0x15b).
    (high)
  - **No id setter is called in the builder**. Items keep id `None` (0xff at +0xc8). (medium-high: no call to any
    `0x87254a`-based id setter; only bool, variant and submenu setters)
  - Target: channel id = `rdx`. The Copy Channel ID closure data is `{u64 channel_id}`. (high)
- **Group DM (`0x2f63540`)**:
  - Items: Mark As Read, Invites, Edit Group, Leave Group, Copy Channel ID (ctor `0x2ffc1fc`, icon 0x15b). The
    channel id is `rdx` and is captured by the copy item. Ids not checked. (medium)
- **1:1 DM in the DM list**: it opens the **user menu** (`DMUserContextMenu`, wrapper `0x1534010`, "dm user menu").
  (medium)
- **Favourites DM**: `0x404f7c3` (Profile, Copy User ID). (medium)

### 2.3 Guild menu (`0x740398b`)

- **Ids**: `mark-guild-read`, `invite-people`, `mute-guild` / `unmute-guild` (submenu `mute-guild-for-{n}`),
  `guild-notifications` (`guild-notify-*`, `suppress-everyone`, `suppress-roles`, `suppress-highlights`,
  `mute-scheduled-events`, `mobile-push`), `hide-muted-channels`, `show-all-channels`, `guild-settings`,
  `privacy`, `change-identity` (Edit Per-server Profile), `create-channel`, `create-category`, `create-event`,
  `move-to` (`move-to-no-folder`, `move-to-folder-*`, `move-to-first`, `move-to-last`), `report-guild`,
  `guild-lockdown`, `leave`, `staff-test-guild-report`. (high)
- **Dev "Copy ID"**: the last section, added by `0x74025ce`.
  - It is a separator plus a **`copy-server-info` submenu** (`0x8285438`).
  - The submenu holds `copy-server-id`, `copy-server-icon-link` and `copy-server-banner-link`.
  - Table: lengths are the bytes at `0x14518c20` (14, 21, 23); pointers are at `0x14518c28`.
  - The id is selected by the action's sub-kind byte at +0x20 in `0x73f0c9d`. Icon 0x15b for the id, 0x177 for
    the links. (high)
- **Target**: guild id = `r8` of `0x740398b` (= `rdx` of `0x1000ac7e`). (medium-high)
- **Clicks**: `0x740290e` compares the selected id with `0x189295` (str ==) and `0x7404d06` (strip_prefix) for
  every id above, including the `0x14518c28` table at `0x7402d7d`. (high)
  - Selected id: `[rsp+0x28]` = ptr, `[rsp+0x30]` = len, from `SmolStr::as_str` `0x2eed70`. (high)
  - Other arguments: `rcx` = `&Arc<…>` (cloned at once), `r9` = `[closure+0x18]`, probably the guild id; arg 7 =
    cx. (medium)
  - Caller: `0xffed630`, a vtable shim. An unknown id appears to fall through with no action. (guess)
- **Header dropdown**: the same crate's dropdown (`server_menu.rs`) is a different action enum.
  - Its ids: `premium-subscribe`, `guild-tag`, `invite-people`, `invite-to-linked-game-organization`, `settings`,
    `insights`, `create-channel`, `create-category`, `create-event`, `active-threads`, `app-directory`,
    `guild-connection-roles`, `friends`, `show-all-channels`, `notifications`, `privacy`, `change-identity`,
    `hide-muted-channels`, `report-raid`, `report-guild`, `leave`, `guild-lockdown`, `copy-server-info`. (high)

## 3. Does the donor approach carry over?

**Closure layout (type A).** The closure is still `Rc<dyn Fn>` at +0x10/+0x18, with vtable
`{drop, size, align, call_once, call_mut, call}`. (high) Samples:

| closure | vtable | drop | size | call |
|---|---|---|---|---|
| message Edit | `0x142eaa08` | `0x2725410` | 0x48 | `0x6bf6000` |
| user Copy User ID | `0x117795c0` | **NULL** | 0x20 | `0x145b7f0` |
| user, ctor `0x13e6a0b` | `0x11779500` | **NULL** | 0x8 | `0x145b470` |
| channel Copy Channel ID | `0x11aec7c8` | **NULL** | 0x8 | `0x401e2c0` |

Rust leaves the drop slot NULL when a type has no drop glue. **Cinder's `thunk_call_once` calls `orig_vt[0]`
unconditionally, which would jump to 0.** Its `vtable_for` copies NULL into slot 0, which is fine for Rust's own
drop path (it skips NULL), but the thunk must skip it as well. (high)

Donor approach per menu:

- **User**:
  - Works with changes. The cleanest donor is a fresh item from the Copy User ID ctor `0x13d5070(out, &label,
    &{u64 user_id, cap[0x18]})` (single caller `0x1533d56`). Its closure has no drop glue, so swapping its vtable
    leaks nothing. Set label, id and icon yourself. (medium)
  - Calling `0x1533d56` itself as a donor factory works only in developer mode. Its item id is
    `devmode-copy-id-<snowflake>` (33-36 bytes), i.e. a **heap SmolStr**: `learn()`'s inline check would switch
    all patches off, and `convert()`'s memset would leak the `Arc<str>` on every build. (high for the length,
    medium for the consequences)
  - Fixed-id plain items (`user-profile`, `message-user`) are built inline in `0x152e280` and cannot be
    rebuilt on demand. (high)
- **Channel**:
  - Works with changes. The donor is the ctor `0x4005850(out, &label, u64 channel_id)` (closure `{channel_id}`,
    drop NULL), or the dev-mode Copy Channel ID item. (medium)
  - Items have no id, so hiding must match the label (+0xb0) or the closure vtable, and our items need an id
    written from scratch (tag byte = length). (medium)
- **Guild**:
  - **No donor needed, and none possible**: type B records have no closure.
  - Add: build with `0x828488b(tmp, id, len, &label_smolstr)` and push with `0x73fc2d0` into the builder's Vec
    before `0x7402650` runs. A hook on `0x7402650(out, vec*)` sees the full Vec. (medium)
  - Click: hook `0x740290e`. If the stack id is ours, run the action with the guild id and return; otherwise
    call the original. (medium)
  - Hide: remove records from that Vec. This needs the type B drop glue, which was not identified. Swapping a
    hidden record's id to a harmless one is not equivalent. (guess)

**Hook points (no iterator to hook).**

- User:
  - Hook `0x152dd21(out, vec*)` (two call sites, both in `0x152e280`, each with the section Vec). Or wrap
    `0x152e280` and stash `rdx`/`r9` in a thread-local for the duration.
  - To add after Copy User ID, hook `0x1533d56` and push to its returned Vec with `0x14c47bf`, which grows as
    needed. (medium)
- Channel: wrap `0x40485e5` to capture `rdx`, then hook the `0x72eb266` target (`0x71ec47d`, a jmp thunk, so do
  not hook the thunk) or push onto `[rbp+0x16f8]`'s Vec at the end. (medium)
- Hiding in type A Vecs needs `MenuItem` drop glue (not identified yet). Alternatively, hook the per-item ctor
  wrappers (`0x4005751`, `0x40057f6`, … in the channel crate; `0x13d4ff3`, `0x13d5110`, … in the profile crate)
  and keep the push from happening, which still needs the drop. (guess)

## 4. Verify live (checklist)

1. Log `rdx`, `r8b`, `r9` on entry to `0x152e280` while right-clicking a member avatar in a server. Expect user id,
   1 and the guild id. In a DM: user id and 0.
2. Log every item in the Vec passed to `0x152dd21`: tag, id tag byte, label tag byte at +0xb0, icon, and vtable
   slot 0. Expect drop == 0 for Copy User ID and an id tag byte > 23 (heap) on that item.
3. Right-click a channel: log `rdx` of `0x40485e5` against the channel id, and the +0xc8 byte of every pushed item
   (expect 0xff).
4. Right-click a server icon: confirm `0x1000ac7e`/`0x740398b` run (if not, the rail uses another builder), log
   `r8` = guild id, and log the selected id string in `0x740290e` when clicking "Copy Server ID" (expect
   `copy-server-id`) and `r9` = guild id.
5. With developer mode off, check that the copy sections are missing (empty Vec from `0x1533d56`, no
   `copy-server-info`).
6. Find where "Mention", "Apps" and "Role" come from: break on `0x14c47bf` during a server-member right-click and
   take the return addresses of the pushes whose label is "Mention".
7. Before enabling any thunk on these menus, patch `thunk_call_once` to skip a NULL `orig_vt[0]`.

## 5. Top risks

- NULL drop slot in donor vtables (crash on click with the current thunk). (high)
- `learn()`'s inline-id rule switches off all patches if run on these menus: channel ids are None (0xff), Copy
  User ID is heap. (high)
- No per-kind iterator: hiding needs the item drop glue, or Rc/Arc leaks per build. Whether these menus rebuild
  every frame, as the message menu does, was not determined. (open)
- Guild uses a different record type and an id-string dispatcher. Cinder's message-menu code cannot be reused
  as is there. (high)
- Common 16-byte heads (`Vec::push` copies, `__chkstk` prologues): use longer patterns for the generator. (high)

## 6. What Cinder does (implemented in `runtime/ui/nav_menus.cpp`, verified live)

- **Context:** wrappers on the builders (`0x152e280` user, `0x40485e5` channel, `0x2f63540` group DM,
  `0x740398b` guild) set a thread-local `{navId, target, guild}` for the duration of the build.
- **Where items go:** the user menu's finish runs *after* its builder returns, so its items are appended in the
  collect call `0x152dd21` (verified: no finish inside the user builder). Channel and group DM: in the finish
  `0x71ec47d` inside the build (one per build, full list). Guild: in the guild finish `0x7402650` (first call is the
  main menu; the "Move to" submenu follows and is skipped).
- **Type A items** are made by Phoenix's own "item with a click capturing a u64" constructor `0x4005850`, signature
  `(out, &label SmolStr (moved in), u64 capture, u64 flag)`; `flag` (r9) must be 0. Passing a null label crashed
  in the item template. The fresh item is checked (tag 2, id None, vtable set) and then converted like a message
  menu item (label, icon, id, our closure thunk; the thunk skips a NULL drop slot).
- **Type B (guild) records** come from `0x828488b` `(out, id ptr, id len, &label)`; ours carry the id
  `cinder:<n>:<plugin>:<id>`. The click dispatcher `0x740290e` gets the clicked id in args 5 and 6: for a
  `cinder:` id Cinder runs the action, then calls the original with an unknown id ("cinder") so Phoenix closes the
  menu and does nothing. Returning 0 ourselves selected Phoenix's first action ("Invite to Server").
- **Rebuilds:** the menus are rebuilt a few times while open; answers are cached for 500 ms per target.
- **Add-only:** hiding stock items would need their drop glue, so `children` starts empty for these navIds.
- **Not yet seen live:** the group DM menu (no group DM on the test account).

## 7. Builder-chain menus (the emoji picker's is supported, section 8)

Some menus are built with a fluent API instead of a `Vec` of 0x210 items: `Item::new(out, id ptr, id len,
&label)` `0x83e539d`, `.icon(out, item, {5, icon})` `0x8875780`, a per-menu `.on_click` that captures the
target (for the emoji menu `0x33e31af`/`0x33e3515`/`0x33e33f3`), and `menu.item(out, menu, item)` `0x83e6031`
(menu value 0xb0 bytes, returned by the builder in `rcx`). 22 functions use it: the emoji picker menu
(`0x350bb0e`: Favorite Emoji, Copy Emoji ID, Copy Emoji Image Link; arg r8 is captured by the clicks), GIF
picker, game library, clips settings, backups, slash-command menus. Extending them needs the item layout and a
closure of our own.

## 8. The emoji picker's menu (implemented, `runtime/ui/nav_menus.cpp`, checked live)

- **Builder** `0x350bb0e(out menu, &picker, &emoji, Rc<dyn _> data, [stack] its vtable)`. It runs a few times
  while the menu is open. The emoji (`a3`) starts with its image URL as a `String` {cap, ptr, len}:
  `https://cdn.discordapp.com/emojis/<id>.webp?size=32` (seen for a still emoji; `.gif` is assumed for
  an animated one, not checked). A standard emoji has
  `u64::MAX` there and an `a2` string with the character itself. The `Rc<dyn _>` is moved into the
  "Favorite Emoji" closure (no clone), so it must not be reused.
- **Menu value** 0xb0 bytes, starting with the item `Vec` {cap, ptr, len}; items are 0xe0 bytes.
- **`Item::new(out, id ptr, id len, &label)` `0x83e539d`**: the id is made into a SmolStr (`0xaefc9a9`) and
  kept in the element; the label is a SmolStr.
  Item `+0x30` is the slot made by `0x93d00d0`: tag `0x1a` and a pointer to a boxed 0x178-byte
  element (label SmolStr at `+0x88`, click `Option<Rc<dyn Fn>>` (ptr, vtable) at `+0x100`, None at first).
- **`.icon(out, item, &{u64 5, u16 icon})` `0x8875780`**: the icon is the same enum as the message menu's.
- **`set_click(out slot, slot, rc, vtable)` `0x33df0ee`**: generic over the closure (vtable passed in);
  replaces element `+0x100/+0x108` if the slot's tag is `0x1a`, else drops the new Rc. The stock
  `.on_click` wrappers (`0x33e31af` etc.) allocate `RcBox {strong 1, weak 1, capture}` with
  `0x64345c(align 8, size)` and call it.
- **`menu.item(out, menu, item)` `0x83e6031`**: moves both in, returns the extended menu.
- **Cinder's items**: after the builder returns, `Item::new` + `.icon` + an RcBox of our own
  (`{1, 1, {magic, index, 0}}` from `0x64345c`) with our vtable (`drop` no-op, size 0x18, align 8,
  all three call slots dispatch by index) + `menu.item`. Phoenix frees the RcBox as its own.

## 9. The role menu (implemented, checked live)

Right-clicking a role in a profile runs `0x115bf40`: it allocates one 0x210-byte item, fills it with
`role_item(out, role id)` `0x13d0c9a` ("Copy Role ID": label `0x95b21b0`, closure `0x1595ba5` capturing
the id, item `0x13d0bd3`), wraps it in a one-item `Vec {1, ptr, 1}` and opens the menu with
`role_open(cx, view, float x, float y, &vec, ...)` `0x10c058c` (its only caller). Cinder records the
role id in `role_item` and pushes its items (the same converted 0x210 items as the user menu) onto
that Vec in `role_open`; the hook declares arguments 3 and 4 as floats so xmm2/xmm3 pass through.
Other "Copy Role ID" sites (`0x27404dc`, `0x27f56ca`, `0x6535a2d`, `0x73e8aa0`) did not run for this
menu; they are probably the server settings role list and mention menus.

## 10. The profile "..." menu and the Profile request (implemented, checked live)

- **Builder `0x151bde0`** `(out Vec<MenuItem>, user rdx, Option<GuildId> r8/r9, ...)` builds the
  "..." menu of a profile (own: Share Profile, Copy User Info; others: View Full Profile, Report).
  `rdx` is compared with the current user (`[app_state+0x3778]`) for "is self". It returns the
  finished Vec in `out`, so Cinder appends its items after the original returns
  (navId `user-profile-actions`). Items are the usual 0x210-byte type A.
- **The user menu's "Profile" item** has two variants in `0x152e280`: `user-profile` (closure
  `0x145b580` -> `0x822e10a`, built only when the ctx `Option` at +0x80 is set) and
  `user-profile-overlay` (item ctor `0x13d5110`, closure vtable `0x117796b0`, call `0x145bae0`),
  the one used in a server's member list. The overlay closure builds a tagged request and calls
  **`0x8355bfe(a1, &request, a2, a3)`** with the closure's three arguments.
- **Request (kind 2, 0x48 bytes)**, seen live: `{2, Option<GuildId> (tag, id), Option<ChannelId>
  (tag, id), &'static [&str] location (ptr, len), user, u8 0}`. The location is analytics only;
  the member list's is `["member list", "guild channel user menu", "context menu"]` (from
  `0xd8729cc`). Cinder passes `["user profile overflow menu"]`.
- **The request's size is 0x68 bytes**, an enum: kinds 3 to 11 and the one below 2 use more or less of it, kind 2 the
  first 0x48. `0x8355bfe` always copied 0x68 (`push 0x68` + `rep movsb`; `mov ecx, 0xd` + `rep movsq`
  since 2.0.101652). On 2.0.101321, 101652, 101989, 102086 and 102113 the item's click copies kind 2 the same
  way, the reader (`0x6c07a40`; 101989: `0x63e2e40`) hands on `(app, user, server?, server, channel?, channel,
  from, from len)`, and the two functions it calls (the flag picks one) are the same instructions. Nothing of
  kind 2 is freed. Not certain: Phoenix's DM menu puts a channel id behind a channel tag of 0, so Cinder opens
  a profile only with a server and a channel.
- **Click arguments**: Cinder's click thunk keeps the three arguments of the click closure in a
  thread-local for the action (`context_menu_click_args`), which is how `phoenixAction` calls
  `0x8355bfe`.

## Search result menu (FullSearchContext)

- A search result's right-click handler `0xa05940` (reached through a vtable) builds the items with
  `0xa8c180(out Vec<MenuItem>, &message, ...)` (Pin, Mark Unread, Copy Message Link, Delete, separator,
  Copy Message ID, Copy Author ID; 0x210-byte items without ids) and opens them through the generic
  `0x678b8d9` (items as its fifth argument), which finishes them with `menu_finish`.
- The message record passed to the builder: id at `+0x1e8`, channel `+0x1f0`, guild `+0x2b8`.
- Cinder hooks the builder as `menu_search_result_build` and appends the message menu's plugin items after
  it returns (only while FullSearchContext is on).

## Menus opened by plugins (ContextMenuApi.openContextMenu)

Seen live (role menu, 2.0.101321): `role_open` `0x10c058c` gets the table from `0x8353a74(App)` and
calls its entry at `+0x6c8`, which is `0x649b810` in the same static hook table as the modal
open/close (RVA `0x1c6d73d8`, `+0x658` / `+0x698`):
`open(&WeakEntity<Workspace>, SmolStr* key, f32 x, f32 y, Vec<item 0x210>* items, App*)`.
- The first argument was byte-for-byte the Workspace handle `ui/modal.cpp` captures.
- The key was `"pb-role-menu-<role id>"`; `role_open` turns its `String` into the SmolStr with
  `0x18425` = `0xaefc9a9(out, ptr, len)` plus dropping the String, so Cinder calls `0xaefc9a9` itself.
- x, y: window coordinates of the click (776, 600 for a click at the role).
- Key and items are moved in. The items are the user menu's 0x210-byte items; Cinder fills an
  empty Vec `{0, dangling, 0}` with them through Phoenix's own push (`append_a`).

The search result menu goes through another opener (`0x9ef66f` -> `0x678b8d9`), not this one; the
role menu's path was the one that could be called from outside a closure.

Cinder runs the call on the UI thread between frames (the modal message window), at the window
position of the last press on a plugin element (the mouse-down event's position, at +0x00).

Before Phoenix's first workspace action (a navigation; Esc or a click on some panels only
sometimes) its lookup has not run, so there is no handle to capture. Cinder then finds the
Workspace in the App's entities itself (`find_workspace` in ui/modal.cpp; works on the Friends page
right after start, checked live):

- The Workspace's TypeId is the 16-byte constant the lookup (0x697fcd6) compares a handle's TypeId
  with: `pcmpeqb xmm0, [rip+disp]` at lookup+0x37 (RVA 0x115f7300 on 2.0.101321). Read from the
  lookup's code at install, so it follows the lookup's symbol.
- App+0x30 / +0x38: the entities, a slot vector (ptr, len) of 24-byte slots: a word, then the
  `Box<dyn Any>` (data, vtable). The vtable's 4th entry is `type_id`, which returns the TypeId
  through a hidden out pointer (rcx = out, rdx = self). Found by scanning App for a vector whose
  slot at a captured handle's index gave the handle's TypeId (index 58, Workspace size 5448).
- App+0x68: the ref-count map the handle's second word points to; its slot (+0x20 ptr, 16 bytes
  each: count, generation) gives the generation and whether the entity is alive.
- The handle is then {u32 generation, u32 index, ref-count map, TypeId}, borrowed (never dropped).

Tried before that: the window holds a handle at [Window+0x6a0]+0x370 once a server is open, but on
the Friends page that slot holds something else.

## Right-clicks on Phoenix's own elements (implemented: the account panel)

Done for the account panel (`addElementContextMenu("account-panel", ...)` in cinder/ui, used by
AccountPanelServerProfile; checked live: menu on right-click, left click still opens the popout,
nothing under the profile modal, nothing with the plugin off). How it works, in
native_page_wrap_bottom: the panel's element (ui_site_account_panel's sret) goes into a wrapper
Div that is itself absolute (right/bottom/left 0, 64 px high), so it covers the same box; after the
panel comes an overlay Div, absolute with inset 0, which holds the mouse-down listener. The overlay
is painted last, so its hitbox is the topmost there and is "hovered" whenever the panel is visible
under the mouse; it does not occlude, so the panel keeps its own hover and clicks, and a modal or
popout over it (which occludes) makes it not hovered. A first try with a plain bounds check on the
wrapper's hitbox also fired under the profile modal, hence the overlay.

StyleRefinement offsets this needed (2.0.101321), from diffing a fresh column's style box against
the panel subtree's and then confirmed by the wrapper's live bounds (origin (0, 711), 375 x 64):
`position` Option<Position> at 0x275 (Relative 0, Absolute 1, None 2) and `inset`
Edges<Option<Length>> at 0x1c8 (top, right, bottom, left; {u32 tag, f32}, tag 0 = px, 0xfffffffe =
None). Plugin elements get CSS `position` and `top`/`right`/`bottom`/`left` from these too.

### Earlier attempt

Wrapping the account panel's element (ui_site_account_panel) in a Div with a mouse-down listener
does deliver the right press, but never as hovered: the panel is absolutely positioned, so the
wrapper lays out at 0 x 0 (its hitbox bounds were origin (0, 709), size 0 x 0, the panel's bottom
left) and the panel is placed against it. A working version needs the wrapper sized like the panel:
absolute with left/right/bottom 0 and the panel's height, i.e. the Position and inset offsets of
gpui's StyleRefinement on this build (not mapped yet), or a bounds check on the press against the
panel's own hitbox.

On Linux 2.0.101989 and 2.0.102170 the picker shows another menu than that builder's: a list of the server menu's
records (section 1, type B), made by `menu_emoji_records_build(out, &emoji, has image link)`. Cinder adds its records
to that list as in the server menu, with Phoenix's icon index at +0x496; clicks come back by id to
`menu_emoji_records_click` or `_click_2`, one for each kind of picker that opens it. Checked live there with the message
box's picker, not with the one for reactions.
Windows 2.0.101989 has both builders as well and Cinder adds nothing there yet.
