# Text injection points for CallTimer, CharacterCounter, TypingIndicator (Phoenix 2.0.101321): research

Static analysis of `sandbox-phx/Discord.exe` (image base 0x140000000; every address is an RVA). Goal: find
existing text that Cinder can extend, so three Vencord plugins can be ported without building new UI.
Confidence marks: **high** (read in the disassembly), **medium** (strong inference), **guess**.

Shared facts used below (from earlier docs, re-checked here):

- **SmolStr** is 24 bytes; byte 0 is the tag: 0..23 = inline length, 0x18 (24) = static `{ptr @+8, len @+16}`,
  0x19 (25) = heap `Arc<str>` (`ArcInner*` @+8, len @+16; bytes at ArcInner+16). `SmolStr::new(&str)` is
  `0xaefc9a9(out, ptr, len)` (6414 callers). It copies the bytes, so the source buffer may be temporary. (high)
- `SmolStr::from(Arc<str>)` is `0x1c6e7d(out, arc_inner, len)` (307 callers). It goes inline if the text fits,
  otherwise it keeps the Arc (tag 0x19). (high)
- intl `t!` is `0x95b21b0(out SmolStr, key, keylen, hash, &fallback)`. Formatted intl is `0x95b4140`. (high)
- Gateway events already reach JS: `vpcore.cpp` `on_gateway_message` calls `cinder_js_gateway_event` for every
  dispatch, and `FluxDispatcher.subscribe(type)` (`js.cpp` ~539) selects which types. So `TYPING_START`,
  `VOICE_STATE_UPDATE`, `MESSAGE_CREATE`, etc. can be tracked in JS. The native hooks only ask "what text for this
  channel / state?". (high)

## TL;DR

| plugin | hook | what it gets | what it changes | conf. |
|---|---|---|---|---|
| CallTimer | `0x82506fe` rtc_panel_text (panel only) + `0xc1b1b80` status label; alternatively the subtitle `0x8250eb7` | status index (1 = Voice Connected, 2 = Video Connected) and the label as a Rust `String` | appends `" 12:34"` to "Voice Connected" (or to the channel / server line) | status hook points: high. Subtitle: medium. A per-second refresh is **not solved** (see 1.4) |
| CharacterCounter | `0xbdc9d4d` visibility/state (post) + `0x670234f` chat counter render (pre) + `0xaefc9a9` SmolStr::new (TLS-gated) | count and max in a 0x48-byte props struct | the counter is always shown, and its number becomes `"123/2000"` | visibility: high. Text swap: medium |
| TypingIndicator | `0x3fea2db` channel-name label ctor | key `"ch-name"` + u64 (channel id, medium) + name as `Arc<str>` (moved in) | the name becomes `"general • typing"` (same pattern as `message_header.cpp`'s name hook) | hook point: high. Channel id: medium. Row refresh on typing: unknown |

## 1. CallTimer: voice connection panel status line

### 1.1 How the panel gets its status text

- `discord-desktop-voice/src/voice/panel.rs` panel render **`0x52ef561`** (0x3069 bytes). At `0x52ef7de` it calls
  `rtc_panel_text` `0x82506fe(out, &state, r8b)`. The result is compared with a cached copy
  (`0x52ef7f8`..`0x52ef8f9`; `0xfdb942` compares the text struct), so a changed text is noticed. (high)
- **`rtc_panel_text` `0x82506fe`** (`discord-desktop-app-api/src/voice/rtc_panel_text.rs:158`), 2 callers, both
  in `panel.rs`: `0x52ef561` and `0x532d8b1` (`panel.rs:897/963`). (high)
  - `rcx` = out, `rdx` = connection state. It calls `0xc1ce8e0(tmp, state)` to get `{.., +0x10 u8 severity,
    +0x11 u8 status}`, gets the intl/locale Arc via `0xb721310`, then calls
    `0xc1b1b80(&String, status, locale+0x10)` and converts the String with `0x18425` (= `SmolStr::new` + free).
  - **Out layout (0x20 bytes):** +0x00 SmolStr label (24 B), +0x18 u8 severity, +0x19 u8 status index. (high)
- **Status label `0xc1b1b80(out String*, u8 status /*dl*/, locale /*r8*/)`**, 3 callers: `0x82506fe` (panel),
  `0x8250d8f` (`rtc_panel_text.rs:146`, used by the overlay `overlay/panels/actions.rs` `0x1ffdbdd`) and
  `0x495a504` (`apps/chat/game_invite_voice.rs`). (high)
  - It looks up the key in a table (`lens` at `0x15dc31d0`, `&str` pointers at `0x15dc31e0`). The status index
    maps to (high):

    | idx | key | idx | key |
    |---|---|---|---|
    | 0 | DESKTOP_NO_VOICE_ENGINE | 5 | CONNECTION_STATUS_RTC_CONNECTING |
    | **1** | **CONNECTION_STATUS_VOICE_CONNECTED** | 6 | CONNECTION_STATUS_RTC_DISCONNECTED |
    | **2** | **CONNECTION_STATUS_VIDEO_CONNECTED** | 7 | CONNECTION_STATUS_WAITING_FOR_VOICE_SERVER |
    | 3 | CONNECTION_STATUS_CONNECTING | 8 | CONNECTION_STATUS_NO_ROUTE |
    | 4 | CONNECTION_STATUS_AUTHENTICATING | 9 | CONNECTION_STATUS_DISCONNECTED |

  - **Output is an owned Rust `String {cap @+0, ptr @+8, len @+16}`**. It is allocated with `0xa5363b0` and filled
    by memcpy (`0x111d5d50`). The caller frees it after `SmolStr::new`. (high)
- The `RTC_CONNECTION_STATE_*` keys belong to the hover **popout** `0x52f78d0` (`voice/rtc_popout_ui.rs`), not
  to the panel line. (high)

### 1.2 Hook plan

The text swap is the same as `message_header.cpp`'s time hook (RString swap):

1. **Gate:** detour `0x82506fe` and set a thread-local `t_in_panel = true` around the original call. This keeps
   the timer off the overlay and the game-invite card. If those are wanted, skip the gate.
2. **Swap:** detour `0xc1b1b80`. Call the original. If `t_in_panel` is set and `status` (`dl`) is 1 or 2, and the
   plugin returns a suffix, read the String at `out`. Build `label + "  " + "12:34"` in a buffer from
   `native_alloc(1, n)`. Write `{n, buf, n}` to `out` and free the old buffer with `g_dealloc(ptr, cap, 1)`.
   Ownership stays as Phoenix expects: the caller frees the new String after `SmolStr::new`.
   - "Voice Connected 12:34" is 21 bytes, so the SmolStr stays inline. Longer labels go to an Arc SmolStr; that
     is still correct, because `0x18425` makes that itself.
3. Alternative without the String: post-process the SmolStr at `0x82506fe`'s `out+0`. Rebuild it with
   `SmolStr::new` after releasing the old one (tag 0x19 → `Arc` decrement). This is more code; the String swap
   is simpler.
- Start time: track in JS from `VOICE_STATE_UPDATE` for our own user id (channel changes reset it), or natively.
  The hook sees `status` on every render, so it can store `GetTickCount64()` when the status turns 1/2 and clear
  it otherwise. (design)

### 1.3 Subtitle (channel / server line)

**`0x8250eb7(out String*, ?, r8 = channel id)`** (`rtc_panel_text.rs:76`, size 0x12d, 1 caller: `0x532de68` in
`0x532d8b1`, `panel.rs:897/963`, the same function that also calls `0x82506fe`) is most likely the subtitle
producer. (medium)

- It looks up the channel (`0xc525450` on store+0x3c60, keyed by `r8`). If the channel is found and is a guild
  channel (`[rax]==0`), it gets two names (`0xc4ccf30` → channel, `0xc5f2df0` → guild) and `format!`s them
  (`0x300bb9`, two `Display` args) into an **owned `String` at `out`**. Otherwise it uses `0xc6e5200` (DM / group
  name, also writes `out`). If the channel is missing, it writes an empty String `{0, 1, 0}`.
- That makes it a second, simpler CallTimer target: post-hook, append `"  ·  12:34"` with the same String swap
  as 1.2. No status gate, but no status either (pair it with the 1.2 gate, or ask JS whether we are connected).
  The exact text ("General / Server"?) was not confirmed. (medium)
- `0x8251065` (`:173`) returns a bool (some participant has `[p+0x65]==1`), not text. (high)

### 1.4 Blocker: nothing re-renders the panel every second

Nothing found shows that the panel re-renders once per second. The panel re-renders on voice state changes (and
maybe on ping updates). A timer suffix would only advance on those. Leads:

- The channel list has a native ticking element: rows render `"channel-voice-start"` / `"channel-voice-timer"` /
  `"channel-voice-elapsed"` (`channel-list/src/rows.rs:2735..2764`, inside `0x1000b4f9` at `0x10010457`..
  `0x1001086b`). The start time comes from `0xf414773` (11 callers). Its tick mechanism was not
  traced. (not followed)
- Otherwise Cinder needs its own 1 Hz "refresh this window" (gpui `cx.notify` / `window.refresh`), which does
  not exist yet. (guess)

### 1.5 Verify live (CallTimer)

1. Log `0x82506fe` calls: `out+0x19` (status) and the SmolStr at `out+0` while joining a voice channel. Expect
   status 3/4/5 → 1, and the label "Voice Connected".
2. Log `0xc1b1b80` (`dl`, String at `out` after return) with the thread-local gate; it must fire inside 1.
3. Swap the label to `"Voice Connected 00:00"` and check that the panel shows it and nothing crashes on
   disconnect (status 9).
4. Count `0x82506fe` calls per second while connected and idle. If it is less than 1/s, the refresh problem
   (1.4) is real.

## 2. CharacterCounter: chat input counter

### 2.1 Chain (chat composer only)

`discord-desktop-chat/src/chat/composer.rs` **`0x6e3494d`** (composer.rs:338/392):

1. `0xc589cb0` → max length (`rsi`, 2000 / 4000).
2. **`0xbdc9bd1(out props 0x48, text_ptr, text_len, max)`**, 2 callers (`0x6e3494d` chat, and `0x69a59d0`,
   also in `chat/composer.rs:2644`, a second composer path). It calls:
   - `0xa5d3da0(ptr, len)`: UTF-16 length of the draft (count). (high)
   - **`0xbdc9d4d(out, count, max)`** → state. Then the Nitro-upsell logic (`max >= 2001`, `remaining <= max/10`)
     writes `out+0x28`.
   - If `out.tag == 2`, the counter is **not drawn**: `0x6e3494d` writes 0 and skips. (high)
3. If `[composer+0x249b] == 1`, `0xbdc9aab` adjusts the props. Then `0x6980436` (`"char-count-host"`) →
   `0x67015bf` (`"char-count"`) → **`0x670234f`** (the counter render, `SlateCharacterCount`). (high)

Not the chat counter: `0xbdb3795` is the same component for the **voice channel status editor** (`"vc-status-count"`,
`composer-view/src/voice_status.rs`). `0xd09ff58` is a same-size copy reached from `channel_overview.rs`
(channel settings), not the chat.

### 2.2 Visibility rule: `0xbdd7dc8(out, count, max)`

Leaf function with **no `.pdata` entry** (MinHook works; the tools' `func_of` does not find it). 2 callers:
`0xbdc9d67` (in `0xbdc9d4d`) and `0xbdc9b51` (in `0xbdc9b26`). (high)

- `count > max` → `{tag 1, value = count - max, flag = max < 2001}`
- else `remaining = max - count`; if `remaining <= max/10` → `{tag 0, remaining}`; if `count >= 2001` →
  `{tag 2, ...}`; otherwise `tag -1` (None).
- So the counter shows only within the last 10% (≤ 200 characters left at 2000) or when over the limit.

### 2.3 Props struct (0x48 bytes), written by `0xbdc9d4d`

`0xbdc9d4d(out /*rcx*/, count /*rdx*/, max /*r8*/)`, 1 caller (`0xbdc9bd1`), size 0x91. (high)


| off | type | meaning |
|---|---|---|
| +0x00 | u64 | 1 = show the number, 0 = state without number, **2 = no counter** |
| +0x08 | i64 | remaining (negative when over the limit) |
| +0x28 | u8 | 0xff here; `0xbdc9bd1` then writes 2 / 0xff (Nitro upsell state, read in `0x67015bf` as `r13b`) |
| +0x30 | u64 | max |
| +0x38 | u64 | count |
| +0x40 | u8 | premium "flair" flag (`"Nitro is powering you with {maxLength}…"`) |

The same offsets are read in `0x670234f`: `[rcx]==1`, `[rcx+8]`, `[rcx+0x30]`/`[rcx+0x38]` (it passes
`max - count` to the aria text `0xbdcb607`), and `[rcx+0x40]`. (high)

### 2.4 Hook plan

- **Always show (high):** post-hook `0xbdc9d4d`. If `out[0] == 2` (hidden) and the plugin is on, write every
  field the original writes: `out[0]=1, out[8]=max-count, out[0x28]=0xff, out[0x30]=max, out[0x38]=count,
  out[0x40]=0`. `0xbdc9bd1` then runs its own upsell logic on top, and it drops the field at `+0x28`
  (`0xbdb73d2`) when it writes 0xff. Writing 0xff keeps that drop a no-op, as in the original.
- **Text "123/2000" (medium):** the visible number is formatted **inline** in `0x670234f` (sign, `0x9e29e50`
  itoa) and passed to `SmolStr::new` at call site **`0x670242b`**. This is the first `0xaefc9a9` call in the
  function. No function takes this string as an argument, so there are two options:
  - (a) Pre-hook `0x670234f`: set a thread-local `t_cc_text = "<count>/<max>"` from `[rcx+0x38]` / `[rcx+0x30]`.
    Detour `0xaefc9a9`: if `t_cc_text` is armed, disarm it and call the original with `(out, our.data(),
    our.size())`. `SmolStr::new` copies the bytes. The cost is one thread-local check on a 6414-caller hot
    function.
  - (b) Patch the rel32 of the call at `0x670242b` to a near thunk (needs a jump stub within ±2 GB, e.g. from
    MinHook's trampoline allocator). Cheaper at run time, more fragile.
  - Either way, `0x670234f` runs once per render, and the composer re-renders on every keystroke, so the text
    stays current. (medium)
- The "too long" colour/state follows `[rcx]`/sign as before. The aria-live text (`0xbdcb6d4` "{count}
  characters remaining" / `CHARACTER_COUNT_AT_LIMIT` / `CHARACTER_COUNT_OVER_LIMIT`) is screen-reader only.
  (medium)

| fn | callers |
|---|---|
| `0xbdc9bd1` | 2 |
| `0x670234f` | 2 (`0x67015bf` only, twice) |
| `0x67015bf` | 2 |
| `0x6e3494d` | 1 |
| `0xaefc9a9` | 6414 |
| `0xbdcb6d4` (aria text) | 9 |

### 2.5 Verify live (CharacterCounter)

1. Log `0xbdc9d4d` (count, max, `out[0]`) while typing. Expect `out[0]==2` below 1800 characters and 0 near the
   limit.
2. Force `out[0]=1` as above, with an empty draft. Expect the counter "2000" to appear right away. Check that
   sending a message (empty draft) does not crash.
3. Arm the SmolStr swap and check that "0/2000" shows, and that no other text on screen changes (a leaked flag
   would rename a random string).
4. Check the edit-message composer (`0x69a59d0` path) and the voice status editor (`0xbdb3795`, separate
   component). The visibility hook affects every composer that uses `0xbdc9bd1`.

## 3. TypingIndicator: channel list rows

### 3.1 Row builder and the name label

- Channel row render **`0x1000b4f9`** (`discord-desktop-channel-list/src/rows.rs:1509..2718`, 0x59cd bytes,
  called twice from `0x1001804a`). Keys it uses: `"ch-name"`, `"mention-badge"`, `"ch-dm-name"`,
  `"channel-voice-elapsed"`, `"{count} New"` (`CHANNEL_NEW_POSTS_LABEL`), `"sidebar-channelrow"`. (high)
- At `0x1000e908`..`0x1000e95c` the row builds `ElementId {tag 5, u64 @+8 = [rbp+0x1458], SmolStr @+0x10 = static
  "ch-name"}`. It clones the channel name `Arc<str>` (`lock inc [rbp+0x1238]`, len `[rbp+0x1240]`) and calls:
- **`0x3fea2db(out Label* /*0x408 B*/, &ElementId /*rdx*/, arc_inner /*r8*/, len /*r9*/)`**, size 0x108. (high)
  - 2 callers: `0x1000e95c` (channel row, key `"ch-name"`) and `0x10018a7c` (category row in `0x1001804a`,
    key `"cat-name"`). Tell them apart by the key SmolStr at `[rdx+0x10]`: tag 0x18, ptr `[rdx+0x18]`, len
    `[rdx+0x20]` == 7 and bytes "ch-name". (high)
  - The name is **moved in**: the caller adds a reference first, and `0x3fea2db` turns it into a SmolStr
    (`0x1c6e7d`) stored in the label at +0x3c8. (high)
  - `[rdx+8]` is the **channel id** (medium). It comes from `[rbp+0x1248]`, next to the name Arc at
    `[rbp+0x1238]`, in the channel record copied by `0x40734fd(rbp+0x11b8, row+0x48)`. The same record's word
    at `+0xb4` (`[rbp+0x126c]`) is compared with 2 and 0xd (GUILD_VOICE / GUILD_STAGE_VOICE), so it is a
    channel. Not checked live.

### 3.2 Hook plan

The same as `message_header.cpp`'s author-name hook (`name_hook`):

- Detour `0x3fea2db`. If the key is `"ch-name"` and JS returns a suffix for channel `[rdx+8]` (for example
  `" • 2 typing"` or `" • Alice"`), allocate a new `ArcInner<str>` `{strong 1, weak 1, bytes}` with
  `native_alloc(8, (16+n+7)&~7)`. Release the caller's reference to the old Arc (decrement strong; if it reaches
  0, decrement weak and on 0 `g_dealloc`). Call the original with `(out, rdx, new_arc, n)`.
- Typing state comes from JS: subscribe to `TYPING_START` (`channel_id`, `user_id`, `member`), expire after ~10 s,
  and clear on `MESSAGE_CREATE` from that user. Answer per channel id with a short cache, as `decoration_for`
  does.
- Phoenix's own typing logic, for reference only (not needed for the hook):
  - phrase builders `0xc18d0a0` (count dispatch, `SEVERAL_USERS_TYPING`) → `0xc18d230` (ONE/TWO/THREE with
    names, `intl/src/phrases.rs:130`). Caller `0xc1d6350`. (high)
  - selector `api/src/selectors/typing.rs:63` `0xc1db9e0`, used by `0x6d4183e`, which is called from the chat
    typing bar `discord-desktop-chat/src/chat/typing.rs` `0x6e6d3e8` and from `0x6c26450`. (medium)
  - `CHANNEL_TABS_TAB_TYPING_A11Y_LABEL` in `0xf4171f6` reads typing state for a channel tab outside the open
    chat. (not followed)
  - The gateway name `TYPING_START` is matched in `0xe68cfe0` and `0xe694920` (no direct callers; vtable).
    (medium)

### 3.3 Blocker: row refresh

The row is rebuilt only when its inputs change. Typing in another channel probably does not change any input of
`0x1000b4f9`, so a suffix may appear late or stay after typing stops. `ui-inject-research.md` already notes this
staleness for channel-list labels. Phoenix may re-render the list for its own typing UI (DM rows,
`ch-dm-name`), but that was not checked. Also check live that `TYPING_START` arrives for channels that are not
open: Discord sends it for guild channels only to sessions subscribed to the guild.

### 3.4 Verify live (TypingIndicator)

1. Log `0x3fea2db`: the key bytes, `[rdx+8]`, and the name text. Check that `[rdx+8]` equals the channel id of
   the row (compare with `Copy Channel ID`).
2. Replace one channel name with "test" and check that the row shows it, that collapse/expand, unread and
   mentions still work, and that nothing breaks when the row is removed (Arc release correct).
3. Have another account type in a non-open channel. Check that `TYPING_START` reaches JS (`vp_log` counts).
   Then check how soon the row re-renders with the suffix and whether it clears after 10 s.

### 3.5 Live results (Cinder, Dec 14)

- **Voice rows: works.** `label_new` `0x3fea2db` with key `"ch-name"` is reached only for voice channel
  rows. The Arc swap shows the plugin's name, and `requestRedraw()` plus the 10 s typing expiry update it.
- **Text rows: not this path.** For `#general`, none of these fire: `0x3fea2db`, `0x666a94e` (key `"ch"`,
  also voice only), `0xd0d2450` (static `"ch-name"` SmolStr; not the channel list), `0xc32c484` /
  `0xc32bd6c` / `0x70e8ecd` (the row builder's other name consumers).
- **Where the text name is.** A `SmolStr::new("general")` stack shows the row component `0xffda330`
  (1 caller, reached through a vtable). It calls `0x3ff327f` → `0x95d06c0`, which **measures** the name
  (returns its width in xmm0) from a gpui SharedString at `struct+0x28`. The label that draws it was not
  found, and the name is not in the first 0x40 bytes of the component's `self` (rdx).
- **Next idea:** follow where `0xffda330` builds the 0xa0-byte struct at `rbp+0xa0` (from `self+0x38` via
  `0x147bfe`), find the SharedString it later hands to a text element, and swap it at component entry.

### 3.6 Text rows, second try (Dec 14, evening)

- `0xffda330(a1, self, ...)`: `self+0x78` is the guild id. The SmolStr::new calls made while it runs
  are, in order: the accessibility label `"general (text channel)"`, `"Text"`, `"general"`, `"gg sans"`
  twice, `"channel-actions-<channel id>"`, `"sidebar-channel"`, `"Text icon"`. Categories:
  `"Voice Channels (category)"`, `"gg sans"`, `"cat-add-glyph-<id>"`.
- The channel id is not near `self` (a 3-level scan only found global/selected-channel state).
  Learning (guild, name) -> id from `"channel-actions-<id>"` works.
- **Swapping the `"general"` SmolStr through the SmolStr::new filter: one inconclusive run.** The swap
  ran once (on the redraw after joining voice) and the row still showed "general", but the screenshot
  may have been taken before the next frame. Retry with a redraw requested after the first learn and
  a screenshot a few seconds after a swap before dropping this path.
  Next try: the text element that `0x95d06c0` measures (SharedString at `struct+0x28`), at its
  constructor, keyed by this learnt id.

### 3.7 Text rows, third try (Dec 15)

- `0xffda330` is **not** the text row: a log-only hook shows its sret starts with an inline-SmolStr
  `ElementId` (`"dm-header-more"`, `"deafen-button"`, `"pair-fill"`, `"fill"`), so it is a generic
  icon/button component (r9 = 2..5 looks like a size) that the row merely calls. Its result is built
  from an `Rc` around 0x100 bytes (`0x9202bd0`: Rc::try_unwrap + 0x100-byte move).
- `"sidebar-channel"` (15 bytes) is passed as a name to builders in `0xffb964e` (`0xffba5b6`) and
  `0x1000b4f9` (`0x1000e760`); those two are the next candidates for the real row.
- `0xffda330` is the sidebar list's item renderer (r9 = item index); its only callee for rows is
  `0xffb964e` (called from `0xffdad25`), a **generic sidebar item** builder: it runs for a server's
  `#general` (rcx+0x70 = the channel id) and for Home's "Shop" nav row. It
  returns an `Rc` (strong 1, weak 1) around a 0x100-byte component struct: +0 ElementId (tag 2,
  inline SmolStr, e.g. `"shop"`), +0x50.. the label as an inline string (`"Shop Day 12"`), an exe
  pointer at +0xa8 (vtable or fn). `0x9202bd0` unwraps it into the item's 0x100-byte result. So the
  row is a component struct, not an element yet: an overlay needs either a trailing-element field in
  that struct (look for `Option<AnyElement>` fields) or a hook where the struct is rendered.
- `0x1000b4f9` (the other `"sidebar-channel"` user) is never called while a server's channel list is shown: not the row render.
- New tool since then: UI slots can paint over Phoenix (`zIndex` = gpui deferred), so once the real
  row (or its parent list item) is found, an overlay keyed by channel id is enough; no name swap.

## 4. Not followed / open

- CallTimer subtitle: `0x8250eb7` is identified (1.3), but its exact output text was not checked live.
- A tick source for a 1 Hz refresh (channel-row voice timer `0xf414773` / `"channel-voice-timer"`).
- `0x69a59d0` (second caller of `0xbdc9bd1`) is also `chat/composer.rs` (`:2644/2681`): a second composer path,
  probably the edit or thread composer. `0x738d5ca` (caller of the `0x670234f` copy `0xd09ff58`) is called from
  `channel-list-view/src/channel_overview.rs` (channel settings editor), so it is not the chat counter.
- `0xf4171f6` (channel tab typing label) as a possible native typing-state reader.

### 3.8 Text rows, solved (Dec 15)

- The generic sidebar item builder `0xffb964e(&item, ...)` takes the row's data by reference:
  `item+0x28` is the name as a SmolStr (inline for short names: tag = length, bytes after it),
  `item+0x40` the accessibility label (`"general (text channel)"`), `item+0x58` the kind (`"Text"`),
  `item+0x70` the channel id. Home's DM list does not come through it (a log of every call shows
  none on Home), so DM list decorators still need another path.
- Cinder (`ui/channel_list.cpp`) writes a SmolStr of the plugin's name (inline up to 23 bytes, else
  tag 25 with a new `Arc<str>`) into `item+0x28` for the call, puts Phoenix's back afterwards and
  drops its own Arc reference (the row keeps a clone). Checked live: `#general` shows the plugin's
  name, cut with "..." at the row's width, and inline `<svg>` icons (TypingIndicator's dots) draw
  there; voice rows still go through `label_new`.
- **Rows are not rebuilt on demand (measured Dec 15).** What was measured, with a log in the item
  builder `0xffb964e` and in the list's row renderer `0xffda330` (the builder's caller, at
  `0xffdad2a`):
  - The builder ran once when the server's list appeared, and not again on hover (the renderer did
    run again then, without calling the builder) or after any of the attempts below.
  - A local `TYPING_START` (injected for Phoenix plus fed to TypingStore) showed Phoenix's own typing
    bar, and TypingStore held the user for 10 s, but the builder never ran after: `requestRedraw()`
    (a 0x405 frame), `App::refresh_windows` (`0x9b8b9f0`) called from a window message or from a text
    paint (the call returned normally both times), or `App::notify` (`0x9b8e350`) on the entity id at
    renderer `self+0x38` (`1:0x3a`).
  - Not known: why. The renderer dispatches on a row kind byte (5 and 6 take different paths) and may
    keep per-row results; `App::notify` with the right row entity may still work. An animated icon
    stays on its first frame for the same reason.
- **Measured again (Dec 16), every row build logged with a backtrace, 6 faked typing cycles:**
  - Voice rows (`label_new` path, built from `0x4056ef1` <- `0x401877b` <- `0x9deb7ad`) are rebuilt
    every 0.3-1 s while the list is open, so their names follow TypingStore within a frame.
  - Text rows (builder `0xffb964e` <- renderer `0xffdad2a` <- `0x8766175` <- `0x9deb7ad`) were built
    once on navigation and not again for TYPING_START in the open or another channel, nor for a
    no-op `CHANNEL_UPDATE` with the channel's own data. Two earlier "rebuilt on typing" sightings
    were unrelated rebuilds. `0x8766175` returns from `call [rip+...]` on a boxed `dyn Fn` (data at
    `rsi+0xb0`, vtable at `rsi+0xb8`, method at vtable+0x28): most likely the list's render_item
    closure inside a view that is only rendered again when notified. That view's entity is the
    notify target still to find.
  - `App::notify` (`0x9b8e350`, `(App*, u32, u32)`: the entity key; the App's per-entity window
    invalidators are the hashmap at `App+0x578`) hooked for a run: ids 3:521 and 3:522 are notified
    every ~32 ms, opening a server notifies ~100 ids at once, and hovering the `#general` text row
    notified nothing else and did not run the builder (so hover does not rebuild text rows either;
    the item builder ran only when the server's list was opened). Parked: the next step is to
    find which entity's render reaches `0x8766175` (e.g. log App::notify ids alongside a backtrace
    of the next text row build after opening a server).
- The tag-25 (Arc) name path is safe: with a 26-byte plugin name, the Arc's strong count was 3 after
  the builder returned (the row took clones), so dropping our own reference is correct.

### 3.9 Linux (2.0.101686, 2.0.101989, 2.0.102170, 2.0.102204)

The same three functions, found by `scanner/src/finders/channels.rs` and hooked by the same code
(`ui/channel_list.cpp`, `ui/channel_click.cpp`). Addresses are 2.0.101989's.

| what | address | arguments (System V) | how it is found |
|---|---|---|---|
| `channel_list_label` | `0xdab422a` | `rdi` out, `rsi` &ElementId, `rdx` ArcInner, `rcx` length | the one function that gets both a `"ch-name"` and a `"cat-name"` id, each stored as `{5, id at +8, 0x18 at +0x10, text at +0x18, length at +0x20}`, and a name whose reference count went up just before the call |
| `channel_list_item` | `0xdb01328` | `rdi` &item, five registers, one word on the stack | names `"sidebar-channel"` and `"APP_CHANNEL_APP_RUNNING"`, without the row buttons' `"ch-chat-ix"` |
| `channel_list_click` | `0xdaf7084` | `rdi` window, `rsi` app, `rdx` row, `rcx` the row's action | the row boxes a closure of 0x30 bytes that has the label's channel id; its vtable's call only reorders the arguments and jumps here |
| `click_dispatch` | `0x14ca9e90` | `rdi` props, `rsi` ClickEvent, `edx` u8, `rcx` window, `r8` app | loads the event's kind among its first instructions, has the app as its fifth argument, and compares the event's count with 2 |

- The label owns the name's Arc afterwards, as on Windows; the item is only borrowed. Item: name `+0x78`, id
  `+0xd8`. Row of a click: id `+0x20`. ClickEvent: kind `+0x2e` (2: not the mouse), count `+0x08`, read from a
  component's handler that takes only the count (`mov esi, 1; cmp byte [rdi + 0x2e], 2; je; mov rsi, [rdi + 8]`).
  All of them are fields of the map, so no list of compared builds is needed for clicks on Linux.
- The click isn't given the event: its fourth argument points to the row's action, a part of the props of Discord's
  clickable element (seen in a debugger on 2.0.102204). Read as an event, every click counted as a hundred, and Enter
  was a click of the mouse. `click_dispatch` gets the event of every such element and calls the action before it
  returns, so Cinder remembers the event there while it runs.
- As in 3.5, voice and stage rows go through the label, and text, announcement and forum rows through the item
  (seen on 2.0.102204 against a pretend Discord).
- Text rows are kept here too: a forced frame draws them as they were built. They are rows of the same lists as the
  members, so `list_rows_outdate` and a redraw build them again (docs/ui-inject-research.md, "Built rows are kept").
  That is the whole window's work, so Cinder asks the plugins first, and only for the rows of the open server.
