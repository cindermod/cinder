# Native C++

Some plugins that come with Cinder have a part in C++. This page says when that makes sense, who can do it and how it works.

## Who can use it

**Only plugins that are built into Cinder.** A plugin that comes as a file, for the `userplugins` folder, can't contain C++. That is also true for one in its own folder: Cinder only loads TypeScript and JavaScript from there.

The C++ of a plugin becomes a part of Cinder itself when Cinder is built. So you have two ways:

- **For yourself:** get the source, add your plugin and build your own Cinder.
- **For everybody:** open a pull request. Once it's in, your plugin comes with the next version.

## Do you need it?

Most likely not. Nearly every plugin of Cinder's is only TypeScript. Look here first:

- To change a text, a name or a colour, there are [fields](/docs-fields).
- To show something, there are [elements](/docs-interface#elements), windows and menus.
- For events and requests, see [events and data](/docs-data).

C++ is for what JavaScript can't reach, or for something that would be too slow. It's also harder: a mistake in it can crash Discord, where one in JavaScript only stops your plugin.

## How the two talk to each other

The C++ file offers a function under a name. The TypeScript file calls it.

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
4. `true` says that it needs nothing from Discord itself. Then it also works where Cinder can't reach into Discord.

### What goes in and out

- Your function gets everything as one list of JSON. Check how many there are and of which kind.
- What you return is JSON as well. `nullptr` becomes `undefined`.
- Discord waits for the answer, so be quick.
- Always call it with `?.`, because the function is missing in a version of Cinder that was built without it.

## From an empty folder to a tested plugin

The chapter about [native code](/dev-native) has the whole example with an explanation. These are the steps:

1. [Get the source](https://github.com/cindermod/cinder/blob/main/docs/development.md#get-the-source) and make a plugin:

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs ByteCount --author Alice
```

2. Write `index.ts` so that it works without the C++ part, and test it:

```sh
node runtime/test/byteCount_test.mjs
```

3. Put the `.cpp` file next to `index.ts`. On Windows and Linux, the build finds every `.cpp` file in the folder of a plugin.

4. Build Cinder. The [guide for developers](https://github.com/cindermod/cinder/blob/main/docs/development.md) has what you need on each system.

```powershell Windows
.\runtime\build.cmd
```

```sh Linux
runtime/build.sh
```

5. Quit Discord completely and start it again with your build. C++ can't be [reloaded](/docs-files#reload-while-discord-runs) while Discord runs.

### On a Mac

The build for macOS has its own list of files. A new `.cpp` file has to be added to it.

## Changing Discord itself

A plugin can also have a function that runs once at the start, with `NativePatch` from `core/plugins.h`. That's how some of Cinder's plugins change what Discord draws. It depends on the exact version of Discord and has to be checked again with each new one.

Ask in an [issue](https://github.com/cindermod/cinder/issues) before you start with that. Often there is a field for it already, or a new one would help other plugins too.

## If you want to share it

- Say in the pull request why it needs C++, and on which systems you tried it.
- Keep the plugin useful without the native part, or name what it needs in [requires](/docs-fields#requires).
- Check every value that comes from outside. This code runs without a safety net.
