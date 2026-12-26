# Files, reloading and logs

Where a plugin's file goes, how Cinder loads it and where to look when it doesn't start.

## A user plugin

Put your file into Cinder's `userplugins` folder. On Windows that is `%LOCALAPPDATA%\Cinder\userplugins`. You don't need Cinder's source for this.

- `myPlugin.tsx` is a plugin in a single file.
- `myPlugin\index.tsx` is a plugin in its own folder, for when it has more files.

The file can end in `.tsx`, `.ts`, `.jsx` or `.js`. Cinder translates TypeScript and JSX itself, so you build nothing. The source is the same as for a built-in plugin.

```ts myPlugin.ts
import definePlugin from "@utils/types";

export default definePlugin({
    name: "MyPlugin",
    description: "Says hello in the log.",
    authors: [{ name: "Alice" }],
    start() {
        console.log("Hello!");
    }
});
```

Restart Discord. Cinder asks if you want to allow the file, and your answer counts from the next start. Then switch the plugin on in Cinder Settings, Plugins.

### What a user plugin can't do

- Its types aren't checked. Your editor does that.
- `patches` for Discord's web app do nothing in Discord's new app. The plugin's page says so.
- It can't contain C++. See [native C++](/docs-native).
- It can't have the name of a built-in plugin.
- `enabledByDefault`, `required` and `hidden` do nothing in it. Only the user switches it on.
- It can only import files that it names in quotes, such as `"./helper"`.

Cinder asks again whenever your file, or one that it imports, has changed.

## A built-in plugin

It lives in the source of Cinder, in `runtime/plugins/<name>/`. The main file is `index.ts`, or `index.tsx` if it uses JSX. The build puts it into Cinder.

```sh From the folder of the source
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs MyPlugin --author Alice
node runtime/test/myPlugin_test.mjs
```

The second line makes the plugin and a test for it. The chapter about [your first plugin](/dev-first-plugin) goes through both.

### Libraries from npm

A built-in plugin can import a library from npm, and the build puts it inside. Add it with `npm install` in `runtime/tools`. For a user plugin, put the library's file beside `index.tsx`: `import … from "gifenc"` finds `gifenc.js` or `gifenc\index.js` in the plugin's own folder. It has to be the version with `import` and `export` (ES module), often called `.esm.js` or `.mjs`. The build looks there first too, so the code is the same in both places.

## Reload while Discord runs

A user plugin needs a restart of Discord after a change. A built-in one can be swapped while Discord runs. Start Discord with the environment variable `CINDER_JS_DIR` set to the `runtime` folder of your source, then run this after each change:

```sh
node runtime/tools/build_plugins.mjs --only myPlugin
```

A new plugin, changed settings and changed C++ still need a restart. With `CINDER_JS_DIR` set, Cinder doesn't ask about user plugins, so you can change one and just restart.

### What happens on a reload {guide: Trying a change in Discord without a runtime build}

Cinder stops the old plugin, loads the new file and starts it. If the new one doesn't load, the old one stays. Do your setup in `start()` and undo it in `stop()`, because code outside of them runs again on every reload.

## The log

Everything a plugin prints with `console.log`, and every error, goes to `cindercore.log`. On Windows it is in `%LOCALAPPDATA%\Cinder`. Your own lines look best with [Logger](/docs-imports#utils-logger-logger).

- An error has its kind, a status number and the line of the code. The text of the error isn't in it, because it could contain something private.
- A user plugin is called `user plugin 3 of 5` there, never by its name. The number counts the files in the folder by name.

People share this file when they ask for help. Never log what somebody wrote or received, names or IDs.

### My plugin doesn't show up

- It isn't in the list: Cinder hasn't been allowed to run it yet, or it has an error that keeps it from loading. The log has the line.
- Its card says "Can't start": its page has the file, the line and what is wrong. The log only has the line.
- The log says that it imports a module Cinder doesn’t have: the import doesn't exist here. See [all imports](/docs-imports).
- It is in the list but can't be switched on: something it needs is missing in this version of Discord. Its settings say what.

### Where your data is

- `settings.json` has the settings of all plugins, under `plugins.<Name>`.
- `datastore.json` has what plugins save with [DataStore](/docs-data#api-datastore).
- `user-plugins.json` has your answers about user plugins.

All three are in Cinder's folder, next to the log.
