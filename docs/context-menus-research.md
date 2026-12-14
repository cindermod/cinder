# Guild, user and channel context menus (Phoenix 2.0.101321) - research

Static analysis of `sandbox-phx/Discord.exe` (image base 0x140000000, all addresses are RVAs). Goal: extend
Cinder's message-menu patches (`runtime/core/context_menu.cpp`) to the guild (server icon), user and channel
menus. Confidence on every claim: **high** (read in the disassembly), **medium** (strong inference),
**guess**. Scratch scripts: `%TEMP%\claude\...\scratchpad\menus\` (not part of the repo).

(work in progress)

## 0. Two menu item types

- **Type A, `MenuItem` 0x210 bytes** (kit `menus.rs`), used by the message menu: tag at +0, `Rc<dyn Fn>` at
  +0x10/+0x18, label SmolStr +0xb0, id SmolStr +0xc8. Id setters `0x6aaf818(out, item, &str ptr, len)` (message
  crate) and `0x135d621(out, item, String*)` (profile crate) both go through `0x87254a(item)` (returns
  item+0x20 for a plain item) and write the SmolStr at +0xa8 of that, i.e. item+0xc8. (high)
- **Type B, 0x488-byte record** used by the guild menu (`channel-list-view/src/guild_menu.rs`): pushed into a
  `Vec` by `0x73fc2d0` (`imul 0x488`). (high)
