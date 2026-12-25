# Vencord plugins

Cinder uses Vencord's names, so many plugins need only small changes. What can't work is everything that changes Discord's web code, because the native app has none.

This page is for people who make plugins. If you only use them, read [Vencord plugins on Discord Phoenix](/vencord).

## Will it work?

- **It has a field called patches:** not as it is. It changes Discord's web code. Look if there is a [field](/docs-fields) for the same thing.
- **It uses CSS or document:** only without them. There is no web page.
- **It works with messages, events, commands, menus or settings:** very likely.

First look if somebody has done it already: the [list of plugins](/library) has everything Cinder comes with.

## How to bring one over {guide: Port a Vencord plugin}

1. Keep the authors, the copyright lines and the licence, and write down which version you started from.
2. Leave the imports as they are, and try to load it. The log names the first one that's missing.
3. Replace what doesn't exist, with the two lists below.
4. Test one thing at a time, also with the plugin switched off.

## Use this instead

- **patches:** one of the [fields](/docs-fields), for example `messageAuthorName` or `userColor`.
- **findByProps and friends:** the same thing from [@webpack/common](/docs-imports#webpack-common).
- **localStorage and @utils/localStorage:** [DataStore](/docs-data#api-datastore).
- **document.addEventListener for keys:** the field [keybinds](/docs-fields#keybinds).
- **CSS and managedStyle:** the `style` of an [element](/docs-interface#which-styles-work).
- **native.ts:** [native C++](/docs-native), and only if you need it. For requests to a website, [fetch](/docs-data#ask-a-website) is enough, because Cinder has no limits like a browser's.
- **Intl for dates and numbers:** your own few lines.
- **UserStore and other stores:** the same names, from `@webpack/common`.

## Fields that do nothing here

A plugin can have these, and nothing happens: `patches`, `tags`, `searchTerms`, `dependencies`, `requiresRestart`, `startAt`, `managedStyle`, `toolboxActions`, `messagePopoverButton` and `settingsAboutComponent`.

## Modules that don't exist here

A plugin that imports one of these doesn't load:

- **From @api:** `HeaderBar`, `MessagePopover`, `NicknameIcons`, `Styles`, `Themes`, `UserSettings` and `@api` itself.
- **From @components:** `BaseText`, `CheckedTextInput`, `DonateButton`, `ExpandableHeader`, `Icons` and `@components` itself.
- **From @utils:** `ChangeList`, `Queue`, `css`, `dependencies`, `guards`, `intlHash`, `lazy`, `lazyReact`, `localStorage`, `margins`, `mergeDefaults`, `native`, `onlyOnce`, `patches`, `settingsSync`, `text`, `updater` and `@utils` itself.
- **From @webpack:** `patcher` and `types`.
- **From @vencord:** `@vencord/types`.

Imports that are only types, such as `import type { Message } from "@vencord/discord-types"`, are fine in a built-in plugin.

## What isn't possible

- **Changing the code of Discord.** The native app has no JavaScript inside that a plugin could change.
- **Real React components of Discord.** Cinder draws [its own](/docs-interface#components) instead.
- **Style sheets.** A [theme](/docs-interface#themes) can change colours.
- **Reading the login token.** Cinder hides it from plugins. Requests to Discord work [without it](/docs-data#ask-discord).

## Settings from Vencord

Your settings can come along: Cinder Settings, Backup & Restore takes a settings file from Vencord. Only plugins that Cinder has are taken over.
