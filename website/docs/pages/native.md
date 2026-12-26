# Native code

A plugin can have a part that does more than show things and answer events: `native.ts`, as in Vencord, or C++.

## native.ts {since: 1.0.2}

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
import type { PluginNative } from "@utils/types";

const Native = VencordNative.pluginHelpers.MyPlugin as PluginNative<typeof import("./native")>;
const count = await Native.addNote("Hello");
```

- The first argument of each function is an event, as in Vencord. It's empty here.
- [cinder/native](/docs-imports#cinder-native) has what it can use, and `fetch` works as everywhere.
- It can't start programs, read other files or read the clipboard. Cinder then doesn't load the plugin, and its page says why.
- Your plugin's own files are in `plugin-data`, beside the `userplugins` folder. They stay when the plugin is removed.

## Native C++

Some plugins that come with Cinder are partly written in C++. The rest of this page explains when that makes sense, who can do it and how it works.

## Who can use it

**Only plugins that are built into Cinder.** A plugin file in the `userplugins` folder can't contain C++. That's also true for a plugin in its own folder there, because Cinder only loads TypeScript and JavaScript from it.

A plugin's C++ becomes part of Cinder itself when Cinder is built. That gives you two options:

- **For yourself:** get the source, add your plugin and build your own Cinder.
- **For everyone:** open a pull request. Once it's merged, your plugin will be included in the next version.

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
- Always call it with `?.`, because the function is missing if Cinder was built without it.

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
