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

- The second caller is `0x6e1785f` (`pane_pickers.rs:1629`, the picker sends). It is harmless, because only texts
  that start with `/` and match a Cinder name are touched. (high)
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

**A bot command chosen on purpose still works:** with the arrow keys and Enter, with Tab, or with a click, also
when it has the same name as a Cinder command. A name that is only begun (`/prev`) is no Cinder command, so Enter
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

## 9. Linux

`scanner/src/finders/composer.rs` finds the same functions in the Linux builds; the runtime code is the one Windows
uses, with the System V registers. Addresses on 2.0.101989 (2.0.102170 has the same code, moved):

| Symbol | Address | Known by |
|---|---|---|
| `submit_classify` | `0x173903e8` | the one caller of the function with panic Locations in `ops/submit.rs`, `outbox.rs` and `i18n.rs` |
| `pane_send` (not a symbol) | `0xea26f44` | the caller of it that first looks at the picker's state, +0x980 |
| `autocomplete_enter` | `0x140ae8f0` | what `pane_send` asks about the box, `lea rdi, [pane + 0x1a90]` (field `pane_composer`) |
| `picker_enter`, `picker_move` | `0xea2cabc`, `0xea2c3aa` | entries 6 and 5 of the picker's table, whose entries are thunks here |
| `entity_read_rich_text` | `0xb4c4a2d` | `Entity::read` with the RichTextState TypeId that `pane_send` compares |
| `rich_text_set_text`, `entity_handle_clone`, `entity_weak_drop` | `0xe5d0cbc`, `0x1664fe10`, `0xc310120` | the calls of `reset_composer`'s closure |
| `composer_sticker_draft` | `0x10ca996e` | it ends in `rule(source, text, len, uploads, stickers)`; the picker's caller passes 0, the autocomplete's 1 |
| `gif_picker_chat_pick` | `0xea3c85c` | the caller of `submit_classify`'s other caller, with the insert closure on the flag's other way |
| `composer_plus_clicked` | `0xea4b1c0` | the closure of the "ta-attach" button's click listener; field `composer_plus_bounds`, +0x478, is the cell cloned right after the button's key |
| `chat_pane_update` | `0xe71b15f` | what that listener hands its closure: runs it on the pane if the pane is still there |

The finder also reads `pane_send`'s jump table: outcome 3 has to go straight to the way out, and 4 to
`f(pane, window, cx)` without a look at the rest of the outcome. Where one step has no answer or more than one, the
symbol is missing and its hook stays off. `SmolStr::new` is not hooked on Linux (it makes every text): the character
counter's number is changed at its one call (`char_counter_number_call`).

Seen working in the real client with a made-up account on a local server: a command typed in full with the picker
closed and with a row highlighted (it runs, the box is cleared, no request has its text), the arrow keys and Enter (the
row is chosen), a cancelled message (kept in the box), inserted text, a picked sticker, a picked GIF, and
BetterUploadButton's two clicks on the "+" (the menu does not open through a window on top).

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
- Not checked: whether Phoenix ever shows two ChatPaneViews at once (a thread beside its channel); Cinder
  keeps one draft.

