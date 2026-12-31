# Modals on Phoenix (research for a Cinder `openModal`)

## 0. Built and tested (runtime/ui/modal.cpp, js/@utils/modal.js)

Live on 2.0.101321: `openModal` opens a Cinder tree in Phoenix's modal layer (backdrop,
centring), `closeModal` closes it, a click on the backdrop closes it and is noticed, `onCloseCallback`
runs, and 10 open/close cycles ran without a crash. What the static notes below got wrong or left open:

- **open's first argument is not `Window*`.** It is a borrowed `&WeakEntity<Workspace>`
  `{u32 generation, u32 index, Weak<entity map>*, TypeId}`; `0x697fcd6` upgrades it (`0x9b93e00`) and
  checks the TypeId against `0x115f7300`. Phoenix's callers keep that handle in closures; it is in
  neither the Window (scanned 0x20000 bytes) nor the chat pane. Cinder hooks `0x697fcd6`, which every
  workspace action runs, and keeps the last handle it resolved.
- **The key is not a `String`.** It is Phoenix's 0x18-byte small string (tag byte: below 0x18 inline,
  0x19 an `Arc<str>`), built by `0xaefc9a9(out, ptr, len)` and read by `0x2eed70`. A hand-built
  `{cap, ptr, len}` opens fine (open never compares keys) but close-by-key then never matches.
- **Close by key (`+0x698`) works** once the key is right, also for modals the Workspace puts in a pane's
  layer (`open_modal` took the `0x6f87d9a` path here; close finds it through `0x727ca85`/`0x959e4d0`).
- **Dismissal:** the backing `FieldState` entity is released when the layer drops the modal. Cinder
  polls its entity-map slot (`map+0x20` slots, `+0x28` len, 16-byte entries `{count, generation}`, as
  `0x9b93e00` reads them) every 250 ms while a modal is open.
- **Where to call from:** a message-only window created on the UI thread from the first chat bar render;
  `PostMessage` to it runs open/close between frames, outside any entity lease. No window subclassing.
- **Escape** closes the top window (seen on Linux 2.0.102204), one at a time.
- **Not working yet:** enter/exit animation.
- **`opts`** (passed as Phoenix's own phone-verification modal does: `1, 0x11624c60`) sets one byte of the
  default options: the window lies above all others and what is under it stays visible. A window opened from it
  without that byte, as Discord's profile is, is then drawn under its dark backdrop. On Linux Cinder puts the byte back
  (`ui/modal_options.h`, seen on 2.0.102204); Windows wasn't looked at.
- Build constants that are not yet found by pattern: the hook table `0x1c6d73d8`, its slots `+0x658` /
  `+0x698` (checked against `0x649d330` / `0x649b6e0` before use) and `opts_vt 0x11624c60`.
  `workspace_lookup` and `smol_str_new` are in `gen_native_patterns.py`.

## Static notes (before the build)

Static RE on 2.0.101321 (`sandbox-phx/Discord.exe`). Goal: let a plugin open a
modal (Vencord's `openModal` / `ModalRoot` / `ModalHeader` / `ModalContent` / `ModalFooter`) whose body
is a Cinder element tree, built per frame by `native_tree_build` (`runtime/ui/native_page.cpp`) like the
chat bar slot.

## 1. Summary

- Phoenix's modals are a **workspace modal layer** (`discord-desktop-workspace/src\modal.rs`), opened
  through a **global hook table** of function pointers. The layer is handed a **keyed, type-erased view
  handle** `{Entity, render fn, type name}`. It never sees the view's type otherwise (high for the
  shape, medium for "nothing else").
- Because the handle carries its own **render fn pointer**, Cinder can supply a C++ render function. That
  function builds the JS tree into the `AnyElement` out-param each frame. No Rust monomorph of our own is
  needed (medium).
- The handle still needs **a live entity**. Cinder already creates `FieldState` entities for settings
  fields (`F_FIELD_NEW`), so one private, otherwise unused entity per modal can back it (medium).
- Closing is **by key** through another hook (`+0x698`, medium). Escape and backdrop handling were not
  traced (low).
- Opening runs `update_entity` on the **Workspace**. So it must not run inside a render. The chat bar hook
  is inside the Workspace render, so open from outside a frame. See section 5 (high for the constraint).

## 2. The hook table and "open modal"

- **Hook table:** a static struct of function pointers at **`0x1c6d73d8`**, returned by **`0x8353a74(any)`**
  (null when not initialised: `[0x1c6d84a8] != 0` or the gate `0x8292337` fails). It is filled by
  **`0x640a3cc`**: one function pointer stored per slot, 357 slots. (high)
- Slots near the modal ones:

  | off | fn | what |
  |---|---|---|
  | `+0x650` | `0x649d2e0` → `0x631452e` | open variant: key + handle, no options (medium) |
  | **`+0x658`** | **`0x649d330` → `0x63146a8`** | **open modal: key + handle + options** (high) |
  | `+0x660` / `+0x668` | `0x649d3a0` / `0x649d3f0` | take a 0xf0-byte struct plus 2 args → `0x6314825` / `0x63149e4` (workspace). Popover openers? (low) |
  | **`+0x698`** | **`0x649b6e0` → `0x6313377`** | **close modal by key** (medium) |

- **`+0x658` signature:**
  ```
  void open(Window* w,              // rcx
            RustString* key,        // rdx  {cap, ptr, len}, moved
            ModalHandle* h,         // r8   0x38 bytes, moved
            u64 has_opts,           // r9   1 in every caller seen
            const void* opts_vt,    // [rsp+0x20]
            App* app)               // [rsp+0x28]
  ```
  `0x63146a8` gets the window's `Entity<Workspace>` through `0x697fcd6(out, w)`. It runs
  `update_entity(app, ws, "discord_desktop_workspace::workspace::Workspace", 0x2f, env, vt 0x11e13f08)`,
  whose `call_mut` `0x6358a40` calls **`Workspace::open_modal` `0x62ddec3`**. If there is no workspace, it
  drops the args (`0x62f9bdd`). (high)
- **`ModalHandle` (0x38 bytes)**, as built by the monomorph `0x1cb074` (`open_modal::<V>`):
  ```
  +0x00  Entity<V> handle (0x20: id, Weak<EntityRefCounts>*, TypeId)   strong, moved in
  +0x20  render fn                                                    0x869f3d0 for that V
  +0x28  &str type name ptr  -> "leyline::modal::ModalView"            (0x1164e610 there)
  +0x30  len 0x19
  ```
  (high)
- **Options:** `opts_vt` = `0x11624c60`. It is a ZST `dyn FnOnce` vtable `{drop 0, size 0, align 1, call 0x2b37e0}`.
  `0x2b37e0` copies a 0x157-byte struct and sets its byte `+0x157 = 1`: an options modifier (something
  like "dismissable"). Pass the same vtable with `has_opts = 1`, or try `has_opts = 0`. (medium)
- **Callers:** `0x22c8a8(w, key_ptr, key_len, &Entity<V>, App*)` makes the key `String`
  (`0xaefc9a9(out, ptr, len)`) and calls `0x1cb074(w, &key, &entity, &cx)`. Example: the phone
  verification modal, key `"PHONE_VERIFICATION_MODAL_KEY"`, from `0x12bb10`. A second wrapper,
  `0x22c9ac`, is used with the same key on another branch. (high)
- Modal keys are plain strings (`*_MODAL_KEY`, `account-modal`, ...). Use a key like `cinder:<id>`.

## 3. The render fn (where Cinder plugs in)

`0x869f3d0` (one V's render fn) is called by the layer as:

```
AnyElement* render(AnyElement* out,        // rcx, 0x20 bytes written
                   const ModalHandle* h,   // rdx
                   Window* w,              // r8
                   App* app)               // r9
```

For a real V it does this: strong-clones the entity (`0x9c26b40`, `AnyEntity::clone`, anchored by
"detected over-release of a entity"), checks V's TypeId (`0x11654160`), then runs
`update_entity(app, &e, "leyline::modal::ModalView", 0x19, env, vt 0x14dc2180)`. Its `call_mut`
`0x8770c30` calls `V::render` and converts the result into `AnyElement`. Then it drops the clone
(`0x9c26e10` / `0x1596910`). (medium-high)

**Cinder:** its own `render(out, h, w, app)` ignores `h->entity` and builds the plugin's tree with
`native_tree_build(node, out, click)`. That writes the same 0x20-byte `AnyElement`, from `Div::into_any`.
Our render never leases the entity, so the entity's type does not matter.

The modal frame (backdrop, card, header, close button) is then Cinder's to draw in the tree. Optionally it
can use leyline's `hosted::modal::Modal` component (a 0x4b0-byte builder: `on_close` at `+0x3c0/+0x3c8`
sets a `Box<dyn Fn>` with vtable `0x11625030`, see `0x1ccfb6`). Its constructor was not found. (low)

## 4. The backing entity

The layer owns the handle's `Entity` and drops it when the modal closes. Choices:

- **Preferred:** a fresh `FieldState` entity made the way `native_page.cpp` makes settings fields
  (`F_FIELD_NEW` → `StringField::entity[0x20]`). Move it into the handle and let the layer drop it.
  Nothing else references it. (medium)
- **Fallback:** a strong clone of an existing long-lived entity (`0x9c26b40(out, &handle)`), e.g. the
  composer's `pane+0x1830`. Its drop only decrements the count. The risk is any layer code that reads or
  updates the modal entity while that entity is leased. (medium-low)
- Do not use the Workspace entity: it is leased while the layer renders.
- Making a new entity type from scratch (`cx.new::<V>`) is monomorphised (`0x75d2b8a` is the inlined
  `cx.new(|cx| V::new(..))` for the phone verification modal). No non-generic insert entry was found. (low)

## 5. Threads and when to call

- Everything is UI-thread only. `open` and `close` both `update_entity` the **Workspace**. During any
  render under the Workspace that panics ("already being updated"). That includes the chat bar builders
  `ui_inject.cpp` hooks. (high)
- Safe points are where no entity is leased:
  1. **Window message, recommended.** JS queues the request. Cinder posts a private `WM_APP+n` to the
     `Zed::Window` HWND (the same enumeration as `native_page_request_redraw`, `redraw_one`). Subclass
     the window proc and handle the message before gpui's: that is between frames, from the message pump.
     The `Window*` and `App*` to use are captured from the chat bar hook (`a3` = `&Window`,
     `*(App**)s0` = `App*`); both live for the session. (medium)
  2. **gpui `App::defer` / `push_effect`** called from the chat bar hook. The callback then runs after the
     current update in `flush_effects`. Not located: `defer` is generic and inlined. (low)
  3. **Inside a Cinder mouse-down listener** (event dispatch, nothing leased). This only works when the
     open is decided natively at click time; JS clicks are posted asynchronously. (medium)
- Re-render: the layer calls our render fn on each Workspace render. After JS state changes, call
  `native_page_request_redraw()` as the slots do. (medium)

## 6. Closing

- **By key:** `0x8352a51(arg, key_ptr, key_len, App*)` resolves `0x822be05(out, arg, App*)`, a 0x20-byte
  workspace handle dropped with `0x1596910`, so probably weak. It then calls **`hooks+0x698`**
  `(&ws_handle, key_ptr, key_len, App*)` → `0x6313377`, which runs `update_entity(Workspace, vt
  0x11e13c60)` → `call_mut 0x6357460` → **`0x72cfd09`** (probably `Workspace::close_modal(key)`).
  The tiny wrapper `0x100d30` does this for `PHONE_VERIFICATION_MODAL_KEY`. (medium: the void return and
  key-only args suggest close, but it was not checked against open/close behaviour.) The same lease rule
  applies.
- **Escape / backdrop:** not traced. The layer probably handles them itself, because the handle has no
  other hook. Cinder must notice a modal that went away to run `onClose`: its render fn stops being called,
  or the backing entity is released. (low)
- `leyline::modal::ModalEvent` (`0x14dff374`, used by `0x8e9b330`) is the view-side dismiss event (cf.
  Zed's `DismissEvent`). Emitting it is generic. Close by key instead. (low)

## 7. Alternatives

- **Popovers:** `leyline::hosted::popover::{PopoverLayer, Popover, MultiStepPopover}`,
  `..._overlays::popover_layer::{PopoverLayerView, PopoverLayerMsg}` (`leyline/src\hosted\popover.rs`, refs
  `0x84c9530`, `0x84c9670`). Hook slots `+0x660` / `+0x668` (0xf0-byte arg struct) are the likely openers.
  A popover anchored to the chat bar button would suit SendTimestamps' picker. Not traced. (low)
- **Cinder-only overlay:** a slot node with `zIndex` is already `deferred(child).with_priority(n)`
  (`add_layered`). A full-window backdrop also needs absolute position and insets in `tree_style`. Their
  `StyleRefinement` offsets are not mapped; `kWidth` etc. are. Or it needs `gpui::elements::anchored::Anchored`
  (type name `0x15281a69`, used by `0x113cf6f0`), whose `into_any` monomorph was not found. This avoids
  Phoenix's layer but only draws while the hosting slot renders (the chat pane), and focus and Escape
  are Cinder's own work. (medium for "possible", low for the effort estimate)

## 8. Plan

1. Native `cinder_modal_open(key, json)` and `cinder_modal_close(key)`. Queue from JS; apply on a
   `WM_APP` message in a subclassed `Zed::Window` proc.
2. Open: make a `FieldState` entity (or a strong clone, see section 4), then
   `ModalHandle{entity, &cinder_modal_render, "leyline::modal::ModalView", 0x19}`, a key `String` allocated
   with Rust's allocator (`0x14f126(align, size)`, as Phoenix's own code does) or with cap 0 if the layer
   only borrows it (unknown, so allocate). Call `hooks+0x658(w, &key, &h, 1, 0x11624c60, app)`.
3. `cinder_modal_render(out, h, w, app)`: look the key up through a side map
   (`h->entity` id → modal), then `native_tree_build(tree, out, click)`. Draw `ModalRoot` / `Header` /
   `Content` / `Footer` as Cinder divs.
4. Close: `hooks+0x698` with the key. Run JS `onClose` when Cinder closes it, and when its render fn has
   not run for N frames while the window renders (dismissed by Escape or backdrop).
5. Patterns: `hooks_get 0x8353a74`, `hooks_fill 0x640a3cc` (slot offsets read from its `mov [rcx+off]`
   list, for update resilience), `entity_clone 0x9c26b40`, `entity_drop 0x9c26e10`.

## 9. Open questions and risks

- Whether the layer does anything with the entity besides dropping it: focus, subscribe, or
  `update_entity` from generic code. Many functions reference the type name `0x14daa380`
  (`0x84ccbe0`, `0x8536220`, `0x8540e30`, ...) and were not read. A live test with a private entity
  answers it.
- Who owns `key` and `h` after `+0x658`. Both are treated as moved: the no-workspace path drops them.
- `has_opts` / `opts_vt` meaning (byte `+0x157` of a 0x157-byte options struct).
- Whether `Window*` from the chat bar hook is the same pointer `0x697fcd6` expects. The phone modal path
  passes its own `rcx` through unchanged.
- Rust panics inside hook-table calls are not stopped by `__try`. Guard every precondition first
  (workspace present, entity alive).

## 10. What a redraw costs (Linux)

Until 2026-12-22 every request for a redraw on Linux forced three whole-window frames, and every
presence change made one: in one session 1097 of 4742 frames were forced, and modals felt slow.
`ui/redraw_plan.h` now asks for the smallest redraw that shows a change:

| Change | Redraw |
|---|---|
| Cinder's own page or modal, a modal's or a setting's slot | `App::notify` on the view it is drawn in, one frame |
| Typing in one of Cinder's fields, a modal's own content | `App::notify` on the front view (the modal's own and the Workspace, not the page under it), one frame |
| Chat bar buttons | `App::notify` on the chat pane, one frame |
| A toast (it waits for any render) | `App::notify` on the Workspace, two frames |
| A plugin or a setting switched on or off | the page or modal in one frame, then the whole window in two |
| Anything else | the whole window, two frames |
| Presences, when no row ever asked for a decoration | none |
| Someone starts or stops typing (TypingIndicator), when Cinder draws no channel names | none |

A modal is drawn in a view of its own inside the Workspace: an `AnyView` of the backing entity Cinder
opens it with (`ModalHandle.entity`), which gpui caches. Two things are needed to draw it again:
`App::notify` on that entity, because notifying the Workspace alone reuses the modal's last picture, and
a read of the entity while the modal is built, because `App::notify` only reaches windows that read the
entity (`native_page_read_entity`). Without them hover colours, typed text and pressed buttons showed at
the next full redraw, seconds later or when the window got focus. `RedrawViews` in `ui/redraw_plan.h`
names the views to notify.

Frame times with `CINDER_DIAG=1`, build 2.0.101989 on one laptop with the window in view:

| Frames | Drawn | Average | Longest | Over 16 ms |
|---|---|---|---|---|
| Before: all frames with a modal open | 100 | 34.9 ms | 566.9 ms | 41 |
| After: Phoenix's own frames with a modal open | 96 | 4.5 ms | 9.8 ms | 0 |
| After: one view, for Cinder | 11 | 19.6 ms | 82.2 ms | 4 |
| After: the whole window, for Cinder | 6 | 24.0 ms | 81.7 ms | 3 |

The last three rows together average 7.1 ms, with 7 of 113 over 16 ms. The numbers come from normal
use, not from a fixed run, and the machine was busier before (frames with no modal averaged 12.9 ms
then and 7.9 ms after), so part of the difference is not from this change. The samples are too small
to show that a one-view frame is cheaper than a whole-window one. What helps is that far fewer are
asked for: opening a modal still has one slow frame.

A window that is out of view draws about once a second, and there even a one-view frame takes 50 to
70 ms. Measure with the window in view.

Typing asks through the plan too, never from inside the key's event. gpui draws a window that is out of
date before it handles the next key, so a notify per key made one whole draw per key: in one log quick
typing in a modal's field cost 18 draws while 2 frames reached the screen. The frame lines now also show
the UI thread's CPU time (`cpu`): when a frame took much longer than that, the machine was busy or the
frame waited, and no change in Cinder would make it faster.

## 11. An idle Phoenix draws no frames (Linux)

A redraw, a toast and an opening modal wait for Phoenix's next frame. While something moves there is
one every few milliseconds. When nothing changes any more, Phoenix's window stops its refresh, on X11
(`discord_refresh_park.rs`, `discord_idle_frames.rs`) and on Wayland: the per-frame closure Cinder
hooks isn't called again until something marks the window as changed. In a quiet chat that was the
answer to the gateway's heartbeat, up to 41 seconds later. With the caret in the message box its
blinking hid it.

So a request also wakes Phoenix's UI thread, with a task of Cinder's own in the queue its main loop
works off, the one Phoenix's background work comes back through (`platform/linux/ui_task.cpp`). It
works from any thread, and both window systems use that queue. On 2.0.101989:

| What | Where |
|---|---|
| Put a task into the queue and write to the eventfd the loop sleeps on (`ui_task_post`) | `0x146e0230` (`LinuxDispatcher::dispatch_on_main_thread(self, Runnable, Priority)`; queue `+0x30`, ping `+0x38`) |
| Where the main loop runs tasks | `0x146e3d5c`, and `0x145ab15e` for those of timers |
| What it reads of a task | vtable `+0`, source location `+0x28`, time it was queued `+0x30`; run is entry `+0x20` of the vtable |
| The end of an `App::update` (`app_update_end`, `App::finish_update`) | `0x16692da0`; the count of updates under way is App `+0x5e8` (`app_pending_updates`) |
| Where it has each changed window ask for a frame | `0x16695b4e` (`PlatformWindow`'s entry `+0x210`; on Wayland `0x146e9940`) |

The task runs between frames, outside any update of the app. Requests to open and close modals run
right there, also while Discord is hidden in the tray. For a redraw it notifies the Workspace, which marks
the window as changed. On X11 that also starts Phoenix's refresh. On Wayland the window asks for its frame only at
the end of an `App::update`, so Cinder ends one with nothing in it (`ui_update_end`); without that the frame came
1.6 to 2.3 seconds later, with Phoenix's next update. The frame hook does the rest as before. If the window
that a request would use was closed, Cinder forgets its handles and waits for the next window that is drawn.

A sign-out ends the Workspace, and Cinder looks for the next one among App's entities. Phoenix empties an entity's slot
by a byte at its start only (`0x16638e10`: 1 for empty, the generation at `+4`), so the old data and vtable stay in it, and in the
ref-count map the next empty slot's index stands where the count was. A handle made from those is for nothing, and Phoenix
ends with a panic ("while it is already being updated") when a window is closed with it. So the slot's first byte and both
generations are looked at too (`ui/entity_slot.h`).

Measured against a pretend Discord (2.0.101989, X11, software rendering on a busy machine), each change made
by a timer after 13 seconds of rest, until its first pixel changed ("before" from screenshots, which adds up to a
second or two):

| Change | Before | With the wake |
|---|---|---|
| A toast is handed to Phoenix | 10 to 47 s | under 10 ms |
| A plugin's button in the message box | not measured | 0.14 to 0.17 s |
| A plugin's window opens | 4 to 48 s | 0.4 to 0.6 s |
| Something changes in it | 43 to 47 s | 0.1 to 0.15 s |
| It closes | 48 s to over a minute | 0.3 to 0.4 s |

On Wayland (a headless Mutter, no pictures, so by Cinder's log): a toast was handed over after 39 seconds and a
window didn't open within 70 before; now a toast takes 0 to 3 ms and a window, a change in it and its closing are
drawn within 0.1 s.

The client's CPU time over 45 seconds of rest didn't grow (0.36 s before, 0.21 s after).

`ui/frame_wake.h` decides when: at once if Phoenix drew nothing in the last 25 ms, else only if the
request still waits 25 ms after that frame, so quick typing causes no draw of its own. At most one task
is queued, for everything that waits. No timer runs while nothing waits. With `CINDER_DIAG=1` the
frame lines count the wakes (`woken`). On a build where the queue isn't found, or whose tasks look
different, Cinder queues nothing, says so in its log (`ui task: ...`) and in `cinder --status`, and waits for
the next frame.

Presences, which change all the time in big servers, are the exception: rows with a plugin's text are
drawn again with Phoenix's next frame, and an idle Phoenix is woken for that every 3 seconds at most.

Code that asks for a redraw each time it is drawn now keeps Phoenix drawing. Ask when something
changed.

Windows and macOS have no such wait: on Windows a request posts the window's own redraw message, on
macOS Cinder marks the window's layer as changed when no frame comes.
