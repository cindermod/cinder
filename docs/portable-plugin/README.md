# Write one plugin for desktop and phone

Build **DraftPrefix**, a plugin that adds `[Note]` or `[Question]` to text you send. Enable DraftPrefix in Plugins first. Then turn the prefix on from the message menu or its settings. It leaves existing messages alone. The tests use invented messages in memory and need no Discord account.

The same TypeScript file runs on each host that offers the message hook. A **host** is the part of Cinder that connects JavaScript to a particular client. A Windows desktop and a phone can expose different features even when both use ARM64. Choose the feature you need. Let the host choose how to render it.

## 1. Start with a passing example

From a Cinder checkout with Node and npm, run these commands at the repository root. Install dependencies once, then rerun the second command as you edit.

```sh
npm ci --prefix runtime/tools
node runtime/test/run_all.mjs portable_plugin
```

Look for `PASS` and the test name. This runs the actual [example file](index.ts) in Cinder's JavaScript test harness. It never opens Discord. See [the test](example_test.mjs) to follow the inputs and expected results.

To write your own version, create an empty `runtime/plugins/draftPrefix/index.ts`. Open [index.ts](index.ts) beside it and copy one section at a time. The folder uses camelCase. Keep the public name `DraftPrefix` stable because settings are stored under that name.

1. Copy the imports. `definePlugin` registers the default export, and `definePluginSettings` binds your preferences to the settings page.
2. Copy the setting definitions. Initially the prefix is off. The selector supplies a label for each choice and a value for your code. Read the value from `settings.store` when handling a send so changes work without restarting.
3. Copy the default export through the message hook. It receives the outgoing draft. Leave blank text alone, check for an existing prefix and change the content in place. Sending a second message yourself would duplicate it.
4. Copy the message menu entry as part of the same export. Its action changes the saved setting. Opening a menu should never change a preference by itself.

**Try a change.** Select Question, turn the prefix on and send `hello` through the mock. Expect `[Question] hello`. Feed that result back through the hook and expect exactly the same text. With the prefix off, expect `hello`. A message containing only an attachment should still have no text.

Run the same checks against your own copy from the repository root.

```sh
node docs/portable-plugin/example_test.mjs runtime/plugins/draftPrefix/index.ts
```

This checks the original name, labels and behavior. Adjust the expectations in a separate test as you change the design. Desktop builds can bundle a plugin in `runtime/plugins`. A phone build also needs a reviewed entry in `runtime/host/plugins.json` on branches that include the phone host. For other installation and reload options see [where plugins live](../writing-plugins.md#where-plugins-live).

## 2. Bring a Vencord plugin over

Start with the behavior the user should see. For example, an outgoing message change usually fits in one send hook even when the original plugin searched several client modules.

| Starting point | Cinder equivalent |
|---|---|
| `src/plugins/name/index.tsx` | `runtime/plugins/name/index.tsx`, or `index.ts` without JSX. Keep the default `definePlugin` export. |
| `definePluginSettings`, `OptionType`, `settings.store` | Keep these names. Test defaults, changes and re-enabling the plugin. |
| MessageEvents listener | Declare `onBeforeMessageSend` or `onBeforeMessageEdit` on the plugin. Change only the fields you own. |
| Context menu patch | Use `contextMenus` with Cinder's supported menu IDs and `Menu.MenuItem`. Make essential options available through settings too. |
| Webpack module finder | Import an exposed store or action from `@webpack/common`. `findStore` and `findByProps` look through Cinder exports. Other finders can return placeholders. Check the [API list](../writing-plugins.md#api) for the subset that exists. |
| Regex replacement in a webpack factory | Pick a supported hook. Use `flux` to observe events or a send hook to change a draft. If no hook fits, describe the feature the host needs. |
| React component, DOM event or stylesheet | Use a built-in setting, menu item or [Cinder element](../writing-plugins.md#elements-in-phoenixs-ui). Cinder draws its own elements. JSX and supported hooks are available, while a browser DOM, CSS and arbitrary Discord React components are unavailable. |

## 3. Decide when the plugin can run

Open the [generated feature reference](features.md) and search for `message.send` and `menu.message`. For the exact client in front of you, the host's runtime answer takes precedence over any reference table.

- **Required capabilities** go in `requires`. DraftPrefix needs `message.send` because changing outgoing text is its purpose. Requiring the optional menu as well would turn off a working plugin on clients that can send messages but lack that menu.
- **Optional capabilities** can disappear. Cinder knows about standard hook and menu fields. For a manual feature check, import `hostHas` or `hostState` from `cinder/host`. A plugin with several entry points can keep working through the ones that remain. A `start()` function also counts as an entry point, so declare anything it depends on.
- **Choices** for a select belong in the setting's `options` array. The host sees the resulting `choices` with their labels and values. Use `hostHas` for alternatives. A top-level `choices` field would have no effect.
- **Protection** is for a real privacy guarantee. A nonempty `protects` string describes what the plugin protects, such as file names. Protective request handlers run first. A cosmetic prefix needs no protection declaration. Leave `required: true` to Cinder's mandatory components. It bypasses the normal availability check.

| Host answer | Behavior |
|---|---|
| `yes` | The feature is available. |
| `starting` | The client is still loading that part. `hostHas` returns true. |
| `no` | This host does not offer the feature. |
| `missing` | The host expected it but could not find it on this build. |

For an ordinary plugin, when a requirement fails or all recognized entry points are unavailable, Cinder keeps the plugin off and explains the missing feature in settings. It preserves the user's choice. If the feature returns, an enabled plugin can start again. Test this transition as well as a fresh launch.

### Slow handlers

Keep the common case synchronous. A host that answers later gives the request chain **4.5 seconds**. A host that waits inside a request can wait up to **5 seconds** per awaited handler. Hosts with neither facility skip asynchronous answers. A late reply cannot retroactively edit a sent message.

At the deadline, completed changes survive. An unfinished ordinary handler loses its own changes. If a protective handler fails or times out, a host with cancellation support can stop the send. On a host without cancellation, Cinder can log the failure and the message can still go out. If a safety guarantee depends on cancellation, confirm host support before offering it. Do not rely on a remote service completing in time.

## 4. Check the behavior without a client

For a quick compatibility table, [check a single plugin file](checking.md). This executes the file, so review unfamiliar code first. Use the tests below to check what the example actually does.

```sh
node runtime/test/run_all.mjs portable_plugin host_test privacy_test later_test cancel_test
```

The example checks the same file against five simulated profiles. Windows and Linux use x64. macOS, iOS and Android use ARM64. The phone profiles supply feature lists and the desktop profiles use the fallback. These choices exercise different host behaviors. Other CPU architectures and physical devices still need separate testing.

When the checkout includes `runtime/test/phone.mjs`, the same command also runs [a fake phone](phone_test.mjs). It loads the example into a temporary in-memory plugin list, sends an invented draft through the phone bridge, removes the send feature and brings it back. Look for the changed text and the return of the saved preference. To see the individual assertions, add `-v` to the command. The neighboring suites check the host contract, failure handling and timing rules. For the full JavaScript suite run `node runtime/test/run_all.mjs`.

The feature table is generated from `runtime/host/contract.json`. On a checkout without that file the routine check compares the ordered IDs with the runtime. See [how to regenerate and check the whole table](features.md#keep-the-reference-current) with a contract from a phone checkout.

| If you see this | Check first |
|---|---|
| The plugin appears disabled | Read the missing feature in settings and compare the exact ID with the reference. |
| Settings work but the menu is absent | Check `menu.message`. Verify that the feature appears after client startup. |
| Only the test copy changes | Confirm which file the test imports. A copied plugin is a separate file. |
| The mock passes and a phone behaves differently | Record OS, architecture, client, build, hook and outcome. Leave account details and message content out of the report. |

On a real client, check placement, touch or keyboard navigation, accessibility, persistence and delivery for the specific Discord build.
