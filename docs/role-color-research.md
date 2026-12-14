# RoleColorEverywhere for Cinder (static research)

Build: Discord Phoenix 2.0.101321, `sandbox-phx\Discord.exe`, image base 0x140000000, all addresses are RVAs.
Static only. Confidence: **high** = read from code, cross-checked; **medium** = one inferred link; **guess** = unchecked.
Sunbird (EUPL) gave facts only, no code: **[Sunbird, verified]** tags. Scratch: `C:\Users\inimi\AppData\Local\Temp\claude\s\616033715693\scratchpad\rolecolor\`.

Target (Vencord `roleColorEverywhere`): role colour on (1) user mentions in message text, (2) member list section
headers, (3) voice users in the channel list, (4) reactors list, (5) poll results, (6) message text in the author's
colour (mixed with the default text colour at a "saturation" percentage).

## TL;DR

- **There is one central "colour for user in guild" function: `member_color` `0xc5f3300`** (43 callers).
  `(State* s /*rcx*/, u64 guild_id /*rdx*/, u64 user_id /*r8*/) -> Option<u32 0xRRGGBB>` returned in **RAX (tag 0/1)
  and EDX (rgb)** (Rust ABI, not MSVC-returnable). It wraps `member_color_role` `0xc5f2c70` (returns `const Role*` or
  null; colour = `u32 [role+0x84]`). (high)
- The u32 becomes an `Option<Hsla>` in **`role_rgb_to_hsla` `0x80735c4`** `(OptionHsla* out, u32 tag, u32 rgb, Ctx* c)`
  (25 callers, normal Win64), which calls `0x8204848`: None when tag != 1, rgb == 0, or a ctx flag is set; else
  `0x82043d4(out+4, ctx, rgb)` (rgb -> Hsla, likely with a light-theme / accessibility adjustment). (high for the
  flow; medium for what the flag and the adjustment are)
- **Natively role-coloured in Phoenix** (they call `member_color`): message header author name, reply bar
  ("replying to"), member list rows, thread "started by", forum post author, pins, notifications inbox, mod view,
  reported-message header, autocomplete. **Not role-coloured** (no path to `member_color`): voice users in the
  sidebar, reactors list, user mention pills in message text, plain message text, member list section headers; poll
  voters likely too (rows not found). Basis: no caller of `0xc5f3300`/`0x80735c4`/`0x82045ba` sits in `voice`, `expressions` or
  `poll_voters` source files, and the voice/reactor/header builders call none of them directly. (medium)
- So `member_color` is the hook for **overriding** colours (Vencord `editUsers`-style custom colours): one tiny asm
  detour covers every native site. For the six RoleColorEverywhere features Cinder must **call** the lookup at sites
  Phoenix leaves uncoloured. `0xc5f2c70` is the C++-friendly entry (plain pointer return). The `State*` can be
  captured from any `member_color` call (rcx).
- Apply-a-colour builders: `node_text_color` `0x81d81cb` (node tree) and `Div::text_color` `0x9a42590` (gpui). (high)

## 1. Colour primitives

| what | RVA | signature (Win64) | head (16 bytes) | conf. |
|---|---|---|---|---|
| `rgba(u32 0xRRGGBBAA) -> Rgba` | `0x9de89e0` | `Rgba* (Rgba* out, u32)` (bswap, /255) | `48 89 c8 0f ca 66 0f 6e c2 66 0f ef c9 66 0f 60` | high |
| `Hsla::from(rgba(u32))` | `0xd907623` | `Hsla* (Hsla* out, u32 rgba)`, 2621 callers | `56 57 48 83 ec 78 44 0f 29 4c 24 60 44 0f 29 44` | high |
| `Div::text_color(Hsla)` | `0x9a42590` | `Div* (Div* out, Div* in, const Hsla*)`, moves 0x88-byte Div | `55 56 57 48 83 ec 30 48 8d 6c 24 30 48 c7 45 f8` | high |
| `Div::text_color(u32 rgba)` | `0x9648280` | `Div* (Div* out, Div* in, u32 rgba)` | `55 56 57 48 81 ec d0 00 00 00 48 8d ac 24 80 00` | high |
| `node_text_color(Hsla)` | `0x81d81cb` | `Node* (Node* h, const Hsla*)` (node API from ui-inject-research.md) | `55 56 48 83 ec 38 48 8d 6c 24 30 48 c7 45 00 fe` | high |
| `node_text_color_opt_rgb` (5 copies) | `0x74f6094`, `0x4834cd2`, `0xcae674f`, `0xe39de79`, `0xfed54f8` | `Node* (Node*, u32 tag, u32 rgb)`: `rgb<<8|0xff` -> `0xd907623` -> `0x81d81cb` | `55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe` | high |

Theme colours are stored as u32 RGBA in the theme struct (e.g. `[theme+0xd24]` default author-name colour,
`[theme+0x1fc]` / `[theme+0x6ac]` voice-user name colours) and converted with `0xd907623` at use. (high)

## 2. How Phoenix computes a member's colour

```
member_color_role 0xc5f2c70 (State* s, u64 guild, u64 user) -> const Role* | null      head 41 57 41 56 41 55 41 54 56 57 53 48 83 ec 60 66
  guilds hashbrown map at s+0xaa48 (ctrl) / +0xaa50 (mask), bucket 0x3c0 bytes; members via 0xc39fc00 on
  [guild-0x130], member records 0xf0 bytes; colour role chosen by 0xc6e96f0(guild_roles+0x10, member)
member_color 0xc5f3300 = { p = 0xc5f2c70(..); return p ? (1, *(u32*)(p+0x84)) : (0, ?) }     head 48 83 ec 28 e8 67 f9 ff ff 48 85 c0 74 10 8b 90
role_rgb_to_hsla 0x80735c4 (OptionHsla* out, u32 tag, u32 rgb, Ctx* c)                       head 41 56 56 57 53 48 83 ec 38 44 89 c6 89 d7 48 89
  -> 0x8075b00(&tmp, c); 0x8204848(out, &tmp, tag, rgb)   // None if tag!=1 || rgb==0 || tmp.flag(+8)
member_color_hsla 0x74fee7c (OptionHsla* out, Env* e, u64 user /*r8, passed through*/)        head 56 57 48 83 ec 28 48 89 d7 48 89 ce 48 8b 02 83
  e = { &Option<GuildId>{u32 tag, u64 id}, &&State(+0x10 added), &Ctx }; 3 callers (automod card, chat timeline)
OptionHsla = { u32 tag (1 = Some); f32 h, s, l, a }   (0x14 bytes)
```

- `rcx` of `member_color` is a state object inside an `Rc` (callers pass `[rc]+0x10`). Its map at `+0xaa48` is
  keyed by guild id. Treat it as opaque; capture it from the first hooked call. Lifetime is the app session (guess:
  verify that the pointer is stable across logout/login).
- Gradient / holographic ("enhanced role colours") styles go through **`name_style` `0x76519bb`** (5 callers; calls
  `member_color`, then `0xc5f4200`, a guild map lookup and `0xc5f42d0`) and land in a separate 0x40-byte field of
  the message model (`+0x128`). Strings `reported-gradient-name`, `sys-gradient-name-{}-{}` and
  `forum-post-author-gradient` use it. Not followed. (medium for the role, guess for the layout)

### 2.1 Message header author name (native, the reference path)

- Model build: **`msg_header_model_build` `0x6d6cc20`** (1 caller, head `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec d8`):
  `author = [msg+0x28]` (via `0xc7c2ac2`), guild `Option` at `[[rbp+0x8d0]]` (tag 1, id at +8). At `0x6d6d54c` it calls
  `member_color(r14, guild, author)`, then `0x80735c4(&local, tag, rgb, theme)` at `0x6d6d573`, and stores the
  `OptionHsla` at **model+0x240** (`0x6d6dd59`/`0x6d6dd66`). Message id goes to model+0x1f8 (from `[row+0x7d0]`,
  same as `click-actions-research.md`). (high)
- Draw: header dispatcher `0x6d6e650` -> header builders `0x6b6c75e` (header_time_build, already hooked by
  `runtime/ui/message_header.cpp`) / `0x6b67c18` -> **name producer `0x6b620b8`** (head
  `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec b8`, 2 callers). `r9` (arg 4) = `const OptionHsla*`. If the tag byte is
  set it uses `r9+4`, else `Hsla(theme[+0xd24])`, then `0x81d81cb` (`0x6b622e0..0x6b6231f`). `rcx` = the header
  builder's argument 1 (the message id, per `message_header.cpp`); shown for the `0x6b6c75e` caller only, the
  `0x6b67c18` path is unverified. (high; arg-4 colour also **[Sunbird, verified]**)
- Cheapest override for the author name: hook `0x6b620b8`, swap `r9` for a pointer to our own `OptionHsla` for the
  duration of the call, and look up the author by message id (Cinder's gateway cache). Same pattern as the A1 text
  swap. (high for the mechanism)

### 2.2 Callers of `member_color` / `role_rgb_to_hsla` (the "native" table)

| surface | function (file) | conf. |
|---|---|---|
| message header author | `0x6d6cc20` (model), producer `0x6b620b8` | high |
| reply bar "replying to X" | `0x6e33dbc` (`chat/composer.rs`, `reply-bar-styled-name`) via `0x66971b0` | medium-high |
| member list rows | `0xbd99226` (`channel-members/hosted_row.rs`): row `+0x68` tag / `+0x6c` rgb -> `0x80735c4`; `0x10611e69` (`mana_member_list.rs:1303`); row colour likely filled in `0xec12c70` (`api/views/members.rs:103`, calls `member_color`) | medium |
| forwarded / embedded message author | `0x69066c3`, `0x69059ed` (`chat/ui/content.rs`) -> `0x6da38ec`; reply preview `0x6967abe` (`preview_row.rs`) | medium |
| search/inbox/"message could not be loaded" model | `0xc340dd0` (4 `member_color` calls) | medium |
| thread starter, forum author, pins, mod view, inbox, reported, event details, member activity | see `callers_tbl.py` output | medium |
| role mentions (pill + dot) | `0xf353a04` (`markup/chat/tree.rs`) -> `0x82045ba(out, ctx, 1, role_rgb)`, `"role-mention-dot"` | medium |
| composer mention chips | `0x6998ba1` (`chat/editor.rs`, `text-area-user-mention` / `text-area-role-mention`) -> `0x80735c4` without `member_color`, so probably role mentions only | guess |

## 3. Per feature

### (6) colorChatMessages, and the shared "current message" context

Phoenix has no per-message colour for content text: the rich-text runs get theme colours in the markup tree
(`0xf353a04`, 7 callers, 0x75ca bytes; run push `0x8215652`, 8 callers). Two ways, neither verified:
- **A (recommended first, medium):** reuse the paint-time run recolour in `runtime/plugins/messageLogger/render.cpp`
  (run 0x5c bytes, colour at +0x4c). It needs a line -> message mapping. MessageLogger solves that with in-text
  markers, which is not acceptable for every message. Feasible only if the content element can be tagged.
- **B (guess):** set a thread-local `current_msg_id` in a hook around the per-message content build (node path:
  `content.rs` `0x69066c3`, 2 callers; or the row-model builder `0x6d6cc20`, which has `author` and `guild` in hand).
  Then in a call-site patch inside the markup run builder, replace the default text colour with
  `mix(default, role, saturation)` (Vencord uses an oklab mix; an HSL lerp is fine). The default-text colour load
  site in `0xf353a04` was **not** found. That is the next static step: find the `0xd907623` call whose u32 comes from
  the theme's text-default slot.
- Author and guild are known exactly in `0x6d6cc20`: hook it as a pre-hook and record
  `msg_id -> (guild, author, OptionHsla)` from the same locals. This gives Cinder Phoenix's own colour without a
  gateway lookup. (medium)

### (1) chatMentions: user mention pills in message text

- Lowering (AST -> spans): `0xf73a299` (`chat-model/src/markup.rs`, recursive, 0x35b0 bytes). It handles
  `@everyone`/`@here`, games and channels. `0xf745bf7` (`dl` = 0 user, 1 role) only builds the unknown-user /
  unknown-role placeholder via `0xa03bd70`; its call sites `0xf73d2b2` / `0xf73d6f0` are the not-found branches, so
  the real user lookup (with the id) sits just above them. Not decoded.
  Spans are pushed with `0x8214667` / `0x8215da2`. (medium)
- Draw: tree builder `0xf353a04` (`markup/chat/tree.rs`). Mention kind `[rbp+0x3bb8]`: 0/1 = role mention (colour
  from the role through `0x82045ba`, plus `role-mention-dot`), otherwise a plain `mention-pill` (element id SmolStr at
  `0xf355dee`). Both go to the **pill builder `0xf345afd`** (head
  `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 68`, 2 callers, `0xf355e82` and `0xf355f15`; strings `mention-icon`,
  `mention-guild-icon`, `game-mention-icon`). (medium)
- Colour choice inside `0xf345afd`: the text colour is the u32 `[rbp+0x220]` -> `0xd907623` at **`0xf34656c`**, and
  the background is the u32 `[rbp+0x224]` -> `0xd907623` at **`0xf34660a`** (only when `[[rbx+8]+0x10] == -1`). Both
  are copied from a style span (`0x159704e(&local, span+0x28)`), so they are theme tokens (the accent / blurple).
  (medium)
- Best id lead: before the second pill call, `0xf355e8d..0xf355ec3` walks a 0x28-stride array at `[rbx+0xb0]`
  (count `[rbx+0xb8]`), range-matching `[entry+0x18]` against the span; `entry+0..+0x10` is the likely payload. (guess)
- **Proposed hook (guess):** (a) MinHook `0xf345afd`. On entry log `rdx` (the 0xa8-byte pill struct), `r8`, `r9` and
  that array to find the mentioned user id (u64 snowflake). Store it in TLS. (b) Redirect the `E8` at `0xf34656c`
  (and optionally `0xf34660a`, background) to a near stub `Hsla* stub(Hsla* out, u32 rgba)`. With TLS set and a role
  colour found, it writes the role Hsla (background: the same colour at alpha 0.1); otherwise it tail-calls
  `0xd907623`. Guild id: the channel's guild from Cinder state, or `guild` recorded by the `0x6d6cc20` pre-hook for
  the message being lowered.

### (2) memberList: role colour on member list section headers

- Header builder: **`0xf4e3368`** (strings `{title}, {count, plural, ...}` + `CHANNEL_MEMBERS_A11Y_LABEL`, the same
  anchor Vencord patches). Head `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec a8`, 3 callers: `0xbd996ed`
  (`hosted_row.rs`), `0xf4ec09f`, `0x106120d2` (`mana_member_list.rs`). No colour call inside, so headers are theme
  coloured. (medium)
- Call from `hosted_row` `0xbd99226` (`0xbd99661..0xbd996ed`): `rcx = [item+0x58]`, `rdx = [item+0x60]` (title
  ptr/len, the same pair the row branch feeds to `SmolStr::new`), `r9d = [item+4]` (count), stack `[+0x38]` ->
  `{[item+8] != 0 ? &[item+8] : null, u16, u8}`. That first field is the best group-key candidate (Option role id?).
  (guess)
- **Proposed hook (guess):** post-hook `0xf4e3368`. If the group is a role, call `node_text_color(ret, &role_hsla)`
  on the returned node handle (`rax`). Whether text colour inherits to the title child in the node tree is the live
  question; if not, find the title text node inside `0xf4e3368`. Role colour: `u32 [role+0x84]` (the same field
  `0xc5f3300` reads), found through the guild map in section 2. Simpler alternative: Cinder's gateway role cache.

### (3) voiceUsers: names in the sidebar voice list

- Row builder **`0x543b515`** (`voice/src/ui/sidebar_voice/rows.rs`, 0x1d97 bytes, 3 callers; head
  `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 48`). The name is a `div()` keyed `"voice-user-name"` /
  `"voice-user-name-box"` / `"voice-user-name-leaf"` (a second voice name function, `0x53c19b0`, `vu-tag`, is
  unexplored) built through the closure **`voice_name_leaf` `0x512b016`**
  (1 caller at `0x543cb50`, head `41 56 56 57 53 48 81 ec b8 00 00 00 4c 89 c7 48`). (high)
- `voice_name_leaf(Div* out /*rcx*/, Div* in /*rdx*/, Env* e /*r8*/)`. `e = {u8* speaking, u32* speak_rgba,
  ThemeRef* theme, u8*, void*}`: if `*e[0]` it calls `0x9648280(out, in, *e[1])` (`theme+0x6ac`), else
  `0x9648280(tmp, in, theme[+0x1fc])` then `0x512b382` (more styling). So the colour is **theme only**, never role.
  (high for the code, medium that `+0x6ac` is the "speaking" colour)
- **Proposed hook (medium):** post-hook `0x512b016`: `Div tmp; memcpy(tmp, out, 0x88); 0x9a42590(out, tmp, &role_hsla)`
  (a later `text_color` overwrites the earlier one in the refinement). Keep stock when speaking, if Vencord parity
  wants that.
- User id: the env has none. Set TLS in a pre-hook on `0x543b515`. Its `r8`/`r9` look like `Option<GuildId>`
  (`cmp dword [rbp+0xd18],1` then `[rbp+0xd20]`; guess) and stack arg 5 (`[rbp+0xe30]`) is a record whose `+0x48` u64
  is the best user-id candidate (guess). The `voice-user-trigger-{}-{}` key is formatted from two u32 at
  `[r14+8]`/`[r14+0xc]`, an entity key, not the snowflake. (medium)

### (4) reactorsList

- Reactor row builder **`0x35fed30`** (`expressions/src/ui/view_reactions.rs:909`, 1 caller, head
  `55 41 57 41 56 41 55 41 54 56 57 53 48 81 ec 98`): node API, element ids `reactor-name` (`0x35ff4b5`),
  `reactor-username` (`0x35fc6d9`, head `55 41 56 56 57 53 48 81 ec c0 00 00 00 48 8d ac`). No call to `member_color`, `0x80735c4` or `0x81d81cb`, so it is not role coloured.
  (medium)
- Proposed (guess): post-hook `0x35fc6d9` / the node returned for `reactor-name` and apply `node_text_color`. The user
  id and the channel are in the row's arguments (not decoded). Timeboxed; needs a log of the args.

### (5) pollResults

- `discord_desktop_chat::ui::poll_voters::Voters` view `0x6c59290` (head `55 41 57 41 56 41 55 41 54 56 57 53 48 81
  ec 08`; `chat-poll-voters`, `voter-menu`). String `voter-avatar-` (`0x14310049`) has no code xref (`xs.py`), so it
  is reached by pointer arithmetic into a blob. Row builder not found. (guess) Same plan as reactors once found.

## 4. Overriding colours everywhere: detour for `member_color`

`member_color` returns in RAX:RDX, so the detour needs a small asm thunk (MASM `.asm` or emitted bytes):

```
hk_member_color:              ; rcx=state rdx=guild r8=user
  push rbx / push rsi / push rdi ; sub rsp, 0x30
  mov rsi, rdx ; mov rdi, r8
  call [o_member_color]         ; rax=tag, edx=rgb
  mov [rsp+0x20], rax ; mov [rsp+0x28], rdx
  mov rcx, rsi ; mov rdx, rdi ; lea r8, [rsp+0x20] ; lea r9, [rsp+0x28]
  call cinder_member_color      ; void(u64 guild, u64 user, u64* tag, u64* rgb)
  mov rax, [rsp+0x20] ; mov rdx, [rsp+0x28]
  add rsp, 0x30 ; pop rdi / pop rsi / pop rbx ; ret
```

MinHook relocates the head's `call rel32` (`e8 67 f9 ff ff`). rgb 0 means "no colour" downstream (`0x8204848`).
It runs on the UI thread during model builds. Some callers (`0xb05cfb0` media viewer, `0xb098920` payload) are not
render code, so keep the C++ side cheap and lock-free. (high for the ABI, medium for the thread)

## 5. Locators (for phxpatch)

| symbol | anchor | shape check |
|---|---|---|
| `member_color` | the callee at `0x6d6d54c` in the function that stores `[rbx+0x1f8]` and `[rbx+0x240]` (model builder); or: 0x25-byte function `sub rsp,28; call X; test rax,rax; je; mov edx,[rax+imm32]; mov eax,1` with >= 30 callers | `imm32` gives the role colour offset (0x84) |
| `role_rgb_to_hsla` | next call after `member_color` in the model builder | 0x3f bytes, calls two functions |
| `name_producer` | **[Sunbird, verified]** anchor: the callee shared by both `header-app-tag-` (`\x0fheader-app-tag-\xc0`) loaders, `0x6b6c75e`/`0x6b67c18` | reads `cmp byte [r9],0` then `r9+4` before a 2-arg call |
| `voice_name_leaf` | in the function loading `"voice-user-name-leaf"` (same blob as `voice-user-name-box`), the call before it with `[r8]`=env | 0x89 bytes, two calls to `Div::text_color(u32)` |
| `mention_pill` | the function loading `"mention-guild-icon"` / `"game-mention-icon"` | two `call 0xd907623` with `edx` from `[rbp+X]`, `[rbp+X+4]` |
| `members_header` | function loading `CHANNEL_MEMBERS_A11Y_LABEL` with the `{title}, {count, plural` template | 3 callers |

## 6. Risks

- **Ownership/caching:** header and member models are built once and cached (`model+0x240`). A colour change
  (setting toggle, role update) shows only after Phoenix rebuilds the model. A live toggle needs an invalidation path
  (open, as in `ui-inject-research.md`).
- **Mentions and message text** need call-site patches in huge functions (`0xf345afd`, `0xf353a04`); locate by
  strings plus shape. Never hook `0xd907623` itself (2621 callers).
- **ABI:** `member_color` cannot be called or hooked from plain C++ (RAX:RDX return). Call `0xc5f2c70` instead
  (pointer return) and read `+0x84`.
- **Light theme:** `0x82043d4` may adjust role colours for contrast. Feed role colours through `0x80735c4` (callable,
  normal ABI) instead of a raw rgb -> hsl conversion, so they match the native look. Its `Ctx*` (r9) comes from the
  caller's theme. Capturing one from a hooked `0x80735c4` call is the easy route.
- **Gradients** (`0x76519bb`, model `+0x128`) are not covered; Cinder would show only the primary colour.

## 7. Verify live (in this order)

1. Hook `member_color` (asm thunk), log `(guild, user, tag, rgb)` for ~50 calls. Confirm the ids are snowflakes and
   rgb matches the role colour. Then force a test colour and check the author name, reply bar and member list.
2. Hook `0x6b620b8`, log `rcx` and `*(OptionHsla*)r9`. Confirm `rcx` = message id and the Hsla = author colour.
3. Pre-hook `0x6d6cc20`: confirm author `[msg+0x28]` and the guild option at `[[rbp+0x8d0]]` by logging the call
   at `0x6d6d54c`.
4. Voice: log `0x543b515` args (`r8`, `r9`, `[arg5+0x48]`) against a known voice channel; apply the `0x512b016`
   post-hook with a fixed colour; check speaking state.
5. Mentions: log `0xf345afd` args and dump the 0xa8-byte pill struct for a known `<@id>`; find the id; then the
   `0xf34656c` call-site redirect with a fixed colour.
6. Member headers: post-hook `0xf4e3368` with `node_text_color(rax, red)`; see whether the title turns red.
7. Find the default text colour load in `0xf353a04` for colorChatMessages (static first, then live).
8. Reactors / poll voters: log the args of `0x35fc6d9` and find the voter row builder.
