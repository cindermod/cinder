# Files, reloading and logs

Where a plugin's file goes, how Cinder loads it and where to look when it doesn't start.

## A user plugin

Put your file in Cinder's `userplugins` folder. On Windows, that's `%LOCALAPPDATA%\Cinder\userplugins`. On Linux, the default is `~/.local/share/cinder/userplugins`.

If you chose a different data folder, open `userplugins` there. You don't need Cinder's source for this.

- `myPlugin.tsx` is a plugin in a single file.
- `myPlugin\index.tsx` is a plugin in its own folder, for when it has several files.
- `myPlugin.zip` is that folder as a zip. It holds one plugin, and Cinder unpacks nothing onto your disk.

If there is a folder and a zip with the same name, Cinder uses the folder.

Use a lowercase file extension such as `.tsx`, `.ts`, `.jsx` or `.js`. A `.d.ts` file only provides types.

Cinder translates TypeScript and JSX itself, so you build nothing. The source is the same as for a built-in plugin.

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

**Linux 1.1.0 and Windows 1.0.1**. After copying the file, restart Discord. Open Cinder Settings, then Plugins, and review the file.

Restart Discord again for your decision to take effect. You can then turn on the plugin.

**Windows 1.1.0**. **Add Plugin** in Cinder's settings also puts a file or zip there, and **Add from a Link** [downloads one](#add-a-plugin-from-a-link).

Choose **Review in Plugins**, then check the files and where they come from at the top of **Plugins**. Choose **Save File** to put it in your plugins folder or **Cancel** to discard it. It looks for an update only when you click **Check for an Update** on the plugin's page.

Adding a different file under an existing name requires you to move the old one first. For an update from a link, **Save File** moves the previous copy to `userplugins-removed`.

Declining changed code can leave the plugin off. To restore the old file, follow [Remove a plugin](#remove-a-plugin).

Under Cinder Settings, Plugins, Cinder asks if you want to allow the file. On Windows 1.1.0 you can do this without restarting Discord. Then turn on the plugin there.

### Add a plugin from a link {since: 1.2.0}

**Add from a Link** takes any of these. You can leave out `https://`.

- A repository on GitHub: `github.com/alice/pets`
- A folder or a file in it: `github.com/alice/pets/tree/main/cat`
- A direct link to a `.tsx`, `.ts`, `.jsx`, `.js` or `.zip` file of up to 5 MB on any server

If there are several plugins, you pick one from a list. **Add Plugin** shows the same list for a zip. Use that for a zip from GitLab or another site.

Cinder looks for files that call `definePlugin`. From a repository it saves only the files that the plugin's index file imports, and `native.ts`, as one zip with the plugin's name. The window lists all of them, and so does the question in **Plugins**, up to 40.

- A file outside the plugin's own folder isn't added. The window tells you if the plugin asks for one, or imports one that isn't there.
- The window and the question name the branch, tag or commit that is in the address. If a branch and a tag have the same name, Cinder takes the branch.
- GitHub shows commits of other people's copies under a repository's own address too. If the address has a commit in it, the window and the question say so. Cinder doesn't take the address of a pull request. Use the repository of its author.
- The window, the question and the plugin's page show the commit that the files are from. If GitHub doesn't say which one it is, they say so.
- **Check for an Update** looks in the same folder of the same repository, and shows the installed and the new commit. An address with a tag or a commit in it stays at that version.
- It can't get anything from a private repository. Download the plugin yourself, then use **Add Plugin**.
- If you move the plugin to another folder of your repository, the people who have it need to add it again.

The preview of a zip from a direct link lists its code files. That zip gets the plugin's name, but is saved as it is, so it can contain other files too.

### Will it work here? {since: 1.2.0}

The question before a plugin runs, its page and the window of **Add from a Link** list what the plugin needs that Cinder doesn't have. Cinder reads the files for that and doesn't run them.

- **It can't start here:** something is missing without which the code doesn't run.
- **It most likely does nothing here:** it starts, but nothing that it would do is left.
- **Some of what it needs isn't here:** it may do little or nothing. In a test with plugins made for Vencord, this was right for about half of them. The others did nothing.
- **Cinder found nothing that's missing:** that's no promise. Cinder looks at names and doesn't try anything out.

The list depends on your system and your version of Discord. It says nothing about whether a plugin is safe, so read the rest of the question too. If you make plugins, [the plugin check](/docs-vencord#see-what-s-missing) gives you the same list for every system.

### Cinder already has this plugin {since: 1.2.0}

Cinder has its own version of many plugins. If a file in your folder defines one of them, Cinder uses its own and doesn't run the file, or any other plugin in the same file. The top of the Plugins page tells you once for each file, and the file's page keeps saying it. If there are many such files, four have a card of their own and the last card is for all the others.

If Cinder's own plugin is off and can be used on your system, there is a button that turns it on. If it can't do everything there yet, the lines above the button say what is missing. If it can't do anything, there is no button.

### BetterDiscord plugins {since: 1.2.0}

Cinder can't run plugins that were made for BetterDiscord. They work on the web page that Discord's old app was. If you put one into your folder, Cinder recognizes it, never runs it and doesn't ask you to allow it.

The top of the Plugins page then names Cinder's own plugin for the same thing, or for a part of it, if Cinder knows one. You can turn it on there if it can be used on your system. Else the page says what the file needs that isn't here.

### What a user plugin can't do

- Its types aren't checked. Your editor does that.
- `patches` for Discord's web app do nothing in Discord's new app. The plugin's page says so.
- On Windows 1.1.0 it can only contain C++ if it's a folder, and only after two switches and a question. See [native C++](/docs-native#who-can-use-it).
- It can only have the name of a built-in plugin to [replace it](#replace-a-built-in-plugin).
- `enabledByDefault`, `required` and `hidden` do nothing in it. Only the user can turn it on.
- It can only import files that it names in quotes, such as `"./helper"`.

Cinder asks again whenever your file, or one it imports, has changed.

### Replace a built-in plugin {since: 1.1.0}

Give your plugin the same name and a higher `version`. A built-in plugin without a version counts as 1.0.0.

```tsx
export default definePlugin({
    name: "MessageLogger",
    version: "1.1.0",
    // ...
});
```

- Without a higher version your file doesn't run. Cinder tells you that it already has this plugin {since: 1.2.0}. With **Development mode** on, the plugin's page also says which version yours needs.
- `name` and `version` must stand there as plain text.
- Cinder's question names the plugin that yours replaces. Both use the same settings.
- When an update brings Cinder's own plugin to your version or a higher one, Cinder's is used again.
- Settings, Updater and NoTrack can't be replaced.
- To get Cinder's own back, take your file out of the folder, then turn the plugin on.
- If the built-in plugin has a part in C++, that part stays Cinder's, unless [yours has C++ too](/docs-native#who-can-use-it).

### Remove a plugin {since: 1.1.0}

On Windows 1.1.0, click **Remove** on its page under Plugins. Check the file and the names of any other plugins that will move with it. Choose **Move Files** or **Keep It**.

Cinder moves the file, ZIP or folder to `userplugins-removed` beside `userplugins`. Your settings stay. If the file contains several plugins, they all move together.

To restore a plugin, check the copy in `userplugins-removed` and move it back into `userplugins`. Avoid overwriting an existing copy. Review the files again when Cinder asks.

**Before uninstalling**, copy any files you want to keep to a location outside Cinder's data folder. The option to erase Cinder data also deletes removed plugins, earlier versions and settings.

### Development mode {since: 1.1.0}

Turn it on under Cinder Settings. It's for people who make plugins:

- Turning on Development mode writes Cinder's types and `userplugins/tsconfig.json` for your editor. Plugins with their own folder get a config for that project. Cinder keeps your edits to the configs.
- **Open Plugins Folder** opens the folder in your file manager.
- **New Plugin** makes a folder with a first plugin in it. In Windows 1.1.0 it also supplies missing TypeScript definitions, even if you have never opened the plugins folder. If a save fails, a retry uses the next free folder name and leaves the earlier folder alone.
- When a plugin can't start, its page shows the lines around the error.
- On Windows 1.1.0, **I'm working on this plugin**, on the page of a plugin with its own folder, turns on live reload. Changes inside that folder can run as soon as you save. A plugin that imports files outside its folder needs ordinary approval. If the new code fails to load, the previous version can keep running. If the new version loads but its `start()` fails, the old one has already stopped. Check the Plugins page for errors.

Live reload turns off after 14 days without a change, and when you turn off Development mode. Turning Development mode back on requires fresh permission for live reload.

For plugins with [their own C++](/docs-native#who-can-use-it), loaded C++ stays active until Discord closes. The JavaScript part can still run on its own.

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

Choose an ES module with `import` and `export`. For example, save the library's ES module as `gifenc.js` beside `index.tsx`. Cinder's user plugin loader does not resolve `.mjs` files.

## Reload while Discord runs

### Change a user plugin {since: 1.1.0}

On Linux 1.1.0, restart Discord after editing the files and again after approving the changes.

On Windows 1.1.0, Cinder notices when a file in the `userplugins` folder is added, changed or removed. It asks about new and changed files, and you don't need to restart Discord. With [live reload](#development-mode) it doesn't ask.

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

### Cinder switched my plugin off {since: 1.1.0}

Its card says "Switched off by Cinder", and its page tells you why. Switch it on to try again.

- It had 5 errors or timeouts within a minute. The page shows the last one.
- Discord crashed while it was starting, or soon after. Cinder leaves it out from then on, before any of its code runs.

### Where your data is

- `settings.json` has the settings for all plugins, under `plugins.<Name>`.
- `datastore.json` has what plugins save with [DataStore](/docs-data#api-datastore).
- `user-plugins.json` has your answers about user plugins.

All three are in Cinder's folder, next to the log.
