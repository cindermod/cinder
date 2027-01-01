# Native code

A plugin can have a part that does more than show things and answer events: `native.ts`, as in Vencord, or C++.

## native.ts {since: 1.1.0}

Windows 1.1.0 supports `native.ts`. Linux 1.1.0 loads JavaScript and TypeScript user plugins without a native part. On Linux, only plugins built into Cinder can include C++.

A Vencord plugin can have a `native.ts` beside its `index.tsx`. Cinder runs it too, in the `userplugins` folder and in Cinder's source:

```ts native.ts
import { readText, writeFile } from "cinder/native";

export async function addNote(_event: unknown, text: string) {
    const notes = JSON.parse(await readText("notes.json") ?? "[]");
    notes.push(text);
    await writeFile("notes.json", JSON.stringify(notes));
    return notes.length;
}
```

```ts In index.tsx
import definePlugin from "@utils/types";
import type { PluginNative } from "@utils/types";

const Native = VencordNative.pluginHelpers.MyPlugin as PluginNative<typeof import("./native")>;
// Call helpers after the plugin has loaded.
export default definePlugin({
    name: "MyPlugin",
    description: "Save a note when the plugin starts.",
    authors: [],
    async start() {
        await Native.addNote("Hello");
    }
});
```

- The first argument of each function is an event, as in Vencord. It's empty here.
- [cinder/native](/docs-imports#cinder-native) has what it can use, and `fetch` works as everywhere.
- It can't start programs, read other files or read the clipboard. An unsupported operation can fail when the plugin loads or later when it tries to use that operation.
- Your plugin's own files are in `plugin-data`, beside the `userplugins` folder. They stay when the plugin is removed.

### Node's modules in native.ts {since: 1.2.0}

Many of Vencord's plugins import `fs`, `child_process` and other modules of Node in `native.ts`. Cinder has none of them, but the plugin loads, and only what uses them is refused:

- `import { readFile } from "fs/promises"` is fine. Calling `readFile` throws an error that says what the plugin wanted, for example "This plugin wants to start programs. Cinder doesn't allow that." Functions of `native.ts` that don't need it run as usual.
- `path` has the functions for the text of a path, such as `join` and `basename`. `util` has `promisify`. `electron` has [a few functions](/docs-imports#cinder-electron).
- If `native.ts` can't run at all, the rest of the plugin still does. That happens when it has a mistake, needs a library that isn't there, or uses one of Node's functions while it loads. All its functions then answer with an error that says why. The plugin's page says it as well.
- When you change a plugin whose `native.ts` ran before, and the new one can't, the version from before keeps running.

Before version 1.2.0, such an import keeps the whole plugin from loading.

## Native C++

Some plugins that come with Cinder are partly written in C++. The rest of this page explains when that makes sense, who can do it and how it works.

## Who can use it

- **For yourself:** put the `.cpp` files into your plugin's folder in `userplugins`. This requires Cinder 1.1.0 for Windows.
- **For everyone:** open a pull request. Once it's merged, your plugin's C++ becomes part of Cinder itself.

The same `native.cpp` works in both places.

### C++ in the userplugins folder {since: 1.1.0}

This requires Cinder 1.1.0 for Windows on an x64 processor. It only works for a plugin in a folder, not for one in a zip. From version 1.2.0, the window where you add a plugin from a link or a zip says when C++ was left out.

1. Turn on **Development mode** in Cinder's settings, then **Native code (C++)** below it.
2. The switch needs a compiler and says what is missing. Use Visual Studio or its Build Tools with "Desktop development with C++". Cinder never installs one.
3. Click **Build** on your plugin's page. Cinder shows the files and asks, and it asks again after every change.
4. Restart Discord. Cinder loads C++ only at startup. If several plugins share one library, they must all be on. Turning off a switch leaves loaded C++ in memory until you close Discord. Restarting ends any active call.

> This code can do anything on your PC, not only in Discord, and Cinder can't stop it. Only build what you wrote or trust.

- Errors are on the plugin's page, with the file and the line. The version from before stays until a build works.
- If Discord crashes within a minute after it started, your C++ isn't loaded again until you click **Build**.
- The names in `NativePatch` and `NativeHelper` have to be your plugin's `name`.
- Cinder never loads a finished `.dll` or `.so` from the folder.
- If a file can't be built or loaded, your virus scanner may have blocked it.

### What it can use {since: 1.1.0}

Include the same headers as Cinder's own plugins: `core/plugins.h`, `core/symbols.h`, `core/hook_batch.h`, `core/settings.h`, `core/features.h`, `core/smolstr.h`, `core/prehook.h`, `core/seh.h`, `core/log.h`, `ui/native_page.h`, `json.hpp` and `MinHook.h`. Every function in them has a comment that says what it does.

A few of Cinder's own plugins use more than that. If your code calls a function that isn't offered, the page says "Cinder doesn't offer ... to plugins".

### Errors in your editor {since: 1.1.0}

Turning on Development mode puts Cinder's headers in `plugin-types/native`. With Native code on and a working compiler, Cinder also sets up your editor when you add C++ to a plugin.

You can open `userplugins` or just your plugin's folder. Cinder supplies include paths for VS Code and clangd, and gives VS Code the compiler path when it can find it. Your edits to the editor settings stay in place.

## Do you need it?

Probably not. Nearly all of Cinder's plugins only use TypeScript. Look here first:

- To change text, a name or a colour, there are [fields](/docs-fields).
- To show something, there are [elements](/docs-interface#elements), windows and menus.
- For events and requests, see [events and data](/docs-data).

C++ is for things JavaScript can't reach or would be too slow for. It's also harder. A mistake in C++ can crash Discord, while one in JavaScript only stops your plugin.

## How the two talk to each other

The C++ file provides a named function, and the TypeScript file calls it.

```cpp runtime/plugins/byteCount/byteCount.cpp
#include "core/plugins.h"
#include <string>

using json = nlohmann::json;

static json utf8_size(const json& args) {
    if (!args.is_array() || args.size() != 1 || !args[0].is_string())
        return nullptr;
    return args[0].get_ref<const std::string&>().size();
}

static NativeHelper bytes{"ByteCount", "utf8Size", utf8_size, true};
```

```ts In index.ts
const helper = VencordNative.pluginHelpers.ByteCount;
const size = helper.utf8Size?.("Hello");
```

### The four parts of NativeHelper

1. `"ByteCount"` is the `name` of the plugin.
2. `"utf8Size"` is the name of the function in TypeScript.
3. `utf8_size` is the C++ function.
4. `true` means that it doesn't need anything from Discord itself. That way, it also works where Cinder can't reach into Discord.

### What goes in and out

- Your function gets all its arguments as one JSON list. Check how many there are and what type they have.
- What you return is also JSON. `nullptr` becomes `undefined`.
- Discord waits for the answer, so be quick.
- Always call it with `?.`, because the function is missing if the C++ part isn't there.

## From an empty folder to a tested plugin

The chapter about [native code](/dev-native) has the whole example with an explanation. These are the steps:

1. [Get the source](https://github.com/cindermod/cinder/blob/main/docs/development.md#get-the-source) and create a plugin:

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs ByteCount --author Alice
```

2. Write `index.ts` so it works without the C++ part, and test it:

```sh
node runtime/test/byteCount_test.mjs
```

3. Put the `.cpp` file next to `index.ts`. On Windows and Linux, the build finds every `.cpp` file in a plugin's folder.

4. Build Cinder. The [guide for developers](https://github.com/cindermod/cinder/blob/main/docs/development.md) has what you need on each system.

```powershell Windows
.\runtime\build.cmd
```

```sh Linux
runtime/build.sh
```

5. Quit Discord completely and start it again with your build. C++ can't be [reloaded](/docs-files#reload-while-discord-runs) while Discord runs.

### On a Mac

The macOS build has its own list of files, so you need to add a new `.cpp` file to it.

## Changing Discord itself

A plugin can also have a function that runs once at the start, with `NativePatch` from `core/plugins.h`. That's how some of Cinder's plugins change what Discord draws. It depends on the exact version of Discord and has to be checked again for each new one.

Ask in an [issue](https://github.com/cindermod/cinder/issues) before you start. There's often a field for it already, or a new one would help other plugins too.

## If you want to share it

- In the pull request, say why it needs C++ and which systems you tried it on.
- Keep the plugin useful without the native part, or list what it needs in [requires](/docs-fields#requires).
- Check every value that comes from outside. This code runs without a safety net.
