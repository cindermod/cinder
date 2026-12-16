# When Discord updates

Cinder hooks and calls Phoenix's own (Rust, stripped) functions. Their addresses move with every
build, so nothing in the runtime should depend on a fixed address alone. This is how the addresses
are found, what is still fixed, and what to do when a new Phoenix build comes out.

## How addresses are found

`patcher/update.py` copies the newest installed Phoenix build, patches it, and writes
`vp-symbols.json` next to `vpcore.dll`: every function and data address the runtime asks for
(`cinder_symbol` / `cinder_symbol_opt`), each with the first 16 bytes found there. The runtime
checks those bytes before it uses an address, so a wrong or stale entry is skipped, never called.

The addresses come from `patcher/phxpatch.py`:

- **Scans** (`sym_*` finders): string references, call graphs and instruction shapes, for the
  gateway, REST client, text painting, settings sidebar and similar. Slow (minutes), but they do
  not depend on the exact bytes of a function.
- **Patterns** (`patcher/native_patterns.py`, made by `patcher/gen_native_patterns.py`): the start of
  each function with everything that moves between builds masked out (call targets, RIP-relative
  displacements), long enough to fit one function only. When a pattern also fits other functions,
  it is pinned: a call in it must land on another symbol, the data an operand points at must hold
  given bytes, or the function must sit at a fixed distance from a sibling. Identical copies of a
  function (Rust emits many) count as one; such a symbol is only ever called, never hooked.
- **Derived symbols**, checked two ways where a wrong answer would be called:
  - `modal_open`, `modal_close`, `context_menu_open`: each function's own pattern, and it must be
    stored in Phoenix's workspace hook table by the one function that fills it (a run of
    `lea r11, [rip+fn]; mov [rcx+slot], r11`).
  - `modal_opts_vtable_lea`: the `lea` that passes the modal options vtable to the opener (the
    runtime reads its target; a vtable's own bytes are relocated pointers and cannot be checked).
  - `chat_pane_type_id`: ChatPaneView's TypeId, found by its type name; every copy must agree.
  - `theme_tokens_json`: Phoenix's built-in theme file in `.rdata`.

On the build the patterns were made from (`GENERATED_FOR`), the patterns alone are used for the
symbols that also have a scan (about 25 s for all of them). On any other build the scan decides
and a pattern that disagrees is reported as stale.

## What is still fixed

Each of these is checked before use (bytes, or a type name) and switches its feature off when the
check fails; none of them is used blindly.

- The 2.0.101321 addresses kept in the runtime as fallbacks (`k...Rva` constants and the `{name, rva,
  head}` tables): used only when the symbol is missing from the map.
- `msg_edit_handler`, `msg_reply_handler` (2 of 52 identical-looking command handlers) and
  `listeners_push` (2 copies) in `runtime/ui/click_actions.cpp`: no pattern can tell them apart.
- `volume_slider_call_ret` (VolumeBooster): a return address inside the volume menu.
- Struct offsets (GPUI's `StyleRefinement`, `Window`, `App` fields, Phoenix's view structs). These
  cannot be anchored by a pattern; the code reading them checks what it reads (sizes, ranges, type
  ids) and logs and stops when it does not fit.

## On a new Phoenix build

1. Run `python patcher/update.py`. It lists every symbol it could not find; optional ones only
   switch their feature off (`[name] not found, feature off: ...`).
2. A pattern that no longer fits: open the old and new exe side by side, find the function again
   (its callers, strings, or the scan that finds its neighbours), put its new address in `FUNCS`
   in `gen_native_patterns.py` (or the runtime table it comes from) and run
   `python patcher/gen_native_patterns.py <new Discord.exe> <old vp-symbols.json>`. The generator
   checks its own output: every pattern must resolve to the address it was made from
   (`CHECK FAILED` otherwise).
3. Read the runtime log (`%LOCALAPPDATA%\Cinder\vpcore.log`) after a start: lines such as
   `... not found on this build`, `... not as expected`, `bytes ... do not match this build` name
   what is off. `modal: hooks from the symbol map` / `from the fixed table` says which path the
   modal hooks took.

Only one Phoenix build (2.0.101321) has been available so far, so the patterns and derived
symbols are checked on that build only: every one resolves to the address it was made from. How
many survive the next build is untested.
