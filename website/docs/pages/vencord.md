# Vencord plugins

Cinder uses Vencord's names, so many plugins need only small changes. Anything that changes Discord's web code can't work, because the native app has none.

This page is for people who make plugins. If you only use them, read [Vencord plugins on Discord Phoenix](/vencord).

## Will it work?

- **It has a field called patches:** it won't work as it is, because it changes Discord's web code. Check whether there's a [field](/docs-fields) for the same thing.
- **It uses CSS or document:** it will only work without them, because there's no web page. A `.css` file that a plugin imports is left out, and the rest of the plugin still loads.
- **It works with messages, events, commands, menus or settings:** very likely.

### See what's missing {since: 1.3.0}

The [plugin check](https://github.com/cindermod/cinder/blob/main/docs/portable-plugin/checking.md) starts the plugin in a simulated Cinder on your computer. Run it only for code you trust. Below the result it lists what the plugin needs that isn't here. That list comes from reading the files, so a plugin with nothing missing can still fail.

First, check whether someone has already done it. The [list of plugins](/library) has everything Cinder comes with.

## How to bring one over {guide: Port a Vencord plugin}

1. Keep the authors, copyright lines and licence, and write down which version you started from.
2. Leave the imports as they are, and try to load it. The log names the first one that's missing.
3. Replace what doesn't exist here. The lists [Use this instead](#use-this-instead) and [Modules that don't exist here](#modules-that-don-t-exist-here) will help.
4. Test one thing at a time, and test with the plugin turned off, too.

## Use this instead

- **patches:** one of the [fields](/docs-fields), for example `messageAuthorName` or `userColor`.
- **findByProps and friends:** the same thing from [@webpack/common](/docs-imports#webpack-common).
- **localStorage and @utils/localStorage:** [DataStore](/docs-data#api-datastore).
- **document.addEventListener for keys:** the field [keybinds](/docs-fields#keybinds).
- **CSS and managedStyle:** the `style` of an [element](/docs-interface#which-styles-work).
- **native.ts:** works with [a small set of functions](/docs-native#native-ts). For requests to a website, [fetch](/docs-data#ask-a-website) is enough, because Cinder doesn't have a browser's limits.
- **VencordNative:** from version 1.3.0, `native.openExternal` opens a link, and `csp` always says yes, because Cinder doesn't limit which websites a plugin can ask. `quickCss`, `settings`, `themes` and `updater` fail with a message, because only Vencord has them.
- **Intl for dates and numbers:** a few lines of your own.
- **UserStore and other stores:** the same names, from `@webpack/common`.

## Fields that do nothing here

A plugin can have these, but they don't do anything: `patches`, `tags`, `searchTerms`, `dependencies`, `requiresRestart`, `startAt`, `managedStyle`, `toolboxActions` and `settingsAboutComponent`. `messagePopoverButton` only works on Windows.

## Modules that don't exist here

A plugin that imports one of these doesn't load:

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
