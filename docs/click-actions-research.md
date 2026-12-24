# MessageClickActions for Cinder (static research)

Build: Discord Phoenix 2.0.101321. All addresses are RVAs (image base 0x140000000). They were checked in
both `sandbox-online\test-discord\phoenix-2.0.101321\Discord.exe` (the official one) and `sandbox-phx\Discord.exe`, where
the functions are identical. Static only: nothing here has run yet.

Confidence: **high** = read from code and cross-checked; **medium** = one inferred link; **guess** = not checked.
Sunbird (EUPL) was used for facts and techniques only, and no code was copied. Every
Sunbird-derived fact is tagged **[Sunbird, verified]** (checked against this exe) or **[Sunbird, unverified]**.

Target behaviour (Vencord `messageClickActions`): double-click on your own message starts an edit, double-click on
someone else's starts a reply (Shift = reply without mention), and Backspace held + click deletes the message
without a confirmation.

## TL;DR

- **Phoenix has one function per message command.** The menu's Edit, Reply and Delete items each call one of
  them, and Cinder can call them directly:
  `usize handler(const WeakEntity<ChatPaneView>* pane, App** app_slot, const uint64_t* message_id, Window* window)`
  - edit `0x6ab84fb`, reply `0x6ab865e`, delete `0x6ab9c8e`. (high; the signature is also a **[Sunbird, verified]**
    fact)
  - Each one upgrades the pane handle and runs `cx.update_entity(pane, closure)`. The closure reads
    **`window+0x4140` (Shift)** and passes it on. For reply it means "don't mention", and for delete it means
    **"skip the confirmation"**, which is Discord's own Shift+Delete behaviour. So a delete without the modal is the
    delete handler called with that byte set to 1 for the duration of the call (medium-high). Another way is
    `cinder_rest(4 /*DELETE*/, "/channels/{c}/messages/{m}")`, as Sunbird's quick-delete does.
- **Click detection:** do as Sunbird does. In a hook on the **row render `0xe464865`** (the same function as in
  `ui-inject-research.md`), wrap the returned row `AnyElement` in a `div()`. Push our own mouse-down listener into
  that div's `Interactivity`: `*(div+8)` is the `Box<Interactivity>`, the `mouse_down_listeners` `Vec<Box<dyn Fn>>`
  is at **+0x198**, and the push is `0x147c39(vec, data, vtable)`. GPUI calls the listener as
  `call(data, MouseDownEvent*, phase u8, Hitbox*, Window*, App*)`. `click_count` is the **u64 at event+0x08**, and
  `button` is the **byte at event+0x10** (Left = 2, Right = 3). The phase is Bubble = 0, Capture = 1. To check the
  hover, call `Hitbox::is_hovered(hitbox, window)` **`0x9b92300`**. `cx.stop_propagation()` is
  **`*(u8*)(app+0x5f0) = 0`**. Read the modifiers and Backspace with `GetKeyState` in the listener. (high for the
  offsets, medium for the effect of the whole wrap on layout)
- **The message id** is at **`row+0x7d0`** (the u64 formatted into `message-content-{}`). The `Rc<Message>` is at
  `row+0x7b8`, with the message at `+0x10` and its id at message`+0x1e8`. (high)
- **The one hard part is the pane handle** (`WeakEntity<ChatPaneView>`, 0x20 bytes, `TypeId` at handle+0x10). It is **not** reachable from the row render statically. There
  are two sources:
  (a) **certain:** Cinder's existing `message_menu_item` hook, where `*(WeakEntity**)ctx` is the pane (the Edit,
  Reply and Delete items clone it from there);
  (b) **heuristic [Sunbird, unverified offset]:** scan the stack memory that the row render's third argument (r8)
  points at for that TypeId.
  Plan: (b) with TypeId validation, (a) as a cache, and the press-via-menu fallback (section 6) when neither has a
  handle yet.
- Cinder's `kKindTable` in `context_menu.cpp` is off by one: **kind 2 is `"edit"`** (not `"reactions"`), kind 3 is
  reply, and kind 24 is delete. Cinder learns the ids from built items, so nothing breaks. It only logs "kind table
  disagrees" and stops using the fallback table. Fix it when convenient.

## 1. The menu items and what they call

`message_menu_item` `0x6c5c038` (`ctx` = rdx, `kind` = r8b) dispatches on `kind` through the jump table `0x144ad38c`.
Each case builds a label (`0xa145141(out, intl_key, flag)`), calls a per-item constructor
`ctor(out, rdx = *(void**)ctx, r8 = label, r9 = *(u64*)*(ctx+0x38) /*message id*/)`, then names the item
(`0x6aaf818(item, "edit", 4)`).

| kind | id | item ctor | inner ctor (writes tag 2, vtable at item+0x18) | click closure vtable | closure `call` (vt+0x28) | handler |
|---|---|---|---|---|---|---|
| 2 | `edit` | `0x6b58954` | `0x6b851db` | `0x142eaa08` (size 0x48) | `0x6bf6000` | **`0x6ab84fb`** |
| 3 | `reply` | `0x6b589fb` | (same shape) | `0x142eaa38` (size 0x48) | `0x6bf6020` | **`0x6ab865e`** |
| 24 | `delete` | `0x6b5948c` | `0x6b86033` | `0x142ead38` (size 0x48) | `0x6bf6220` | **`0x6ab9c8e`** |

(high; kinds read from the jump table, ids from the literal handed to `0x6aaf818`)

The **closure data** (0x48 bytes, the `Rc` payload at item+0x10) holds two cloned 0x20-byte handles at +0x00 and
+0x20 (`0x21d43d5` clones the pair from `*ctx`), plus **the message id at +0x40**. Its `call`
(`0x6bf6000`) passes that id as the third argument to `0x6ab84fb`, then its result to `0x162d8b1`.

That is `handler(rcx = &data.pane, rdx = closure arg 4, r8 = &data.message_id, r9 = closure arg 3 /*window*/)`.
The closure ignores its second argument (the click event). (high)

### The handler (edit, reply and delete have the same shape and size, 0x130)


1. `0x9b93e00(&tmp, rcx)` is `WeakEntity::upgrade`. The handle is `{u32 slot, u32 gen, Weak<RefCounts>* (-1 =
   dangling), TypeId[16]}` (0x20 bytes). It returns 0 when the pane is gone (no-op). (high)
2. `r14 = *rdx`, so the second argument points at a slot that holds `&mut App` **[Sunbird, verified: Sunbird passes
   `&app` from a mouse listener]**.
3. It builds a 3-pointer closure `{&(msg_id_ptr, window), &entity, &done}` and calls
   `0x9b8cef0(app, &entity, "discord_desktop_chat::chat::pane::ChatPaneView", 0x2e, &closure, vtable)`, which is
   `update_entity`. The vtables are `0x142f00b8` edit, `0x142f00e0` reply and `0x142f0360` delete. (high)
4. The update callbacks (`0x6c14810` edit, `0x6c14910` reply, `0x6c15880` delete) check the entity's TypeId against
   `0x115f7320`, then call `0x6d811c5(pane_ref, cmd, msg_id, window, ...)`. That function reads **`[window+0x413e]
   >> 16 & 1` = the byte at `window+0x4140`** and passes it as a bool to the runner `0x679752d` through the shim
   `0x6d32b21`. (high)

`MessageCommand` numbers (`chat/message_command.rs`; jump table `0x142cec3c` in the runner, 13 cases): **0 reply,
1 edit, 12 delete**. The other numbers (2, 4..11) have callbacks `0x6c14b10, 0x6c14a10, 0x6c15c90, 0x6c153d0,
0x6c152d0, 0x6c151d0, 0x6c14fe0, 0x6c14d00, 0x6c14e00` (not mapped). **[Sunbird, verified]** for 0 = reply and
1 = edit.

What the runner does with the bool (named `flag` below):

- **delete (case 12, `0x67976a9`)**: `skip = 1` if `flag`. Otherwise it reads the message, and `skip` comes from
  `0xc32d94e(...)` (probably a "no confirmation needed" rule, for example a failed or ephemeral message). Then
  `0x69e9bd6(pane, cx, msg, skip)` -> `0x6cbc338`, an indirect call through a per-window hook table. So
  **Shift = no confirmation** (medium-high: the bool comes from the Shift byte and is only passed on, and the modal
  itself is behind the indirect call, so it was not seen).
- **reply (case 0)**: `should_mention = !(flag || <message rule>)`, then `0x69e9b93` -> `0x6cbc4f9`. Shift = no
  mention, as in Vencord. (medium-high)
- **edit (case 1, `0x67977ea`)**: `0x69e9b80(pane, msg_id)` -> `0x6cbc45f`. It ignores the bool. (high)

The window's modifier block is at `window+0x413e`: `+0x413e` control (guess), `+0x413f` alt (guess), **`+0x4140`
shift** (high: `0x683c1b6` also reads `[window+0x4140]` before a reply). The order follows gpui's `Modifiers`
{control, alt, shift, platform, function}.

### Signature to call

```cpp
// RVAs 0x6ab84fb (edit), 0x6ab865e (reply), 0x6ab9c8e (delete). UI thread only.
using MsgCmd = uintptr_t (__fastcall*)(const uint8_t* pane /*WeakEntity, 0x20 B*/, void** app_slot,
                                       const uint64_t* message_id, void* window);
// returns 0 on success; non-zero = the update did not run (pane released) -- treat as "not handled".
```

The handler takes its own strong reference, so a byte copy of the handle is fine. It does not need a weak count of
its own while the call runs **[Sunbird, verified by reading the upgrade path]**.

Delete without the modal (UI thread, synchronous: `update_entity` runs the callback before returning):

```cpp
uint8_t* shift = (uint8_t*)window + 0x4140;
uint8_t saved = *shift; *shift = 1;
cmd_delete(pane, &app, &id, window);
*shift = saved;
```

If that offset ever fails the shape check, use `cinder_rest(4, "/channels/" + ch + "/messages/" + id, "", cb)`
instead. That path needs the channel id (from Cinder's gateway cache) and the message disappears only when
MESSAGE_DELETE arrives.

## 2. Where clicks can be seen: wrapping the row

The row render is the same function as `msg_row_render` in `ui-inject-research.md`: **`0xe464865`**. **[Sunbird, verified]**: it is the only function loading the
`"chat-visit-"` key (`0x164e72e0`).

- Signature (Win64): `AnyElement* (AnyElement* sret /*rcx*/, Row* row /*rdx*/, void* a2 /*r8*/, void* a3 /*r9*/,
  s0..s6 on the stack)`. Its only caller is the 0x52-byte forwarder `0xe47f8c9`, which builds the stack arguments:
  `[rsp+20]` a pointer, `[rsp+28]` f32, `[rsp+30..58]` two 16-byte blocks, and `[rsp+40]` = 0. A hook must pass all
  seven stack qwords through (Sunbird does the same). (high)
- `row+0x7d0` = **message id** (u64; `0x6d6cd20` formats it into `message-content-{}` with u64 Display `0xa0580c0`)
  (high). `row+0x7b8` = `Rc<Message>` (RcBox; message at +0x10; id at RcBox+0x1f8) (high).
  **[Sunbird, verified]** (row id plus `rc`/`value` paths).

### gpui pieces (all high unless noted)

| piece | value | evidence |
|---|---|---|
| `div()` | `0x9df0510` (already in `kFns`) | stores `Box<Interactivity>` (0x4f0 bytes, arena or heap) at **div+8**, arena tag at div+0 |
| mouse-down listeners | **`Interactivity+0x198`** (`Vec{cap,ptr,len}` of `Box<dyn Fn>`, 16 B each) | 360 listener vtables pushed there, 274 of which test the phase; mouse-up is +0x1b0 and mouse-move +0x1e0 (those listeners read a position and a pressed button at +8). The double-click listener `0xd144690` (pushed to +0x198) checks `[ev+8] == 2` |
| push | `0x147c39(Vec* v, void* data, const void* vtable)` | every `on_mouse_down` monomorph ends with a jump there with the Interactivity pointer moved on by 0x198 |
| listener call ABI | `call(data, const MouseDownEvent*, u8 phase, const Hitbox*, Window*, App*)`, Win64 (5th and 6th on the stack) | every listener body |
| phase | **Bubble = 0, Capture = 1** | 229 mouse-down listeners act on 0 (they stop on any other value) and 45 on 1. **[Sunbird, verified]** (`PHASE_BUBBLE=0`, `PHASE_CAPTURE=1`) |
| `MouseDownEvent` | `+0x00` position (2 x f32), **`+0x08` click_count u64**, **`+0x10` button u8** (0/1 = Navigate back/forward niches, **2 Left**, 3 Right, 4 Middle) | `0xd144690`: `cmp qword [ev+8],2`; many `cmp byte [ev+0x10],2`. **[Sunbird, verified]** (`CLICK_COUNT=0x8`, `BUTTON=0x10`, `LEFT=2`, `RIGHT=3`). The modifier offsets in the event were **not** found, so use `GetKeyState` |
| `Hitbox::is_hovered` | `0x9b92300(const Hitbox*, Window*) -> bool` | called by every listener with `rcx = hitbox` |
| `cx.stop_propagation()` | `*(uint8_t*)(app + 0x5f0) = 0` | 86 listeners end with `mov byte [cx+0x5f0],0` (medium-high; **[Sunbird, unverified value]**: Sunbird locates the same `propagate_event` field) |

### The wrap (in the row-render detour, after the original returns)

```cpp
// sret holds the row's AnyElement (0x20 bytes). UI thread, inside render (arena live).
uint64_t id = *(uint64_t*)(row + 0x7d0);
DivBuf d; fn<DivNew>(F_DIV)(d.b, &kLoc);                 // or flex_col for a vertical stack
uint8_t* inter = *(uint8_t**)(d.b + 8);
push(inter + 0x198, (void*)id, kRowPressVtable);         // ZST trick: vtable size 0, drop no-op; data = id
DivBuf e; fn<DivChild>(F_CHILD_ANY)(e.b, d.b, sret);     // moves the row in
fn<DivIntoAny>(F_DIV_INTO_ANY)(sret, e.b);
```

- **The ZST listener [Sunbird, verified]:** the vtable is `{noop_drop, size 0, align 1, call, call, call}`. With size
  0, gpui never frees `data`, so the message id fits in the data pointer. Cinder could also allocate a small
  capture with `alloc_or_oom`, as `set_callback` does. Then size and align must be real and the drop slot must be
  null or a no-op.
- The div gets a hitbox only because it now has a mouse listener (gpui inserts hitboxes for interactive divs).
  The wrapped row keeps its own hitboxes and listeners.
- **Layout risk (medium):** the wrapper is one more flex level around every row. Sunbird uses a vertical stack with
  gap 0. Check live that grouped messages, the hover toolbar and full-width embeds do not shift.
- Only wrap when the plugin is enabled. Zero cost otherwise.

### The listener

```cpp
void __fastcall row_press(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (phase != 1 /*Capture*/ || !is_hovered(hitbox, window)) return;   // capture = before the row's own handlers
    uint64_t clicks = *(uint64_t*)(ev + 8); uint8_t button = ev[0x10];
    if (button != 2) return;
    bool back  = GetKeyState(VK_BACK) & 0x8000;     // the message being dispatched: GetKeyState is exact
    bool shift = GetKeyState(VK_SHIFT) & 0x8000, ctrl = GetKeyState(VK_CONTROL) & 0x8000;
    uint64_t id = (uint64_t)data;
    if (back)              -> delete (own message or MANAGE_MESSAGES), stop_propagation
    else if (clicks == 2)  -> own ? edit : reply(shift = no mention), stop_propagation
}
```

- Capture phase **[Sunbird, verified as a technique]**: it runs before the row's bubble listeners. Sunbird also
  stops the event after starting an edit, because otherwise the pane's bubble handler focuses the composer and
  takes the focus back from the edit box. Do the same: `*(u8*)(app+0x5f0) = 0`.
- Backspace: the row listener sees the click, not the key. `GetKeyState(VK_BACK)` gives the key's state at the time
  of the current input message, so no keyboard hook is needed. The Backspace key-down itself goes to whichever
  field has focus (as in Vencord).
- "Own message": Phoenix's author field was not found (see `ui-inject-research.md` section 4). Use Cinder's gateway
  `id -> {author, channel}` cache plus the `READY` user id. **[Sunbird, unverified]**: Sunbird gets the author by
  serializing the message with Phoenix's own serializer (the function loading `"mention_everyone"`), which is a
  possible second source.

## 3. Getting the pane handle (`WeakEntity<ChatPaneView>`)

- Type: `discord_desktop_chat::chat::pane::ChatPaneView`. Its TypeId is stored at `0x115f7320` and again at **`0x142dc4b0`, just before the name string at `0x142dc4c0`** (a good
  locator anchor). Handle layout: `+0 u32 slot, +4 u32 generation, +8 Weak ptr (-1 = dangling), +0x10 TypeId`.
  (high)
- **Source A, from the context menu (high):** in `message_menu_item(out, ctx, kind, flag)`, `*(uint8_t**)ctx`
  points at the pane handle (0x20 bytes), followed by a second handle. The menu items clone exactly these 0x40
  bytes, and the click closure hands the first 0x20 to the handler as `pane`. Cinder already hooks this function,
  so it should copy the handle into a per-process cache on every menu build (after checking the TypeId at +0x10).
  Limitation: a right-click is needed once before double-click can act directly.
- **Source B, from the row render [Sunbird, unverified for this build]:** Sunbird scans up to 0x1000 bytes from the
  row render's third argument for the TypeId and takes the 0x20 bytes that start 0x10 before it. Sunbird's comment
  says "0xe0 past the third argument on Windows". **On 101321 `a2` is `&local` at `[rbp+0x1588]` in `0xc02fcd0`, and
  +0xe0 from there lands in that function's saved registers**, so the fixed offset does not hold here. A bounded
  scan could still reach an ancestor frame that holds the handle. Read with SEH (`__try`), accept a hit only if the
  TypeId matches, the Weak pointer is not 0 or -1, and the slot/gen look sane. Cache per message id.
- Not used: the "reply from elsewhere" path `0x6b5e600` (reached from closure `0x683c110`). It finds the pane
  through a workspace (`view+0xef0` dyn, downcast with the panic text "the app makes the workspace with chat's pane
  views", pane slots at workspace +0x10/+0x28/+0x40/+0xb0 picked by a u8). It is more stable in principle, but it
  needs the root view, which was not traced.

## 4. Fallback without a handle: press the menu item (technique **[Sunbird, verified as feasible]**)

When no pane handle is cached yet:

1. In the listener, record `pending = {message id, "edit"|"reply"|"delete", window, app, time}` and rewrite
   `ev[0x10] = 3` (Right). The row's own bubble listener then opens the context menu for that message, as on a
   real right-click.
2. In Cinder's `build_hook` for that message, after the stock builder made kind 2, 3 or 24, call the item's click
   closure: `((ClickFn)vt[5])(data, nullptr, window, &app)` with `data = *(u8**)(item+0x10)` and
   `vt = *(void***)(item+0x18)` (`call` ignores the event). At that moment, also save `*ctx` as the pane handle
   (source A).
3. Hide that menu for about 1 s (return none for every kind) so it does not flash. Sunbird does the same, because
   Phoenix rebuilds the menu every frame.

Delete through this path still shows the modal unless `window+0x4140` is set around the call (section 1).

## 5. Locators (for `vp-symbols.json` / phxpatch)

| symbol | RVA | anchor / shape check |
|---|---|---|
| `msg_edit_handler` | `0x6ab84fb` | loads vtable whose call_mut is the cmd-1 callback; passes the "…ChatPaneView" name (0x2e long) to update_entity |
| `msg_reply_handler` | `0x6ab865e` | same, cmd 0 |
| `msg_delete_handler` | `0x6ab9c8e` | same, cmd 12 |
| `menu_edit_click` | `0x6bf6000` | passes its arguments on to the handler, with self + 0x40 as the third |
| `menu_reply_click` | `0x6bf6020` | |
| `menu_delete_click` | `0x6bf6220` | |
| `msg_command_runner` | `0x679752d` | only caller of `message_command.rs:84` fn `0x69e9a1d`; switch on dl over 13 cases |
| `msg_command_mods` | `0x6d811c5` | **gives the Shift offset**: tests bit 16 of the word at window + 0x413e |
| `row_render` | `0xe464865` | only loader of `"chat-visit-"` |
| `row_id_off` | `0x7d0` | `lea rax,[rcx+0x7d0]` right before `lea rdx,"\x10message-content-"` in `0x6d6cc20` |
| `div` | `0x9df0510` | existing `kFns`; `mov [rsi+8], rdi` = Interactivity box |
| `listeners_push` | `0x147c39` | tail of every `on_mouse_down` monomorph |
| `mouse_down_vec_off` | `0x198` | the offset added before the listener is pushed |
| `hitbox_is_hovered` | `0x9b92300` | `rcx=r9 (hitbox), rdx=[rsp+..] (window)` in listeners |
| `app_propagate_off` | `0x5f0` | `mov byte [cx+0x5f0],0` at the end of listeners |
| `weak_upgrade` | `0x9b93e00` | first call in every handler |
| `update_entity` | `0x9b8cef0` | |
| `pane_typeid` | `0x142dc4b0` | 16 bytes before `"discord_desktop_chat::chat::pane::ChatPaneView"` |
| `message_menu_item` | `0x6c5c038` | existing; kind 2 = edit, 3 = reply, 24 = delete |

Also in `kFns` already: `child_any` `0x9a432b0`, `div_into_any` `0x9cd5020`, `flex_col` `0x9e16ae0`, `alloc_or_oom`
`0x14f126`.

## 6. Recommended plan

1. **Command API (no UI yet):** add `cinder_message_command(kind, message_id, pane, app, window)` wrapping the three
   handlers, with the Shift-byte swap for delete. Cache the pane handle from the existing `build_hook` (source A).
2. **Row wrap + listener:** a MinHook on `row_render` that forwards all arguments, then wraps `*sret` as in section 2
   when the plugin is on. At first the listener only **logs** `(id, clicks, button, phase, back, shift)`.
3. **Plugin logic** (`messageClickActions`): own check via the gateway cache. Double-click on your own message =
   edit, on someone else's = reply (Shift = no mention: the handler reads `window+0x4140`, which already reflects
   the real Shift). Backspace + click = delete (own messages first; MANAGE_MESSAGES later through the permission
   data Cinder has). Settings as in Vencord (`enableDeleteOnClick`, `enableDoubleClickToEdit`,
   `enableDoubleClickToReply`, `requireModifier`).
4. **No handle yet:** the menu-press fallback (section 4), which also fills the handle cache.

## 7. Live verification order

1. Hook `row_render`, log `row+0x7d0` for visible rows and compare with known message ids. Also run the source-B
   scan and log the offset (relative to `a2`) where the ChatPaneView TypeId is found, if any.
2. Hook `message_menu_item`: on a right-click, log `*ctx` (TypeId at +0x10 must match) and compare it with the
   source-B hit. Check that the handle stays the same across channel switches, and whether a thread side pane has
   its own.
3. Add the wrap with a log-only listener: is it called once per press? Is `phase` 1 then 0? Is `click_count` 1 and
   then 2 on a double-click? Is `button` 2 for left? Does the layout look unchanged (grouped rows, hover toolbar,
   embeds, scrolling)?
4. From the listener, call `msg_reply_handler` on a double-click. The reply bar must appear. Test Shift for the
   mention toggle.
5. Call `msg_edit_handler` on your own message. Does the editor open and keep focus (with `app+0x5f0 = 0`)?
6. Call `msg_delete_handler` without the Shift override (the modal should show), then with `window+0x4140 = 1` (it
   should not). Check that the byte is restored.
7. Fallback: with the handle cache cleared, double-click and check that the menu opens, the item is pressed and the
   menu is hidden.
8. Fix `kKindTable[2] = "edit"` in `context_menu.cpp` once step 2 shows the learned ids.

## 8. Open questions

- Delete: the modal itself sits behind the indirect call `0x6cbc338`. That Shift skips it is inferred from the bool
  plumbing and Discord's behaviour (medium-high), so confirm live (step 6).
- `0xc32d94e`, the "no confirmation needed" rule used when Shift is up, was not read.
- `MouseDownEvent` modifier offsets were not found (`GetKeyState` is used instead).
- Source B (frame scan) is unproven on 101321. Source A always works after one right-click.
- The row render may not run every frame for every row (closure caching, see `ui-inject-research.md` section 8). A
  row rendered before the plugin was enabled has no listener until it re-renders.

## 9. Linux (2.0.101686 and 2.0.101989)

Found by `scanner/src/finders/clicks.rs`, with exactly one answer for each on both builds. The code is the same as
on Windows, in the System V calling convention:

- **Edit and Reply** (`click_msg_edit_handler`, `click_msg_reply_handler`): the same signature,
  `usize handler(const WeakEntity<ChatPaneView>* pane, App** app_slot, const uint64_t* message_id, Window* window)`.
  Found from the message menu: the entry `"edit"` or `"reply"` in `message_menu_entry_item`, the 0x48-byte click
  closure its item gets, and the function that closure calls with the id at `closure+0x40`.
- **ChatPaneView's TypeId** (`chat_pane_type_id`): the 16 bytes the handlers' inner closures compare the entity's
  type with. The type's name does not follow it, as it does on Windows.
- **Modifiers** (`window_modifiers`): `window+0x43e6` on 2.0.101686 and `window+0x43e8` on 2.0.101989, Shift at +2.
  They are what a click's `shiftKey`, `ctrlKey` and `altKey` come from.
- **Row render** (`click_row_render`): the one function using `"chat-visit-"`. It takes `(sret, row, 4 words, one f32
  in xmm0, 4 words on the stack)`. The finder checks the float and the stack words, since the hook must pass on
  exactly those. The message id is at `row+0x7f8` on both builds (`row_message_id`).
- **The pane handle** comes from the message menu (source A) and from every chat bar as it is built: its builders get
  the pane's `Context<ChatPaneView>`, which is `{&mut App, WeakEntity<ChatPaneView>}`. Cinder keeps each pane's handle
  with the channel it shows (`runtime/ui/pane_list.h`), so an edit or reply starts in the pane of the clicked
  message's channel, also with a thread open beside it. No stack is scanned (source B).
- **Backspace** (`runtime/platform/linux/keys.cpp`): Linux has no `GetKeyState`, so Cinder keeps the held keys
  itself. On Wayland only a client's own `wl_keyboard` tells it about keys. Phoenix's Wayland library gives every
  object one dispatcher through `wl_proxy_add_dispatcher`; Cinder hooks that function before Phoenix's `main()` and
  puts its own dispatcher in front of the keyboard's. Enter (which lists the keys already down), leave and key
  events update a table of bits (`held_keys.h`). A keyboard that goes away with a key down says neither, so the table
  is also cleared when Phoenix destroys it (`wl_proxy_destroy`). Under X11 it asks the server at the click (`xcb_query_keymap`).
  Both are public ABIs, so nothing depends on the Discord build. Keys are not logged, stored or given to plugins:
  a plugin only learns at a click whether Backspace was down.
- **Plugin keybinds** come from the same listener, on X11 from the functions that hand a program its next event
  (`xcb_poll_for_event` and the two like it, hooked the same way). A press that a plugin asked for goes to that plugin,
  and neither it nor its release goes to Phoenix; everything else passes unchanged. The modifiers are the event's own
  (on Wayland the compositor's last `modifiers`), and a letter is looked up in the user's layout: the keymap the
  compositor sent, read with libxkbcommon, or the X server's keyboard mapping. Of a layout changed with `setxkbmap`
  the X server tells Cinder's own connection only: one that uses XKB, as Phoenix's does, gets no `MappingNotify`. A Wayland client repeats a held key
  itself, so Cinder does it for a key Phoenix never saw, at the rate of `repeat_info`. If Phoenix reads its X11 events
  some other way, no key is ever seen there and keybinds do nothing; `cindercore.log` has a line `keys: Phoenix gets its X11
  keys from ...` when it does. Not checked in a real Discord yet.
- **The replies they start** run between two frames (`modal_run_ui`, as modals open), not from a mouse move, in the pane
  of the selected channel.
