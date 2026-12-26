# Composer submit and slash commands (static research)

Build: Discord Phoenix 2.0.101321, `sandbox-phx\Discord.exe`. All addresses are RVAs (image base 0x140000000).
Static only: nothing here has run yet.

Confidence: **high** = read from the code and cross-checked. **medium** = one inferred link. **guess** = not
checked. Names in `code` are ours, not symbols.

## TL;DR

- Enter in the main composer ends up in **`pane_send` `0x6dfdb48`**:
  `void pane_send(ChatPaneView* self, bool flag, Window* window, Context<ChatPaneView>* cx)`. It reads the
  composer text, turns it into message content, and asks the client core to classify it with
  **`submit_classify` `0xf1349a4`**:
  `SubmitOutcome* submit_classify(SubmitOutcome* out /*0x48 B*/, void* client, uint64_t channel_id, const char* text, size_t len)`.
  Then it switches on the outcome tag. (high)
- The slash handling is inside the classifier (`compose` `0xe4c281e`, the libdiscord `messaging` crate). It runs
  `strip_prefix('/')`, then looks the name up as an application command (built-ins included). Phoenix's
  `/shrug`, `/me` and so on are **built-in application commands** (`cmd+0x180 == 1`) in the normal mode. The old
  text-only transform (`0xe4c3635`: tts, me, tableflip, unflip, shrug, spoiler, nick) runs only when a client
  setting (`0xb7cc5c0`, probably "legacy chat input") is on. (high for the code, medium for what the setting is)
- **Recommended hook: `submit_classify` `0xf1349a4`** (5 arguments, plain UTF-8 text, the channel id as a value).
  - **Send something else:** call the original with your replacement text. Phoenix then sends it as a normal
    message (optimistic echo, nonce, slowmode, the self-XSS warning) and clears the composer itself. (medium-high)
  - **Handled, send nothing:** do not call the original. Write outcome **tag 4**, Phoenix's own "nothing left to
    send" result. `pane_send` reacts by calling its **reset-composer** hook `0x6dfd637`, which clears the text,
    the draft and the reply bar. (high for the code path)
- **Main risk:** it is not proven statically that Enter on `/cindertest` reaches `submit_classify` at all. The
  composer's autocomplete (`0x69a40a0`) runs first and can consume the Enter (section 4). If the live log shows
  no call, use the fallback hook **`pane_send` `0x6dfdb48`** (section 5.2).

## 1. Call chain on Enter

| step | RVA | what it does | conf. |
|---|---|---|---|
| hook table slot 0 | table `0x14306478`[0] -> thunk `0x6f3a0f0` -> `0x6dfba79` | passes its arguments on to pane_send (flag = 1). The table is registered as a gpui global by the chat crate (`0x6ca2ac2`, `discord-desktop-chat/src/lib.rs:298`). The composer view calls it. | high (table), medium (that it is the Enter path) |
| other entry | `0x6dffdf2` (flag = 0), from the `update_entity` callback `0x68595f0` (checks the ChatPaneView TypeId `0x115f7320`) | the same send, for example from a button | medium |
| `pane_send` | `0x6dfdb48` (0x916 B) | see below | high |
| content builder | `0xb72b610` (`client/src/ops/command_input.rs:1328`) | `(out, client, channel, text, len, extra0, extra1)` builds the content from the rich text (mentions and so on), then `0xafb9bd1` turns it into a `String` at `[rbp+0x210]` | medium |
| `submit_classify` | `0xf1349a4` (0x71 B) | computes one flag (`0xf12f735`) and calls `submit` `0xb503250` (`client/src/ops/submit.rs:33`). That one takes the store lock and calls `compose` `0xe4c281e` | high |
| outcome switch | `pane_send`, jump table `0x144ae49c` | section 3 | high |
| perform | `0x6dfe791` -> `0x6dfce20` / `0x6dfda39` | the actual send. `0x6dfbbd8` is `pane_submit.rs:795..825` | medium |

`pane_send` in order (offsets from `self` = `ChatPaneView*`, all high):

1. `self+0x7d0` (dword) is a mode. If it is not 2 and `0x82040ab(self+0x7d0)` is false and `byte[self+0x884]`
   is set, it tail-calls **another submit, `0x6ced6fd(self, window, cx)`** (a special composer mode, not traced).
2. `byte[self+0]` = whether there is a channel (`Option`). The **channel id is the u64 at `self+8`**. Without a
   channel it returns.
3. If `byte[self+0x1fdb]` is 0, it runs a permission check `0x6cc4dc2(app, channel, ..)`. If that fails, it
   returns.
4. **`0x69a40a0(self+0x1830, window, app)`**: an `update_entity` on the composer's `RichTextState` that returns a
   bool. If true, it calls `0x6ced82d(self, cx)` (slot 0 of the autocomplete hook table `0x14307118`,
   `chat/autocomplete.rs`) and **returns without sending**. (high for the flow, medium that this is "autocomplete
   consumed Enter")
5. **Composer text:** `st = 0x6d5b72a(self+0x1830, *(App**)cx)` (`Entity::read`, `entity_map.rs:196`). The text is
   the `String` at **`st+0x30`** `{cap, ptr +0x38, len +0x40}`, which `0xaaf55` copies. (high: the edit path and
   `set_text` `0x6690f59` use the same offsets)
6. Content builder, then `submit_classify(&out, client, channel, ptr, len)`, then the switch on the outcome tag.

`self+0x1830` is the composer's `Entity<RichTextState>` handle (`mana_gpui::components::rich_text::state::RichTextState`).
(high)

## 2. Where the slash is handled (`compose` `0xe4c281e`)

Arguments (Win64; the stack ones are in the callee frame as `rbp+0x570..0x5a0`): `rcx` out, `rdx` store
(`locked+0x10`), `r8` channel id (value), `r9` text ptr, arg5 len, arg6..arg8 bools, **arg9 = `0xb7cc5c0(client)`**
(reads `client+0xdc6f`, then a setting at `ops/settings.rs:6074`), arg10 an `Arc`, arg11 a static. (high)

- If arg9 is false, the text first goes through `0xaed32a0` (`markup/src/editor.rs`, rich markup to plain text),
  then it is trimmed (`0xc056369`).
- If the text is empty, the result is tag **3**. If it is empty after stripping (`0xdad524b`), the result is tag
  **4**. (high)
- **arg9 true ("legacy" mode):** `builtin_text` `0xe4c3635(out, store, channel, text, len)`:
  - `0xe4c350d` strips `'/'` (`0xc05625c`), splits at the first space, and matches the name against the
    7 x 16 B table **`0x164f1278`**: `tts me tableflip unflip shrug spoiler nick`.
  - Output: a `String` content at +0 plus a `tts` byte at +0x18. Cap -2 means "not a built-in" (it is then sent
    as is) and -1 means handled (`nick`).
  - Transforms: tts = the rest, with tts set if a permission check `0xc7b47bd(store+0x2a0, 0xe)` passes.
    me = `"_{}_"`. spoiler = `"||{}||"`. shrug/unflip/tableflip = `format!("{} {}", rest, suffix)` then trim
    (`0xab32c60`), with the suffixes at `0x164f183f` `¯\_(ツ)_/¯`, `0x164f180a` `┬─┬ノ( º _ ºノ)` and `0x164f1823`
    `(╯°□°)╯︵ ┻━┻`. (high)
  - The **inline edit** path uses the same transform: `0x6e4f51e` -> `0xb848600` (`ops/composer.rs:533`). (high)
  - In this mode an unknown `/x` is **sent as plain text**, so this mode is probably off for the tester. (medium)
- **arg9 false (normal mode)**, at `0xe4c2968`:
  1. `strip_prefix('/')`. If there is no slash, the text is a normal message.
  2. `lookup` `0xc490170(&cmd, store, channel, name, len, arc, static)` returns `Option<ApplicationCommand>`
     (0x258 B, tag 2 = none). It searches the built-in table (`0xc492410`, `state-core/src/builtin_commands.rs`)
     and the channel's command index (`0xc6b6fa0` / `0xc6aca20`). (medium)
  3. `0xab34290(cmd)` returns the built-in id when `cmd+0x180 == 1`, matching on the name at `cmd+0x1c8/+0x1d0`:
     me, unflip, thread, nick, kick, leave, shrug, tableflip, roll-dice, gif, tts, ban, msg, sticker, spoiler,
     timeout, schedule. This is Phoenix's **built-in slash command list**. (high)
  4. Found, but not a text built-in: outcome **tag 7** (`String` name at +8), which means "run or open the app
     command". Not found, or a text built-in: `0xc6b97b0` (another search), then `0xc506280` (built-in
     execution; it references the giphy query option). That returns -3 for "not a command, send as text", or
     **tag 9** (`String` at +8) for a command that `pane_send` hands to the command-input path. (medium)
- On the normal-text path, `0xe4c27a2`, `0xe4c041e` (content processing) and `0xe4c4140` / `0xe4c3bb3` (checks)
  produce a **send** outcome: tag **-1** (content `String` at +0x28, tts at +0x40), **12** (`String` at +8), or
  **10/11** (attachment variants), or tag **5** (error). (medium-high)

**Why `/cindertest` does nothing (two hypotheses; decide live):**
**H1**: the composer's command autocomplete is active for `/...` and step 4 of `pane_send` consumes the Enter
(medium). **H2**: `compose` returns tag 7 or 9, and the command executor (`0x6dfc22d`, `pane_submit.rs:401..459`,
or `0x6dfce20`) finds no command and does nothing (medium). Static reading of `0xc506280` suggests an unknown
name falls back to -3, which would send the text. The tester saw nothing sent, which favours H1.

## 3. `SubmitOutcome` (0x48 bytes, tag = u64 at +0) as `pane_send` handles it

The index is `tag-3` when `(int)tag >= 3`, otherwise 5. The jump table is at `0x144ae49c`. (high)

| tag | pane action | meaning (our reading) |
|---|---|---|
| 3 | nothing (cleanup only; composer **not** cleared) | empty |
| **4** | **`0x6cbf0ec(self, window, cx)`** -> hook slot +0x18 = **`reset_composer` `0x6dfd637`** | nothing to send: clear |
| 5 | `0x6cc0bb7(self, &payload, cx)` | error notice (guess) |
| 6 | `0x6cbf17c(self, cx)` | rate limit or slowmode (guess) |
| 7 | `perform` `0x6dfe791(self, window, _, _, &out, channel, cx)` | run or open an app command |
| -1, 0..2 | trim, `0xf134a15` self-XSS check, then send (or the content-warning modal `0x6caa810`) | send content |
| 9 | `0xb7299b0` command-input parse, then `0x6dff5d0` / `0x6dfc22d` | command text |
| 10, 11, 12 | send (with the original text, or the payload `String` for 12) | send variants |

Tag 4 carries no payload: `compose` writes only the tag. (high)

## 4. Clearing the composer and "handled"

- **`reset_composer` `0x6dfd637`**: `void(ChatPaneView* self, Window* window /*unused*/, Context<ChatPaneView>* cx)`.
  If there is a channel, it clears per-channel pane state (`self+0x478`, `0x6df857c`). It runs `update_entity`
  on `self+0x1830` with closure vtable `0x142f3718`, whose call `0x6c2c380` runs
  **`RichTextState::set_text(st, "", 0, &ctx)` `0x6690f59`**. Then it clears the client draft
  (`0xb6f34f0` / `0xb6ef240` / `0x6cf4877`, `chat/editor.rs:2285`), runs `0x6ced79a`, clears the reply bar with
  `0x6cbf3e0(self, &None, cx)`, and calls `cx.notify()`. `pane_send` reaches it for tag 4. (high for the calls,
  medium for "draft")
- Prefer the hook-table wrapper **`0x6cbf0ec(self, window, cx)`** over a direct call to `0x6dfd637`, because it
  honours a table override registered elsewhere. Both are UI-thread only and are safe while `self` is being
  updated, because `pane_send` does exactly this. (high)
- `set_text` `0x6690f59` itself needs a `Context<RichTextState>` (`{App*, entity clone}`), so call it only
  through `update_entity` (`0x9b8cef0`, see `click-actions-research.md`). It is not needed for the plan below.
  (medium)

## 5. Hooks

### 5.1 Primary: `submit_classify` `0xf1349a4`

```cpp
using SubmitClassify = void* (__fastcall*)(void* out /*0x48 B*/, void* client, uint64_t channel,
                                           const char* text, size_t len);
void* __fastcall hk_classify(void* out, void* client, uint64_t ch, const char* t, size_t n) {
    std::string_view s(t, n);                    // trimmed only later by compose; trim yourself
    if (auto cmd = cinder_match(s)) {            // "/name args"
        Result r = cmd->run(ch, args);           // must not block: UI thread, store lock NOT held yet
        if (r.replace) return orig(out, client, ch, r.text.data(), r.text.size());
        memset(out, 0, 0x48); *(uint64_t*)out = 4;    // "nothing to send" -> Phoenix clears the composer
        return out;
    }
    return orig(out, client, ch, t, n);
}
```

- The second caller is `0x6e1785f` (`pane_pickers.rs:1629`, the picker sends: a GIF picked there). It
  looks at tag 6 only and **sends the text on any other tag**, 3 and 4 included (high on Linux, section 9.1; the
  same source file here). So nothing can be kept back at that call; a plugin's check has to hold on the request.
- The replacement buffer only has to live for the call: `compose` copies the text into owned `String`s
  (`0xaaf55`) on every path read. (medium-high)
- The replacement text must not start with `/`, or it goes through the command lookup again.
- The `channel` argument is the id value (not a pointer), the same as `self+8`. (high)

### 5.2 Fallback: `pane_send` `0x6dfdb48` (use it if H1 holds)

```cpp
// 0x916 bytes
void __fastcall hk_pane_send(uint8_t* self, bool flag, void* window, void** cx) {
    if (self[0] /*has channel*/) {
        uint8_t* st = read_entity(self + 0x1830, *cx);               // 0x6d5b72a(handle, App*) -> RichTextState*
        std::string_view s(*(const char**)(st + 0x38), *(size_t*)(st + 0x40));
        if (auto cmd = cinder_match(s)) {
            uint64_t ch = *(uint64_t*)(self + 8);
            Result r = cmd->run(ch, args);
            if (r.replace) cinder_rest(2 /*POST*/, "/channels/" + id(ch) + "/messages", json_content(r.text), {});
            reset_wrapper(self, window, cx);                         // 0x6cbf0ec -> 0x6dfd637
            return;                                                  // skip the autocomplete and the original send
        }
    }
    orig(self, flag, window, cx);
}
```

- This runs before the autocomplete check and the permission check, so Cinder decides first. (high)
- Replace in this path goes through Cinder's REST. There is no optimistic echo; the message appears with
  MESSAGE_CREATE. To keep Phoenix's own send instead, set a thread-local "override text" and call the original;
  the 5.1 hook then swaps the text. That only works when the autocomplete does not consume the Enter (H1).
- When the composer is in a special mode (step 1 of section 1), skip Cinder handling.

### 5.3 Not recommended

- Adding entries to the built-in **text** table `0x164f1278` / `0xe4c3635`: it only runs in the legacy mode, and
  the table is a fixed 7-entry `.rdata` array. (high)
- Adding real built-in **app commands** (so they appear in the `/` picker): the built-ins are built by `0xc492410`
  (a call to `0xc469bf0` per command) as 0x258-byte `ApplicationCommand` structs. This is possible, but the
  layout was not mapped. (guess)

## 6. Locators

| symbol | RVA | conf. | anchor / shape |
|---|---|---|---|
| `submit_classify` | `0xf1349a4` | high | callers `0x6dfdd2e` (pane_send), `0x6e179c7`; calls `0xf12f735`, then `0xb503250` |
| `submit` | `0xb503250` | high | `ops/submit.rs:33`, `ops/outbox.rs:457`; only caller is `0xf1349a4` |
| `compose` | `0xe4c281e` | high | `push 2Fh; ... call 0xc05625c` at `0xe4c2968`; calls `0xe4c3635`, `0xc490170` |
| `pane_send` | `0x6dfdb48` | high | `cmp dword [rcx+7d0h],2` at +0x31; `lea rdi,[r14+1830h]` |
| `pane_send` thunks | `0x6dfba79` / `0x6dffdf2` | high | no .pdata; `0x6dfba79` is reached from table `0x14306478`[0] |
| `reset_composer` | `0x6dfd637` | high | hook slot +0x18 of `0x14306478`; `lea rdx,[rdi+1830h]`; vtable `0x142f3718` |
| `reset_wrapper` | `0x6cbf0ec` | high | `call 0x676a10d`; calls `[tbl+0x18]` |
| `entity_read_rts` | `0x6d5b72a` | high | text at `+0x38/+0x40` of the result |
| `rts_set_text` | `0x6690f59` | medium | one caller, closure `0x6c2c380` |
| `autocomplete_enter` | `0x69a40a0` | medium | `update_entity` on RichTextState returning bool. Not the picker's Enter: see section 8 |
| `builtin_text` | `0xe4c3635` | high | loads `0x164f1252` `"ttsmetableflip..."` |
| `builtin_parse` | `0xe4c350d` | high | calls `0xc05625c` with the character `/` |
| `builtin_cmd_id` | `0xab34290` | high | `cmp qword [rcx+180h],1`; no .pdata |
| `cmd_lookup` | `0xc490170` | medium | |
| `legacy_mode` | `0xb7cc5c0` | medium | `movzx ecx, byte [rax+0DC6Fh]` |
| `edit_submit` | `0x6e4f51e` | high | inline message editor save (table `0x14306638`[4]) |
| `edit_prepare` | `0xb848600` | high | `ops/composer.rs:533/548` |

## 7. Verify live

1. Hook `0xf1349a4` log-only: print `channel`, the text, and the returned tag (`*(u64*)out`) for `hello`,
   `/shrug hi`, `/cindertest`, `/spoiler x`. Does `/cindertest` reach it at all (H1 vs H2)? What tag does it
   return?
2. Hook `0x6dfdb48` log-only: print `flag`, `self+8` (it should equal the channel id) and the text read via
   `0x6d5b72a`. Is it called once per Enter? Is `flag` 1 for Enter?
3. Check whether `0xb7cc5c0` returns false (the normal mode). If it returns true, `/cindertest` would be sent as
   text, which contradicts the report.
4. Consume test: return tag 4 for `/cindertest`. Nothing is sent, and the composer, draft and reply bar clear.
   Switch channels and back: the draft must stay empty.
5. Replace test: `/cindertest` calls the original with `https://example.com`. The message is sent with the
   optimistic echo, and the composer clears.
6. If step 1 shows no call for `/cindertest`: install the 5.2 fallback and repeat 4 and 5. Check that the `/`
   autocomplete popup closes after `reset_composer`.
7. Make sure `/shrug`, `/me` and `/giphy` still behave as before with the hook installed (pass-through).

## 8. Enter while a row of the picker is highlighted (#406)

Build: stable 2.0.101989, `stable-win-x64-2.0.101989.exe`, RVAs. Read from the exe, not yet seen live. The
offsets are in `ChatPaneView`; the picker's state is an `Option` at `+0x980` (dword 2 = closed).

**Short answer.** `autocomplete_enter` is not asked at all then. Enter goes to **`picker_enter` `0x614828e`**,
`void(ChatPaneView*, Window*, Context*)`, and that chooses the highlighted row. Phoenix highlights the first row
by itself as soon as a command matches, however loosely. So `/preview a` + Enter chose a bot's `/mix`.

**Who calls it.** (high)

| way | code |
|---|---|
| Enter, action `chat::AutocompleteEnter`, bound in the key context `ChatAutocomplete` | listener `0x5f67d20`, registered for the pane in `0x6197ecd`; closure `0x5fc6140` calls entry 6 of the table |
| Enter that reaches the message box itself | `pane_send` `0x61408de`: picker open, it has rows (`0xa0b0576`) and one is highlighted (`+0xa34`), then entry 6 of the table. Only otherwise does it go on to `autocomplete_enter` `0xa1318c0` |

The table is static, `0x14967c90` in `.rdata`, twenty entries that are mostly one `jmp`. `chat/autocomplete.rs`
puts it in a gpui global (`0x6448475`), and `0x5eea153` reads it. The entries used here:

| entry | function | for |
|---|---|---|
| 5 | `picker_move` `0x614793e` `(pane, delta, cx)` | arrow up (-1, closure `0x5fc6060`) and down (+1, `0x5fc60e0`) |
| 6 | `picker_enter` `0x614828e` | Enter |
| 7 | `0x614a77f` `(pane, cx) -> bool` | Tab, action `chat::AutocompleteAccept` (closure `0x5fc61a0`): highlights the first row or section if nothing is |
| 8 | `0x614853e` | a picker opened by `@` with exactly one exact match |
| 9 | `0x61487f0` `(pane, window, cx)` | Tab with a row highlighted: chooses it |

A click on a row goes to `0x6144fb6`, the function that also ends the choice in `0x61487f0`, with the clicked row
(closures `0x5fae610` and `0x5fc54d0`). (medium)

**The state** (offsets from `+0x980`). (high)

| offset | what |
|---|---|
| `+0x40`, `+0x48` | the rows, 0x130 bytes each, and their count |
| `+0x68` | sections (one per app), capacity -1 = none |
| `+0xa8` | index of the highlighted row (`pane+0xa28`) |
| `+0xb0` | what opened it (`pane+0xa30`): the character itself, `/` 0x2f for a command's name, `@` 0x40, ... or a small number: 1, 3, 7 for the options of a command that is already chosen, 2 `/gif`, 0xe `/sticker` |
| `+0xb4` | whether a row is highlighted (`pane+0xa34`). Every place that fills the state sets it to 1, so it does **not** say that the user chose anything |

**What `picker_enter` does.** With the picker closed there is nothing to choose. A row that is a `/gif` or
`/sticker` result is sent. If a row is highlighted and its index is inside the list, that row is chosen
(`0x61487f0`). In every other case it throws the state away, closes the picker and goes on with `pane_send`,
as if no picker had been open.

**How a Cinder command wins** (`runtime/ui/composer.cpp`). Before Phoenix's `picker_enter` runs, Cinder sets the
index to the largest number, if all of this is true:

- the picker is open for `/`, so not for the options of a chosen command, `/gif` or `/sticker`;
- the text in this pane's message box names a running Cinder command in full;
- the row was not reached with the arrow keys for this same text (`picker_move` is hooked for that).

`picker_enter` compares the index with the count before every use, so it then takes its own "nothing highlighted"
way: the picker closes, `pane_send` runs, and `submit_classify` gets the text as if no picker had been open. No
other function sees the index, because the state is dropped right there. Nothing of Phoenix's is called with
arguments of ours, and no code path is new to Phoenix.

**A bot command chosen from the list stays the bot's,** also when it has the same name as a Cinder command. The
choice only puts the command into the box, and a second Enter sends it: `submit_classify` then gets `/track` or
`/track query:lamp`, which reads like Cinder's own `/track`. So the hook notes, for the box's channel, the name of the
command that was chosen, and leaves Enter to Phoenix while the box starts with that name. Typed anew in full, it is
Cinder's again. That it starts otherwise is seen when the chat bar is built, so nothing is noted before the first one, or where
Cinder can't follow them (no hook on the gift button, or a box that can't be read). Seen where: Enter on every system, Tab and a click on Linux (`picker_accept`, section 9.2). Where a
choice isn't seen, Cinder's command with that name runs. A space typed after the full name makes Phoenix show the
bot's command too; that is no choice from the list, and Cinder's runs. A name that is only begun (`/prev`) is no Cinder command, so Enter
chooses the highlighted row as always. One case changes: when a bot command begins with the full name of a Cinder
command (`/preview` and a bot's `/previewer`), Enter on the typed `/preview` runs Cinder's.

**The other builds** have the same code. The patcher finds all of it from `pane_send` (`_picker` in
`patcher/phxpatch.py`) and leaves it out if one check fails; Enter then behaves as before.

| build | `picker_enter` | `picker_move` | state | index | kind |
|---|---|---|---|---|---|
| 2.0.101321 | `0x6e058c8` | `0x6e04123` | 0x7d0 | 0x878 | 0x880 |
| 2.0.101652 | `0x723a1a7` | `0x72386a7` | 0x7d0 | 0x878 | 0x880 |
| 2.0.101989 | `0x614828e` | `0x614793e` | 0x980 | 0xa28 | 0xa30 |
| 2.0.102086 | `0x56650ae` | `0x566475e` | 0x980 | 0xa28 | 0xa30 |
| 2.0.102113 | `0x54703ee` | `0x546fa9e` | 0x9f8 | 0xaa0 | 0xaa8 |

**Verify live** (PreviewMessage on, in a server with bots):

1. `/preview a` + Enter while the picker shows a row: the preview appears, nothing goes to the bot, the box and
   the picker are empty and closed. The log has "Cinder command, the command picker's row skipped".
2. The same text, then arrow down and up, then Enter: the highlighted bot command is opened. Escape, and again with
   Tab and with a click.
3. `/prev` + Enter: the highlighted row, as without Cinder.
4. A bot command with an option that has choices: arrow keys and Enter choose the value.
5. `/gif cat` + Enter, `@name` + Enter and `:smile` + Enter work as before.

## 9. Enter on Linux

Builds 2.0.101686 and 2.0.101989 (x86-64). Read from the code; the hooks run in
`runtime/test/composer_native_test.cpp`, and 2.0.101989 itself was run with them against a pretend Discord (section
9.5). The finders are in `scanner/src/finders/composer.rs`. Both builds have the same code here but for field offsets.

| what | 2.0.101686 | 2.0.101989 |
|---|---|---|
| `submit_classify` | `0x16b66758` | `0x173903e8` |
| `pane_send` | `0xeaf7081` | `0xea26f44` |
| the picker's send | `0xeb0f1d5` | `0xea3f0d9` |
| `autocomplete_enter` | `0x137b48b5` | `0x140ae8f0` |
| `reset_composer` | `0xeaf6bc7` | `0xea26a8a` |
| the composer in the pane | `+0x1a58` | `+0x1a90` |

- The functions take what they take on Windows, in the System V registers. `pane_send` copies the outcome as 9
  words (0x48 bytes), so its size is the same.
- **Tag 3** only runs drops of what is on `pane_send`'s stack; dropping an outcome with tag 3 or 4 returns at once.
  **Tag 4** calls slot +0x18 of the pane's function table, `reset_composer`, and then does the same. The finder
  checks all of this, and the hook goes in only where it holds.

### 9.1 The other callers

- `submit_classify` has two callers. The picker's send handles tag 6 and sends on every other tag. The hook hands
  that call to Phoenix as it is: a "kept in the box" there would be untrue, and a command would run and be sent.
  A plugin's check of such a message is made on its request. A GIF from the picker takes this way; a sticker doesn't
  ask `submit_classify` at all: it is sent at once, or put above the box when there is text in it.
- `autocomplete_enter` has five callers. The other four are other text boxes: with `false`, a message being
  edited is saved. So the hook answers only `pane_send`.
- The hooks tell them apart by where the call returns to (`submit_classify_ret`, `autocomplete_enter_ret`).
  Without those two in the map, nothing is hooked on Linux. Windows has no such symbols yet, so both hooks answer
  every caller there. For a picked GIF this makes no difference unless a plugin refuses or cancels it.

### 9.2 The command picker's Enter

The same code as on Windows (section 8), found the same way: `pane_send` looks at the state first and calls entry
6 of the picker's table when a row is highlighted.

| what | 2.0.101686 | 2.0.101989 |
|---|---|---|
| `picker_enter`, entry 6 | `0xeafcbd6` | `0xea2cabc` |
| `picker_move`, entry 5 | `0xeafc4c4` | `0xea2c3aa` |
| the table | `0x1a500ae0` | `0x1ad6e4c8` |
| `picker_accept` | `0xeafa484` | `0xea2a347` |
| state, index, kind | `+0x910`, `+0x9b8`, `+0x9c0` | `+0x980`, `+0xa28`, `+0xa30` |

The finder follows `picker_enter` for a row past the last one: the copy of the row is skipped, `usable`
(`0x140190c8`) answers false, the state is dropped and set to closed, and the last call is the pane's send with
the same three arguments. Any other shape is a miss, and then neither hook goes in.

`picker_accept` `(pane, row, query ptr, query len, how, window, context)`, the context on the stack, puts a chosen row
into the box, for all pickers. `picker_enter` and Tab reach it through one function (`0xea2cf42`), three click handlers
call it themselves. A row counts as a chosen command only if the box held nothing but the start of a command before
(section 8): a name chosen behind `/hi ` changes nothing. Without it, only a choice made with Enter is seen.

### 9.3 What `autocomplete_enter` asks

It is not about the picker. It looks for a time or a game that is typed but not turned into its pill yet
(`@time:`, `@game:`; `0x13f68e2c`, `0x195d2280`), makes that change and answers true, and `pane_send` returns. The
hook answers false for a Cinder command, as on Windows: the command gets the text as it was typed. When the box
can't be read the question goes to Phoenix; the text of the last chat bar is no longer taken for it, on Windows
too, since it can be an older one.

### 9.4 Without the submit hook

The other hooks lead a command past Phoenix's pickers to `submit_classify`. If that hook doesn't go in after all,
Phoenix would post the command, so they then change nothing (`g_submit_in`).

### 9.5 Seen against a pretend Discord

2.0.101989 with this code, offline, with made-up people and channels; what reached the server was read there.

- `/hi` (a CustomCommands tag) with Discord's command list open and a bot's row marked: only the tag's words were
  sent, and the box was empty. After arrow keys the marked bot command was taken, as without Cinder.
- A bot's `/track` with a required option beside a tag of the same name: chosen from the list with the arrow keys or
  Tab, filled in and sent, it went to the bot. `/track` typed in full ran the tag.
- `/hi @Mari` with the names open: the first Enter completed the name, the second ran the command.
- A message a plugin cancelled stayed with its text, reply and file, and went out once after the word was gone.
- A picked GIF was sent once with `/hi` in the box, and `/hi` stayed there.
- `@time:tomorrow` typed out: the first Enter made it a pill, the second sent it.
- Twelve messages and commands one after the other: each was sent or run once.
- **Files stay:** a command empties the box but leaves the files waiting above it. The next Enter sends them.
- **A profile card has a box of its own** ("Message @Alice"). It doesn't come through these functions: a Cinder
  command typed there is sent as text. A plugin's cancel holds there too, on the request.

## Reading and writing the message box (DraftStore, insertTextIntoChatInputBox)

Done in `runtime/ui/ui_inject.cpp`, in the hook on the first chat bar builder (UI thread, during the
ChatPaneView render). The builders are called as `(out, &ChatPaneView, _, &Window, &Context)`: the
pane is the same pointer `pane_send` gets as `self` (checked live), and `*(App**)Context` is the App.

- **Read:** `Entity::read` `0x6d5b72a(&pane+0x1830, App*)` returns the `RichTextState`; its text is the
  `String {cap, ptr, len}` at `+0x30`. The chat bar is rebuilt as the text changes, so the copy kept
  there is current; a change between empty and not empty triggers a redraw so `isEmpty` follows.
- **Write:** `App::update_entity` `0x9b8cef0(App*, &pane+0x1830, "mana_gpui::components::rich_text::state::RichTextState",
  0x36, env, vtable)` with Cinder's own FnMut vtable. Its `call_mut(env, state, any_entity, App*)` does what
  Phoenix's clear closure `0x6c2c380` (vtable `0x142f3718`, from `reset_composer`) does: build
  `Context<RichTextState>` = `{App*, weak clone of the handle}` (clone `0x9b656e0(out, &handle)`, 0x20 bytes),
  call `RichTextState::set_text(state, ptr, len, &ctx)` `0x6690f59` (an empty text is `ptr = 1, len = 0`),
  then drop the clone (`0x1596910(&clone+8)`). Inserts are queued as appends (dropped after 2 s) and joined
  to the live text of the pane being built. Checked live: two inserts in one click both land, the cursor
  is at the end, typing continues after it, the text survives a channel switch, and Enter sends it (a
  `<t:...>` token included, which Phoenix shows as a date chip in the box).
- **Guard:** the handle at `pane+0x1830` carries its TypeId at `+0x10`. Before every read and write Cinder
  compares it with the RichTextState TypeId that `Entity::read` itself checks (the `pcmpeqb` operand at
  `+0x39` of `0x6d5b72a`, RVA `0x11688040` here, taken from the matched function so it follows updates).
  A mismatch turns DraftStore off instead of reaching `Entity::read`'s panic path.
- **Linux** (2.0.101686 and 2.0.101989; `runtime/test/messagebox_native_test.cpp`, and 2.0.101989 itself run
  against a pretend Discord): the write is the same, with the same argument order. There is no `Entity::read` to call, it
  is inlined, so `entity_read` does what `pane_send` does: the entity from the map at `App+0x28`
  (`ui_entity_map_get`, nothing for one that is gone), its TypeId asked through the vtable (+0x18), and only then
  the text at `+0x30`. `rich_text_type_id` is that TypeId in Phoenix, the handle's is compared with it first.
  The finder takes the functions from `reset_composer`'s own closure and checks each of them.
- When a read fails, the text kept from before is dropped too: Enter must not take it for what is in the box now.
- Not checked: whether Phoenix ever shows two ChatPaneViews at once (a thread beside its channel); Cinder
  keeps one draft.

