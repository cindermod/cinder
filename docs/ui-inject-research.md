# Injecting UI into the message header (static research)

Build: Discord Phoenix 2.0.101321, `sandbox-phx\Discord.exe` (code RVAs equal to the official exe), image base
0x140000000, all addresses are RVAs. Static only: nothing here has run yet. Confidence: **high** = read from
code and cross-checked; **medium** = one inferred link; **guess** = not checked.

## TL;DR

- The message row (`discord-desktop-message-row`, `row_body.rs`) is one 55 KB render function, `0xe464865`. It
  does not build the header with gpui `div()` calls inline. It builds small **closures** (`Rc<dyn Fn>`), each
  with its own vtable in .rdata, and wraps each one in a **keyed, cached sub-element** (key = a prefix plus the
  message id, e.g. `"message-time-{id}"`, `"username-badges-{id}"`). When the cached element renders, it calls the
  closure body, which **is** plain gpui Div code (div / flex / items_center / child / `div_into_any`) returning an
  `AnyElement` (0x20 bytes) through an out pointer. (high)
- So the hook points are the **closure bodies**. Each has exactly one caller (a `call_once` shim in its vtable)
  and a fixed signature `AnyElement* body(AnyElement* out, Env* env, Window* w, App* cx)`. A MinHook on the body,
  then wrapping `*out` in `div().flex().items_center().child(orig).child("label")`, needs **only builders already
  in `kFns`** (`native_page.cpp`). (high for the shape; the visual result needs a live run)
- **Best first hook: `message_time_body` `0xc025e40`**, the header timestamp. Its closure is built on the
  fresh-build path of the row with no badge-style gate in sight (medium: the branches above it were not read),
  so it needs no patch. Its env holds a u64 that is very likely the **message id** (`env+0xc0`, medium-high) and
  the **timestamp text** (`env+0xa0`, high). Two ways in, both small:
  - **A1, text only:** for the duration of the original call, swap the timestamp SmolStr for our own text
    (`"12:34 · 120ms"`). It keeps the stock style, builds no element and has the lowest risk.
  - **A2, extra element:** post-call wrap of `*out` with a text child (or any `kFns` element).
- **Semantically right slot for decorations (PlatformIndicators, UserVoiceShow, crowns): `username_badges_body`
  `0xc026b10`**, the row of badges right after the author name. It is the same kind of hook, but the row
  only builds its closure when the author already has a badge (role icon, tag, ...). Making it always present
  takes one 6-byte NOP at `0xe46f937`. (high for the gate, medium for side effects)
- Author id is **not** read from Phoenix memory in this plan. The hook gives the message id, and Cinder already
  sees every message as gateway JSON (`gateway_peek`), so a small `message id -> {author, channel, nonce,
  timestamp}` cache answers what plugins need. (Phoenix's own author field offset is an open question.)
- Secondary surfaces (composer buttons, channel list, member list) were only mapped (section 6). The composer
  serves the most plugins (8), but its buttons need click handlers, which are harder. The header
  (3 to 4 plugins) and member list (3) only need display content. The channel list serves 1 (TypingIndicator).

## 1. How the message row is built

| what | RVA | notes |
|---|---|---|
| row render (row_body.rs, lines 518..3054) | `0xe464865` | size 0xd7b1, 1 caller. Builds the header struct and every closure. |
| header body node builder (markup parts, "-tag-", "-profile-tag-", "welcome-cta-") | `0xe45b580` | closure vtable `0x164e7560`, env 0x1a8; this is the message content, not the header line |
| time node builder | `0xe45a470` | closure vtable `0x164e7410` (shim `0xe462c10`), env 0xc8. Builds a node with key `"message-time-{id}"` (inline SmolStr `0x164e6718`) holding the cached gpui element `"game-time-{id}"` |
| badges node builder | `0xe45b190` | closure vtable `0x164e74e0` (shim `0xe462cf0`), env 0x78. Key `"username-badges-{id}"` (inline SmolStr `0x164e67d0`) |
| cached sub-element ctor (time) | `0xc0143bc` | boxes the 0xd0-byte env into `Rc`, vtable `0x15cb1618`, calls `0xa12d567` |
| cached sub-element ctor (badges) | `0xc0144ee` | boxes the 0x78-byte env, vtable `0x15cb1648`, calls `0xa12d567` |
| keyed cached element | `0xa12d567` | 54 callers; `(out, &SmolStr key, Rc env, vtable, [rsp+0x20] 0xe0-byte block)`. Matches `vendor/gpui-pre/src/view/discord_cached.rs` and `ViewElement<row_body::Lowered>` strings (medium) |

Two element systems are mixed here:

- The **outer tree** (the time node builder and the content builder) uses a persistent node API. A builder
  returns an `Rc` handle in `rax`; methods take and return that handle (`0x226ae10` -> `0x86548b0` new node,
  `0x8b0ac10` = `Rc::make_mut`, `0x6f0ffe(handle, &prop, apply_fn)` pushes a 0x20-byte tagged property,
  `0x8197bb1(handle, &child)` adds a child). Cinder does not have builders for this API yet. **Avoid it.** (medium)
- The **cached closure bodies** are classic gpui: `div()` `0x9df0510`, `Div` 0x88 bytes, `AnyElement` 0x20 bytes,
  ending with `div_into_any` (`0x9e16ca0` is a `jmp 0x9cd5020`). This is the API `native_page.cpp` already drives.
  (high)

The header struct in `0xe464865` keeps the closures as `Option<Rc<dyn Fn>>` pairs: badges at `[rbp+0x4450]`,
time at `[rbp+0x41f8]`, then copied to `[rbp+0x4548]` / `[rbp+0x4558]`. A second path (`0xe46ee25`) reuses closures
already built (row cache), so **closure bodies run when the cached element re-renders, not every frame**. (medium)

## 2. Candidate A: header timestamp, `message_time_body` `0xc025e40` (recommended first)

- Size 0x6a2, 1 caller (`call_once` shim `0xc029c50`), vtable `0x15cb1618` = {drop `0xc00a5e0`, size 0xd0,
  align 8, call_once `0xc029c50`, call `0xc025e40`, call_mut `0xc025e40`}.
- Signature (Win64): `AnyElement* (AnyElement* out /*rcx*/, Env* env /*rdx*/, Window* w /*r8*/, App* cx /*r9*/)`,
  returns `out`. r8 and r9 are passed through to the tooltip/hover helpers (`0x791a5b6(.., r8=w, r9=cx)`). (high)
- What it builds: `div()` (row_body.rs) `.id("game-time"+id)` -> text style chain (`0xc01b1de`, `0x9a69230`,
  `0xc046d5f`, `0x9648400(0xd)`, `0xc01b235`, `0x94d8c80(env.font_size)`), a second `div()` with
  **`.child(SharedString env+0xa0)` = the visible timestamp text** (`0x9d6a600`), then into `AnyElement`
  (`0x84c11bf`). (high) Only when the Option at `env+0x80/+0x88` is not None (`!= -1`), it also adds a tooltip keyed
  `"game-time-button"`/`"game-message-tip("` + id; that path clones `env+0xa0` a second time (`0xc026090`,
  probably tooltip or accessibility text). (medium)
- Why the A2 wrap is type-safe: both closure bodies go through the same `dyn Fn` slot of the keyed cached element
  `0xa12d567`, and both end by writing a 0x20-byte `AnyElement` into `out` (the badges body via `div_into_any`).
  So `*out` can be moved into a new Div and replaced by that Div's `AnyElement`. (high)

Env (0xd0 bytes, the closure captures; filled in `0xe45a470`):

| off | type | meaning | conf. |
|---|---|---|---|
| +0x38 | enum {tag u64, ptr} | theme/metrics source; tag picks +0x10 or +0x70 then +0xad0/+0x2a8 (a u32 read) | medium |
| +0x68, +0x80/+0x88 | SmolStr, ... | cloned into the tooltip (probably the long date text) | guess |
| **+0xa0** | **SmolStr (24 B)** | **timestamp text shown** | high |
| **+0xb8** | `Rc<Message>` | RcBox ptr; data at +0x10; **message id at +0x1f8** of the RcBox | medium-high |
| **+0xc0** | **u64** | **message id** (same value, used for the element keys, formatted as a decimal u64 through a newtype Display `0xa0580c0`) | medium-high |
| +0xc8 | f32 | font size / scale | medium |
| +0xcc | u8 | variant flag (picks text style and metric offsets; probably header vs hover-gutter time) | guess |

### A1. Text only (lowest risk)

```cpp
// MinHook on 0xc025e40. UI thread only.
void* __fastcall hk_time(void* out, uint8_t* env, void* w, void* cx) {
    uint64_t id = *(uint64_t*)(env + 0xc0);
    std::string extra = header_suffix_for(id);              // plugins; "" = nothing
    if (extra.empty()) return o_time(out, env, w, cx);
    uint8_t saved[24]; memcpy(saved, env + 0xa0, 24);
    std::string text = smolstr_to_string(saved) + extra;     // tags: <=23 inline, 24 static, 25 Arc (+16)
    SStr s = sstr(intern(text));                            // tag 0x18: &'static str, never freed by Phoenix
    memcpy(env + 0xa0, &s, 24);
    void* r = o_time(out, env, w, cx);                      // the body clones env+0xa0 (0x1afc6), never moves it
    memcpy(env + 0xa0, saved, 24);
    return r;
}
```

This is enough for MessageLatency ("12:34 PM · 2.1s") and for a first visible proof. The text inherits the stock
timestamp style. If the original panics, the swap is not restored: the env then holds our static str (never
freed) and the original Arc leaks. Benign.

### A2. Extra element (needed for icons, colours, tooltips)

```cpp
void* __fastcall hk_time(void* out, uint8_t* env, void* w, void* cx) {
    o_time(out, env, w, cx);
    std::string label = header_label_for(*(uint64_t*)(env + 0xc0));
    if (label.empty()) return out;
    DivBuf a, b; AnyBuf orig; memcpy(orig.b, out, kAny);
    fn<DivNew>(F_DIV)(a.b, &kLoc);
    fn<DivMap>(F_FLEX)(b.b, a.b);
    fn<DivMap>(F_ITEMS_CENTER)(a.b, b.b);
    fn<DivGap>(F_GAP)(b.b, a.b, fn<Spacing>(F_SPACING)(4));  // token value to check live
    fn<DivChild>(F_CHILD_ANY)(a.b, b.b, orig.b);             // moves the original element in
    SStr s = sstr(intern(label));
    fn<DivChild>(F_CHILD_STR)(b.b, a.b, &s);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(out, b.b);
    return out;
}
```

The new outer div is unstyled, so the label gets the inherited text style of the header line (verify), not the
timestamp's muted style. Copy the timestamp's text-style calls later if needed.

## 3. Candidate B: author badges row, `username_badges_body` `0xc026b10`

- Size 0xb4c, 1 caller (`call_once` shim `0xc029cb0`), vtable `0x15cb1648` = {drop `0xc00a700`, size 0x78, align 8,
  call_once `0xc029cb0`, call/call_mut `0xc026b10`}. (high)
- Signature: `AnyElement* (AnyElement* out, Env* env, Window* w /*unused*/, App* cx /*r9, saved at [rbp+0x778]*/)`.
- Body: `div()` (row_body.rs:2443) `.flex().items_center()` (`0x9e16740`, `0x9a68ea0`), then five
  `Div::child::<Option<AnyElement>>` (`0x9a435f0`, 1623 callers; `Option` = 0x20 bytes, first qword 0 = None), then
  `div_into_any` into `out`. The children, in order (header.rs lines 407..668):

| # | gate | builder | what | conf. |
|---|---|---|---|---|
| 1 | `env+0x70 == 1` | `0xc012c52` (1 caller) | first badge (probably the APP/BOT/system tag) | guess |
| 2 | `env+0x71 == 1` | `0xc014716("author-role-icon", id)` + `0xc018d0d` (image) | role icon | high |
| 3 | `env+0x72 == 1` | `0xe480137` (1 caller, leaderboard_badge.rs) | leaderboard badge | medium |
| 4 | `env+0x73 == 1` | `0xf74253b` (1 caller) | another badge | guess |
| 5 | `dword env+0x38 == 1` | **indirect** `[[env+0x60]+0x210](out, &env+0x48, &msg, env, cx)` | cross-crate hook slot (another crate fills a fn table; may be where `voice_badge.rs` or `reported.rs` plug in) | medium |

Env (0x78 bytes, filled at `0xe46f95d..0xe46f9c9`): +0x00..0x38 clone of the row view's header (via `0x1c1360`),
+0x38 u64 (gate of child 5), +0x40 u64, +0x48 0x20-byte handle (`dyn` row context: +0x08 data, +0x10 vtable,
+0x18 = fn table with slots at +0x1c0, +0x1c8, +0x1d0, +0x1e0, +0x1f8, +0x210), **+0x68 `Rc<Message>` (message id
at RcBox+0x1f8)**, +0x70..0x73 the four bool gates. (high for +0x68/+0x70..73, medium for the rest)

### The gate

The badges closure is made when the message has a role icon, or one of the four other flags is set ([rbp+0x47a0],
[rbp+0x45f0], [rbp+0x4640], or rdi other than 2). Otherwise the `jne` at `0xe46f937` skips it (None).

Patch: `0xe46f937` -> six `nop`s (or hook-time `VirtualProtect` write). With every gate false the closure
builds an empty `flex` row. The code after the gate only recomputes `[rbp+0x47a0]` to the same value it had
(checked by hand). Risk: if the header line uses `gap`, an empty child may add one gap of space; then also patch
the hook to return the wrapped element only when a plugin has something to show (the empty row still exists).

### Hook

Same as A2, with the message id at `*(uint64_t*)(*(uint8_t**)(env + 0x68) + 0x1f8)`. Alternatively write into the
row before `into_any`, but the post-call wrap avoids mid-function hooks.

The child-5 slot (`[[env+0x48+0x18]+0x210]`) is a cleaner way in if we find who fills that table: replace the fn
pointer and return `Some(our AnyElement)`. It runs only when `env+0x38 == 1`, though. Not followed up.

## 4. Knowing which message is rendered

- Message id: A `env+0xc0` (u64) or `[env+0xb8]+0x1f8`; B `[env+0x68]+0x1f8`. Both read the same `Rc<...>` type
  (RcBox: strong +0, weak +8, data +0x10, field at data+0x1e8). (high that it is the same u64 in both)
  That this u64 is the Discord **snowflake** is medium-high: it is printed as a plain decimal u64 into the
  per-message element keys, while other keys in the content builder use a different formatter (`0x9c18390`, a
  pair of u32, i.e. an entity/slot key). **First live step: log it and compare with a known message id.** If it
  is a row key instead, the gateway-cache lookup below needs another source of the snowflake.
- Author, channel, nonce, timestamp: take them from Cinder's side. `gateway_peek` already sees MESSAGE_CREATE /
  MESSAGE_UPDATE and the READY/history JSON, and `rest_request` sees REST history. A bounded
  `id -> {author_id, channel_id, guild_id, nonce, timestamp, edited}` LRU in vpcore, read by the hook, covers
  PlatformIndicators, UserVoiceShow and MessageLatency. MessageLatency needs `nonce`, which only gateway
  MESSAGE_CREATE events carry (not REST history), so only messages received live get a latency, as in Vencord.
  Messages from a REST call Cinder did not see show nothing.
- Phoenix's own author field inside `Message` was **not** found statically (open question). Candidates: the
  `"{}-{}avatar"` key in `0xc018d0d`, and the `0xf747230(env+0x48)` accessor results (`+0x118`, `+0x128`).

## 5. Locators (for phxpatch)

| symbol | anchor | shape check |
|---|---|---|
| `msg_time_body` | only function referencing `"game-time-button"` (and `"game-message-tip("`) | first call `div()`, ends with `call 0x84c11bf`-like into-any; `mov r9,[rdx+0xc0]` before the `"game-time"` key call gives the id offset |
| `msg_badges_body` | only function referencing `"author-role-icon"` | starts `div(); flex; items_center`; five calls to the same `child<Option>`; `cmp byte [r14+0x70..0x73], 1` gates |
| `msg_badges_gate` | in the function that references inline SmolStr `\x10username-badges-` (badges builder), find its vtable (`ptr_refs`), then the `lea` of that vtable in the row render; the gate is the last `jne` before it, after `cmp al, 1` | `0f 85` rel32 jumping past the `lea` |
| `msg_row_render` | function referencing inline SmolStr `\x09chat-row-` and `\x10reported-footer-` | size > 0x8000 |

The `call_once` shims and vtables can be re-found from the body: `ptr_refs(body)` gives vtable+0x20/+0x28.

## 6. Secondary candidates (mapped only, low confidence)

| surface | entry points found | notes |
|---|---|---|
| Composer buttons | `discord-desktop-chat/src/chat/composer_slots.rs` (`0x6d3281c`, `0x6ec5810`, ...), `composer_buttons.rs` `0x6984930` (send button). Other crates register buttons into slots: expressions `0x3507e60` (GIF), `0x3508a20` (emoji/sticker), `0x3509810` (sticker); premium `composer_gift_button.rs`; apps `composer_apps_button.rs` | Slot registry, so the same hook-table pattern as settings pages. Buttons need on-click closures (donor + vtable swap, as in `context_menu.cpp`). |
| Channel list | `discord-desktop-workspace/src/channel_list_hooks.rs` (`0x22ab1ca`, `0x6fdfdb0`, `0x70d81f6`, `0xff963b9`), `discord-desktop-kit/src/channel_list_parts.rs` `0xd546fec` | A hooks file again, so there may be a fn table. Not followed. |
| Member list | `discord-desktop-channel-members/src/mana_member_list.rs` (`0x1060c9aa` size 0x1890, `0x10611e69`, `0x1060edf2`, ...) | The row builder is probably `0x1060c9aa` (lines 601..732). Not followed. |

## 7. Which slot serves the most Vencord plugins

Counted over a sample of Vencord's `src/plugins`.

Method: an API-name grep (`ChatBarButton`, `addMessageDecoration`, ...) plus the UI_INJECT rows of
`docs/vencord-triage.md` that are in the sample, so direct-patch plugins count too.

| slot (Vencord API) | plugins that use it | count |
|---|---|---|
| Composer (`ChatBarButton` + composer patches) | AddAttachments, PreviewMessage, SendTimestamps, SilentMessageToggle, SilentTyping, Translate (buttons); CharacterCounter, BetterUploadButton (composer UI) | 8 |
| Channel list item | TypingIndicator (typing dots on channel rows) | 1 |
| Reply preview (above a reply) | ReplyTimestamp. Neither A nor B serves it: it needs the reply-preview builder (not mapped) | 1 |
| Message hover bar (`MessagePopover`) | AddAttachments, MessageLogger, Translate, ViewRaw (QuickMention and HideAttachments are not counted) | 4 (Cinder already covers these via the context menu) |
| **Message header** (`MessageDecorations` + header patches) | PlatformIndicators, UserVoiceShow (decorations after the name), MessageLatency (patch on the header, `showCommunicationDisabledStyles`) | 3 (+ ShowMeYourName, not counted) |
| Member list (`MemberListDecorators` + crown patch) | PlatformIndicators, UserVoiceShow, ForceOwnerCrown (`GUILD_OWNER` patch) | 3 |
| Message accessories (below content) | Translate | 1 |

Other UI_INJECT plugins in the sample need surfaces not covered here (SpotifyControls and CallTimer near the
account panel, ServerListIndicators, ShowHiddenThings, TypingTweaks, profile popouts).

The composer serves the most plugins (8), but most of them need interactive widgets (click handlers per button).
CharacterCounter is display-only and would be the composer's first. The header serves 3 or 4 with display-only
content, and every one of them can be drawn with a text child, so it is the right first target. Candidate A covers MessageLatency (and proves the mechanism). Candidate B covers PlatformIndicators and
UserVoiceShow. The member list is the natural third target (same 2 plugins plus the crown).

## 8. Risks

- **Caching:** bodies run only when the cached element (`"game-time-{id}"`, `"username-badges-{id}"`) re-renders.
  When plugin data changes (presence, voice state), the label stays stale until Phoenix re-renders that row. A
  plugin-driven refresh needs a way to invalidate the cache (open; `native_page_request_redraw` probably
  repaints without rebuilding cached rows).
- **Variant flag `env+0xcc`** (A): the same body may draw the hover time in the gutter of grouped messages. Read
  the flag and skip the non-header variant once verified live.
- **Layout:** a wrapped element is one level deeper. Baseline alignment, truncation of long names, and the
  header's `gap` can shift a few pixels.
- **Other surfaces:** search results, pins, inbox and reply previews may use other builders (`"message-time-"` is
  also referenced by `0x6b67c18` and `0x6b6c75e` elsewhere). The hook covers the main chat only.
- **Ownership:** `child_any` moves the original `AnyElement` out of `*out`; never drop or reuse the old bytes.
  The `SStr` tag 0x18 (`&'static str`) rule from `native_page.cpp` applies: intern every label.
- Builds: all anchors are strings plus shape checks. Offsets (`+0xc0`, `+0x68`, `+0x1f8`) must be re-derived by
  the locator from the instructions, not hard-coded.

## 9. Open questions (not settled statically)

- **Header container:** the consumer of the header struct (`[rbp+0x4548]` badges / `[rbp+0x4558]` time) and the
  author-name builder were not found. "Badges right after the author name" and the name, badges, time order come
  from Discord's layout and the key names, not from code. (guess)
- **Coverage:** the branches that dominate the time closure build (`0xe46f8e9`) and the other writers of the two
  slots (`0xe46ee25` cached path, `0xe4708d6`, `0xe4709c2`, `0xe471044`) were not read. Some header kinds (system
  messages, compact mode, replies, threads) may build the time element elsewhere. The badges gate NOP at
  `0xe46f937` only affects the fresh-build path; a row taken from the cache keeps whatever it had.
- **Message id identity** (section 4) and **Phoenix's author field** (not found).
- **Cache invalidation** when plugin data changes (section 8).
- **Who fills the `+0x210` slot** of the row-context fn table used by badge child 5.

## 10. Verify live (in this order)

1. MinHook `0xc025e40`, log `(id, text at env+0xa0, flag env+0xcc)` for the first ~20 calls: confirms the
   signature, the id, and which flag value is the header.
2. A1 text swap: does " · test" appear after the timestamp of every header? Does hover-gutter time change too?
3. A2 wrap: is the label visible, aligned and styled acceptably? Does it survive scrolling and window resize?
4. When do bodies re-run (scroll a row out and back, edit a message, switch channel)? Find an invalidation path.
5. B: hook `0xc026b10`, log calls with and without the gate patch; check the empty-row spacing with the patch.
6. Author id: compare the gateway cache lookup against the message rendered (DMs and a guild).

## 11. Above the message text: `message-top:<id>` (runtime/ui/message_top.cpp)

Elements between the author header and the message text, at the text's inset (MessageLogger's edit history,
where Vencord draws it). Added later than the sections above; static work on 2.0.101321 and 2.0.101652, **not
run live yet**.

**Why not a returned-element slot.** The message *content* (header, text, embeds, reactions) is not built from
returned gpui elements. The MessageContent component (render `0x6d6e650`, props built by `0x6a41fc0` /
`0x6d6cc20`, `Rc<dyn Any>` with TypeId dispatch in `0x690c8d9`) builds a tree with Phoenix's **node API**: node
handles in rax, `new_node()` (`0x226ae10` -> `0x9202620`, an `Rc` of 0x110 bytes), `add_child(node, child)`
`0x8197b8c`, `add_opt_child` `0x75eb3e4`, style setters node -> node. A `Site`/`decorate` wrap cannot reach inside.

**The text builder.** `0x6d6e650` -> `0x6c54824` (the message body; the only function using the string
"age-verification-retry") -> thunk `0x6bb20b4` -> **`msg_text_build` `0x6baa7f2`** (`0x6fdcfb6` on 2.0.101652,
called directly there): `node fn(node parent, Env* env)`. `parent` is the content column, already holding the
header (`0x6bb230e` -> `0x6bac96d`, "message-header-"); the function builds the markdown text (`0x74ee518`),
keys it `"message-content-{id}"` (props+0x198), adds it to `parent`, then the optional slot after it, and
returns `parent`. `env+8` is MessageContentProps; the message id is props+0x1f8 on both builds (`mov rdx,
[r15 + 0x1f8]` at `0x6baaa56` / `0x6fdd27c`, the fields.py anchor `content_props_message_id`). A child added to
`parent` *before* calling the original lands between the header and the text. Both calls of `0x6c54824` in
`0x6d6e650` (`0x6d709cd`, `0x6d70a7f`: two branches, probably with and without the header) go through it, so it
should hold for grouped messages too (not checked which branch is which).

**The element: a keyed element whose closure is ours.** The reaction bar (`0x69517e4`, key "reaction-bar-",
`0x6952200`-`0x6952301`) shows how a gpui element becomes a node child:

    node = new_node(); box = alloc(8, 8); *box = node; block = {5, box}   // placeholder: a boxed node
    keyed_element(&out, &key String, Rc<env>, closure vtable, &block)       // 0xa12d567 (0x7ff6e1b)
    add_cached(parent, &out)                                                // 0x8197bb1 (0x8ce1da0): child tag 0xa

- The key is a Rust `String {cap, ptr, len}` the callee converts to a SmolStr and frees (`0x18425`, `0x7360`).
- The env is an `Rc<dyn Fn(&mut Window, &mut App) -> AnyElement>`: the callee keeps the RcBox pointer; its
  vtable is `{drop, size, align, call_once, call_mut, call}` and the body is
  `AnyElement* body(out, &env, window, cx)` (`0x6c537d0`, `0x7087700` on 2.0.101652), returning an element made
  by the same `into_any` family as `ui_div_into_any`.
- Sizes differ per build: the block is 0xe0 / 0xf8 bytes, the element 0x148 / 0x160. On 2.0.101989, 2.0.102086
  and 2.0.102113 they are 0x100 and 0x168. The runtime uses zeroed 0x200 / 0x400 buffers and writes only
  `{5, box}`; the patcher reads both sizes and leaves the node API out when they do not fit (`_node_sizes`). Tag 5 takes the box and frees it with (8, 8) on both builds
  (`0x819c827`, `0x8ce730d`).

Cinder's closure (`{u64 message id}`, RcBox 0x18 bytes from Phoenix's allocator, a no-op drop) builds the slot
`message-top:<id>` with `native_tree_build` each time Phoenix calls it, or an empty column when the slot is
empty, under `__try`; it must always leave an element in `out`.

**When the child is added.** Only while plugins want it (the slot `message-top`, set by MessageAccessories while
an accessory has `{ top: true }`) and for a message whose slot is set or that MessageLogger has edits of
(`msglog_menu_state(id).edited`: an edit is logged from the gateway before Phoenix redraws the message, the slot
comes from the JS thread a moment later). The JS side keeps such accessories under the message until the
closure has drawn once (`__native.messageTopSlot()`); a fault (building the tree, adding the element, or 64 ids
that are not snowflakes with no good one) turns it off and back to under-the-message.

**On 2.0.101989 and later** the text builder is no longer called by the function with "age-verification-retry".
It is found by itself (`_message_text`): `0x7e68cfc` on 2.0.101989, `0x7f260ea` on 2.0.102086, `0x7e59163` on
2.0.102113. It still takes four arguments and nothing from the stack, and the message id is still at props+0x1f8.
Its env is two words longer and is copied with `rep movsq` instead of 16 bytes at a time; env+8 is the props as
before. Not yet seen live on Windows.

**Locators** (`patcher/phxpatch.py`, optional symbols; each is one hit on 2.0.101321 and 2.0.101652):

| symbol | 2.0.101321 | 2.0.101652 | anchor |
|---|---|---|---|
| `msg_text_build` | 0x6baa7f2 | 0x6fdcfb6 | the one callee (or callee of a thunk) of the "age-verification-retry" function that holds the immediate 0x41b0000041800000 (font sizes 16 and 22) |
| `ui_node_new_node` | 0x226ae10 | 0x7d1d5e0 | reaction bar (smol "reaction-bar-", 1 function): the call whose result is stored into the placeholder box |
| `ui_node_keyed_element` | 0xa12d567 | 0x7ff6e1b | the reaction bar wrapper (first call after `mov qword ptr [r], 5`): its one call preceded by `lea r9, [rip + vtable]` |
| `ui_node_add_cached` | 0x8197bb1 | 0x8ce1da0 | the call after the wrapper |
| `content_props_message_id` (field) | 0x1f8 | 0x1f8 | fields.py window in `msg_text_build` |

**Verify live** (not done: needs a logged-in Phoenix):
1. The log line `message top: drawn above message <id>`, then an edited message: old versions dimmed above the
   text, under the name, at the text's left edge; Phoenix's own "(edited)" still at the end of the current text.
2. An edit arriving while the channel is open: the history appears without scrolling or hovering (does the
   content component re-run on redraw, or is it memoized until its props change?).
3. Grouped messages (no header), compact mode, replies, messages with embeds or attachments only.
4. No gap or shift on messages without history; MessageLogger off leaves no trace (the `message-top` slot gone).
5. Turning `inlineEdits` off with an edited message on screen: the element stays (empty) until the next redraw
   of that message; check that an empty column adds no visible gap.

## 12. Which channel is open (runtime/platform/linux/open_channel.cpp)

The chat pane knows its channel, but a forum, a channel you can't see into and Friends have no chat pane. Phoenix keeps
where you are in a key-value store in its database, to open there again. The function that records an opened channel
(0x17dc6850 on 2.0.101989) writes "selected_channel" there: the id in digits, for a page without a channel something
longer with the page's name, and nothing (None) when no channel is open. `kv_store_set` is that store's set, 0x19bcda74:
28 calls, all for things that change when you do something. Threads and posts opened beside a channel are not written
there, so the open channel stays the one they belong to. Both chat panes report their channel then, in turns, each time
they are drawn; without the record the selection would go back and forth with them.

## 13. The server list's heights (runtime/platform/linux/rail_heights.cpp)

The server list is a gpui list in RailView, and its items keep the height they were first measured with. Phoenix has the
list measure again only when it changes something itself: servers come and go, or the density setting changes (the
function that names "rail-measured-density" calls `ListState::remeasure`). The slot below the Home button is Cinder's:
when it was set after the first drawing, the Home item kept its height without it, and the text lay over the first
server's icon. That needs a start where the list is drawn from Discord's cache before the plugins run, and where the
login then changes nothing in it, so it did not show at every start.

`rail_render` (RailView's render, before the list measures) compares the slot with the one the heights are from, and
calls `rail_remeasure` on the list at `rail_list` when it is another. Nothing is measured again otherwise.

A change of the slot has to notify the RailView: gpui draws the view again as it was when only a whole frame is forced, so
a new text showed up with the next hover over the list or the next thing that Discord changed there. Its id is in the
`Context` that `rail_render` gets, after the App pointer.

| | 2.0.101686 | 2.0.101989 |
|---|---|---|
| rail_render | 0xc879545 | 0xca82a37 |
| rail_remeasure | 0x14dd9030 | 0x15535d10 |
| rail_list | 0x370 | 0x370 |

## 14. Names and times on Linux (scanner/src/finders/names.rs)

The functions of `ui/message_header.cpp`, `ui/member_row.cpp` and `ui/dm_row.cpp` are in Linux Phoenix as well, in the
System V calling convention, with the same structs. Read on 2.0.101686 and 2.0.101989; 2.0.102170 and
2.0.102204 have the same functions at other addresses. Drawn by 2.0.101989 and 2.0.102204 against a pretend Discord, not with the real one yet.

| symbol | 2.0.101686 | 2.0.101989 | anchor |
|---|---|---|---|
| `header_time_build` | 0xe7b217e | 0xe71438b | "message-time-text" (2 functions): the one with more words on the stack (13) |
| `header_author_name` | 0xe7b0319 | 0xe712526 | the one function that both of those call and nobody else does |
| `member_row_a` | 0xd973a6e | 0xda7bc0a | "member-row", name at props+0x240, user +0x270, crown +0x29e: under `hosted_row.rs` |
| `member_row_b` | 0xd976924 | 0xda7ebb6 | the same: under `mana_member_list.rs` |
| `member_row_c` | 0x1105727f | 0x11440376 | the same: the third one |
| `dm_row_render` | 0xbab790f | 0xbe53495 | "dm-wave-sending" and "CLOSE_DM" |

- **Time builder:** 19 arguments, no floats, a node in rax. The 10th points to a `String` and the 17th to a SmolStr; it
  moves 24 bytes out of each and frees them, also when it unwinds. So both can be swapped before the call.
- **Compact view:** the other "message-time-text" function (0xe7134d2) gives the time one of three fixed widths
  (by "AM"/"PM", else by whether it has six letters), so longer text would run into the name.
  It is left alone; it calls the same name producer, so names and colours do change there.
- **Name producer:** 10 arguments: the message id, an `Arc<str>` it takes over, and in the 4th a pointer to
  `{u8 set; f32 h, s, l, a at +4}`, read once. The finder follows both callers from their entry to the call: each passes on
  its own 1st, 3rd, 4th and 5th argument.
- **Member rows:** five arguments, the props second. All three builders take the name over, and all callers build the props on
  their own stack for each row they build, with a new SmolStr. So replacing the name in the props is right; putting the old one
  back, or dropping Cinder's after the call, would free it twice. A fourth function (the role popout's rows) has other offsets and is left out.
- **DM rows:** `render(out, &view, &mut row, &mut Window, &mut Context)`. The list clones the row whenever it builds one and the render
  owns the clone: it drops it when it unwinds, the name's Arc first. The name is an `Arc<str>` at row+0x48 and the channel's id is
  at row+0x58, where the row's key ("dm", id) is made from. Both offsets come from the scan.
- **Built rows are kept.** Discord's lists (leyline's `ListRow`) build a row when it appears and when Discord has news for it.
  Whatever is redrawn, by a forced frame or `App::refresh_windows`, the kept row is drawn again as it is. It is reused only
  while everything it was built for is the same: the row's version, the list, the style, the width and a counter of the UI
  thread (2.0.101989: read by 0x16261e40, compared at 0x14c7ab40's rows). Phoenix's own "app-wide redraw" (0x16261e80, after a
  new theme or text size) adds one to that counter and then calls `App::refresh_windows`. `list_rows_outdate` (0x16261e50,
  2.0.101686 0x15ab2cc0, 2.0.102204 0x1626b7e0) is the function that only adds the one: no arguments, one thread-local.
  `native_page_request_rebuild` calls both between two frames, so every row on screen is built again in the next one.
- **When Cinder asks for that:** a plugin that shows something at names starts or stops; a row was built while JavaScript was
  busy; and what a plugin says for one of the last 300 (rows, texts after the time, authors' names) is no longer what it got.
  The last at most once a second and only when an answer really changed, as it draws the whole window (`cinder.js`
  `rowsChanged`, `namesMissed`). So a presence of somebody nobody sees costs the question and no drawing. A presence also
  makes Discord build that member's row at once, so the answer kept for them goes as soon as the stores have it
  (`__native.nameTextOld`).
- **Groups:** `MemberListView` also draws a group DM's members, with the servers' row builders and no guild id
  (the `Option<u64>` at +0x00 is `None`). Builder c belongs to another list of a group's members.
