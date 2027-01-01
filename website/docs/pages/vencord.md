# Vencord plugins

Cinder uses Vencord's names, so many plugins need only small changes. Anything that changes Discord's web code can't work, because the native app has none.

This page is for people who make plugins. If you only use them, read [Vencord plugins on Discord Phoenix](/vencord).

## Will it work?

- **It has a field called patches:** it won't work as it is, because it changes Discord's web code. Check whether there's a [field](/docs-fields) for the same thing.
- **It uses CSS or document:** it will only work without them, because there's no web page. A `.css` file that a plugin imports is left out, and the rest of the plugin still loads. See [what happens with the rest](#missing-parts).
- **It works with messages, events, commands, menus or settings:** very likely.

### See what's missing {since: 1.2.0}

The [plugin check](https://github.com/cindermod/cinder/blob/main/docs/portable-plugin/checking.md) starts the plugin in a simulated Cinder on your computer. Run it only for code you trust. Below the result it lists what the plugin needs that isn't here. That list comes from reading the files, so a plugin with nothing missing can still fail.

First, check whether someone has already done it. The [list of plugins](/library) has everything Cinder comes with.

## How to bring one over {guide: Port a Vencord plugin}

1. Keep the authors, copyright lines and licence, and write down which version you started from.
2. Leave the imports as they are, and try to load it. The plugin's page names what it asked for and didn't get.
3. Replace what doesn't exist here. The lists [Use this instead](#use-this-instead) and [Modules that don't exist here](#modules-that-don-t-exist-here) will help.
4. Test one thing at a time, and test with the plugin turned off, too.

## Use this instead

- **patches:** one of the [fields](/docs-fields), for example `messageAuthorName` or `userColor`.
- **findByProps and friends:** the same thing from [@webpack/common](/docs-imports#webpack-common).
- **localStorage and @utils/localStorage:** [DataStore](/docs-data#api-datastore).
- **document.addEventListener for keys:** the field [keybinds](/docs-fields#keybinds).
- **CSS and managedStyle:** the `style` of an [element](/docs-interface#which-styles-work).
- **native.ts:** works with [a small set of functions](/docs-native#native-ts). From version 1.2.0, only what needs Node's `fs` or `child_process` is refused, and the rest runs. For requests to a website, [fetch](/docs-data#ask-a-website) is enough, because Cinder doesn't have a browser's limits.
- **VencordNative:** from version 1.1.0, `native.openExternal` opens a link, and `csp` always says yes, because Cinder doesn't limit which websites a plugin can ask. `quickCss`, `settings`, `themes` and `updater` fail with a message, because only Vencord has them.
- **Intl for dates and numbers:** a few lines of your own.
- **UserStore and other stores:** the same names, from `@webpack/common`.

## Fields that do nothing here

A plugin can have these, but they don't do anything: `patches`, `tags`, `searchTerms`, `dependencies`, `requiresRestart`, `startAt`, `managedStyle`, `toolboxActions` and `settingsAboutComponent`.

## Missing parts {since: 1.2.0}

Your own plugin loads even if it imports something from Vencord that Cinder doesn't have. It gets a stand-in for that part, and only what uses the part fails:

- As a component, it draws nothing. What is around it stays.
- Calling it, reading something from it, or putting it into a text throws an error: "This plugin uses Vencord's ColorPicker, which Cinder doesn't have." So it can't end up in a message, a request or a setting.
- While the files load, you can read from it: `const { Types } = Missing` is fine. Calling it there keeps the plugin from loading.
- `addChangeListener`, `removeChangeListener`, `enableStyle` and `disableStyle` do nothing.
- A function whose name ends in `Lazy` can be called while the files load. What it gives is a stand-in too.
- The finders in [@webpack](/docs-imports#webpack) give one for what they don't find.
- `if (Missing)` is true, and `===` with it is false. Cinder can't change that.

These errors don't count towards [switching the plugin off](/docs-files#cinder-switched-my-plugin-off). The log has one line for each part, and the plugin's page says what it asked for. If you click something that needs a missing part, a short note says so. If it was about to change your message, the message goes out as you typed it, and the note says that too. A window that has nothing but missing parts in it doesn't open, and `openModal` throws the same error.

`document` works the same way. You can add and remove listeners, which never run, and put a `style` element into `document.head`, which changes nothing. `getElementById` finds only such a style element. Everything else throws an error that names it.

Some of Vencord's plugins import their own files as `@plugins/TheirFolder/file`. In the plugin's own folder, that is the file itself. Any other `@plugins/...` is a missing part.

Three things get no stand-in, and the plugin doesn't load without them: an [npm library](/docs-files#libraries-from-npm), a file of its own that isn't there, and a wrong name in one of Cinder's own modules. A built-in plugin never gets one. The build fails instead.

## Modules that don't exist here

A user plugin that imports one of these gets stand-ins. Before version 1.2.0, it doesn't load:

- **From @api:** `NicknameIcons`, `Themes` and `UserSettings`.
- **From @components:** `BaseText`, `DonateButton` and `ExpandableHeader`.
- **From @utils:** `ChangeList`, `dependencies`, `intlHash`, `localStorage`, `native`, `patches`, `settingsSync`, `updater` and `@utils` itself.
- **From @webpack:** `patcher` and `types`.
- **From @vencord:** `@vencord/types`.

Type-only imports, such as `import type { Message } from "@vencord/discord-types"`, are fine in a built-in plugin.

## What isn't possible

- **Changing Discord's code.** The native app has no JavaScript inside that a plugin could change.
- **Using Discord's real React components.** Cinder draws [its own](/docs-interface#components) instead.
- **Style sheets.** A [theme](/docs-interface#themes) can change colours.
- **Reading the login token.** Cinder hides it from plugins. Requests to Discord work [without it](/docs-data#ask-discord).

## Settings from Vencord

You can bring your settings with you. Go to Cinder Settings, Backup & Restore, and import a settings file from Vencord. Cinder only imports settings for plugins it also has.
