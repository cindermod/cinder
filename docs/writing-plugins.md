# Writing Cinder plugins

You need [Node.js](https://nodejs.org) 24 or newer (26 is best, and what Cinder's own tests run on), with npm. You don't have
to build Cinder: the plugin works in the Cinder you have installed.

| You want to | Start here |
|---|---|
| Write a plugin | [Your first plugin](#your-first-plugin), 5 minutes |
| Bring one over from Vencord | [Port a Vencord plugin](#port-a-vencord-plugin): "your patch did X, use Y" |
| Know what there is | [API](#api) and [the fields of definePlugin](#defineplugin-fields) |
| Write one that also runs on a phone | [One plugin for desktop and phone](portable-plugin/README.md) |
| Add a plugin to Cinder itself, or C++ to one | [A plugin that comes with Cinder](#a-plugin-that-comes-with-cinder) |

## Your first plugin

**1. Get the tools**, once. They are part of Cinder's repository:

```sh
git clone https://github.com/cindermod/cinder.git
cd cinder/runtime/tools
npm ci
npm link
```

`npm link` makes the command `cinder-plugin`. If npm says that it may not write there, leave it out and type
`node <that folder>/cinder-plugin.mjs` instead of `cinder-plugin`.

**2. Make a plugin**, in any folder you like, outside Cinder's repository:

```sh
cinder-plugin new HelloThere --author YourName
cinder-plugin dev helloThere
```

`helloThere/index.tsx` is a whole plugin: a setting, and a message on screen when it starts. Leave `dev` running. It builds the
plugin into Cinder's user plugins folder each time you save.

**3. Start Discord for plugin development.** Quit it first, also from the tray, then on Linux:

```sh
CINDER_PLUGIN_DEV=1 cinder
```

(On Windows run `set CINDER_PLUGIN_DEV=1` in a Command Prompt and start Cinder from there. On macOS put the variable in front of
the command that starts Cinder, as on Linux.) Cinder asks whether the plugin may run. Say yes, and it says hello. If it is
listed but off, switch it on: Discord's User Settings, Cinder Settings, Plugins (or Ctrl+Shift+F10 on Windows).

**4. Change something.** Edit the `showToast` line in `index.tsx` and save. A moment later the new version runs, without
a restart. The window with `dev` shows what happens:

```text
14:03:07 Built.
14:03:07 It started in Discord.
14:03:07 Discord runs the new version.
14:03:41 error: HelloThere start: TypeError: cannot read property 'name' of undefined
      at start (index.tsx:21)
```

It shows your `console.log`, your errors with their line in your source, type errors, and imports that Cinder doesn't have.

**5. Check it before you share it:**

```sh
cinder-plugin check helloThere
cinder-plugin build helloThere
```

`check` looks at the types and imports and starts the plugin on simulated Windows, Linux, macOS and iOS hosts, all without
Discord ([what it can tell you](portable-plugin/checking.md)). `build` makes `helloThere/dist/helloThere.js`: one file, which
others put into their [user plugins folder](#where-plugins-live).

### What dev mode does

`CINDER_PLUGIN_DEV=1` is for you alone, and only for that start of Discord. While it is on:
- Cinder looks at the user plugins folder a few times a second. A new plugin is asked about at once, a plugin that you
  have allowed is loaded again when its file changes, without another question, and a deleted one stops;
- what `console` gets and the full text of errors are also written to `plugin-dev.log` in [Cinder's folder](#cinders-folder).
  **Don't share that file**: other than `cindercore.log` it can have messages and names in it. It starts anew with each
  Discord, and a start without dev mode deletes it;
- Cinder says that it is on. Started without the variable, Discord asks again about a plugin that was changed meanwhile.

You still need to restart Discord when you add or remove a setting (its value works at once, only its place on the plugin's
page is missing). Code outside `start()` runs again at every reload, so put what must happen once into `start()`, and undo it in
`stop()`.

A module that fails to load leaves the old version running. A plugin that hangs is stopped like any other: a handler has a
time limit.

### Files, types and libraries

- The plugin is the folder's `index.tsx`, `.ts`, `.jsx` or `.js`, and whatever it imports from there.
- Your editor completes Cinder's modules: `tsconfig.json` leads it to the declarations in `runtime/types`, through a file
  in `.cinder/` that `cinder-plugin` writes for your computer (git leaves it out). A type error doesn't stop `dev`.
- npm libraries: `npm install` them in the plugin's folder and import them. They are built into the file. They must work
  without Node and without a web page.
- `moment` isn't in `@webpack/common`: `npm install moment`, or use `DateUtils` from there.
- `dev` never replaces a file in the user plugins folder that it didn't make, unless you say `--force`.
- `cinder-plugin dev --data <folder>` is for a Cinder with another [data folder](#cinders-folder).

### When something is wrong

| You see | Do this |
|---|---|
| Cinder doesn't ask, and nothing starts | Was Discord still running (tray)? It has to start with `CINDER_PLUGIN_DEV=1`. Then `plugin-dev.log` is there |
| The plugin is listed but off | Switch it on in Discord's User Settings, Cinder Settings, Plugins |
| `Cinder has no module ...` | The message says what to use instead, if there is something. See [Port a Vencord plugin](#port-a-vencord-plugin) |
| It works in the check, not in Discord | A feature can be missing in your version of Discord. `cindercore.log` says which. On Linux also see [what Linux supports](development.md#linux) |
| `Intl.DateTimeFormat` or the like is missing | Cinder's engine is QuickJS, neither a browser nor Node. See [the globals](#api) |

## Add a message menu action

Make a plugin with `cinder-plugin new CopyMessageThing` and put this into its `index.tsx`. (JSX needs the `.tsx`
extension.) The switch chooses between a message ID and a link.

```tsx
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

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
        message(children, { message, channel }) {
            const guild = message.guild_id ?? channel?.guild_id ?? "@me";
            const url = `https://discord.com/channels/${guild}/${message.channel_id}/${message.id}`;
            const item = <Menu.MenuItem id="cmt-copy" icon="Copy"
                label={settings.store.withLink ? "Copy message link" : "Copy message ID"}
                action={() => copyWithToast(settings.store.withLink ? url : message.id)} />;
            (findGroupChildrenByChildId("copy-id", children) ?? children).push(item);
        }
    }
});
```

You can test what it does without Discord, with the repository you got `cinder-plugin` from. Save the following as
`copyMessageThing/test.mjs`, put the path of your `cinder` folder into its first line, run `node copyMessageThing/test.mjs`
and expect **6/6 passed**. The test records copies
in an array. Give the fake host both setting callbacks so that changing the switch persists.
Open the menu before invoking each action so its handler gets the current message.

```js
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "/path/to/cinder/runtime/test/harness.mjs";

const copies = [], stored = new Map();
const C = bootCinder({
    settingGet: (plugin, key) => stored.get(plugin + "." + key),
    settingSet: (plugin, key, value) => stored.set(plugin + "." + key, value),
    pluginEnabled: () => true, now: () => 1000,
    copy: text => copies.push(text), toast: () => true
});
const { default: P } = await bundle(import.meta.dirname, { imports: BOOT_IMPORTS });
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

The other ways into a plugin, once `C.sync()` has started it:

| To test | Call |
|---|---|
| a `flux` handler | `C.flux("MESSAGE_CREATE", JSON.stringify({ t: "MESSAGE_CREATE", op: 0, d: message }))`: the whole gateway frame, with Discord's snake_case fields |
| a `gateway` handler | `C.intercept("MESSAGE_CREATE", frame)`, the same frame. It returns the new frame, `"DROP"`, or `""` for no change |
| an `httpRequest` or `httpResponse` handler, `onBeforeMessageSend` | `await C.http("req:POST /channels/:id/messages", "/channels/7/messages", 0, body)`, or `"res:GET ..."` with the status. It returns the new body, or `""` |
| a command | `C.runCommand("/name option:value", channelId)`. It returns whether one matched |

Then wait a few turns with `await new Promise(setImmediate)` for what is `async`. `setTimeout` and `console` are Cinder's in a test: a timer
runs only when you move `now` and call `C.tick()`, and `console.log` goes to the `log: (level, text) => ...` that you give `bootCinder`. Print with
`process.stdout.write`. A native function that you don't give returns `undefined`. A plugin that has `commands` and imports
nothing from `@api/Commands` needs that in the test: `imports: [...BOOT_IMPORTS, "@api/Commands"]`. (In Discord it is always there.)

For a **user menu**, call `JSON.parse(C.navMenu("user-context", userId, guildId))`.
This returns an array. Find the item by ID and invoke
`C.menuAction(item.plugin, "user-context|" + item.id)`. The prefix distinguishes a user's action
from another menu with the same ID. Message menu actions above use the ID on its own.
Use a supported icon name such as `"Copy"` for a native menu. A custom SVG can leave the icon
blank. If `Devs.SomeName` does not carry the original author's ID, keep the author's literal
`{ name, id }` from upstream instead.

## Port a Vencord plugin

Most of a Vencord plugin can stay as it is: `definePlugin`, `definePluginSettings`, Flux handlers, context menus, commands,
stores and Vencord's import paths are here too. What can't is what changes Discord's own code or web page: Phoenix is a native
program, with no webpack, DOM or CSS.

Of 188 plugins in a December 2026 copy of Vencord, 173 load as they are (`node runtime/test/vencordcompat_test.mjs` counts them).
Loading is not working: 103 of the 173 have no part that Cinder calls, mostly because all they do is patch Discord's web code.
An import that Phoenix has nothing for loads too, and logs `<name>: not available on Phoenix` the first time it is used. It returns
nothing, or its promise fails.

1. See whether it is there already: search `runtime/plugins` and the [migration inventory](vencord-triage.md).
2. Copy the plugin's folder to a place of your own. Keep its authors, copyright and license, and write down the commit it is from.
3. Run `cinder-plugin check <folder>`. It lists everything the plugin imports that Cinder doesn't have, with what to use instead.
4. Replace the `patches`, with the table below. Take one visible effect first, and leave the rest out until that works.
5. Run `cinder-plugin dev <folder>` and try it. Without Discord, [a test](#add-a-message-menu-action) can click its menu item and send it events.
   A plugin that comes with Cinder needs [one](#testing).

### Your patch did X, use Y

| Your patch or code | In Cinder |
|---|---|
| changed or hid a message that comes in | `gateway: { MESSAGE_CREATE(d) { ... } }`, and `httpResponse: { "GET /channels/:id/messages"(body) { ... } }` for the history |
| watched an event (`FluxDispatcher.subscribe`, `flux`) | the same: `flux: { MESSAGE_CREATE({ message }) { ... } }` |
| changed what you send | `onBeforeMessageSend(channelId, msg)`, the same as in Vencord. Return `{ cancel: true }` to keep a message back |
| stopped a request (typing, science, read receipts) | `httpBlock: { "POST /channels/:id/typing"() { return true; } }` |
| changed a request, its answer or its address | `httpRequest`, `httpResponse`, `httpUrl` |
| changed your presence or voice state | `gatewaySend: { PRESENCE_UPDATE(d) { ... } }` |
| put an item into a right-click menu | the same: `contextMenus: { message(children, props) { ... } }`, `"user-context"`, `"channel-context"`, ... |
| hid an item of a menu | take it out of `children` |
| put a button next to the message box | the same: `chatBarButton: { icon, render }` |
| put a button on a message (hover bar, `MessagePopover`) | an item in the message's menu, or `onMessageClick` |
| drew something below a message | the same: `renderMessageAccessory({ message })` |
| drew something next to a name in chat or the member list | the same: `renderMessageDecoration`, `renderMemberListDecorator` |
| gave a name a colour | `userColor(kind, { guildId, userId })` |
| changed a name | `messageAuthorName(message, name)`, `channelListName(channel, name)` |
| gave a profile a badge | the same: `addProfileBadge` from `@api/Badges` |
| caught a key | `keybinds: [{ key: "ArrowUp", ctrl: true }]` with `onKeyDown(e)` |
| caught a click on a link, a message or a channel | `onOpenLink(url)`, `onMessageClick(msg, channel, event)`, `onChannelClick(channel, event)` |
| replaced one of Discord's pictures or icons | `addAssetOverride` from `@api/Assets` (Windows and Linux) |
| used `findByProps`, `findStore`, `findComponentByCode` | import the store or function from `@webpack/common`. `findStore` and `findByProps` find what is there and nothing else, so look at the [API table](#api) |
| used CSS or `managedStyle` | a `.css` file that a plugin imports is left out, and the build says so. Use a `style` prop on your own elements ([what it knows](#elements-in-phoenixs-ui)). Discord's own elements can't be styled: that is what [themes](themes.md) are for |
| used `document`, `window` or a React ref | nothing: there is no web page. An API that draws elements takes its place |
| used `native.ts`, Electron or Node | `native.ts` is left out, and the check says so. `fetch`, `DataStore`, `openFile`, `openUrl`. A plugin that comes with Cinder can have a [native.cpp](#a-plugin-that-comes-with-cinder) |
| changed how Discord itself draws or decides something | mostly not from JavaScript. See [Not available](#not-available-phoenix-is-not-a-web-app) |

Each of them is described under [the fields of definePlugin](#defineplugin-fields) and [API](#api), with where it works: some
are Windows only for now.

### What else is different

- Modules with the same name can have fewer functions. `cinder-plugin check` finds those that are missing.
- The build knows `~git-hash`, `~plugins`, `file://...` and `IS_WEB` and the like, as Vencord's does.
- The engine is QuickJS: all of ES2023, but no `Intl.Segmenter`, `Intl.DateTimeFormat` and so on. Such a line outside a function
  stops the whole plugin from loading. In a test, `node runtime/test/run_all.mjs <name>` takes them away from Node as well.
- Setting fields that do nothing here: `restartNeeded` and `displayName`. A setting without a use is better left out.
- Test accents and joined emoji if your plugin cuts text into pieces.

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

## Cinder's folder

Settings, logs and your plugins are here:

| | |
|---|---|
| Linux | `~/.local/share/cinder` (or `$XDG_DATA_HOME/cinder`) |
| Windows | `%LOCALAPPDATA%\Cinder` |
| macOS | `~/Library/Application Support/Cinder` |

The environment variable `CINDER_DATA_DIR` names another one, for a second profile or a test.

| In it | |
|---|---|
| `userplugins/` | plugins that you add |
| `settings.json` | the settings of all plugins, under `plugins.<Name>` |
| `datastore.json` | what plugins keep with `@api/DataStore` |
| `user-plugins.json` | which user plugins you have allowed |
| `cindercore.log` | the log, for when you ask for help |
| `plugin-dev.log` | all that a plugin says, only [in dev mode](#what-dev-mode-does). Don't share it |

People share `cindercore.log`: never log what somebody typed or received, names or ids. An error is in it with its kind, a status
number and the place in the code. Its text can have an address or a piece of an answer in it, so only what the
JavaScript engine itself says is there ("cannot read property of undefined"), without the name. The same goes for a thrown text or
an object after the first text of `console.warn` and `console.error`. `plugin-dev.log` has all of it.

## Where plugins live

| | Vencord | Cinder |
|---|---|---|
| Built-in | `src/plugins/<name>/index.tsx` | `runtime/plugins/<name>/index.tsx` (bundled into `cindercore.dll` by `runtime\build.cmd`, `libcinder.so` by `runtime/build.sh`) |
| User | `src/userplugins/<name>/` | `userplugins/<name>.js` or `userplugins/<name>/index.js` in [Cinder's folder](#cinders-folder) (plain JS, one ES module; `cinder-plugin` makes it from TypeScript) |

People share the log, so it never has the name of a user plugin's file, nor the text of an error that a plugin throws. An
error has its kind, a reason if it is a known one, and the line: `user plugin 3 of 5: TypeError, not a function`, then
`at user plugin 3 of 5:12`. The number counts the `.js` files and the folders with an `index.js` by name; on Windows
`dir /b` lists them that way (Explorer puts folders first and sorts numbers its own way). It belongs to that start of
Discord: after you add or remove a file, an older log counts differently. The card
of a plugin whose code failed says so on the Plugins page. The question before a plugin runs says which number it has.

**Cinder asks before a user plugin runs**, once for each new file and again whenever the file or one it
imports has changed. A yes counts from the next start of Discord. The answers are in `user-plugins.json`
next to `settings.json`; if that file is missing or damaged, Cinder asks about every file again. A user plugin:
- is on only when the user switched it on: `enabledByDefault`, `required` and `hidden` do nothing;
- is not loaded at all while it is off. Switching it on loads it, switching it off stops it, and its
  code is gone after a restart;
- can import files that it names in quotes (`"./helper.js"`). A path put together while it runs
  (`import("./" + name)`) is refused, because nobody was asked about that file;
- can't use the name of a built-in plugin, nor one that is empty or has a control character in it;
- is on the Plugins page under its file's name when it runs without defining a plugin. Its switch then counts from the next start;
- shows "Not checked by Cinder. It can read your messages and act as you." on the Plugins page, above its description. Without a
  [`privacy` list](#privacy-and-security-notes) the page also says that the plugin doesn't tell what it does with data.

While it runs, a user plugin can do what you can do in Discord, and what it says about itself is its own word: Cinder
checks neither. That is what the line on the Plugins page means.

In [dev mode](#what-dev-mode-does) a yes also counts for later changes, and counts at once. With `CINDER_JS_DIR` set
([below](#trying-a-change-in-discord-without-a-runtime-build)) Cinder doesn't ask at all.

User plugins are loaded as they are, so what is in that folder must be JavaScript without JSX. `cinder-plugin dev` and `build` make it
from TypeScript and TSX the way Cinder's build does it for its own plugins. Written by hand, a menu item is
`Menu.MenuItem({ id, label, action })`.

## A plugin that comes with Cinder

Built-in plugins are in `runtime/plugins/<name>/`, compiled into Cinder. For one of these, run from a checkout:

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs ShowMeTheTime --author Example
node runtime/test/showMeTheTime_test.mjs
```

Look for **2/2 passed**. This makes `runtime/plugins/showMeTheTime/index.ts` and a test for it, on a fake desktop host. The
starter appends a signature to outgoing text. Change the separator in both the plugin and its test, then run only the last
command again. The generator refuses to overwrite either file.

- `node runtime/tools/check-plugin.mjs runtime/plugins/showMeTheTime` checks its imports and starts it on simulated hosts.
- `node runtime/tools/build_plugins.mjs` bundles all plugins, quickly. To run them, build Cinder: `runtime\build.cmd` on Windows,
  then start Cinder as usual (the launcher rebuilds when `cindercore.dll` changed); `runtime/build.sh` on Linux, with Cinder
  installed once with `./install-linux.sh --dev` so it loads the checkout's build, then restart `cinder`.
- `runtime/tools/node_modules/.bin/tsc --noEmit -p runtime` checks the types of all plugins. Not all
  of them pass yet; `runtime/test/types_test.mjs` prints how many errors there are.
- Every plugin that comes with Cinder says what it does with data: fill in the [privacy and security notes](#privacy-and-security-notes).
- Plugins start off, all of them.
- If `Devs.SomeName` does not carry the original author's ID, keep the author's literal `{ name, id }` from upstream instead.

### native.cpp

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
It hooks a function that runs all the time: on Linux add the filter only once your plugin is on (see `plugins/typingTweaks`).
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
`runtime/test/types_test.mjs` compares `runtime/types` with what `runtime/js` exports, both ways: when you add an export, it
prints the declaration to start with ([how to](../runtime/types/README.md)).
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

This is for a checkout of Cinder: its own JavaScript and the plugins that come with it. (For a plugin of your own, use
[dev mode](#what-dev-mode-does).) Start Discord with `CINDER_JS_DIR` set to the checkout's `runtime` folder, for example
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
running. A new plugin, one that the running Cinder was built without, is loaded the same way and is then on the Plugins
page, switched off. A restart is still needed for:
- a change to the plugin's settings (its options are registered at start);
- a plugin's `native.cpp` (and a build);
- changes to `js/` modules.

Code a plugin runs at import time (outside `start()`) runs again on every reload, so keep
registrations in `start()` and undo them in `stop()`, as Vencord plugins do.

`CINDER_JS_DIR` also turns [dev mode](#what-dev-mode-does) on for user plugins, and Cinder doesn't ask about them at all. Without
either variable none of this is active.

## API

Imports use Vencord's paths, and [your editor](#files-types-and-libraries) knows them all. What exists:

| Module | Exports |
|---|---|
| `@utils/types` | `definePlugin` (default), `OptionType`, `StartAt`, `defineDefault`, `makeRange` |
| `@api/Settings` | `definePluginSettings`, `Settings` (`Settings.plugins.<Name>.<key>`), `migratePluginSettings(name, ...oldNames)` (for a renamed plugin: copies the first old name's settings when the new name has none), `migratePluginSetting(name, oldKey, newKey)` (for a renamed setting), `savedValue(name, key)` (what is saved, unchecked). `withPrivateSettings<...>()` also takes the names, `withPrivateSettings(["profiles"])`: an import of Vencord settings only takes over private settings it knows by name |
| `@api/ContextMenu` | `addContextMenuPatch` (in `start()`: a patch belongs to the plugin starting; one added elsewhere is not used, and logged), `removeContextMenuPatch`, `findGroupChildrenByChildId` |
| `@webpack/common` | `Menu`, `FluxDispatcher`, `Tooltip` (Discord's: `text`, `position` top or bottom, `shouldShow`, `forceOpen`, `spacing`; `children` gets `onMouseEnter`/`onMouseLeave`/... to put on the hovered element; the bubble floats above it, over what is around), `useStateFromStores` (calls the getter), `useStatusFillColor`, `Toasts`, `showToast` (Phoenix's own toast: both `showToast(text, Toasts.Type.SUCCESS)` and `showToast({ text, variant })`; success and failure/critical get Phoenix's check and error icons, other types show plain), `Clipboard`, `RestAPI`, `UserUtils`, `MessageActions` (`startEditMessage`, `deleteMessage`, `jumpToMessage`, `sendGreetMessage`, `getSendMessageOptionsForReply`, and `_sendMessage` for messages without files: content, tts, stickers, reply, allowed mentions, flags and polls), `PendingReplyStore` (always empty), `MessageTypeSets`, `React` (`createElement` and the hooks), `useState`/`useEffect`/`useRef`/`useMemo`/`useCallback`/`useReducer` (see "Hooks"), `TextInput`, `TextArea`, Discord's `Modal` (`title`, `subtitle`, `actions`, `actionBarInput`, `notice`, `input` under the header; `size` sm/md/lg/xl), `TabBar` (`TabBar.Item` children, `selectedItem`, `onItemSelect`), `Timestamp`, `Select` (`options`, `isSelected`, `select`), `SearchableSelect` (`options`, `value`, `onChange`, `multi`; the list opens under the box with a search field), `Button`, `Switch`, `FormSwitch`, `Checkbox`, `Text` (`variant` like `"text-md/normal"`), `Forms` (`FormTitle`, `FormText`, `FormSection`, `FormDivider`, `FormSwitch`), `UsernameUtils` (`getName`), stores: `AuthenticationStore` (`getId`, `getSessionId`), `EditMessageStore`, `WindowStore`, `UserStore`, `ChannelStore`, `GuildStore`, `GuildMemberStore`, `RelationshipStore`, `PresenceStore`, `SessionsStore`, `SpotifyStore`, `MessageStore`, `ReadStateStore`, `SelectedChannelStore`, `SelectedGuildStore`, `VoiceStateStore`, `ApplicationStreamingStore` (Go Live streams from voice states), `ApplicationStreamPreviewStore` (`getPreviewURL` returns a promise), `DraftStore` (`getDraft(channelId, DraftType.ChannelMessage)`: the open message box's text; other channels give ""), `UploadAttachmentStore` (`getUpload`, `getUploads`) and `UploadManager` (`clearAll`, `remove`): the files of commands' `ATTACHMENT` options (see `commands` below), `GuildRoleStore`, `GuildMemberCountStore`, `TypingStore` (`getTypingUsers`, `isTyping`), `UserGuildSettingsStore` (`isMuted`, `isChannelMuted`, `getMessageNotifications`, `getChannelMessageNotifications`, `isSuppressEveryoneEnabled`, `isSuppressRolesEnabled`, `getGuildFlags`, `isOptInEnabled`), `EmojiStore` (`getDisambiguatedEmojiContext()` with the favourites: `favoriteEmojisWithoutFetchingLatest`, `isFavoriteEmojiWithoutFetchingLatest`; change listener), `PermissionStore` (`can`, `computePermissions`), `PermissionsBits`, `UserAffinitiesStore` (Vencord's getters, from `GET /users/@me/affinities/v2/users`; empty until a plugin calls Cinder's `fetch(force)`, which asks once through Phoenix's client when the last answer is over an hour old and resolves to whether it holds this account's answer). On an account switch (a READY for another user) the stores drop what they knew through the old account (users stay), and `accountGeneration()` from `cinder/stores` goes up: work started for one account (a request, a lookup) can compare it when it completes and drop what isn't for the account in. A reconnect of the same account changes nothing. Answers to Phoenix's own requests made before a switch can still arrive after it (the HTTP hook can't tell which request an answer is for), so data that must not mix accounts is better asked for and checked by the plugin, `Parser` (Vencord's whole surface: `parse(content, inline?, state?)` and the other `parse*` give an array of nodes (a new array each call): code blocks (mid-line too), quotes (not nested, as Discord's), headings, `-#` subtext and lists are drawn; a line is bold only when all of it is, other markers are dropped and the words kept; spoilers show as `[spoiler]` (over several lines, or around a code block, too); an unclosed ``` is typed text; mentions, channels, roles (`state.guildId` or `state.channelId`), emoji, timestamps and masked links read as Discord shows them, and `<https://...>` as typed. Parse time is linear in the text, and parses are cached until a known user, role or channel name changes. `*ToAST` give one text node; `defaultRules`, `createReactRules()`, `combineAndInjectMentionRule` and the other rule tables never match, and can be changed) |
| `@api/PluginManager` | `isPluginEnabled(name)`, `plugins.<Name>` (another plugin's definePlugin object) |
| `@api/DataStore` | `get`, `set`, `update`, `del`, `keys`, `values`, `entries`, `clear`, `createStore`, ... (stored in `datastore.json` in [Cinder's folder](#cinders-folder); a file that cannot be read is renamed to `datastore.json.bad-<time>` and logged before anything is saved) |
| `@api/Notifications` | `showNotification({ title, body, onClick, onClose })`, `getNotificationLog()`: as Vencord, the "Notification Style" setting (Cinder settings page, `Settings.notifications.useNative`) picks one of the system's notifications or an in-app one; in-app is Phoenix's toast ("title: body"), which can't be clicked, so `onClick` only runs for the system's |
| `@api/Notices` | `showNotice({ message, buttonText, color, callback })` (or Vencord's older `showNotice(message, buttonText, onOkClick)`), `popNotice`, `NoticeColors`: Phoenix's own notice bar across the top of the window, one notice at a time and the rest queued, as in Vencord. `callback({ dismiss })` runs on the button; Phoenix's Dismiss button closes it. It stays until then, also when another server or page is opened (not on macOS yet); it goes when your plugin is switched off, and with a log out or another account's sign-in. The message is shown as plain text |
| `@api/MessageAccessories` | `addMessageAccessory(id, props => element, position?)` / `removeMessageAccessory`, or `renderMessageAccessory(props)` in `definePlugin`: elements under a message, lined up with its text (props: `{ message, channel }`). Drawn for the open channel's newest 80 messages |
| `@api/ChatButtons` | `addChatBarButton(id, props => element, icon)` / `removeChatBarButton(id)`, or `chatBarButton: { icon, render }` in `definePlugin`, and the `ChatBarButton` component (`tooltip`, `onClick`, `onContextMenu` for a right-click, `children` = the icon): buttons in the chat bar, left of Phoenix's gift button, as in Vencord. Only the main message box has them (`isMainChat` and `isAnyChat` are always true; not the edit box), none when you can't send in the channel. `props` = `{ channel, disabled, isEmpty, type, isMainChat, isAnyChat }` (`isEmpty` follows the message box; the buttons are rebuilt when it becomes empty or not). A button can be hidden with `Settings.uiElements.chatBarButtons[id].enabled = false`. The `tooltip` shows above the button on hover; icons are one colour (see "Icons in text"). |
| `@api/ServerList` | `addServerListElement(ServerListRenderPosition.Above, Component)` / `removeServerListElement`: elements below the Home button in the server list (see "Elements in Phoenix's UI"). `In` is drawn at the same place for now |
| `@components/ErrorBoundary` | `ErrorBoundary` (`noop`, `fallback`, `onError`) and `ErrorBoundary.wrap(Component, opts)`: a render error is reported and nothing (or the fallback) is shown |
| `@api/Gateway` | `addGatewayInterceptor(type, fn)`, `removeGatewayInterceptor`, `addGatewaySendInterceptor(op, fn)`, `GatewayOpcodes` (Cinder only, see below) |
| `@api/Http` | `addHttpInterceptor("request" \| "response" \| "watch" \| "block" \| "url", "METHOD /route", fn)` (Cinder only, see below) |
| `@api/Assets` | `addAssetOverride(path, replacement)` / `removeAssetOverride(path)` / `assetOverridesSupported()` / `assetOverridesPlatformSupported()` (Cinder only, Windows and Linux): another file in place of one of Phoenix's embedded assets, by path (`"lottie/icons/Gif.json"`, `"rive/GlowButton.riv"`). `replacement` is another embedded path (`"lottie/icons/Gift.json"` or `{ path }`, in the same asset folder as `path`, else the asset loads as it is) or the file's contents as text (`{ data: "<svg ...>" }`: text assets such as SVG or lottie JSON only, not binary files; up to 8 MiB). An override belongs to the plugin that added it: another plugin's `removeAssetOverride` leaves it, and where two plugins override one path the later add wins. Phoenix keeps an icon it has drawn (per path and size), so an override reaches what is drawn after it is in: icons already on screen change after a restart. A native plugin that has to be in from the first frame registers in C++ instead: `static AssetOverride x{"PluginName", path, replacement};` (`core/asset_overrides.h`), in place when that plugin is on at Discord's start, so turning it on or off shows after a restart |
| `@api/LoadingQuotes` | `setLoadingQuotes(id, quotes, { discord })` / `removeLoadingQuotes(id)` / `loadingQuotesSupported()` / `loadingQuotesPlatformSupported()` (Cinder only, Windows and Linux: the last says whether this platform can show them at all): the quotes Phoenix's connecting screen shows in its "Did you know" tip. Every source's quotes go in one pool (plus Discord's own tips when a source passes `discord: true`); a pick stays the same for the whole screen. Use your plugin's name as `id`: the pool is saved in settings.json and shown at the next start before plugins run, then only for sources whose plugin is on. Plain text, up to 1000 quotes of 1000 bytes. `setLoadingQuotes` returns false on a build without the hook |
| `@api/MessageEvents` | `addMessagePreSendListener`, `addMessagePreEditListener` (and the remove functions), as in Vencord. Async listeners are awaited, `fetch` and their own timers included, for up to 5 s while the request waits; other plugins' JS waits meanwhile (their timers don't run then), so keep it to opt-in work like Translate's auto-translate. `{ cancel: true }` keeps the message from being sent (see `onBeforeMessageSend` below, and [slow handlers](portable-plugin/README.md#slow-handlers) for other hosts). `addMessageClickListener(fn)` gets the clicks `onMessageClick` gets (see below) |
| `@api/Upload` | `openFile({ title })` (the system's Open dialog: `{ name, data: ArrayBuffer }` or `null`), `uploadFiles(channelId, files)`, `sendFiles(channelId, files, content, extra)`, `addFilesToMessage(channelId, messageId, files)`, `fetchMessage(channelId, messageId)`, `contentTypeOf(name)` (Cinder only; files are `{ name, data }` or `File`s) |
| `@api/MessageDecorations` | `addMessageDecoration(id, fn)`, `removeMessageDecoration(id)` (text after the time in a message's header, see below) |
| `@api/Badges` | `addProfileBadge(badge)`, `removeProfileBadge(badge)`, `BadgePosition` (profile badges: `description`, `iconSrc`, `link`, `position`, `shouldShow({ userId, guildId })`, `getBadges(...)`; `name`, `rarity` (`BadgeRarity`) and `largeIconSrc` are used in "Your badges", the list that opens when you click a badge on your own profile). `iconSrc` must be on `cdn.discordapp.com` or be a Discord badge icon hash; `component` and `onClick` are not supported. `guildId` is the open server (Phoenix fetches profiles without one). Badges show when Phoenix next fetches the profile |
| `@api/MemberListDecorators` | `addMemberListDecorator(id, fn, onlyIn?)`, `removeMemberListDecorator(id)`; or `renderMemberListDecorator(props)` in `definePlugin` (text and icons after the name in a server member list row, `props` = `{ type: "guild", user, guildId, isOwner }`, and in a DM list row, `props` = `{ type: "dm", user, channel }`; `onlyIn` "guilds" or "dms" limits it to one) |
| `@components/...` | Vencord's own components, drawn as Cinder elements: `Text` (`size`, `weight`, `tag`), `Paragraph`, `Span`, `Heading` (`tag` h1-h6), `Button` (`variant`, `size`; also Discord's `Button.Colors`/`Looks`/`Sizes`), `LinkButton`, `TextButton`, `Flex`, `Grid` (rows of `columns`), `Card`, `ErrorCard`, `Divider`, `Link`, `CodeBlock`/`InlineCode` (no highlighting), `Switch`, `FormSwitch`, `ConfirmModal`, `TooltipContainer` (`text`: its children in a div with a tooltip), `Margins` from `@components/margins` (its class names become margins) |
| `@components/PhoenixIcon` | `PhoenixIcon` (Cinder only: one of Phoenix's own icons inside text, see "Icons in text") |
| `@utils/react` | `areStatesTheSame`, `areArraysTheSame`, `useForceUpdater`, `useAwaiter` (`[value, error, pending]`), `useTimer({ interval, deps })`, `useFluxSubscription(event, fn)`, `useCleanupEffect`, `useIntersection` (always on screen), `LazyComponent` |
| `@api/UserSettings` | `getUserSetting(group, name)`, `getUserSettingLazy`: Discord's own settings, with `getSetting()` (`undefined` until Discord has said it), `useSetting()` and `updateSetting(value)`. Cinder knows `status.status`, `status.showCurrentGame`, `textAndImages.messageDisplayCompact`, `voiceAndVideo.disableStreamPreviews` and `appearance.developerMode`; any other is `undefined`, and changing it fails |
| `@components/Icons` | Vencord's icons (`CopyIcon`, `DeleteIcon`, `CogWheel`, ...) as `<svg>` elements |
| `@utils/text`, `@utils/lazy`, `@utils/lazyReact`, `@utils/Queue`, `@utils/guards`, `@utils/onlyOnce`, `@utils/TTLMap`, `@utils/ChangeList`, `@utils/mergeDefaults`, `@utils/intlHash`, `@shared/debounce` | As in Vencord |
| `@utils/css`, `@api/Styles`, `@utils/margins` | Load, so that a plugin's imports work, and style nothing. `classNameFactory` makes the same names |
| `@webpack/common`, from the web client | Real: `IconUtils`, `DateUtils` (in English), `Constants` (the usual `Endpoints`, `UserFlags`), `ApplicationAssetUtils.fetchAssetIds`, `UserProfileStore` (the profiles opened since the first question), `GuildChannelStore`, `ChannelActionCreators.openPrivateChannel`, `Flux.Store`, `zustandCreate`, `match`, and the components `Clickable`, `MaskedLink`, `Avatar`, `UserSummaryItem`, `Popout`, `ColorPicker` (a text field), `Slider` (two buttons). Others only load, such as `MediaEngineStore` or `ExpressionPickerStore` |
| `@api/Commands` | `registerCommand`, `unregisterCommand`, `findOption`, `sendBotMessage`, `OptionalMessageOption`, `RequiredMessageOption`, `ApplicationCommandInputType`, `ApplicationCommandOptionType` (see `commands` below) |
| `cinder/canvas` | `loadImage(url \| bytes)` (PNG, JPEG, GIF first frame, BMP), `Canvas` (`drawImage`, `clearRect`, `getImageData`), for plugins that draw images (Cinder only) |
| `@utils/modal` | `openModal(props => <ModalRoot {...props}>...</ModalRoot>, { modalKey, onCloseCallback })` returns a key, `closeModal(key)`, `closeAllModals()`, `openModalLazy`, `ModalRoot` (`size`: `ModalSize.SMALL/MEDIUM/LARGE`), `ModalHeader`, `ModalContent` (scrolls past 520 px), `ModalFooter`, `ModalCloseButton`. The modal opens in Phoenix's own modal layer and closes on `closeModal`, a click on the backdrop, or Escape while one of its text fields has focus. Not yet: animations, `openMediaModal`. Also exported from `@webpack/common`. |
| `@utils/discord` | `sendMessage(channelId, { content, messageReference, allowedMentions, ... })`, `insertTextIntoChatInputBox(text)` (adds the text at the end of the open message box; Vencord inserts at the cursor), `hasGuildFeature`, ... |
| `@utils/constants` | `Devs` (any name works) |
| `@utils/Logger` | `Logger` |
| `@utils/clipboard` | `copyToClipboard`, `copyWithToast` |
| `@utils/misc` | `sleep`, `pluralise`, `openUrl`, `requestRedraw` (Cinder: redraw Phoenix so hooks are asked again), `redrawChannelNames` (the same for `channelListName` only), ... |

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
- code after a native `await`, which `.then` never sees. This applies to user plugins written by hand as
  plain JS. Those that `cinder-plugin` makes are compiled like Cinder's own. It also applies
  inside Cinder's own `js/` modules, which keep native `async`. The test harness's `bundle()`
  compiles plugin code the way `build_plugins.mjs` does (files under `runtime/plugins/` and a test's
  own `{ ts }` plugins, with `tools/plugin_syntax.mjs`) and leaves the `js/` modules native, so a
  node test sees the same owners as Discord; `runtime/test/plugintimers_test.mjs` checks them.

Cinder's own modules (`js/cinder/*`, `js/@api/*`, `js/@utils/*`) are kept out of this. Their timers
come from `cinder/timers` and belong to no plugin. A store's debounce or a DataStore save that a
plugin's call happened to start is therefore not cleared when that plugin stops. Code under
`runtime/js/` imports `setTimeout` and the others from `cinder/timers`, and keeps each plugin
callback it stores with `__cinder.claim(fn)`, calling it with `__cinder.callOwned(fn, ...)`. Plugins
use the global timers.

### How long a call may take

All plugins share one JavaScript thread, so a call has a time limit: 3 s for `start()` and `stop()`, 5 s for a timer or a
`flux` handler, and 250 ms or less where Discord waits for the answer (a menu, a click, a request). A call that goes over it is
cut off where it is, `finally` blocks included, and `cindercore.log` names the plugin. While a timer or a `flux` handler runs,
Discord can be waiting for the thread: after a second of that it is cut off early, and until then menus open without the
plugins' items and clicks go through. Spread long work over several timers.

### Elements in Phoenix's UI

Some APIs draw a plugin's elements inside Phoenix's own UI (server list, ...). Phoenix has no DOM,
so the element tree (JSX) is turned into GPUI boxes and text by Cinder (`js/cinder/ui.js`,
`ui/ui_inject.cpp`): text and icons (`<svg>`, `PhoenixIcon`) become text, elements become boxes, a
row when their children flow inline and a column when they stack (`display: flex` with
`flexDirection` picks it explicitly). Supported style: `justifyContent`, `alignItems`, `color`, `background(Color)`, `fontSize`,
`fontWeight` (`<strong>`/`<b>` are bold), `padding*`, `margin*`, `width` (px or `"100%"`),
`height`, `maxHeight`, `position` (`"absolute"`/`"relative"`) with `top`/`right`/`bottom`/`left`
in px, `overflow`/`overflowY` (`"auto"`/`"scroll"` scroll vertically, with the
offset kept across renders; `"hidden"` clips), `textAlign: "center"`, `textTransform: "uppercase"`, `borderRadius`, `gap`, `zIndex`
(any positive value: the element is painted after the rest of the window, so it can overlap
Phoenix's own elements, e.g. with a negative margin; it keeps its place in the layout). Colours must
be literal (`#rgb`, `#rrggbb(aa)`, `rgb()`/`rgba()`) or one of Discord's colour variables
(`var(--text-muted)`, `var(--text-link)`, `var(--status-danger)`, ...; an unknown one uses its
fallback, else keeps Phoenix's text colour).
`<img src width height>` draws a picture of that size (`width`/`height` as props or style, px; 32 x
32 without them; `borderRadius` in px or `"50%"` rounds it). The URL is fetched over plain HTTPS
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

`OptionType.COMPONENT` settings work: while a plugin's settings are open on Cinder's settings page,
its `component` is drawn there (after the other settings) with Vencord's props (`setValue`,
`setError`, `option`). It can open modals.

### definePlugin fields
- `name`, `description`, `authors`, `enabledByDefault`, `required`, `hidden`: as in Vencord. No plugin that comes with
  Cinder is on by default, so leave `enabledByDefault` out there (`runtime/test/defaults_test.mjs` checks it).
- `privacy`, `security`: what somebody should know before turning the plugin on, see
  [below](#privacy-and-security-notes). Every plugin that comes with Cinder has both.
- `settings` (`definePluginSettings`): `BOOLEAN`, `STRING`, `NUMBER`, `SELECT` and `SLIDER`
  get native editors on the settings page. Values are in `settings.store.<key>`, stored in
  `settings.json` in [Cinder's folder](#cinders-folder) under `plugins.<Name>`. An object or array value
  (`CUSTOM` settings) is saved when it is changed in place, as with Vencord's SettingsStore:
  `settings.store.list[id] ??= []`, `.push(...)`, `delete ...`.
- `start()` / `stop()`: run when the plugin is enabled/disabled (also at startup). After `stop()`
  the plugin's timers are cleared (see "Timers belong to their plugin").
- `flux: { EVENT_TYPE(action) {...} }`: gateway dispatches, shaped like Discord's Flux actions
  (`MESSAGE_CREATE` gets `{ channelId, guildId, message, optimistic }`, `MESSAGE_DELETE` gets
  `{ id, channelId, guildId }`, others get the payload with camelCase keys). Handlers observe;
  they cannot change what Phoenix sees. Voice changes also come as Discord's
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
  profile's "..." menu (Share Profile, Copy User Info; `{ user, guildId }`). Props as Vencord's: `{ user, guildId }` (no
  guild outside servers), `{ channel, guild }`, `{ channel }`, `{ guild }`, from Cinder's stores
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
  open anything.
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
  event, or nothing to leave it alone. Keep it fast: it runs on Phoenix's gateway task.
  A big event (over 512 KB: READY) isn't parsed as a whole: `d.guilds`, `d.users` and other big members are
  parsed when you first read them, and only what changed is written again. So look only at what you need, and
  change `d` and return it rather than a copy (`{ ...d, x }` reads all of it).
- `gatewaySend: { PRESENCE_UPDATE(d) {...} }` (Cinder only): commands Phoenix sends to the
  gateway, keyed by opcode name or number (`IDENTIFY`, `PRESENCE_UPDATE`, `VOICE_STATE_UPDATE`,
  `REQUEST_GUILD_MEMBERS`, ...). Return a changed `d` to send that instead; commands cannot be
  dropped. Your presence goes out in two of them: `PRESENCE_UPDATE`, and `IDENTIFY` (`d.presence`) at
  every login. A plugin that hides something there handles both and has `protects: ["activities"]`. It returns
  the changed `d`, or nothing when there is nothing to hide; any other answer (`null`, a promise) counts
  as a failure. When it
  couldn't check a presence (not started yet, failed, over 0.1 s), it goes out without any activities.
- `httpRequest` / `httpResponse: { "POST /channels/:id/messages"(body, req) {...} }` (Cinder
  only): REST bodies on their way to Discord, or back before Phoenix parses them. Routes are
  `METHOD /path` with every id written as `:id` (invite codes as `:code`). `body` is parsed JSON (or the raw string),
  `req` is `{ method, path, route, status, askedPath }`; for a GET, `path` ends with its query
  (`/gifs/search?q=cat&media_format=mp4&locale=en-US`), which Cinder reads from where Phoenix
  keeps it. Return a new body to replace it. Phoenix waits for the handler, so no I/O in it.
- `httpWatch: { "GET /channels/:id/messages"(body, req) {...} }` (Cinder only): the same for a handler that only
  looks at an answer, as Phoenix gets it (after every `httpResponse`). What it returns is ignored. Phoenix doesn't
  wait for it, so use this unless you change the answer. It still runs before any later gateway event or click
  reaches a plugin.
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
  Windows and Linux, GET requests only): a request's URL before it is sent, `"/path?k=v"` relative to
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
  paths, `file:`, other protocol handlers) is refused and the original link opens. On Linux it is
  asked only when Discord starts the desktop's opener (`xdg-open` and the like) itself: a link that
  Discord opens through the desktop portal goes past it.
  `__native.keyPressedWithin(vk, ms)` tells whether a key (Windows virtual-key code) is held or
  was pressed in Phoenix within the last `ms`, e.g. to react only to links a hotkey opened (NoF1). On
  Linux only F1 to F24 are remembered; of any other key it tells whether it is held.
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
  reported when the plugin starts. A letter is the key that types it on the user's keyboard layout, a
  digit the key in the number row. Windows and Linux (X11 checked in a real Discord, Wayland not yet).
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
  the colour; leave both out (or use `currentColor`) for the text's colour. The icon is drawn in one
  colour, like Discord's icons, so colours inside it are ignored. Phoenix's own icons work too:
  `<PhoenixIcon name="Screen" color="#23a55a" />` from `@components/PhoenixIcon` draws
  `icons/Screen.svg` from Phoenix's assets. Up to 240 distinct icon/colour/size combinations.
  An icon that can't be drawn (a build without icons in text, or all 240 used) shows its
  `aria-label` as text instead, unless it is `aria-hidden`.
- `messageAuthorName(message, name)`: the author name shown in a message's header. Return a
  string to show instead of `name` (Phoenix's name: nick, display name or username), or nothing
  to keep it. The first started plugin that answers wins. Only the header changes (the member
  list, mentions and replies keep Phoenix's name), plain text in the name's own style. Asked
  while Phoenix draws and cached for 3 seconds per message, as decorations are.
- `channelListName(channel, name)` (Cinder only): the name a server's channel list shows for a
  channel. `channel` is Cinder's channel object (server channels only), `name` Phoenix's name.
  Return a string to show instead, elements (`[name, " ", <svg>...</svg>]`: their text, `<svg>` drawn
  inline as in decorators), or nothing. Asked when Phoenix draws the row (answers are cached
  for a quarter second); call `redrawChannelNames()` from `@utils/misc` when your answer changes so
  the list is drawn again (it does nothing where Cinder can't change channel rows yet: macOS). That draws
  the whole window, which takes tens of milliseconds, and only voice and stage rows are built in it: don't
  ask for it when only a text channel's name changed.
  TypingIndicator uses it with `TypingStore.addChangeListener`. Text and voice
  channel rows ask it; a long name is cut with "..." at the row's width.
- `onChannelClick(channel, event)` (Cinder only): a click on a channel in a server's channel list,
  before Discord opens or joins it. `channel` is Cinder's channel object. `event.detail` is the
  click count, 0 for Enter, Space or a screen reader (let those through: they can't double-click).
  `event.preventDefault()` makes the click do nothing. The row's own buttons, links and
  notifications don't come here. On Windows (2.0.101989) for every row; on Linux for voice and stage
  rows only, as text rows open by another way there; not on macOS yet. JS has a 100 ms budget for the
  answer; without one the click goes ahead.
- `commands: [{ name, description, options, execute(args, ctx) }]`: as in Vencord. Phoenix's command
  picker cannot list them, so they run when you send a message typed as `/name ...` (on Linux Discord
  then shows that text as not sent: nobody else sees it): a command
  with one option takes the rest of the line (`/track check this out`), others take
  `option:value` pairs (`/petpet user: @someone delay:30`, quotes for spaces). Discord only offers names after
  a space, so a mention may have one before it. `execute` may be
  async. As on Discord, a `BUILT_IN_TEXT` command (like `/shrug`) sends the `{ content }` it
  returns; other commands send what they want themselves (`sendMessage`), and
  `sendBotMessage(channelId, { content })` shows a message only you see. An `ATTACHMENT` option is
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
  get them bundled from `runtime/tools/node_modules` (add with `npm install` there), your own from its folder.
- `userColor(kind, { guildId, userId, name })` (Cinder only): a name colour where Phoenix uses its
  theme colour. Return `"#rrggbb"` or a number `0xRRGGBB`, or nothing to keep Phoenix's. Kinds:
  `"author"` (the name above a message, with `channelId`, `guildId` (missing in DMs, and
  while Cinder doesn't know the channel yet), `userId`, `name` and `colored`:
  whether Discord has a role colour for it; Cinder moves the lightness of your colour until it has
  3:1 contrast with the chat's background; names with a gradient keep it; Windows and Linux for now),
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
  keep Discord's choice. Windows (2.0.101989) and Linux for now. JS has a 100 ms budget for the answer;
  without one the sticker is sent, so don't rely on it to keep something from being sent.
- `onBeforeMessageSend(channelId, msg, options)` / `onBeforeMessageEdit(channelId, messageId, msg)`:
  as in Vencord; change `msg.content`, `options.allowedMentions` (and on Cinder `options.flags`).
  `{ cancel: true }` keeps the message from being sent. On Windows and Linux at Enter it stays in the box
  (the text, files and reply), with the note "Not sent: <plugin> cancelled it". A message that a
  listener cancels on the request (it reached the request without that Enter, or a listener cancels
  only there) is refused: the desktop core makes
  the request's body `{}`, which Discord turns down, so Phoenix shows the message as failed and none
  of it leaves; the note "Not sent: <plugin> ..." says why. A refused edit isn't saved (Discord
  answers it as if nothing changed), and the note says so. A refused message's files are at Discord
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
  As in Vencord, a send listener is called once per message. On Windows and Linux it runs at Enter, on what
  was typed, and its answer goes into the request. Enter can't see the reply target, stickers or
  files yet, so there `options.messageReference` and `options.stickerIds` read as none and
  `hasAttachments`/`hasStickers` as false. If the message turns out to have what a listener read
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
- `SelectedChannelStore.getChannelId()` is the channel Phoenix last showed, taken from what Phoenix
  sends (guild subscriptions, history loads, acks, typing); `SessionsStore.getSessions()` your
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

A **privacy** note is due when the plugin
- contacts anything other than Discord, also when only a click does it, and also for pictures and lists;
- sends something to others through Discord that they wouldn't get without it (an activity, a status);
- keeps something about people or messages on the computer, beyond its own settings;
- shows or uses something that others may not expect to be seen (deleted messages, hidden channels);
- reads something outside Discord by itself: the clipboard, files, other programs.

A **security** note is due when the plugin
- removes or weakens a warning or a protection of Discord;
- starts or opens something outside Discord by itself, or lets other programs in (a local server, a pipe);
- runs code or follows rules that it downloads;
- keeps a login or a key for another service;
- can get the account into trouble with Discord's rules. Say so calmly, and only when it is really so.

Native code alone is no reason for a note.

`text` is one plain sentence, at most two, of 10 to 140 characters together, with a full stop. A list has at most 5 notes. Say what goes where, or what is kept. Write what the
plugin does, not what it "may" do. `contacts` lists the hosts that a privacy note is about. The page doesn't show them.

`node runtime/test/plugin_notes_test.mjs` checks the lists of Cinder's plugins. A host outside Discord that a plugin's code
names has to be in its `contacts`, or in the test's `NOT_CONTACTED` with the reason (a link that only opens in the browser,
an example). A plugin whose code asks something by itself (`fetch`) needs contacts, or a line in `DISCORD_ONLY`. A host in `contacts` that the code doesn't name fails as well. The test can't prove a plugin harmless: it doesn't
see an address that is put together while the plugin runs, or what is kept and shown. A reviewer compares the notes with the code.

### Not available (Phoenix is not a web app)
`patches` (webpack find/replace), React components (JSX becomes Cinder elements, see above),
`managedStyle`/CSS (a `.css` file that a plugin imports is left out of its bundle, and the build says so), `messagePopoverButton`, `headerBarButton`, `renderNicknameIcon`, `toolboxActions` and
`userProfileBadge` (`addProfileBadge` works). See `docs/vencord-triage.md` for which Vencord plugins port.
`cindercore.log` says once per plugin of your own which of these it has, and also names a field with a slip in it
("Cinder doesn't know onMesageClick. Did you mean onMessageClick?"). A plugin with nothing else says
so on its page.
