# Writing Cinder plugins

Start with [the two-minute test](#your-first-plugin), [add a menu action](#add-a-message-menu-action)
or [port a Vencord plugin](#port-a-vencord-plugin). You can do all three without opening Discord.

To write one that also runs on a phone, follow [one plugin for desktop and phone](portable-plugin/README.md): a setting, a send hook and a menu
action, with a test on made-up hosts.

## Your first plugin

Run commands from the repository root with Node.js and npm installed. The first three steps use a
fake desktop host. No Discord account, messages or clipboard access are needed.

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs ShowMeTheTime --author Example
node runtime/test/showMeTheTime_test.mjs
```

Look for **2/2 passed**. The starter appends a signature to outgoing text. Change the separator
in both the plugin and its test, then run only the last command again. The generator refuses to
overwrite either file. Use a fresh name for each new plugin.

These are the steps behind those commands and how to try the result in Discord.

1. **Make it.** `node runtime/tools/new-plugin.mjs ShowMeTheTime` (the name as users see it, in
   PascalCase like Vencord's; `--author <Name>` for `Devs.<Name>`, else your git user name; `--author-id <id>` adds
   [your Discord ID](#your-discord-id), if you want that). It
   creates `runtime/plugins/showMeTheTime/index.ts`, Vencord's layout with `definePlugin`,
   `definePluginSettings` and one example setting, and `runtime/test/showMeTheTime_test.mjs`.
   Both work as made: the example adds the setting's text to messages you send.
2. **Write it.** Change `description`, the [privacy and security notes](#privacy-and-security-notes), the settings and the hooks in `index.ts`: see "definePlugin
   fields" and "API" below for what Cinder offers, and "Not available" for what it can't.
   Porting a Vencord plugin: copy its folder in and change what needs changing; see [Port a Vencord plugin](#port-a-vencord-plugin).
3. **Test it.** `npm ci --prefix runtime/tools` once (esbuild; the build scripts do it too), then
   `node runtime/test/showMeTheTime_test.mjs`, or every test with `node runtime/test/run_all.mjs`.
   Change the generated test to check what your plugin does (see "Testing" below).
4. **Build it.** `node runtime/tools/build_plugins.mjs` only bundles the plugins (quick, shows
   syntax errors and imports that don't resolve; esbuild strips types without checking them, so a
   type error only shows when the code runs); to run them, build Cinder: `runtime\build.cmd` on Windows, then start
   Cinder as usual (the launcher rebuilds when `cindercore.dll` changed); `runtime/build.sh` on Linux,
   with Cinder installed once with `./install-linux.sh --dev` so it loads the checkout's build, then
   restart `cinder`.
5. **Turn it on.** Plugins start off: the "Cinder" row in
   Discord's User Settings (or Ctrl+Shift+F10), Plugins. Its settings are there too. On Linux, REST and
   outgoing rewrites work. Check [Linux support](development.md#linux) and `cindercore.log`
   before relying on message decorations or slash commands.
6. **Debug it.** `console.log` and errors (with the plugin's name) go to `cindercore.log`:
   `%LOCALAPPDATA%\Cinder\cindercore.log` on Windows, `~/.local/share/cinder/cindercore.log` on Linux.
   People share that file when they ask for help: never log what somebody typed or received, names or ids.
   An error is logged as its kind, a status number and the place in the code. Its text can have an address or a
   piece of an answer in it, so only what the JavaScript engine itself says is there ("cannot read property of
   undefined"), without the name. The place in the code leads to that. The same goes for a thrown text or an object after the first
   text of `console.warn` and `console.error`. While you try something out, `console.log` shows objects whole.

To use your own plugin without building Cinder, put a JavaScript file in the user plugins folder.
See [user plugins in 1.1.0](#user-plugins-in-110) for TypeScript, JSX, ZIP files and platform support.

## Add a message menu action

Save this as `runtime/plugins/copyMessageThing/index.tsx`. Create the folder first. Use the
`.tsx` extension for JSX. The switch chooses between a message ID and a link.

```tsx
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Menu } from "@webpack/common";

const settings = definePluginSettings({
    withLink: { type: OptionType.BOOLEAN, description: "Copy a link instead of the ID", default: false }
});

export default definePlugin({
    name: "CopyMessageThing",
    description: "Copy a message ID or link from its menu.",
    authors: [Devs.Example],
    privacy: [],
    security: [],
    settings,
    contextMenus: {
        message(children, { message }) {
            // Older messages come without guild_id. Their channel knows it.
            const guild = message.guild_id ?? ChannelStore.getChannel(message.channel_id)?.guild_id ?? "@me";
            const url = `https://discord.com/channels/${guild}/${message.channel_id}/${message.id}`;
            const item = <Menu.MenuItem id="cmt-copy" icon="Copy"
                label={settings.store.withLink ? "Copy message link" : "Copy message ID"}
                action={() => copyWithToast(settings.store.withLink ? url : message.id)} />;
            (findGroupChildrenByChildId("copy-id", children) ?? children).push(item);
        }
    }
});
```

Save the following as `runtime/test/copyMessageThing_test.mjs`. Run
`node runtime/test/copyMessageThing_test.mjs` and expect **6/6 passed**. The test records copies
in an array. Give the fake host both setting callbacks so that changing the switch persists.
Open the menu before invoking each action so its handler gets the current message.

```js
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const copies = [], stored = new Map();
const C = bootCinder({
    settingGet: (plugin, key) => stored.get(plugin + "." + key),
    settingSet: (plugin, key, value) => stored.set(plugin + "." + key, value),
    pluginEnabled: () => true, now: () => 1000,
    copy: text => copies.push(text), toast: () => true
});
const { default: P } = await bundle("plugins/copyMessageThing", { imports: BOOT_IMPORTS });
C.sync();

function click(guild_id) {
    const message = { id: "42", channel_id: "7", guild_id, content: "sample" };
    const menu = JSON.parse(C.messageMenu(P.name, JSON.stringify(message)));
    check("action is present", menu.add.some(item => item.id === "cmt-copy"), true);
    C.menuAction(P.name, "cmt-copy");
    return copies.pop();
}
check("ID by default", click("3"), "42");
P.settings.store.withLink = true;
check("server", click("3"), "https://discord.com/channels/3/7/42");
check("direct message", click(undefined), "https://discord.com/channels/@me/7/42");
done();
```

For a **user menu**, call `JSON.parse(C.navMenu("user-context", userId, guildId))`.
This returns an array. Find the item by ID and invoke
`C.menuAction(item.plugin, "user-context|" + item.id)`. The prefix distinguishes a user's action
from another menu with the same ID. Message menu actions above use the ID on its own.
Use a supported icon name such as `"Copy"` for a native menu. A custom SVG can leave the icon
blank. If `Devs.SomeName` does not carry the original author's ID, keep the author's literal
`{ name, id }` from upstream instead.

## Port a Vencord plugin

1. Check the [migration inventory](vencord-triage.md) and search `runtime/plugins` for the
   plugin name. The inventory describes one upstream snapshot. Check for an existing port first.
2. Keep the upstream authors, copyright and license. Record the original commit, the date and
   the behavior you change. Review dependencies and external calls before running any code.
3. Start with the same imports. The [API table](#api) lists supported exports. A module with
   the same name can expose fewer functions. Run the smallest test first, then the bundle build.
4. Choose one visible effect. Test it with the plugin on, off and missing a capability. A menu
   callback needs a menu fixture, a send callback needs a request, and a command needs an invocation.
   A successful import alone exercises none of those paths.
5. Check the engine. A top-level `new Intl.Segmenter()` can stop the whole plugin loading.
   Run `node runtime/test/run_all.mjs showMeTheTime` with your own test name. This loads
   `runtime/test/quickjs_env.mjs` first and keeps only `Intl.Collator` available. A direct Node
   invocation has more APIs. Compare the two runs. Include accents and joined emoji in text tests. Run the QuickJS
   smoke test below when a runtime build is available.

### Settings and commands

A select setting uses `options` with `label` and `value`. Put `default: true` on one option.
A command argument uses `choices` with `name` and `value`. For example, inside
`definePluginSettings` you can use this field.

```ts
format: {
    type: OptionType.SELECT, description: "Default timestamp format",
    options: [
        { label: "Full date and time", value: "F", default: true },
        { label: "Relative time", value: "R" }
    ]
}
```

Read the saved default with `settings.store.format`. In a command's `execute(args)`, use
`findOption(args, "format", settings.store.format)` from `@api/Commands`. Validate typed values
as well as picker selections. Test a valid override, the default, an invalid value and quoted
text with spaces. In a desktop test, call `C.runCommand('/mytime format:R', "123")` **after**
bundling a plugin that defines that command and calling `C.sync()`. The returned boolean tells
you whether a command matched. Wait a turn with `await new Promise(setImmediate)` and assert
what happened using a fake `copy`, `toast` or `rest`. For local feedback use a toast. Returning
a message with `flags: 64` from a `BUILT_IN` command does not create an ephemeral reply here.

### Try the same file on a fake phone

Check whether your checkout includes `runtime/test/phone.mjs`. If it does not, use a separate
checkout of `runtime/ios-plugins` with its own tools dependencies. Copy just the plugin folder
and test into that checkout. Keep the same plugin source on both hosts. Read the phone checkout's
`runtime/host/contract.json` for the features it provides. Run `node runtime/host/table.mjs --check`
before adding a plugin to distinguish existing host problems from your changes.

For the generated ShowMeTheTime example, save this as `runtime/test/phone_signature_test.mjs`
in that checkout and run `node runtime/test/phone_signature_test.mjs`.

```js
import { startPhone } from "./phone.mjs";
import { check, done } from "./harness.mjs";

const p = await startPhone({
    plugins: ["showMeTheTime"], client: ["message.send"],
    settings: { ShowMeTheTime: { signature: "OK" } }
});
const send = () => p.client.from("message.send", "message", {
    kind: "send", channelId: "7", body: { content: "hello" }
})?.body?.content ?? "hello";
p.client.state("message.send", "yes");
check("available", send(), "hello OK");
p.client.state("message.send", "missing");
check("missing feature", p.status("ShowMeTheTime").missing, ["message.send"]);
check("unchanged", send(), "hello");
p.client.state("message.send", "yes");
check("available again", send(), "hello OK");
done();
```

Expect **4/4 passed**. For additional features the host cannot infer, declare the dependency
on the plugin, for example `requires: ["clipboard", "toast"]` for a command that needs both.
A list inside it needs only one of its features: `requires: [["text.memberRow", "text.dmRow"]]`.
A plugin whose `start()` only serves its own `native.cpp` requires that: `requires: ["hook.MyPlugin"]`.
Where Cinder's hooks don't go in (some never do on Linux), the plugin's page names what is missing,
and a plugin that can do nothing without it has no switch.
Check `p.status(name).missing` with one capability removed at a time. These tests exercise
the JavaScript and host contract. Native UI, permissions and device behavior need a separate run.

## Where plugins live

| | Vencord | Cinder |
|---|---|---|
| Built-in | `src/plugins/<name>/index.tsx` | `runtime/plugins/<name>/index.tsx` (bundled into `cindercore.dll` by `runtime\build.cmd`, `libcinder.so` by `runtime/build.sh`) |
| User | `src/userplugins/<name>/` | `%LOCALAPPDATA%\Cinder\userplugins\<name>.tsx` or `<name>\index.tsx` (or `.ts`, `.jsx`, `.js`; ES module) |

On Linux, the default folder is `~/.local/share/cinder/userplugins`. On either system, use **Open Plugins Folder** to find the active folder.

### User plugins in 1.1.0

| Feature | Windows | First Linux release |
|---|---|---|
| JavaScript, TypeScript, JSX, TSX, folders and ZIPs | Yes | Yes |
| Approval and startup recovery, editor types and version checks | Yes | Yes |
| Folder live reload, Remove, Add Plugin and Add from a Link | Yes | No |
| User plugin `native.ts` helpers | Yes | No |
| Optional C++ for a user plugin | x64, folder only | No |

On Linux, fully quit and reopen Discord after copying a file. Review it before choosing **Allow** under **Plugins**.
Restart again for the approved code to run.
**Keep It Off** takes effect without a second restart.

On Windows, open **Cinder** and find **Quick Actions**. Only install plugins from sources you trust.

- **Add Plugin** copies a local `.tsx`, `.ts`, `.jsx`, `.js` or `.zip` file up to 64 MiB. Use lowercase source extensions.
  For a folder with an `index.tsx`, zip the whole folder first or copy the folder into `userplugins` yourself.
  Keep a plugin with C++ in its own folder.
- **Add from a Link** accepts the address of a repository on GitHub, or of a folder or file in it, and a direct HTTPS link to a
  file up to 5 MiB. The server sees your IP address. If this action is missing, use **Add Plugin** with a local copy.
  Choose **Download**, then **Show** to read the code. Of a repository Cinder saves the files that the plugin's index file
  imports, and `native.ts`, all from the plugin's own folder. They become one ZIP with the plugin's name. A ZIP from a direct link
  gets that name too, but is saved as it is, so it can have contents that this preview leaves out. For a plugin from a repository, the preview, the question
  and the plugin's page name the commit that its files are from.
  Select **Review in Plugins**, check the source and choose **Save File** or **Cancel**.
- If there are several plugins in the repository or in a ZIP, both actions show a list to pick one from.
- Under **Plugins**, review the code before choosing **Allow**. This can turn on a new plugin and run it immediately.
  Saving an update with changed code can stop the old version even if you decline the new code.
  You can find the previous file in `userplugins-removed`.

On Windows, **Remove** asks you to choose **Keep It** or **Move Files**. Moving a file, folder or ZIP moves every plugin it contains.
Settings and plugin data stay in place.

To restore a plugin, check the copy in `userplugins-removed` beside `userplugins`. Move it back without overwriting
another version and review it again. Back up anything you want to keep before erasing Cinder data.

People share the log, so it never has the name of a user plugin's file, nor the text of an error that a plugin throws. An
error has its kind, a reason if it is a known one, and the line: `user plugin 3 of 5: TypeError, not a function`, then
`at user plugin 3 of 5:12`. The number counts the plugin files and the folders with an index file by name; on Windows
`dir /b` lists them that way (Explorer puts folders first and sorts numbers its own way). It belongs to that start of
Discord: after you add or remove a file, an older log counts differently. A plugin that didn't load is
also the one that is missing on the Plugins page.

**Cinder asks before a user plugin runs**, on top of its Plugins page, once for each new file and again whenever the file or one it
imports has changed. On Windows, the system tells Cinder when something in the folder changes (`plat::watch_folder`), and
Cinder looks once it has been quiet for half a second. Approval takes effect immediately on Windows.

Cinder saves your answers in `user-plugins.json` next to `settings.json`. If that file is missing or damaged, Cinder asks
about every file again.

**`await` at the top of a file.** A plugin file is a module. You can use `await` before `definePlugin` when the result is available immediately, for example `await DataStore.get("key")`. If the file is still waiting for a timer or request and has defined no plugins when loading ends, Cinder explains why the load failed. A failed reload keeps the previous version. Define the plugin first and do longer work in `start()`. Cinder keeps plugins defined before a pending `await`.

### Change a built-in plugin

**If you said yes to your file, yours is used. Everything else is Cinder's.**

For example, to change how the preview of ShikiCodeblocks looks:

1. Make the folder `shikiCodeblocks` in `userplugins`. It has the name of the plugin's folder in
   [`runtime/plugins`](../runtime/plugins).
2. Copy only `preview.tsx` from there into it, and change it.
3. Cinder asks: "This replaces a plugin that comes with Cinder. Use yours?" Choose **Use Mine**.

The plugin now runs with your `preview.tsx` and Cinder's other files. After an update of Cinder it still does, with the new
version of the other files. If the update changed `preview.tsx` too, Cinder tells you once and keeps using yours.

The plugin's page says which one is used and has a button for the other one: **Use Cinder's** or **Use Mine**. Your files stay
where they are. The two share the plugin's settings and its switch.

Details:

- The same goes for `index.tsx` and every other TypeScript file, for several of them, and for a copy of the whole folder. A file
  belongs to the one of Cinder's with the same name and place, also with another ending (`data.js` for `data.ts`).
- A folder with another name, a single file (`<name>.tsx`) or a ZIP has to be a whole plugin. It replaces the built-in plugin
  whose name stands in its `definePlugin({ name: "..." })` as plain text.
- Versions decide nothing. The page shows them.
- Your answer is for exactly your files. A changed file is asked about again, and until then the plugin runs as before. A file
  that is the same as Cinder's is no change, and taking one away needs no answer.
- If yours can't be used, the whole plugin is Cinder's, never a mix: when a file imports something that isn't there any more,
  calls a function that the plugin's C++ doesn't have, or stops with an error while it loads. The page says why, and Cinder tries
  again at the next start.
- The plugin's C++ stays Cinder's, unless your folder is a whole plugin with C++ of its own. A folder with nothing but
  `native.cpp` does nothing.
- Settings, Updater, NoTrack and required plugins can't be replaced.

### How Cinder handles user plugins

- A user plugin needs your approval to run. It cannot turn itself on with `enabledByDefault`, `required` or `hidden`.
- Cinder skips disabled plugins. Enabling a plugin loads it. Disabling it stops the plugin. Restart Discord to unload the code.
- A plugin can import files that it names in quotes (`"./helper"`). A path put together while it runs
  (`import("./" + name)`) is refused because the new file was never approved.
- A user plugin can replace a built-in plugin, in whole or in part: [Change a built-in plugin](#change-a-built-in-plugin).
- User plugins can use C++ on Windows x64. Keep `native.cpp` in the plugin folder. Cinder asks before building on your computer and
  requires both "Development mode" and "Native code (C++)". It loads approved code on the next start (`core/user_native.h`).
  The table in `runtime/native/api.h` describes the Cinder API. It provides no sandbox. C++ runs with your desktop account's
  permissions. Only build code you trust. Close Discord fully to unload it. If several plugins share a library, enable all of
  them for the library to load.
- A plugin name must contain text and cannot contain control characters.
- A file that runs without defining a plugin appears under its filename. Its switch takes effect on the next start.
- The Plugins page shows "Not checked by Cinder. It can read your messages and act as you." above each user plugin's description. Without a
  [`privacy` list](#privacy-and-security-notes) the page also says that the plugin doesn't tell what it does with data.

**When a user plugin misbehaves, Cinder switches it off** and says why on its page. Switched on again, it gets a new try:
- after 5 errors or timeouts within a minute. An error counts when Cinder knows whose code it came from: `start()`, handlers,
  clicks, timers. A promise that is rejected where nobody waits for it counts for nobody;
- when Discord crashed while its code or its `start()` was running, or less than 30 seconds later. If several had just
  started, the ones that never got through those 30 seconds before are switched off, or all of them if there are none. For
  this Cinder keeps `user-plugins-running.json` next to `settings.json` during those 30 seconds. A normal quit takes it away.
  Ending Discord with the Task Manager in that time looks like a crash.

Cinder can't notice a crash that a plugin causes later, and it can't always tell which of two plugins it was.

**Live reload on Windows** loads the new module while the previous version is running. If the module fails to load, the
previous version can keep running. Once loading succeeds, `forget()` in `js/cinder.js` calls the previous version's `stop()`
and clears its timers, listeners, commands, buttons and menus.

If the new `start()` fails, the previous version has already stopped. QuickJS keeps the old module in memory until
Discord exits. Each new version gets a separate path
(`userplugins::moved`) and a log name such as `user plugin 3, version 2`.

Removing the file stops its plugin, keeps its settings and restores any built-in plugin it replaced.

**On Windows**, a `native.ts` beside `index.tsx` runs first in the same JavaScript engine. Its exports are available through
`VencordNative.pluginHelpers.<Plugin>`. Each function gets an empty event first and answers with a promise.

Helpers have the same permissions as the rest of the plugin.

Use `cinder/native` (`js/cinder/native.js`) for plugin files, Open and Save dialogs, copying text and opening a link.
Files live in `plugin-data/<file or folder of the plugin>`. Use plain filenames, with a limit of 10 MiB per file,
50 MiB total and 500 files (`core/plugin_data.h`).

Cinder maps `"electron"` to `js/cinder/electron.js`. Importing a Node module stops the plugin and explains what that
module does (`node_module()` in `core/user_plugins.h`). A `native.ts` in `runtime/plugins` works the same way
(`tools/plugin_syntax.mjs`).

Turn on **Development mode** in Cinder's settings to set up your editor. It is off by default. Cinder writes
the types of everything a plugin can import to `plugin-types`, beside `userplugins`. It creates
`userplugins/tsconfig.json` for single-file plugins and a project config in each plugin folder that needs one.
Your editor can then complete imports and flag names Cinder doesn't provide.

**New Plugin** leaves existing projects alone. On Windows it supplies
missing TypeScript definitions, writes the new folder's `tsconfig.json` and creates `MyPlugin/index.tsx` last. The first
Linux release writes the starter file first.

**Open Plugins Folder** opens the folder. To restore missing project files, turn Development mode off and on again.
Turning it off also stops live reload. You need to allow live reload again for each plugin.

If a plugin fails to start, its page shows the lines around the error. Cinder puts a checksum at the start of
`tsconfig.json` and only rewrites it if the file is unchanged.

If creating a plugin fails, check the folder before trying again. Cinder leaves any partial folder intact and looks for the
next free name, such as `MyPlugin2`.

On Windows, choose **I'm working on this plugin** on a folder plugin's page to approve live reload for that folder.
Changes inside the folder then run without another question. External dependencies still need ordinary approval.
Live reload ends after 14 days without a change or when you turn off Development mode. Check the Plugins page for startup
errors. Loading a new module and starting it are separate steps.

While it runs, a user plugin can do what you can do in Discord, and what it says about itself is its own word: Cinder
checks neither. That is what the line on the Plugins page means.

With `CINDER_JS_DIR` set ([below](#trying-a-change-in-discord-without-a-runtime-build)) Cinder doesn't ask, so
you can change your plugin and just restart.

Built-in plugins are compiled with esbuild (TypeScript + JSX), like Vencord's build. Cinder translates user plugins itself
when it loads them (`runtime/core/translate.h`, with Sucrase), so the source is the same for both. Imports find the same files:
`./x` is `x.tsx`, `.ts`, `.jsx`, `.js` or the index file of the folder `x`. A library (`"gifenc"`) is a file of that name
beside the plugin's index file, an ES module; the build looks there first too, then in `tools/node_modules`. Types are only removed, not checked. A plugin
that can't start says on its page in which file and line, and what is wrong. `patches` for Discord's web app do nothing;
the page says that too. Translating takes about 70 ms for 1,000 lines, once per start and only for plugins that are on. After
tens of thousands of lines in one go it gets slower, up to about 180 ms. It never holds Discord's window up: at the start
nothing of the window's waits for it, and a plugin that is switched on later is translated before JavaScript is asked for
its turn (`translate_ahead` in `runtime/core/js.cpp`). `runtime/test/translate_test.cpp` copies every built-in plugin into a folder of user plugins.
`node runtime/tools/check-plugin.mjs` starts a plugin in a simulated Cinder, so use it only for code you trust. Its last
lines say what the plugin needs that Cinder doesn't have. The reader behind them never runs the plugin
(`runtime/tools/plugin-report/read.mjs`). It asks Cinder's own JavaScript what there is (`facts.mjs`), so a module, field or
menu that you add is known by itself. By hand there is only `known.json`: names of Discord's gateway, of web pages and of
Vencord, and which functions of Cinder's do something that people notice. Add a new one of those to `does`, or to `answers` when it only says how something went (a toast).
Cinder has the same reader in the engine of its translator: `cinder_plugin_report` in `runtime/core/plugin_report.h`, on a thread of its
own and only when a page asks.
`<name>.zip` works like the folder `<name>`, with `index.tsx` at its top or in the one folder around everything. Cinder
reads it in memory (`runtime/core/zip_read.cpp`), and a folder with the same name wins.
The folder `runtime` open in an editor that knows TypeScript (VS Code does by itself) shows the parts of `definePlugin`, the
settings with the type of each value, Discord's objects and events, and what every module that you can import has, with a
sentence about each. What Vencord has and Cinder doesn't is crossed out. All of it comes from `runtime/types`. The
type check (`tools/lint.py`) looks at every built-in plugin with them. A module that exports something new needs its type:
`runtime/test/plugin_types_test.mjs` compares the names both ways.
When a plugin needs native hooks (drawing into Phoenix's UI every frame, work on every keystroke),
it keeps its definition and settings in `index.ts(x)` and puts the hooks in `native.cpp` in the same
folder, Cinder's counterpart of a Vencord plugin's `native.ts`. `native.cpp` registers an install
function with `static NativePatch reg{"PluginName", install};` (`core/plugins.h`); it runs once at
load, and the hooks check the plugin's enabled flag and settings themselves (see
`plugins/dontRoundMyTimestamps` for a small one, `plugins/messageLogger` for a large one).
A hook declares the original's real argument count, no more: MSVC writes loaded stack arguments
back before a tail call, so a hook that declares arguments the original doesn't have writes into its
caller's locals (the stack slots past the real arguments belong to the caller).
`native.cpp` can also offer functions to the plugin's TSX, as a Vencord `native.ts` does:
`static NativeHelper h{"MessageLogger", "clearHistory", clear_history};` (a function taking the
arguments as a JSON array and returning JSON), called from `index.tsx` as
`VencordNative.pluginHelpers.MessageLogger.clearHistory(id)`. Calls are synchronous; `await` on
them works as in Vencord. MessageLogger's context menus use this.
Native helpers for those: `cinder_symbol_opt(name)` (a function from the patcher's symbol table),
`native_alloc` (Phoenix's allocator, for strings Phoenix will free), `cinder_plugin_enabled`,
`cinder_setting*` (`core/settings.h`), and `cinder_smolstr_filter` (`core/smolstr.h`): change a
text Phoenix makes with `SmolStr::new` while your hook is on the stack (see `plugins/characterCounter`).
Phoenix's feature experiments (Windows): a plugin can't force one itself. Core keeps a fixed list
(`core/experiment_override.h`: experiment, plugin, value), answered while that plugin is on once its
`native.cpp` calls `experiment_overrides_install()` (`core/experiments.h`; see
`plugins/pictureInPicture`). Adding to the list is a change to SECURITY.md's experiment overrides:
ask first; ids about access, rollouts or eligibility are refused.

## Testing

Plugin logic is tested in node, without Discord: a test in `runtime/test/<name>_test.mjs` bundles
the plugin with Cinder's own `js/` modules, runs the real `js/cinder.js` with the native side
faked (`globalThis.__native`: settings, toasts, REST, storage, clock), and drives the plugin through
the hooks Phoenix calls: gateway events with `__cinder.intercept` (plugins) and `__cinder.flux`
(stores), REST bodies with `__cinder.http`, message menus with `__cinder.messageMenu`, other menus with
`__cinder.navMenu` and clicks with `__cinder.menuAction`.
`runtime/test/fakenitro_test.mjs` is a full example. Where a plugin is a port, the expected results
are what Vencord's plugin gives for the same input.

`runtime/test/harness.mjs` has the shared parts, so a test is only its fakes and its checks:
`bootCinder` (the fake native side plus `js/cinder.js`), `bundle` (bundles and imports a plugin as
the build does, its `async`/`await` lowered with `tools/plugin_syntax.mjs`), `check` / `ok` and
`done` (the pass/fail lines and the exit code) and `fakeNative`; the test `new-plugin.mjs` writes
uses them. Its fake native side throws when something calls a
`__native` function `core/js.cpp` doesn't have, and an error logged (a plugin's start, stop or
handler threw) fails the test unless the test expects it (`allowErrors`).
`runtime/test/startstop_test.mjs` starts and stops every plugin and fails when one leaves Flux
listeners, interceptors, intervals or keybinds behind, or logs an error.

Run them all with `node runtime/test/run_all.mjs` (after `npm ci --prefix runtime/tools` once).
Names filter (`node runtime/test/run_all.mjs url menus`), `-v` prints every test's output, and the
exit code is 1 if any test fails.

Node has APIs Cinder's engine (QuickJS) does not, such as `Intl.DateTimeFormat` and
`Intl.NumberFormat`, so a plugin can pass its node test and still fail to load in Discord. After
`runtime\build.cmd`, `runtime\test\qjs_smoke.cmd` (on Linux `runtime/test/qjs_smoke.sh` after
`runtime/build.sh`) loads `js/cinder.js` and every built plugin in Cinder's own QuickJS (native
side stubbed) and prints each one that throws while loading; the exit code is 1 if any does. It
only loads plugins: `start()` and the hooks are not run. It also evaluates each plugin twice more
the way a reload does (below) and fails if that adds a plugin or throws.

### Trying a change in Discord without a runtime build

Start Discord with `CINDER_JS_DIR` set to the checkout's `runtime` folder, for example
`CINDER_JS_DIR=$PWD/runtime cinder` on Linux. Cinder then reads `js/...` from `runtime/js/` and
plugins from `runtime/out/gen/plugins/` before its embedded copies (`cindercore.log` says
"js: development mode"). A change to Cinder's own JS then needs only a Discord restart.

A plugin can be swapped while Discord runs:

```
node runtime/tools/build_plugins.mjs --only sendTimestamps [otherPlugin ...]
```

This rebuilds those plugin folders and lists them in `runtime/out/gen/.reload`. Within a second
the running plugin is stopped, its new module is loaded, and it starts again if it is enabled
(`js: reloaded SendTimestamps` in the log). A module that fails to load leaves the old plugin
running. A restart is still needed for:
- a change to the plugin's settings (its options are registered at start);
- a new plugin;
- changes to `js/` modules.

Code a plugin runs at import time (outside `start()`) runs again on every reload, so keep
registrations in `start()` and undo them in `stop()`, as Vencord plugins do. Without
`CINDER_JS_DIR` none of this is active.

## API

Imports use Vencord's paths. What exists:

| Module | Exports |
|---|---|
| `@utils/types` | `definePlugin` (default), `OptionType`, `StartAt`, `defineDefault`, `makeRange` |
| `@api/Settings` | `definePluginSettings`, `Settings` (`Settings.plugins.<Name>.<key>`), `migratePluginSettings(name, ...oldNames)` (for a renamed plugin: copies the first old name's settings when the new name has none), `migratePluginSetting(name, oldKey, newKey)` (for a renamed setting), `savedValue(name, key)` (what is saved, unchecked). `withPrivateSettings<...>()` also takes the names, `withPrivateSettings(["profiles"])`: an import of Vencord settings only takes over private settings it knows by name. `SettingsStore` calls its listeners when a plugin's setting changes (whole settings only, not Cinder's own or a plugin's switch); `PlainSettings` is only what is saved, and leaves `enabled` alone; its `plugins` are there by name and can't be listed |
| `@api/ContextMenu` | `addContextMenuPatch` (in `start()`: a patch belongs to the plugin starting; one added elsewhere is not used, and logged), `removeContextMenuPatch`, `findGroupChildrenByChildId` |
| `@webpack/common` | `Menu`, `FluxDispatcher`, `Tooltip` (Discord's: `text`, `position` top or bottom, `shouldShow`, `forceOpen`, `spacing`; `children` gets `onMouseEnter`/`onMouseLeave`/... to put on the hovered element; the bubble floats above it, over what is around), `useStateFromStores` (calls the getter), `useStatusFillColor`, `Toasts`, `showToast` (Phoenix's own toast: both `showToast(text, Toasts.Type.SUCCESS)` and `showToast({ text, variant })`; success and failure/critical get Phoenix's check and error icons, other types show plain), `Clipboard`, `RestAPI`, `UserUtils`, `IconUtils`, `UserProfileStore`, `fetchUserLook` (see "How a person looks"), `MessageActions` (`startEditMessage`, `deleteMessage`, `jumpToMessage`, `sendGreetMessage`, `getSendMessageOptionsForReply`, and `_sendMessage` for messages without files: content, tts, stickers, reply, allowed mentions, flags and polls), `PendingReplyStore` (always empty), `MessageTypeSets`, `React` (`createElement` and the hooks), `useState`/`useEffect`/`useRef`/`useMemo`/`useCallback`/`useReducer` (see "Hooks"), `TextInput`, `TextArea`, Discord's `Modal` (`title`, `subtitle`, `actions`, `actionBarInput`, `notice`, `input` under the header; `size` sm/md/lg/xl), `TabBar` (`TabBar.Item` children, `selectedItem`, `onItemSelect`), `Timestamp`, `Select` (`options`, `isSelected`, `select`), `SearchableSelect` (`options`, `value`, `onChange`, `multi`; the list opens under the box with a search field), `Button`, `Switch`, `FormSwitch`, `Checkbox`, `Text` (`variant` like `"text-md/normal"`), `Forms` (`FormTitle`, `FormText`, `FormSection`, `FormDivider`, `FormSwitch`), `UsernameUtils` (`getName`), stores: `AuthenticationStore` (`getId`, `getSessionId`), `EditMessageStore`, `WindowStore`, `UserStore`, `ChannelStore`, `GuildStore`, `GuildAvailabilityStore` (servers in an outage, which you are still in: `isUnavailable`, `unavailableGuilds`, `totalUnavailableGuilds`, `totalGuilds`), `GuildMemberStore`, `RelationshipStore`, `PresenceStore`, `SessionsStore`, `SpotifyStore`, `MessageStore`, `ReadStateStore`, `SelectedChannelStore`, `SelectedGuildStore`, `VoiceStateStore`, `ApplicationStreamingStore` (Go Live streams from voice states), `ApplicationStreamPreviewStore` (`getPreviewURL` returns a promise), `DraftStore` (`getDraft(channelId, DraftType.ChannelMessage)`: the open message box's text; other channels give ""), `UploadAttachmentStore` (`getUpload`, `getUploads`) and `UploadManager` (`clearAll`, `remove`): the files of commands' `ATTACHMENT` options (see `commands` below), `GuildRoleStore`, `GuildMemberCountStore`, `TypingStore` (`getTypingUsers`, `isTyping`), `UserGuildSettingsStore` (`isMuted`, `isChannelMuted`, `getMessageNotifications`, `getChannelMessageNotifications`, `isSuppressEveryoneEnabled`, `isSuppressRolesEnabled`, `getGuildFlags`, `isOptInEnabled`), `EmojiStore` (`getDisambiguatedEmojiContext()` with the favourites: `favoriteEmojisWithoutFetchingLatest`, `isFavoriteEmojiWithoutFetchingLatest`; change listener), `PermissionStore` (`can`, `computePermissions`), `PermissionsBits`, `UserAffinitiesStore` (Vencord's getters, from `GET /users/@me/affinities/v2/users`; empty until a plugin calls Cinder's `fetch(force)`, which asks once through Phoenix's client when the last answer is over an hour old and resolves to whether it holds this account's answer). On an account switch (a READY for another user) the stores drop what they knew through the old account (users stay), and `accountGeneration()` from `cinder/stores` goes up: work started for one account (a request, a lookup) can compare it when it completes and drop what isn't for the account in. When the same account signs in again after a lost connection, the stores drop the servers, channels, groups and online states that are gone by then (servers and channels before `CONNECTION_OPEN`, groups, DMs and online states with `READY_SUPPLEMENTAL`, which follows it), and people not heard of since. The stores don't keep everything: 20,000 people (those not heard of for longest go; you, friends, DMs, people in voice, the open server's members and the authors of kept messages stay) and 10,000 messages, up to 500 of the open channel and 100 of any other. Answers to Phoenix's own requests made before a switch can still arrive after it (the HTTP hook can't tell which request an answer is for), so data that must not mix accounts is better asked for and checked by the plugin, `Parser` (Vencord's whole surface: `parse(content, inline?, state?)` and the other `parse*` give an array of nodes (a new array each call): code blocks (mid-line too), quotes (not nested, as Discord's), headings, `-#` subtext and lists are drawn; a line is bold only when all of it is, other markers are dropped and the words kept; spoilers show as `[spoiler]` (over several lines, or around a code block, too); an unclosed ``` is typed text; mentions, channels, roles (`state.guildId` or `state.channelId`), emoji, timestamps and masked links read as Discord shows them, and `<https://...>` as typed. Parse time is linear in the text, and parses are cached until a known user, role or channel name changes. `*ToAST` give one text node; `defaultRules`, `createReactRules()`, `combineAndInjectMentionRule` and the other rule tables never match, and can be changed) |
| `@api/PluginManager` | `isPluginEnabled(name)`, `plugins.<Name>` (another plugin's definePlugin object) |
| `@api/DataStore` | `get`, `set`, `update`, `del`, `keys`, `values`, `entries`, `clear`, `createStore`, ... (stored in `%LOCALAPPDATA%\Cinder\datastore.json`; a file that cannot be read is renamed to `datastore.json.bad-<time>` and logged before anything is saved. Changes are saved a quarter of a second later, on a thread that Discord doesn't wait for) |
| `@api/Notifications` | `showNotification({ title, body, onClick, onClose })`, `getNotificationLog()`: as Vencord, the "Notification Style" setting (Cinder settings page, `Settings.notifications.useNative`) picks a system notification or an in-app one; in-app is Phoenix's toast ("title: body"), which can't be clicked, so `onClick` only runs for system notifications |
| `@api/Notices` | `showNotice({ message, buttonText, color, callback })` (or Vencord's older `showNotice(message, buttonText, onOkClick)`), `popNotice`, `NoticeColors`: Phoenix's own notice bar across the top of the window, one notice at a time and the rest queued, as in Vencord. `callback({ dismiss })` runs on the button; Phoenix's Dismiss button closes it. It stays until then, also when another server or page is opened (not on macOS yet); it goes when your plugin is switched off, and with a log out or another account's sign-in. The message is shown as plain text |
| `@api/MessageAccessories` | `addMessageAccessory(id, props => element, position?)` / `removeMessageAccessory`, or `renderMessageAccessory(props)` in `definePlugin`: elements under a message, lined up with its text (props: `{ message, channel }`). Drawn for 80 messages of the open channel: those Discord drew last (up to 50), and its newest. Asked again within 250 ms after events about its messages and events in the plugin's `flux`, otherwise once a second; `__cinder.uiSchedule()` asks sooner |
| `@api/ChatButtons` | `addChatBarButton(id, props => element, icon)` / `removeChatBarButton(id)`, or `chatBarButton: { icon, render }` in `definePlugin`, and the `ChatBarButton` component (`tooltip`, `onClick`, `onContextMenu` for a right-click, `children` = the icon): buttons in the chat bar, left of Phoenix's gift button, as in Vencord. Only the main message box has them (`isMainChat` and `isAnyChat` are always true; not the edit box), none when you can't send in the channel. `props` = `{ channel, disabled, isEmpty, type, isMainChat, isAnyChat }` (`isEmpty` follows the message box; the buttons are rebuilt when it becomes empty or not). A button can be hidden with `Settings.uiElements.chatBarButtons[id].enabled = false`. The `tooltip` shows above the button on hover; icons are one colour (see "Icons in text"). |
| `@api/ServerList` | `addServerListElement(ServerListRenderPosition.Above, Component)` / `removeServerListElement`: elements below the Home button in the server list (see "Elements in Phoenix's UI"). `In` is drawn at the same place for now |
| `@components/ErrorBoundary` | `ErrorBoundary` (`noop`, `fallback`, `onError`) and `ErrorBoundary.wrap(Component, opts)`: a render error is reported and nothing (or the fallback) is shown |
| `@api/Gateway` | `addGatewayInterceptor(type, fn)`, `removeGatewayInterceptor`, `onlyChanged(places)`, `addGatewaySendInterceptor(op, fn)`, `GatewayOpcodes` (Cinder only, see below) |
| `@api/Http` | `addHttpInterceptor("request" \| "response" \| "block" \| "url", "METHOD /route", fn)` (Cinder only, see below) |
| `@api/Assets` | `addAssetOverride(path, replacement)` / `removeAssetOverride(path)` / `assetOverridesSupported()` / `assetOverridesPlatformSupported()` (Cinder only, Windows only): another file in place of one of Phoenix's embedded assets, by path (`"lottie/icons/Gif.json"`, `"rive/GlowButton.riv"`). `replacement` is another embedded path (`"lottie/icons/Gift.json"` or `{ path }`, in the same asset folder as `path`, else the asset loads as it is) or the file's contents as text (`{ data: "<svg ...>" }`: text assets such as SVG or lottie JSON only, not binary files; up to 8 MiB). An override belongs to the plugin that added it: another plugin's `removeAssetOverride` leaves it, and where two plugins override one path the later add wins. Phoenix keeps an icon it has drawn (per path and size), so an override reaches what is drawn after it is in: icons already on screen change after a restart. A native plugin that has to be in from the first frame registers in C++ instead: `static AssetOverride x{"PluginName", path, replacement};` (`core/asset_overrides.h`), in place when that plugin is on at Discord's start, so turning it on or off shows after a restart |
| `@api/LoadingQuotes` | `setLoadingQuotes(id, quotes, { discord })` / `removeLoadingQuotes(id)` / `loadingQuotesSupported()` / `loadingQuotesPlatformSupported()` (Cinder only, Windows only: the last says whether this platform can show them at all): the quotes Phoenix's connecting screen shows in its "Did you know" tip. Every source's quotes go in one pool (plus Discord's own tips when a source passes `discord: true`); a pick stays the same for the whole screen. Use your plugin's name as `id`: the pool is saved in settings.json and shown at the next start before plugins run, then only for sources whose plugin is on. Plain text, up to 1000 quotes of 1000 bytes. `setLoadingQuotes` returns false on a build without the hook |
| `@api/MessageEvents` | `addMessagePreSendListener`, `addMessagePreEditListener` (and the remove functions), as in Vencord. Async listeners are awaited, `fetch` and their own timers included, for up to 5 s while the request waits; other plugins' JS waits meanwhile (their timers don't run then), so keep it to opt-in work like Translate's auto-translate. `{ cancel: true }` keeps the message from being sent (see `onBeforeMessageSend` below, and [slow handlers](portable-plugin/README.md#slow-handlers) for other hosts). `addMessageClickListener(fn)` gets the clicks `onMessageClick` gets (see below) |
| `@api/Upload` | `openFile({ title, forUpload })` (the system's Open dialog: `{ name, data: ArrayBuffer }` or `null`; `forUpload: false` for a file that isn't sent to Discord, which then doesn't depend on the login), `uploadFiles(channelId, files)`, `sendFiles(channelId, files, content, extra)`, `addFilesToMessage(channelId, messageId, files)`, `fetchMessage(channelId, messageId)`, `contentTypeOf(name)` (Cinder only; files are `{ name, data }` or `File`s) |
| `@api/MessageDecorations` | `addMessageDecoration(id, fn)`, `removeMessageDecoration(id)` (text after the time in a message's header, see below) |
| `@api/Badges` | `addProfileBadge(badge)`, `removeProfileBadge(badge)`, `BadgePosition` (profile badges: `description`, `iconSrc`, `link`, `position`, `shouldShow({ userId, guildId })`, `getBadges(...)`; `name`, `rarity` (`BadgeRarity`) and `largeIconSrc` are used in "Your badges", the list that opens when you click a badge on your own profile). `iconSrc` must be on `cdn.discordapp.com` or be a Discord badge icon hash; `component` and `onClick` are not supported. `guildId` is the open server (Phoenix fetches profiles without one). Badges show when Phoenix next fetches the profile |
| `@api/MemberListDecorators` | `addMemberListDecorator(id, fn, onlyIn?)`, `removeMemberListDecorator(id)`; or `renderMemberListDecorator(props)` in `definePlugin` (text and icons after the name in a server member list row, `props` = `{ type: "guild", user, guildId, isOwner }`, and in a DM list row, `props` = `{ type: "dm", user, channel }`; `onlyIn` "guilds" or "dms" limits it to one) |
| `@components/...` | Vencord's own components, drawn as Cinder elements: `Text` (`size`, `weight`, `tag`), `Paragraph`, `Span`, `Heading` (`tag` h1-h6), `Button` (`variant`, `size`; also Discord's `Button.Colors`/`Looks`/`Sizes`), `LinkButton`, `TextButton`, `Flex`, `Grid` (rows of `columns`), `Card`, `ErrorCard`, `Divider`, `Link`, `CodeBlock`/`InlineCode` (no highlighting), `Switch`, `FormSwitch`, `ConfirmModal`, `TooltipContainer` (`text`: its children in a div with a tooltip), `Margins` from `@components/margins` (its class names become margins) |
| `@components/Icons` | Vencord's icons (`CopyIcon`, `DeleteIcon`, `PlusIcon`, ...) as `<svg>`, and the ones of Equicord's that known plugins use. In a menu, `icon={CopyIcon}` shows Phoenix's own icon that comes closest |
| `@components/UserLook` | `UserAvatar`, `StyledName` (Cinder only, see "How a person looks"), `nameColors(displayNameStyles)` |
| `@components/PhoenixIcon` | `PhoenixIcon` (Cinder only: one of Phoenix's own icons inside text, see "Icons in text") |
| `@utils/react` | `areStatesTheSame`, `areArraysTheSame`, `useForceUpdater`, `useAwaiter` (`[value, error, pending]`), `useTimer` and `useFixedTimer` (at most 20 times a second), `useFluxSubscription`, `useCleanupEffect`, `LazyComponent` |
| `@api/Commands` | `registerCommand`, `unregisterCommand`, `findOption`, `sendBotMessage`, `OptionalMessageOption`, `RequiredMessageOption`, `ApplicationCommandInputType`, `ApplicationCommandOptionType` (see `commands` below) |
| `cinder/canvas` | `loadImage(url \| bytes)` (PNG, JPEG, GIF first frame, BMP; decoded by Windows), `Canvas` (`drawImage`, `clearRect`, `getImageData`), for plugins that draw images (Cinder only) |
| `@utils/modal` | `openModal(props => <ModalRoot {...props}>...</ModalRoot>, { modalKey, onCloseCallback })` returns a key, `closeModal(key)`, `closeAllModals()`, `openModalLazy`, `ModalRoot` (`size`: `ModalSize.SMALL/MEDIUM/LARGE`), `ModalHeader`, `ModalContent` (scrolls past 520 px), `ModalFooter`, `ModalCloseButton`. The modal opens in Phoenix's own modal layer and closes on `closeModal`, a click on the backdrop, or Escape while one of its text fields has focus. Not yet: animations, `openMediaModal`. Also exported from `@webpack/common`. |
| `@utils/discord` | `sendMessage(channelId, { content, messageReference, allowedMentions, ... })`, `insertTextIntoChatInputBox(text)` (adds the text at the end of the open message box; Vencord inserts at the cursor), `hasGuildFeature`, ... |
| `@utils/constants` | `Devs` (any name works; the ID is `0n`, so none, for nearly all of them) |
| `@utils/css`, `@api/Styles` | `classNameFactory`, `classNameToSelector`; `enableStyle`, `disableStyle` and the others do nothing. A `.css` file that a user plugin imports is left out (`cinder/styleSheet`), because there is no page to style. The constants of Vencord's build (`IS_WEB`, `VERSION`, ...) are globals for user plugins, with what is true in Cinder (`js/cinder/vencordGlobals.js`) |
| `@utils/Logger` | `Logger` |
| `@utils/clipboard` | `copyToClipboard`, `copyWithToast` (its toast comes once the text is there; a copy that fails says so by itself). `copyToClipboard` and `Clipboard.copy` give `true` or `false`, on Linux a promise of it, so `await` them |
| `@utils/misc` | `sleep`, `pluralise`, `openUrl`, `requestRedraw` (Cinder: redraw Phoenix so hooks are asked again), `redrawChannelNames` (the same for `channelListName` only), ... |
| `@utils/text`, `web`, `Queue`, `lazy`, `lazyReact`, `onlyOnce`, `mergeDefaults`, `guards`, `margins`, `@shared/debounce` | As in Vencord. `web`'s `saveFile` and `chooseFile` open the system's own windows; the kinds of files that a plugin asks for are not filtered |
| `@api/index`, `@components/index` | Every module of the folder at once, for plugins that import from there |

`RestAPI.get/post/put/patch/del({ url, query, body })` sends a Discord API request through
Phoenix's own client (its headers, rate limits and retries; Cinder never reads the token) and
resolves to `{ ok, status, body, text }`, `body` parsed from JSON. A failed request (non-2xx or
network) rejects; the status of a failed request is not available yet. `url` is relative to the
API root (`/users/@me`); requests are only sent once Phoenix has made one of its own. The routes that sign in
(`/auth/...` and a few more) are refused, and `http*` handlers aren't asked about them. A change of `/users/@me` is
refused when `email`, `email_token`, `password` or `new_password` is in it. A `body` that is
a `FormData` (or a `Blob`, sent as its `file` field) goes out as `multipart/form-data`, the way
Discord takes sticker uploads; so does Discord's `attachments: [{ name, file, filename }]` option,
with `body` then sent as `payload_json`. Anything else is sent as JSON. With the environment
variable `CINDER_REST_GET_ONLY=1` (testing), Cinder's own requests other than GET are refused.

Looking somebody up by id (`UserUtils.getUser`, `GET /users/:id`, `GET /users/:id/profile`) is slowed down for all plugins together:
one request at a time, an answer is remembered for 10 minutes, and after a refusal nobody is looked up for a minute or longer. During
that time it rejects at once with `paused: true`. So an answer can come from memory and be up to 10 minutes old; the object is yours
to change. Don't try again by yourself, show what you have.

While Cinder isn't sure which account a change would be for, only `GET` is sent. That is so while two
accounts are connected, after one of them left until Discord's next own request (which is very likely for the
account that is left, not surely), after a sign-in that didn't get through, and for 30 seconds at most when
Discord's requests go out with another login although no account signed in. Every other request (`POST`, `PUT`,
`PATCH`, `DELETE`) then rejects with `twoAccounts: true` on the error, and Cinder tells the user once per plugin
(`refused` in the options: your own words for it). Only while an account signs in after another one (or again) does
such a request wait first, until Discord says which account it is, ten seconds at most; it is sent if it is the
same one, and rejects in the same way if not.
`twoAccounts()` and `onAccountsChange(fn)` from `cinder/accounts` say when it is so and when it is over.
`isConnected(id)` from there (`accountConnected(id)` underneath) tells any plugin whether an account
whose id it already has is signed in here; it never names one.
`requestTracker()` from there tells an `httpResponse` handler whether an answer is for the account that is
signed in now: call its `sent(path)` in the `httpRequest` handler and `answered(path)` in the other one, which
is false when the request may have been another account's.

Globals: `console`, `setTimeout`/`setInterval`, `queueMicrotask`, `Promise`, `Blob`, `File`,
`FormData` (in memory, no streams), `fetch` (with `Headers`/`Response`; bodies may be strings,
`ArrayBuffer`s, typed arrays, `Blob`s or `FormData`, and responses have `text()`, `json()`,
`arrayBuffer()`, `bytes()`, `blob()`; a redirect is only
followed for a GET or HEAD without headers of your own, a body or an `@` in the URL, so a credential
never goes on to another address; any other request gets the 3xx itself, with its `Location` header.
`redirect: "manual"` gives you the 3xx for every request, on Windows and Linux; on macOS it rejects),
`TextEncoder`/`TextDecoder` (UTF-8), `URL`, `URLSearchParams`, `open(url)` (http(s) links in the
browser, and the app links OpenInApp uses: `spotify:`, `steam://`, `com.epicgames.launcher://`,
`tidal://`, `itunes://`), all of ES2023.

Messages are sent through Discord's API, so a file a plugin sends is uploaded the way Discord's
own client does it (an attachment slot from `POST /channels/:id/attachments`, then the file is
`PUT` to the storage URL Discord returns). `RestAPI` cannot GET a single message for user
accounts (403, that route is for bots): use `fetchMessage`, which asks for the history around it.

### Timers belong to their plugin

A `setTimeout` or `setInterval` made by a plugin's code belongs to that plugin. When the plugin is
turned off, Cinder runs its `stop()` and then clears every timer the plugin had running before
`stop()` was called. An interval that `stop()` forgets therefore stops too. A timer that `stop()`
itself sets, such as a last save or a delayed cleanup, is kept and runs. A `start()` that throws is
handled the same way: its `stop()` runs, then the timers `start()` left are cleared. `cindercore.log`
names a plugin that left timers running: `plugin X stopped; it left 2 timer(s) running, cleared`.
Clearing your own timers in `stop()` is still the right thing to do, as in Vencord. The clearing is
a safety net.

Code counts as the plugin's when Cinder runs it for the plugin:
- `start()` and `stop()`;
- the `flux`, `gateway`, `gatewaySend` and `http*` handlers;
- context menu patches and their items' actions;
- `onMessageClick`, `onKeyDown`, commands, settings `onChange`, and the render hooks
  (`renderMessageDecoration`, `userColor`, ...);
- the callbacks a plugin hands to Cinder's APIs: `FluxDispatcher.subscribe`,
  `addGatewayInterceptor`, `addHttpInterceptor`, the message listeners, a store's
  `addChangeListener`, chat bar buttons, accessories, decorations, slot renderers and the
  `onClick`/`onChange` handlers of their elements, `useEffect`, notices, notifications and modals.

A timer's callback runs as the timer's plugin. So do `.then`, `.catch` and `.finally` callbacks
added while the plugin's code runs, and the code after an `await`. For `await`,
`tools/build_plugins.mjs` compiles the plugins' `async` functions to generators driven by `.then`
(the esbuild `supported` options in `tools/plugin_syntax.mjs`).
`sleep()` from `@utils/misc` is the caller's timer: a plugin turned off while it sleeps does not wake
up again.

A plugin that is off sets no timers. Its code may still run after `stop()`: an `async start()`
that is still waiting, a `fetch` answer that arrives later, or a listener it forgot to remove. A
`setTimeout` or `setInterval` from that code returns an id but never fires, so a poll loop ends
there (`cindercore.log` has a debug line for each). Only `stop()` itself can set timers then. A timer
that `stop()` set runs, but it cannot set another.

A setting that does nothing is worse than a missing one, and `runtime/test/deadsettings_test.mjs` fails for it. For one of
Vencord's that Cinder can't do yet, write why: `unavailable: "Not on Cinder yet: ..."`. Its page then shows it disabled, with
that sentence. One that has no meaning here is better left out.

settings.json can hold a value that an option can't have: from a hand edit, an import, or a version where the setting was of
another kind. `settings.store` then gives the option's default, and the file keeps what it has. If the default shows or sends
more than the user may have wanted, name the safe value: `ifUnreadable: false`. With `null` the plugin can tell that the value
is unknown and hold back. `CUSTOM` settings have no type, so check those yourself.

Settings code (`onChange`, `hidden()`, `disabled()`, a `COMPONENT` setting) also runs while the
plugin is off. It counts as the plugin's only while the plugin is on; otherwise its timers belong to
no plugin, and a debounced save on the settings page still happens.

Timers made in these places belong to no plugin and are not cleared, so clear them in `stop()`:
- code that runs at import time, outside `start()`, and callbacks registered there;
- code after a native `await`, which `.then` never sees. This applies to user plugins
  from the `userplugins` folder, which are not run through `build_plugins.mjs`. It also applies
  inside Cinder's own `js/` modules, which keep native `async`. The test harness's `bundle()`
  compiles plugin code the way `build_plugins.mjs` does (files under `runtime/plugins/` and a test's
  own `{ ts }` plugins, with `tools/plugin_syntax.mjs`) and leaves the `js/` modules native, so a
  node test sees the same owners as Discord; `runtime/test/plugintimers_test.mjs` checks them.

Cinder's own modules (`js/cinder/*`, `js/@api/*`, `js/@utils/*`) are kept out of this. Their timers
come from `cinder/timers` and belong to no plugin. Stopping a plugin leaves a shared store's debounce
alone. When the store is writable, DataStore hands each completed change to the background file writer before its promise resolves.
Synchronous calls can share a snapshot. Use `setMany` and `delMany` for batches. Code under
`runtime/js/` imports `setTimeout` and the others from `cinder/timers`, and keeps each plugin
callback it stores with `__cinder.claim(fn)`, calling it with `__cinder.callOwned(fn, ...)`. Plugins
use the global timers.

### Elements in Phoenix's UI

Some APIs draw a plugin's elements inside Phoenix's own UI (server list, ...). Phoenix has no DOM,
so the element tree (JSX) is turned into GPUI boxes and text by Cinder (`js/cinder/ui.js`,
`ui/ui_inject.cpp`): text and icons (`<svg>`, `PhoenixIcon`) become text, elements become boxes, a
row when their children flow inline and a column when they stack (`display: flex` with
`flexDirection` picks it explicitly). Supported style: `justifyContent`, `alignItems`, `color`, `background(Color)`, `fontSize`,
`fontWeight` (`<strong>`/`<b>` are bold), `padding*`, `margin*`, `width` (px or `"100%"`),
`height`, `maxHeight` (px, or `"100vh"`: as high as Discord's window leaves room for, for a modal's root), `position` (`"absolute"`/`"relative"`) with `top`/`right`/`bottom`/`left`
in px, `overflow`/`overflowY` (`"auto"`/`"scroll"` scroll vertically, with the
offset kept across renders; `"hidden"` clips), `textAlign: "center"`, `textTransform: "uppercase"`, `whiteSpace: "nowrap"`, `borderRadius`, `gap`, `zIndex`
(any positive value: the element is painted after the rest of the window, so it can overlap
Phoenix's own elements, e.g. with a negative margin; it keeps its place in the layout). Colours must
be literal (`#rgb`, `#rrggbb(aa)`, `rgb()`/`rgba()`) or one of Discord's colour variables, see
"Colours" below.
`<img src width height>` draws a picture of that size (`width`/`height` as props or style, px; 32 x
32 without them; `borderRadius` in px or `"50%"` rounds it). It keeps that size in a list or modal with too little room; let the box around it scroll. The URL is fetched over plain HTTPS
with no token, so only public images work (Discord's CDN, Spotify covers, ...); PNG, JPEG, GIF (first
frame) and BMP decode, and Discord CDN `.webp` links are asked for as PNG. Until it loads the box is
empty. `onClick` works on it. `openImageModal({ url, width, height })` from `@utils/discord` shows a picture in a
modal (fitted into 800 x 560) with Discord's "Open in Browser" link.
`onClick` (left button), `onContextMenu` (right button), `onMouseEnter` and `onMouseLeave` work on
any element, as in the browser (a hover style is done with state set in the last two). `<input>` (text
types) and `<textarea>` are Phoenix's own text fields: `value`, `defaultValue`, `placeholder`,
`onChange`/`onInput` (the event's `currentTarget.value`), and `width` in `style`; `TextInput` and
`TextArea` from `@webpack/common` work as in Discord (`onChange(value, name)`). A field keeps its
text by its `id` or `name`, else by its place in the tree; a controlled `value` that changes is put
into the field. Not yet: focus, selection, `onKeyDown` on an element (for window-wide keys see `keybinds`).

Hooks: `useState`, `useReducer`, `useRef`, `useMemo`, `useCallback`, `useEffect` (and
`useLayoutEffect`) from `@webpack/common` or `React` keep their state as in React, and a state
change draws the element again. The state belongs to the component by its name and how many
components of that name came before it in the same slot (React uses the tree position; Cinder
calls components while the tree is built), so a component that is only sometimes drawn keeps its
state as long as the components of its name before it stay the same. Effects run after the
render, their cleanups when the component is no longer drawn or its slot (a modal) goes.
Components are also drawn again whenever a Flux event arrives (at most every 250 ms) and once a
second, and `useStateFromStores` reads the stores at that moment.

#### Colours

Use Discord's colour variables for text, icons and backgrounds, as Vencord's plugins do:
`var(--text-default)`, `var(--text-muted)`, `var(--text-link)`, `var(--status-danger)`,
`var(--interactive-normal)`, `var(--background-secondary)`, ... They have the colours of the theme on
screen: dark, darker, midnight, light, a Nitro colour theme, and what Cinder's themes and plugins change
in it. When the theme changes, what is on screen follows by itself; a plugin does nothing for that.
A colour written out (`#dbdee1`) stays the same in every theme, so on a light one it can be hard to read.

- Every colour of Phoenix's own theme works under its name (`var(--background-base-lower)`,
  `var(--control-primary-background-default)`; `__native.themeTokens()` lists them all).
- Older names (`--text-normal`, `--header-primary`, `--background-primary`) and names that only Discord's
  web client has (`--background-modifier-accent`, `--brand-500`, `--green-360`) stand for the nearest one
  Phoenix has (the two lists in `ui/themes.cpp`).
- `var(--name, fallback)`: the fallback, a colour or another variable, is for a name that nobody knows.
  Without one, text and icons keep the colour of the text around them and a box has no background. In a
  plugin's window and among its settings that is `var(--text-default)`.
- Where Cinder can't read the theme (macOS for now, a Discord build where it isn't found), the usual
  names have a dark theme's colours, the others their fallback. So give a rarer name a fallback.
- `@components` and the parts from `@webpack/common` (`Button`, `Card`, `Select`, `Modal`, ...) are drawn
  in the theme's colours already.

`OptionType.COMPONENT` settings work: while a plugin's settings are open on Cinder's settings page,
its `component` is drawn there (after the other settings) with Vencord's props (`setValue`,
`setError`, `option`). It can open modals.

### How a person looks

`fetchUserLook(id)` from `@webpack/common` (Cinder's own) gives what everybody can see of a person, in one object:

```tsx
import { fetchUserLook } from "@webpack/common";
import { StyledName, UserAvatar } from "@components/UserLook";

const look = await fetchUserLook("100000000000000001");
if (look) console.log(look.displayName, look.avatarURL, look.displayNameStyles?.colors);
// in a component: <UserAvatar user={look.user} size={40} />  <StyledName user={look.user} />
```

- **What is in it:** `username`, `globalName`, `displayName`, `avatarURL`, `animatedAvatarURL`, `avatarDecorationData`, `avatarDecorationURL`,
  `displayNameStyles` (`colors`: one to many numbers, `font_id`, `effect_id`), `nameplate`, `nameplateURL`, `primaryGuild` (the server tag),
  `primaryGuildBadgeURL`, `bannerURL`, `accentColor` and `user`, a `User` as in Vencord. What somebody doesn't have is `null`.
- **Whom it works for:** it asks for `/users/:id`, which has no rule about friends or shared servers. `undefined`: Discord doesn't
  know the id, or can't be asked now. It never throws.
- **The profile** (`pronouns`, `bio`, `themeColors`, `profileEffect`, `badges`) is an extra: `fetchUserLook(id, { profile: true })` puts it in
  `look.profile`, and Vencord's `fetchUserProfile(id)` from `@utils/discord` gives it alone. Discord refuses it for many people you
  share nothing with; it is `undefined` then, so your plugin has to work without it.
- **Requests:** through Discord's own client, one at a time for all plugins together. An answer is remembered for 10 minutes, and after a
  refusal nobody is looked up for a minute or longer (it gives `undefined` then). Nobody is stored on disk, and the person isn't told.
  Don't call it again and again by yourself: once when something opens is enough.
  If a person just clicked for it, `fetchUserProfile(id, options, { clicked: true })` may still ask once after such a refusal.
- **`UserAvatar`** (`user`, `size`, `decoration`, `fallback`) draws the avatar with its decoration, and a letter until the picture is there.
  **`StyledName`** (`user`, `name`, `style`) draws the name in its colours, font and effect. Give it a `fontSize`: without one it is 16.
- **What moves:** on Windows Discord draws both itself, as in its own profile popout: moving avatars and decorations, name fonts, moving
  gradients and effects (neon, toon, pop, glow), as long as the window is in front and "reduced motion" is off. In one window or element
  the first 24 of them move and the rest stand still. An avatar moves in the sizes 16, 20, 24, 32, 40, 44, 48, 56, 72, 80, 96, 120 and 152.
- **The still look:** on macOS and Linux, in other sizes, and where Cinder doesn't know Discord's elements in a new version yet, Cinder draws
  them: pictures and gradients don't move, and there are no name fonts and no effects. A name with emoji, with letters that belong
  together, or longer than 20 characters gets its first colour. A colour that can't be read on the theme's background is made lighter
  or darker. Your plugin has nothing to do for that, and each part falls back alone.

Users from the stores and from `UserUtils.getUser` have `displayNameStyles`, `nameplate`, `primaryGuild` and `avatarDecorationData` too, as far
as Discord sent them.

### Your Discord ID
You can put your Discord ID next to your name in `authors`. It is optional: leave it out, or write `0n`, and everything
works the same.

```ts
authors: [{ name: "Alice", id: 100000000000000001n }],
```

- **Finding it.** In Discord: User Settings, Advanced, turn on Developer Mode. Then right-click your own name and choose Copy User ID.
- **Everybody can see it.** It is in the plugin's source and in Cinder itself, and in the history of the repository even after you take it out
  again. An ID leads to your profile: in the plugin's window in Cinder's settings, a click on your name opens it in the browser. Only add your own, never somebody else's without asking. A port keeps the IDs its authors
  published themselves.
- **Write it with an `n` at the end**, as in Vencord, or as text (`id: "100000000000000001"`). A plain number loses its last
  digits: Cinder doesn't use it and says so in `cindercore.log`. Anything else that isn't a Discord ID is ignored. The plugin runs either way.
- Cinder's website shows names only.
- For a plugin that doesn't come with Cinder, its window says that Cinder hasn't checked the profile: anybody can write any name and ID into a file.
  It shows its first 20 authors, 60 characters of each name.

### definePlugin fields
- `version`: `"1.2.0"`, for a user plugin that replaces a built-in one ([above](#where-plugins-live)).
- `name`, `description`, `authors`, `enabledByDefault`, `required`, `hidden`: as in Vencord. No plugin that comes with
  Cinder is on by default, so leave `enabledByDefault` out there (`runtime/test/defaults_test.mjs` checks it).
- `authors`: `Devs.Name`, `{ name: "Name" }` or, with [an ID](#your-discord-id), `{ name: "Name", id: 100000000000000001n }`.
- `privacy`, `security`: what somebody should know before turning the plugin on, see
  [below](#privacy-and-security-notes). Every plugin that comes with Cinder has both.
- `settings` (`definePluginSettings`): `BOOLEAN`, `STRING`, `NUMBER`, `SELECT` and `SLIDER`
  get native editors on the settings page. Values are in `settings.store.<key>`, stored in
  `%LOCALAPPDATA%\Cinder\settings.json` under `plugins.<Name>`. An object or array value
  (`CUSTOM` settings) is saved when it is changed in place, as with Vencord's SettingsStore:
  `settings.store.list[id] ??= []`, `.push(...)`, `delete ...`.
- `start()` / `stop()`: run when the plugin is enabled/disabled (also at startup). After `stop()`
  the plugin's timers are cleared (see "Timers belong to their plugin").
- `flux: { EVENT_TYPE(action) {...} }`: gateway dispatches, shaped like Discord's Flux actions
  (`MESSAGE_CREATE` gets `{ channelId, guildId, message, optimistic }`, `MESSAGE_DELETE` gets
  `{ id, channelId, guildId }`, others get the payload with camelCase keys). Handlers observe;
  they cannot change what Phoenix sees. Events that Discord sends before the plugins have
  started are kept (up to 64 MB) and handed on in their order. Voice changes also come as Discord's
  `VOICE_STATE_UPDATES` (`{ voiceStates: [{ userId, channelId, oldChannelId, sessionId, selfMute, ... }] }`),
  with the channel the user was in before. Since 2.0.101989 the guild being viewed comes as
  `INITIAL_GUILD` (before READY, which then leaves its channels out) where it was a
  `GUILD_CREATE`: `GUILD_CREATE` handlers and `FluxDispatcher` subscribers get it as one, unless
  the plugin handles `INITIAL_GUILD` itself. `gateway:` handlers are not aliased: name both there.
- `contextMenus: { message(children, props) {...} }`: `children` holds Phoenix's stock items as
  `{ props: { id } }` in groups (ids: `reply`, `forward`, `thread`, `copy-text`, `copy-link`,
  `tts`, `mark-unread`, `bookmark`, `report`, `copy-id`, ... see `core/context_menu.h`).
  Remove one to hide it, push `<Menu.MenuItem id label icon action color="danger"/>` to add one.
  `icon` is a Phoenix icon name (`"Eye"`, `"Trash"`, `"Copy"`, `"Clock"`, ...). `disabled`
  greys the item out with Phoenix's own flag (as its "Mark As Read" when nothing is unread) and its
  `action` never runs; a disabled submenu disables its items (the emoji picker's menu drops the
  click but keeps the normal look). `<Menu.MenuControlItem id label control={(props, ref) =>
  <Menu.MenuSliderControl {...props} ref={ref} minValue maxValue value onChange renderValue/>}/>` is
  listed as three items, since Phoenix's menus have no slider a plugin can fill: "`label`:
  `renderValue(value)`" (disabled) and "Lower to ..." / "Raise to ..." that call `onChange` with the
  value a tenth of the range away (whole numbers when both ends are whole and ten or more apart;
  disabled at the ends). Each click closes the menu, as Phoenix's items do: no dragging. `props.message`
  is the cached message (`id`, `channel_id`, `content`, `author`, `deleted`, `editHistory`) or
  just `{ id }` when Cinder has not seen it.
- Taking one of Phoenix's stock items out of `children` hides it. Report, Copy ID, and items about safety
  or blocked users always stay. Name the ids in `hidesMenuItems: ["edit", "reply"]` as well: on a phone the
  plugin's settings then say "This plugin hides: edit, reply", and it can hide nothing else there.
- `contextMenus: { "user-context"(children, props) {...} }`, and `"channel-context"`,
  `"gdm-context"`, `"guild-context"`, `"expression-picker"`, `"dev-context"`, `"user-profile-actions"`
  and `"search-result"` (also through `addContextMenuPatch`): the user menu (members, avatars, DM list), a server
  channel's menu, a group DM's menu, the server icon's menu, the emoji picker's menu, and a
  profile's "..." menu (Share Profile, Copy User Info; `{ user, guildId }`). Props as Vencord's: `{ user, guildId, channel }` (in a
  server `channel` is the one on screen; outside there is no `guildId`, and it is the DM with them if there is one), `{ channel, guild }`, `{ channel }`, `{ guild }`, from Cinder's stores
  (`{ id }` alone when it has not seen them). For the emoji picker there is no DOM element:
  `{ target: { dataset: { type: "emoji", id, name, animated }, firstChild: { src } } }`, where `src`
  is the emoji's CDN URL; a standard emoji has an empty `id` and `name` (Phoenix does not say which).
  `"search-result"` is the menu of a message in the search results, with `{ message, channel }`, while
  FullSearchContext is on. The items of the message menu are in it by themselves.
- `ContextMenuApi.openContextMenu(event, () => <Menu.Menu ...>...</Menu.Menu>)` (from `@webpack/common`),
  in an element's `onContextMenu`: opens the menu as a Phoenix menu where the element
  was clicked. Its `Menu.MenuItem`s (nested ones flattened as "Parent: Child") become plain items
  that run `action`, sliders listed as above; checkboxes and radios are plain items. Phoenix closes it
  (an item, a click elsewhere, Esc). It needs a click on a plugin element (or a Phoenix element
  from `addElementContextMenu`) first, for the position; it works right after start, before you
  open anything. On Linux it can't open a menu yet: the log says so, and the click does nothing.
- Right-clicks on Phoenix's own elements, where Vencord patches an `onContextMenu` into Discord's
  component: `addElementContextMenu(name, handler)` / `removeElementContextMenu(name, handler)`
  from `cinder/ui` (in `start`/`stop`). The handler gets the right-click as an event, so
  `ContextMenuApi.openContextMenu(e, ...)` opens a menu there. Elements: `"account-panel"` (your
  name and avatar bottom left; AccountPanelServerProfile uses it). Left clicks still go to Phoenix,
  and a right-click under a modal or popout does not count.
  `"dev-context"` is Phoenix's role menu (right-click a role in a profile), with `{ id }` = the role id.
  Here `children` starts empty: these menus can only take additions, which go at the end of the
  menu (`findGroupChildrenByChildId` finds nothing, so fall back to `children`). Server menu
  items show no icon. Submenus are flattened as in the message menu. Item ids are at most 23 bytes
  (Phoenix keeps them inline); longer ids are cut.
  An item may carry `phoenixAction` (Cinder only) instead of doing the work in `action`: Cinder
  runs it inside the click, where Phoenix's own functions can be called. So far:
  `{ type: "openUserProfile", userId, guildId, channelId }` opens Phoenix's full
  profile of that user in that server (as the user menu's "Profile" item does). It works in
  `"user-context"`, `"channel-context"`, `"gdm-context"`, `"dev-context"`, `"user-profile-actions"`
  and menus opened with `ContextMenuApi.openContextMenu`. An item whose `phoenixAction` can't do
  anything (an unknown `type` or one that isn't a string, an id missing, or this Discord build isn't
  supported) is greyed out there; the items around it are not affected. The server menu
  (`"guild-context"`) and the emoji picker's menu (`"expression-picker"`) don't run it: there the
  item is greyed out in the server menu, and in the emoji menu it looks like any other item but a
  click does nothing (Cinder knows no disabled style for those items). The message menu doesn't
  take `phoenixAction`.
- `gateway: { EVENT_TYPE(d) {...} }` (Cinder only; it replaces most webpack `patches`): runs
  before Phoenix handles a gateway dispatch and gets the raw payload `d` (snake_case, as Discord
  sends it). Return a changed object to change what Phoenix sees, `null` (or `false`) to drop the
  event, or nothing to leave it alone. Keep it fast: it runs on Phoenix's gateway task. All plugins
  together have 0.1 s for an event and 2 s for `READY`, which is up to 15 MB on a big account. A
  plugin that uses that up loses its change; in `READY` (and `INITIAL_GUILD`) the other plugins'
  handlers then run once more without it, so theirs stay. Its `flux` handler for `READY` still runs:
  there it can catch up from the stores (ShowHiddenChannels does).
  Writing all of `READY` anew takes longer than anything else about it. So a handler that changes only
  some places of `d` returns those: `onlyChanged([["user"], ["guilds", 3, "channels", 7]])` from
  `@api/Gateway` instead of `d`. A change it doesn't name can get lost; when entries of a list go or
  move, name the list. When a handler gives back the whole `d`, or names a place that Discord's `READY`
  doesn't have, all of it is written anew, for everyone.
- `gatewaySend: { PRESENCE_UPDATE(d) {...} }` (Cinder only): commands Phoenix sends to the
  gateway, keyed by opcode name or number (`IDENTIFY`, `PRESENCE_UPDATE`, `VOICE_STATE_UPDATE`,
  `REQUEST_GUILD_MEMBERS`, ...). Return a changed `d` to send that instead; commands cannot be
  dropped. Your presence goes out in two of them: `PRESENCE_UPDATE`, and `IDENTIFY` (`d.presence`) at
  every login. A plugin that hides something there handles both and has `protects: ["activities"]`. It returns
  the changed `d`, or nothing when there is nothing to hide; any other answer (`null`, a promise) counts
  as a failure. When it
  couldn't check a presence (not started yet, failed, over 0.1 s of work), it goes out without any activities.
  When a plugin that is on has a handler for `IDENTIFY`, it waits for the plugins to start, up to 5 seconds (not on
  macOS while they still load).
- `httpRequest` / `httpResponse: { "POST /channels/:id/messages"(body, req) {...} }` (Cinder
  only): REST bodies on their way to Discord, or back before Phoenix parses them. Routes are
  `METHOD /path` with every id written as `:id` (invite codes as `:code`). `body` is parsed JSON (or the raw string),
  `req` is `{ method, path, route, status, askedPath }`; for a GET, `path` ends with its query
  (`/gifs/search?q=cat&media_format=mp4&locale=en-US`), which Cinder reads from where Phoenix
  keeps it. Return a new body to replace it. Phoenix waits for the handler, so no I/O in it.
  All handlers of one body together have 0.15 seconds. On Windows and Linux, a page of messages
  (`GET /channels/:id/messages`) that takes longer goes on with what the finished handlers made of it; the
  others get their turn a moment later, with 0.15 seconds each, and Cinder then changes the messages on screen.
- `httpGuards: { "POST /channels/:id/messages"(body, req) { return body.attachments?.length > 0; } }`
  (Cinder only, for a plugin with `protects`): whether a request body has anything for it to
  protect. Return `false` and the request isn't held back for it when its handler fails, runs out
  of time or the plugin isn't running; anything else (or no guard) counts as something to protect.
- `httpRefusable: ["POST /science"]` (Cinder only, for a plugin with `protects`): routes whose
  request may go as `{}` (which Discord turns down) when the plugin can't do its work on it: its
  handler fails or runs out of time, the call is cut off while it is due, or it is on but not
  running. Only for requests nobody waits for (NoTrack's analytics and metrics); no note is shown.
  Without it, such a request goes as it came, without the plugin's changes.
- `httpBlock: { "POST /channels/:id/typing"(req) { return true; } }` (Cinder only): return
  `true` to stop a request before it is sent. It never completes (as if the network hung), so
  block only requests nothing waits on (typing, telemetry). `req` is `{ method, path, route }`.
- `httpUrl: { "GET /channels/:id/messages/search"(url, req) { return newUrl; } }` (Cinder only,
  Windows only, GET requests only): a request's URL before it is sent, `"/path?k=v"` relative to
  the API root, with the query Phoenix built. Return a new `"/path?query"` to send instead, or
  nothing to leave it. The new query replaces Phoenix's own parameters. The method and host stay:
  only an API path (one leading `/`, no `..`) and URL characters are accepted (build the query with
  `URLSearchParams`); a refused URL is reported and that handler is skipped. Handlers run one after
  another, each getting the URL the one before left. `req` is `{ method, path, route }`.
  Two more refusals happen natively, after all handlers ran, and drop their whole result (path
  too), with a line in the log: a GET sent without a query cannot gain one (Phoenix's options
  may not have it send a query at all), and where Phoenix's query could not be read (the URL
  shown has none) a result with a query is not sent.
  `httpRequest` / `httpResponse` handlers are still matched by the original route and get the new
  URL as `path` and Phoenix's own as `askedPath` (the same as `path` when no handler changed it).
  Phoenix waits for the handler, so no I/O in it.
  A raised `limit` (NoBlockedMessages asks for older messages at twice the size) is undone on the
  way back: after your `httpResponse` handler (or without it, when it times out or its plugin
  stopped mid-request), Cinder cuts a JSON array response to the limit Phoenix asked for (its first
  items, or its last when the request had `after`: Discord's message pages are newest first, so
  those are the ones next to the message), so Phoenix never gets more than it asked for (logged as `http: <route> page cut back to
  limit=N`). So a handler only filters; it doesn't cut. A body that isn't one whole JSON array (cut
  short, or something after it) is left as it is.
- `onOpenLink(url)` (Cinder only): a link Phoenix is about to open. Return another URL to open
  instead, `false` to not open it, or nothing. Replacements must use `https:`, `http:`,
  `spotify:`, `steam:`, `com.epicgames.launcher:`, `tidal:` or `itunes:`; anything else (local
  paths, `file:`, other protocol handlers) is refused and the original link opens.
  `__native.keyPressedWithin(vk, ms)` tells whether a key (Windows virtual-key code) is held or
  was pressed in Phoenix within the last `ms`. This cannot tell you what opened a link.
  To disable a shortcut, register it in `keybinds` (see NoF1).
- `onMessageClick(msg, channel, event)`: as in Vencord, for left clicks on a message that are a
  double-click or have Backspace held (other clicks are not reported, except single ones with Ctrl held
  while RevealAllSpoilers is on: check `detail`). `event` has `detail`
  (click count), `shiftKey`, `ctrlKey`, `altKey`, `preventDefault()` and, Cinder only,
  `cinderKeys.backspace`. `channel` is the channel as `ChannelStore` has it. Inside it, `MessageActions.startEditMessage(...)` and a
  `FluxDispatcher.dispatch({ type: "CREATE_PENDING_REPLY", message, shouldMention })` run
  Phoenix's own Edit and Reply; `preventDefault()` keeps Phoenix from handling the click too.
- `__native.revealSpoilers(ids)` (Cinder only): the messages whose text spoilers are shown open, a
  JSON list of message ids that replaces the one before; the last 1000 count, `"[]"` closes them
  again (not the ones you opened yourself). False where it can't: Windows with 2.0.101989 only for now.
- `keybinds: [{ key: "ArrowUp", ctrl: true, shift?: true, alt?: true }]` with `onKeyDown(e)`
  (Cinder only; Vencord plugins add a `keydown` listener to `document` instead): the combos the
  plugin wants. While it runs, Cinder catches them in Phoenix's window and Phoenix never sees them
  (Vencord's `preventDefault()`, done natively, so there is no way to let one through).
  `onKeyDown` gets a KeyboardEvent-like object: `key`, `code`, `keyCode`, `ctrlKey`, `shiftKey`,
  `altKey`, `repeat` (held down), and no-op `preventDefault()`/`stopPropagation()`. Starting a
  reply or edit in `onKeyDown` runs Phoenix's Reply or Edit, as in `onMessageClick` above. The
  match is exact: a `ctrl` combo does not fire on Ctrl+Shift. `key` is a single letter or digit,
  `F1`-`F24`, or one of `ArrowUp` `ArrowDown` `ArrowLeft` `ArrowRight` `Enter` `Escape` `Tab`
  `Backspace` `Delete` `Insert` `Home` `End` `PageUp` `PageDown` `Space`; an unknown key is
  reported when the plugin starts. Windows only for now.
  `keybindsNeedMessageClicks: true`: the keys only start replies or edits, so on builds where
  those can't run (message clicks off) Cinder leaves them to Phoenix and
  logs it once; if they turn off later (after a fault), the next keypress gives the keys back. A
  keypress that also calls `MessageActions.jumpToMessage` starts its reply or edit about 400 ms
  later, once the jump has moved the view, and so do the presses that come before then (a held
  key). A reply or edit still waiting is dropped if another channel is opened or the plugin stops.
  Messages Cinder has not seen (author unknown) are not reported.
- `renderMessageDecoration({ message, channel, author })` or `addMessageDecoration(id, fn)`:
  as Vencord's message decorations: return a string or an element and it is shown after the time
  in the message's header ("2:41 PM  ·  your text"), in the time's style. Of an element, its text
  and its `<svg>` icons are shown (see "Icons in text" below); other styling is not. The text of a
  `Tooltip` (or `TooltipContainer`) in it is added under the full date in the time's own tooltip
  (Phoenix's tooltip when the time is hovered), one line per tooltip.
  Several plugins' texts are joined with `·`. It is asked while Phoenix draws, so keep it fast; answers are cached for 3 seconds per
  message. Messages that join the group above show no header, so no decoration (as in Vencord).
  Rows Phoenix draws from its own cache before Cinder has seen the message get their decoration
  once Cinder has loaded the open channel's history around them (one request, then a redraw).
- Icons in text: wherever a plugin's element is shown as text (message decorations, member list
  decorators), an `<svg>` element is drawn as an icon in the line, as Vencord's own icon
  components are. Its `width`/`height` give the size (capped to the line), its `fill` (or `color`)
  the colour, a variable too (see "Colours"); leave both out (or use `currentColor`) for the text's colour. The icon is drawn in one
  colour, like Discord's icons, so colours inside it are ignored. Phoenix's own icons work too:
  `<PhoenixIcon name="Screen" color="#23a55a" />` from `@components/PhoenixIcon` draws
  `icons/Screen.svg` from Phoenix's assets. Up to 240 distinct icon/colour/size combinations.
  An icon that can't be drawn (a build without icons in text, or all 240 used) shows its
  `aria-label` as text instead, unless it is `aria-hidden`.
- Screen readers (Linux): an element with a mouse handler is a button to them, or a link when it is
  an `<a>` or has `role="link"`. Its name is its `aria-label`, `title` or, of an `<img>`, `alt`;
  without one it is the text in it. So give an icon you can click an `aria-label`
  (`ChatBarButton` takes its `tooltip`). An icon in text is read as its tooltip.
- `messageAuthorName(message, name)`: the author name shown in a message's header. Return a
  string to show instead of `name` (Phoenix's name: nick, display name or username), or nothing
  to keep it. The first started plugin that answers wins. Only the header changes (for the
  member list and private chats there is `listUserName`), plain text in the name's own style. Asked
  while Phoenix draws and cached for 3 seconds per message, as decorations are.
- `listUserName(user, name, { guildId, channelId })` (Cinder only, Windows only for now): the name in a
  server's member list (`guildId`) and in the list of private chats (`channelId`; not for groups). Return a
  string to show instead of `name`, or nothing to keep it. The first started plugin that answers wins. Plain
  text in the name's own style; decorators stay after it. Cached for 3 seconds, as they are.
- `channelListName(channel, name)` (Cinder only): the name a server's channel list shows for a
  channel. `channel` is Cinder's channel object (server channels only), `name` Phoenix's name.
  Return a string to show instead, elements (`[name, " ", <svg>...</svg>]`: their text, `<svg>` drawn
  inline as in decorators), or nothing. Asked when Phoenix draws the row (answers are cached
  for a quarter second); call `redrawChannelNames()` from `@utils/misc` when your answer changes so
  the list is drawn again (it does nothing where Cinder can't change channel rows yet: Linux and
  macOS). TypingIndicator uses it with `TypingStore.addChangeListener`. Text and voice
  channel rows ask it; a long name is cut with "..." at the row's width.
- `onChannelClick(channel, event)` (Cinder only): a click on a channel in a server's channel list,
  before Discord opens or joins it. `channel` is Cinder's channel object. `event.detail` is the
  click count, 0 for Enter, Space or a screen reader (let those through: they can't double-click).
  `event.preventDefault()` makes the click do nothing. The row's own buttons, links and
  notifications don't come here. Windows only for now (2.0.101989). JS has a 100 ms budget for the
  answer; without one the click goes ahead.
- `commands: [{ name, description, options, execute(args, ctx) }]`: as in Vencord. Phoenix's command
  picker cannot list them, so they run when you send a message typed as `/name ...`: a command
  whose only option is a string takes the rest of the line (`/track check this out`), others take
  `option:value` pairs (`/petpet user:@someone delay:30`, quotes for spaces). `execute` may be
  async. As on Discord, a `BUILT_IN_TEXT` command (like `/shrug`) sends the `{ content }` it
  returns; other commands send what they want themselves (`sendMessage`), and
  `sendBotMessage(channelId, { content })` shows a message only you see. In Cinder, check
  `if (!ctx.isCurrent?.()) return;` after awaiting a result and before using it. It stops a late
  reply if the login changed, the command was replaced or the account became uncertain.
  An `ATTACHMENT` option is
  named on its own (`/petpet image`, or `image:`): when the command runs, the system Open dialog asks
  for the file (one dialog per option; cancelling one cancels the command, and files over 25 MB
  are refused), and `execute` finds it as on Discord,
  `UploadAttachmentStore.getUpload(channelId, optionName, DraftType.SlashCommand)`
  (`{ filename, mimeType, isImage, isVideo, item: { file } }`, `file` a `File`); the option's
  value is the file's name. The run's files are removed when `execute` is done. A command run
  while another run in the channel still holds a file under the same option name is refused.
  The option's name as a bare word anywhere outside a `name:value` token counts, so quote other
  values that contain it (`text:"my file"`). A Cinder command takes precedence over a bot's slash command with the same name
  typed in full, also while Phoenix's command picker highlights another one (it matches loosely:
  `/preview a` lists `/mix`). The bot's command is still there with the arrow keys, Tab or a click.
  On a build where Cinder's log says "a highlighted bot command goes first", Enter picks the
  highlighted row instead, and a space after the name does not change that: press Escape first.
- npm libraries: import them as usual (`import { GIFEncoder } from "gifenc"`); built-in plugins
  get them bundled from `runtime/tools/node_modules` (add with `npm install` there).
- `userColor(kind, { guildId, userId, name })` (Cinder only): a name colour where Phoenix uses its
  theme colour. Return `"#rrggbb"` or a number `0xRRGGBB`, or nothing to keep Phoenix's. Kinds:
  `"author"` (the name above a message, with `channelId`, `guildId` (missing in DMs, and
  while Cinder doesn't know the channel yet), `userId`, `name` and `colored`:
  whether Discord has a role colour for it; Cinder moves the lightness of your colour until it has
  3:1 contrast with the chat's background; names with a gradient keep it; Windows only for now),
  `"memberList"` (a name in a server's member list, with `guildId`, `userId`, `name` and `colored`, the same
  way; Windows only for now),
  `"voice"` (names in the voice channel user list, with `guildId`/`userId`; a speaking user keeps
  Phoenix's highlight). Where Phoenix only paints text, you get the `name` it shows and match it
  yourself: `"mention"` (a user mention's "@Name" in chat and the message box), `"roleHeader"`
  (a member list group header's name) and `"typing"` (a name in "X is typing..."), all in the
  open channel's server. A mention of a role looks the same to you as one of a person. Asked while
  Phoenix draws, so only look the answer up (it has 10 ms, other work of yours included); make lists
  in a timer. Answers are kept 3 seconds. Return `null` while you don't know yet: you are asked again
  at the next frame, and `requestRedraw()` brings one.
  Phoenix doesn't say which text is a role header, so you are asked about every short grey one. Add
  `roleHeaderNames()`, the list of names you would colour (`[]` for none), and only those are asked
  about; it is read once a second.
  `GuildMemberStore.getMember(...).colorString` / `colorRoleId` / `colorStrings` and roles'
  `colorString` are there as in Vencord.
- `stickerToDraft(channelId)` (Cinder only): asked when you pick a sticker in the sticker picker and
  Discord would send it at once. Return `true` to put it in the message box instead, or nothing to
  keep Discord's choice. Windows only for now (2.0.101989). JS has a 100 ms budget for the answer;
  without one the sticker is sent, so don't rely on it to keep something from being sent.
- `onBeforeMessageSend(channelId, msg, options)` / `onBeforeMessageEdit(channelId, messageId, msg)`:
  as in Vencord; change `msg.content`, `options.allowedMentions` (and on Cinder `options.flags`;
  `options.nonce` is the request's own, missing at Enter and the same when a message is tried again).
  `{ cancel: true }` keeps the message from being sent. On Windows at Enter it stays in the box
  (the text, files and reply), with the note "Not sent: <plugin> cancelled it". A message that a
  listener cancels on the request (it reached the request without that Enter, or a listener cancels
  only there) is refused: Phoenix shows
  it as failed and none of it leaves. On Windows no request is made at all; on Linux (and on a Discord
  build Cinder doesn't know there yet) the request goes with the body `{}`, which Discord turns down.
  The note "Not sent: <plugin> ..." says why. A refused edit isn't saved, and the note says so. A refused message's files are at Discord
  already by then (uploaded first, with the names the upload gave them), but no message shows them.
  Where the host can stop a request (a phone), it isn't sent.
  A plugin that protects something runs first (`definePlugin({ protects: ["file names"] })`, with one or more of
  `file names`, `message text`, `typing`, `tracking`, `activities`; a text of your own works here too, but not on
  phones). A user plugin's `protects` counts only once Cinder has loaded it: what Discord sends in the first moments of
  its start, a login perhaps, goes out without it. When its
  listener fails, takes over 5 s, or the plugin was switched off and on while the message was sent,
  the message isn't sent either (kept in the box at Enter, refused on the request). An ordinary
  listener that fails or is too slow loses only its own changes. While such a plugin is switched
  on but not running (its start hasn't come yet, failed or ran out of time), what it checks is held
  back too: Cinder knows this from its `httpRequest` / `httpBlock` routes and from
  `onBeforeMessageSend` / `onBeforeMessageEdit` given as fields. A listener that it adds only in
  `start()` (`addMessagePreSendListener`) can't be known then, so give such a plugin a route of
  its own (the field, or an `httpRequest` handler).
  A protecting plugin's send listener also checks forum posts and slash commands (ordinary ones
  aren't asked there, as in Vencord). A forum post's first message comes to it as a message would
  (`channelId` is the forum's); its changes count, and a post it stops isn't made (the note says
  "Post not made: ..."). A slash command's text options come one at a time, `msg.content` being
  what was typed into the option and `options.command` (`{ name, option }`) saying which. They are
  checked, never changed: the text is the bot's, and a changed one can break the command, so a
  listener that changes it stops the command, as a cancel or a failure does ("Command not sent:
  ..."). A message, an edit, a post or a command in a shape Cinder doesn't know (a body that isn't
  a JSON object, an edit whose `content` isn't text, an option without a type, a command inside
  `payload_json`, a post's text beside its message) is held while a protecting plugin is on, and
  the log says which kind of shape, never what is in it. An edit without text (only hiding embeds)
  goes as it is, and so do empty fields (`null`, `""`, `[]`): a command without options, a text
  option left empty, a thread without a message. An option of a type Discord adds later is held
  only when it could hold a text. Not checked: a message's poll and embeds, a forum post's title,
  tags and embeds, what goes to a bot while a command is typed (its suggestions), and bots' forms.
  On Windows such a listener is also asked at Enter for text starting with `/` that isn't a Cinder command, where
  Cinder can't tell a command of Discord or a bot from a message: a cancel keeps the text in the box, a change goes only
  into a message, never into a command. Every other listener is asked on the message request, so never for a command.
  `"@silent "` in front of a message: listeners never see it, at Enter or on the request; the text
  comes without it and `options.flags` has `1 << 12` (Discord's silent flag). A listener that puts
  `"@silent "` in front of `msg.content` makes the message silent, as in Vencord.
  As in Vencord, a send listener is called once per message. On Windows it runs at Enter, on what
  was typed, and its answer goes into the request. Enter can't see the reply target or stickers
  yet, so there `options.messageReference` and `options.stickerIds` read as none and `hasStickers` as
  false. `hasAttachments` is right at Enter, so a cancel because of files keeps the text and the files in
  the box; on a Discord build where Cinder can't tell, it reads as false too. If the message turns out to have what a listener read
  there, that listener is asked again on the request, which knows it; a `{ cancel: true }` given
  only there refuses the message (above). Setting the reply target or
  the stickers can't be done at Enter either: such a listener is asked again on the request. Every
  listener still has its say at Enter, so a cancel there counts whatever the ones before it read or
  set; on the request the ones after a listener asked again are asked again only when it changed
  their message. A listener is also asked again when its plugin was switched off and on, and all
  of them when Discord's request carries other text than was typed. A listener with side effects (a
  counter, a paid translation) should be written for these cases.
- Stores are rebuilt from the gateway (Cinder asks Discord for a full READY, as a client
  without a cache would) and from the message history Phoenix loads over REST.
  Messages keep their `reactions` current from the reaction events; `ReadStateStore.hasUnread`
  and `lastMessageId` also use each channel's `last_message_id` from READY.
- `SelectedChannelStore.getVoiceChannelId()` is the voice channel this client is in (from your
  voice state with this session's id, so your phone in a call doesn't count).
- `SelectedChannelStore.getChannelId()` is the channel that is open, as in Discord. On Linux it comes
  from Phoenix's own record of where you are, so a forum counts too, with a post beside it still the
  forum, and with Friends open there is none (`CHANNEL_SELECT` then has the `channelId` null).
  Elsewhere it is the channel of the last chat Phoenix drew: with a forum open, still the one before
  it. Until either is known it is taken from what Phoenix sends (guild subscriptions, history loads,
  acks, typing).
- `SelectedChannelStore.getShownChannelIds()` (Cinder's own) are the channels whose messages are on
  screen: the open one's and a thread's or post's beside it, first the one whose message box
  `DraftStore` reads. For something about the chat rather than the place use its first; a chat bar
  button gets that channel as `channel`.
- `SessionsStore.getSessions()` your
  logged-in clients; `SpotifyStore.getTrack()` what you are playing (from the Spotify activity
  Discord shows on you). Its album and artist ids can be missing: `await SpotifyStore.loadTrack()` asks
  Spotify for them, so call it only for something the user just asked for.
- `FluxDispatcher.dispatch({ type, ... })` hands Phoenix a gateway event that the server never
  sent (e.g. a `MESSAGE_UPDATE` to change how a message looks locally). As in Vencord, Cinder's own
  stores and `FluxDispatcher.subscribe` / plugin `flux` handlers see it too.

### Privacy and security notes
```ts
privacy: [
    { text: "Sends the text you translate to Google.", contacts: ["translate.googleapis.com"] },
],
security: [],
```
Cinder shows each `text` under the plugin's description. People can hide the privacy notes with "Show privacy notes" on
Cinder's settings page. The security notes always show. An empty list is a statement: there is nothing to say. A plugin that comes
with Cinder needs both lists.

A **privacy** note is about the privacy of the person who uses the plugin: what leaves their computer, what others learn
about them, and what is kept. It is due when the plugin
- contacts anything other than Discord, also when only a click does it, and also for pictures and lists;
- sends something to others through Discord that they wouldn't get without it (an activity, a status);
- keeps something about people or messages on the computer, beyond its own settings;
- reads something outside Discord by itself: the clipboard, files, other programs.

A **security** note is due when the plugin
- removes or weakens a warning or a protection of Discord;
- starts or opens something outside Discord by itself, or lets other programs in (a local server, a pipe);
- runs code or follows rules that it downloads;
- keeps a login or a key for another service;
- can get the account into trouble with Discord's rules. Say so calmly, and only when it is really so.

A plugin that only shows its user more (hidden channels, deleted messages, which device others use) needs no privacy note.
Native code alone is no reason for a note either.

`text` is one plain sentence, at most two, of 10 to 140 characters together, with a full stop. A list has at most 5 notes. Say what goes where, or what is kept. Write what the
plugin does, not what it "may" do. `contacts` lists the hosts that a privacy note is about. The page doesn't show them.

`node runtime/test/plugin_notes_test.mjs` checks the lists of Cinder's plugins. A host outside Discord that a plugin's code
names has to be in its `contacts`, or in the test's `NOT_CONTACTED` with the reason (a link that only opens in the browser,
an example). A plugin whose code asks something by itself (`fetch`) needs contacts, or a line in `DISCORD_ONLY`. A host in `contacts` that the code doesn't name fails as well. The test can't prove a plugin harmless: it doesn't
see an address that is put together while the plugin runs, or what is kept and shown. A reviewer compares the notes with the code.

### Not available (Phoenix is not a web app)
`patches` (webpack find/replace), React components (JSX becomes Cinder elements, see above),
`managedStyle`/CSS. See `docs/vencord-triage.md` for which Vencord plugins port.
