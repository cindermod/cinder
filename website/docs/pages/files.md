# Files, reloading and logs

Where a plugin's file goes, how Cinder loads it and where to look when it doesn't start.

## A user plugin

Put your file in Cinder's `userplugins` folder. On Windows, that's `%LOCALAPPDATA%\Cinder\userplugins`. You don't need Cinder's source for this.

- `myPlugin.tsx` is a plugin in a single file.
- `myPlugin\index.tsx` is a plugin in its own folder, for when it has several files.
- `myPlugin.zip` is that folder as a zip. It holds one plugin, and Cinder unpacks nothing onto your disk.

If there is a folder and a zip with the same name, Cinder uses the folder.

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

From Cinder 1.0.2, **Add Plugin** in Cinder's settings also puts a file or zip there, and **Add from a Link** downloads one.

The link has to start with `https://` and end with the file's name, and the file can have up to 5 MB. Cinder shows you everything in it first. It looks for an update only when you click **Check for an Update** on the plugin's page.

Under Cinder Settings, Plugins, Cinder asks if you want to allow the file. Before Cinder 1.0.2, you had to restart Discord for that, and again after your answer. Then turn on the plugin there.

### What a user plugin can't do

- Its types aren't checked. Your editor does that.
- `patches` for Discord's web app do nothing in Discord's new app. The plugin's page says so.
- It can only contain C++ if it's a folder, and only after two switches and a question. See [native C++](/docs-native#who-can-use-it).
- It can only have the name of a built-in plugin to [replace it](#replace-a-built-in-plugin).
- `enabledByDefault`, `required` and `hidden` do nothing in it. Only the user can turn it on.
- It can only import files that it names in quotes, such as `"./helper"`.

Cinder asks again whenever your file, or one it imports, has changed.

### Replace a built-in plugin {since: 1.0.2}

Give your plugin the same name and a higher `version`. A built-in plugin without a version counts as 1.0.0.

```tsx
export default definePlugin({
    name: "MessageLogger",
    version: "1.1.0",
    // ...
});
```

- `name` and `version` must stand there as plain text.
- Cinder's question names the plugin that yours replaces. Both use the same settings.
- When an update brings Cinder's own plugin to your version or a higher one, Cinder's is used again.
- Settings, Updater and NoTrack can't be replaced.
- To get Cinder's own back, take your file out of the folder, then turn the plugin on.
- If the built-in plugin has a part in C++, that part stays Cinder's, unless [yours has C++ too](/docs-native#who-can-use-it).

### Remove a plugin {since: 1.0.2}

Click **Remove** on its page, under Plugins. Cinder moves its files to the `userplugins-removed` folder, beside `userplugins`, and never deletes them. The settings stay too.

### Development mode {since: 1.0.2}

Turn it on under Cinder Settings. It's for people who make plugins:

- **Open Plugins Folder** also writes Cinder's types and a `tsconfig.json` for your editor. It then completes the names of everything you can import, and underlines what doesn't exist.
- **New Plugin** makes a folder with a first plugin in it.
- When a plugin can't start, its page shows the lines around the error.
- **I'm working on this plugin**, on the page of a plugin with its own folder, turns on live reload. Each time you save, the new version runs right away, and Cinder no longer asks about changes in that folder. A message says if it worked. If the new version has an error, the one from before keeps running.

Live reload turns off after 14 days without a change, and when you turn off Development mode. Plugins with [their own C++](/docs-native#who-can-use-it) then aren't loaded at the next start.

A `tsconfig.json` that you have changed stays as it is. The types are in `plugin-types`, beside the `userplugins` folder.

## A built-in plugin

It lives in Cinder's source, in `runtime/plugins/<name>/`. The main file is `index.ts`, or `index.tsx` if it uses JSX. The build puts it into Cinder.

```sh In the source folder
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs MyPlugin --author Alice
node runtime/test/myPlugin_test.mjs
```

The second line creates the plugin and a test for it. The chapter on [your first plugin](/dev-first-plugin) explains both.

### Libraries from npm

A built-in plugin can import a library from npm, and the build puts it inside. Add it with `npm install` in `runtime/tools`.

For a user plugin, put the library's file beside `index.tsx`. Then `import … from "gifenc"` finds `gifenc.js` or `gifenc\index.js` in the plugin's own folder. The build looks there first too, so the code is the same in both places.

It has to be the version with `import` and `export` (ES module). Its file name often ends in `.esm.js` or `.mjs`.

## Reload while Discord runs

### Change a user plugin {since: 1.0.2}

Cinder notices when a file in the `userplugins` folder is added, changed or removed. It asks about new and changed files, and you don't need to restart Discord. With [live reload](#development-mode) it doesn't ask.

The new version starts from the beginning. Cinder calls `stop()` of the one before, and removes its timers and listeners. What a plugin keeps in its variables is gone, so save what you need in the settings.

### Change a built-in plugin

Start Discord with the environment variable `CINDER_JS_DIR` set to the `runtime` folder of your source, then run this after each change:

```sh
node runtime/tools/build_plugins.mjs --only myPlugin
```

You still need to restart for a new plugin, changed settings or changed C++. With `CINDER_JS_DIR` set, Cinder doesn't ask about user plugins, so you can change one and just restart.

### What happens on a reload {guide: Trying a change in Discord without a runtime build}

Cinder stops the old plugin, loads the new file and starts it. If the new one doesn't load, the old one stays. Do your setup in `start()` and undo it in `stop()`, because code outside them runs again on every reload.

## The log

Everything a plugin prints with `console.log`, and every error, goes to `cindercore.log`. On Windows, it's in `%LOCALAPPDATA%\Cinder`. Your own lines look best with [Logger](/docs-imports#utils-logger-logger).

- An error shows its kind, a status number and the line of code. The error text isn't included, because it could contain something private.
- A user plugin is called `user plugin 3 of 5` there, never by its name. The number counts the files in the folder by name.

People share this file when they ask for help. Never log names, IDs or anything someone wrote or received.

### My plugin doesn't show up

- If it isn't in the list, Cinder hasn't been allowed to run it yet, or it has an error that keeps it from loading. The log tells you the line.
- If its card says "Can't start", its page tells you the file, the line and what is wrong. The log only has the line.
- If the log says that it imports a module Cinder doesn’t have, that import doesn't exist here. See [all imports](/docs-imports).
- If it's in the list but can't be turned on, something it needs is missing in this version of Discord. Its settings page tells you what.

### Cinder switched my plugin off {since: 1.0.2}

Its card says "Switched off by Cinder", and its page tells you why. Switch it on to try again.

- It had 5 errors or timeouts within a minute. The page shows the last one.
- Discord crashed while it was starting, or soon after. Cinder leaves it out from then on, before any of its code runs.

### Where your data is

- `settings.json` has the settings for all plugins, under `plugins.<Name>`.
- `datastore.json` has what plugins save with [DataStore](/docs-data#api-datastore).
- `user-plugins.json` has your answers about user plugins.

All three are in Cinder's folder, next to the log.
