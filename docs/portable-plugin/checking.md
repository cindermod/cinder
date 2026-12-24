# Check a plugin before opening Discord

Use the checker to see which simulated hosts can start a plugin and to catch mistakes in its code. Start with the [DraftPrefix tutorial](README.md) or your own plugin.

**Run only code you trust.** The checker executes the plugin. The child process has limits, but it is not a secure sandbox. For an unfamiliar submission, review the source first and use a disposable, offline environment without credentials or personal files.

## Run it

Use Node 26 as in CI for the extra network permission control. Node 24 is the minimum. From the repository root, install the runtime tools once and check the tutorial.

```sh
npm ci --prefix runtime/tools
node runtime/tools/check-plugin.mjs docs/portable-plugin/index.ts
```

Replace the last argument with the plugin's folder (it needs an `index.ts`, `.tsx`, `.js` or `.jsx`) or with one source file. Quote paths with spaces. The checker reads the files that the plugin imports, up to 256 KiB each and 4 MiB in all, and takes Cinder's API modules from this checkout. Files outside the plugin's folder are refused.

If something the plugin imports isn't there, no host is tried. The checker lists every missing module and name at once, each with its file, line and, if there is one, what to use instead:

```text
[import] index.tsx:2: Cinder has no module "@api/Styles". Phoenix has no CSS: give the elements a style prop.
[import] index.tsx:3: "@utils/misc" has no slep. Did you mean sleep?
```

| Simulated host | DraftPrefix result | What to check next |
|---|---|---|
| Windows, Linux and macOS | Starts | Verify the actual client exposes the features your plugin uses. |
| iOS (React Native) | Starts | Test the menu on the device. |
| iOS (Phoenix) | Starts with less | The profile has no message menu. Users can still change the setting. |
| Android | Skipped | No result yet. |

**Stays off** means a required feature or every usable entry point is absent. If the feature is optional, check `hostHas` before using it and offer a fallback. **Error** means a check failed. Start with the suggested fix under the table. It quotes what the plugin threw or logged and the line in your source it came from.

The desktop profiles use the runtime's function-based fallback with simulated functions on Windows x64, Linux x64 and macOS ARM64. The Linux profile also has the features Cinder can't provide there yet, so a plugin that needs one of them stays off or starts with less, as in the real client. On builds with `hasServerMenus()` from `@api/ContextMenu`, the checker returns true on Windows and Linux and false on macOS. A client returns false on any build of Discord whose server menu Cinder can't use. Check that result when choosing where to put a menu item. The desktop feature `menu.guild` follows it.

Both iOS ARM64 profiles assume core and message sending. The React Native profile adds message menus, HTTP requests and toasts. These small profiles exercise fallback behavior. An omitted feature says nothing definite about a particular phone or build.

## Read the checks

- The checker loads Cinder's JavaScript core, its startup modules and the plugin. It requests activation with default settings, then checks the result and host notes.
- If the plugin has an `onBeforeMessageSend` hook and the host can send, it calls that hook with an invented text draft. If it can't call it, that is an error and never a pass. It waits for startup and this callback, advancing short timers for up to five simulated seconds or 64 turns. It reports promises that remain pending. A real network reply, user click or client event cannot arrive in this simulation.
- An unknown feature such as `requires: ["message.sent"]` fails with `invalid-requires`. Use `message.send` for the outgoing message hook. A [known requirement](features.md) such as `channel.click` can legitimately leave the plugin off on Linux and on both iOS profiles.
- For `OptionType.SELECT`, supply a nonempty `options` list with a label and value for every item. For example, `options: [{ label: "Quiet", value: 0, default: true }, { label: "Loud", value: 1 }]` is valid. Using `choices` instead produces `invalid-select`. See the [complete setting in DraftPrefix](index.ts).
- A field with a slip in its name, such as `onMesageClick` or `defualt` in a setting, fails with `unknown-field` and the name it was meant to be. A field that only Vencord uses (`managedStyle`, `toolboxActions`, ...) gives **Starts with less** and `vencord-field`. Fields and functions of the plugin's own are fine.
- If startup needs `fetch`, the checker refuses the request. **Starts with less** and `offline-fetch` mean the network-dependent behavior still needs a separate test. If the plugin catches that refusal and then throws a different error, startup fails.
- A profile can report **Starts with less** when a plugin uses a source patch or a webpack lookup returns a placeholder. For example, `findByPropsLazy("startTyping")` can return a stand-in that does nothing. Look for `webpack-placeholder` in the profile and replace the lookup with a supported hook or store.
- Static checks flag common webpack code searches and source patches, unguarded feature calls in `start()` without matching `requires`, and settings with no visible reader. These hints alone leave the exit code at 0. A setting that the plugin's own `native.cpp` names counts as read.
- `missing-notes` asks for the `privacy` and `security` lists. A plugin that comes with Cinder needs both. Your own runs without them, but its page then says that it doesn't tell what it does with data. See [Privacy and security notes](../writing-plugins.md#privacy-and-security-notes).
- A pass leaves rendering, live event delivery, other callbacks, dynamically registered listeners, and behavior with different settings for separate tests. For example, DraftPrefix starts with its prefix switched off. Run `node runtime/test/run_all.mjs portable_plugin` to check the switch, menu and changed text.

## Use it in CI

```sh
node runtime/tools/check-plugin.mjs --json docs/portable-plugin/index.ts
```

Standard output contains one JSON object. Use `ok` for the overall result. `diagnostics` can include hints even when `ok` is true. An entry with `hosts` is only about those simulated hosts, and one without is about all of them. Each entry in `profiles` includes `id`, `label`, `status`, `reason` and `details`. The status is one of `starts`, `limited`, `off`, `error` or `skipped`. Look in the row's `details` for limitations such as `offline-fetch`. A compile error can leave the list empty.

| Exit | Meaning |
|---|---|
| 0 | At least one profile starts and there are no blocking diagnostics or errors. Optional limitations and unsupported profiles are allowed. |
| 1 | Compilation, a plugin definition or a profile failed a check, or no profile could start the plugin. |
| 2 | Check the arguments, Node version or path. |

A CI job targeting one host should check that row explicitly. For example, a keyboard-only plugin can pass overall while staying off on both iOS profiles.

## Execution limits

The parent reads and compiles the source in memory. Each active profile runs in a fresh Node child with a 15 second wall-clock limit (3 seconds once one has run out of time), a 64 MiB V8 old-space limit and bounded output. The heap flag does not cap total process memory. The child receives the compiled program and fixtures over standard input, with no inherited application environment. It uses [Node permissions](https://nodejs.org/api/permissions.html) without filesystem, add-on, child process or worker grants. Node 26 also runs without a network grant. The [VM context](https://nodejs.org/api/vm.html) receives no Node globals or network client. Cinder's native calls are stand-ins. Neither mechanism guarantees isolation from malicious code.
