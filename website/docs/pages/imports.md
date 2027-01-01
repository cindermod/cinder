# All imports

Every module a plugin can import, with everything in it. Vencord's names work here if Cinder has the same thing.

```ts
import { definePluginSettings } from "@api/Settings";
import { showToast, UserStore } from "@webpack/common";
```

## The modules

[modules]

If a module isn't in this list, it doesn't exist in Cinder. A plugin that imports it won't load, and the log will say which module it was. [Vencord plugins](/docs-vencord#modules-that-don-t-exist-here) lists the names that Vencord has and Cinder doesn't.

## Without an import

These are always there: `console`, `fetch`, `Headers`, `Response`, `URL`, `URLSearchParams`, `FormData`, `Blob`, `File`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `queueMicrotask` and `open` for links.

There is no `document`, no `localStorage` and no `navigator`. The only part of `Intl` is `Intl.Collator`, so format dates and numbers yourself.

In one of your own plugins, the constants of Vencord's build are there too {since: 1.2.0}. `IS_STANDALONE` and `IS_UPDATER_DISABLED` are `true`, and `VERSION` is Cinder's version.

`IS_WEB`, `IS_DISCORD_DESKTOP`, `IS_VESKTOP`, `IS_EQUIBOP`, `IS_EXTENSION`, `IS_USERSCRIPT`, `IS_DEV`, `IS_REPORTER` and `IS_ANTI_CRASH_TEST` are `false`. `IS_DISCORD_DESKTOP` means the older desktop app with its `DiscordNative`, which isn't there.

## `@utils/types`

- `default`: `definePlugin`, usually written as `import definePlugin from "@utils/types"`.
- `definePlugin`: creates a plugin from its [fields](/docs-fields).
- `OptionType`: the [types of settings](/docs-settings#types-of-settings).
- `makeRange(start, end, step)`: a list of steps for a slider. `makeRange(0, 10, 5)` is `[0, 5, 10]`.
- `defineDefault(value)`: returns the value. Vencord uses it for its types.
- `StartAt` {stub}: when a Vencord plugin starts. Here they all start once Discord has loaded.
- `ReporterTestable` {stub}: for Vencord's own tests.

## `@utils/discord`

### `sendMessage(channelId, data, waitForChannelReady, extra)`

Sends a message as you, and gives you the sent message. Like a typed message, it goes through the plugins that change messages.

```ts
import { sendMessage } from "@utils/discord";

await sendMessage(channelId, { content: "Hello!" });
```

### `confirmAction` {on: Not on macOS}

Asks the user in a window, and gives you `true` or `false`. If Cinder can't open a window, the answer is `false`.

```ts
import { confirmAction } from "@utils/discord";

const yes = await confirmAction({
    title: "Delete your notes?",
    subtitle: "You can't undo this.",
    confirmText: "Delete"
});
```

### `openImageModal` {on: Not on macOS}

Shows a picture in a window, with a link to open it in the browser. It takes an address, or `{ url, width, height }`.

### More of `@utils/discord`

- `getCurrentChannel`: the channel that is open.
- `getCurrentGuild`: the server that is open.
- `getUniqueUsername(user)`: the person's unique username.
- `getGuildAcronym(guild)`: the letters Discord shows for a server without a picture.
- `hasGuildFeature(guild, feature)`: tells you whether a server has a feature.
- `insertTextIntoChatInputBox(text)`: puts text at the end of the message box, or on the clipboard if that isn't possible.
- `copyWithToast`: copies text and says so.
- `openUserProfile(id)`: opens a profile. On a computer, it opens in the browser.
- `openPrivateChannel(userId)`: does the same as `openUserProfile`.
- `openInviteModal(code)`: opens an invite in the browser.
- `fetchUserProfile(id)` {since: 1.0.1}: asks Discord for someone's profile, with pronouns, bio and badges. Discord often refuses if you have nothing in common with that person, and then you get `undefined`. The [limits for looking people up](#webpack-common-fetchuserlook) apply here too.
- `Theme`: the names `Dark` and `Light`.
- `getTheme` {stub}: always says dark.
- `getIntlMessage` {stub}: returns the key, because Discord's texts can't be read.

## `@utils/misc`

### `redrawChannelNames` {since: 1.0.1}

Asks for the names in the channel list again. Call it when your [channelListName](/docs-fields#channellistname) would now return something different.

### More of `@utils/misc`

- `sleep(ms)`: waits, as in `await sleep(500)`.
- `openUrl(url)`: opens a link in the browser, or in Discord if it leads to a channel.
- `requestRedraw`: redraws Discord's windows. That's slow, so only call it when something has changed.
- `pluralise(amount, singular, plural)`: `pluralise(2, "message")` is "2 messages".
- `classes`: puts class names together. Cinder has no CSS classes, so you rarely need it.
- `isObject`: tells you whether a value is an object and not a list.
- `isNonNullish`: tells you whether a value is neither `null` nor `undefined`.
- `isObjectEmpty` {since: 1.2.0}: tells you whether an object has nothing in it.
- `parseUrl(text)` {since: 1.2.0}: the address as a `URL`, or `null` if the text isn't one.
- `tryOrElse(fn, fallback)` {since: 1.2.0}: what a function gives, or something else when it fails. It works with promises too.
- `removeFromArray(list, fn)` {since: 1.2.0}: takes the first thing out of a list for which your function says yes.
- `interpolateIfDefined` {since: 1.2.0}: a template that is an empty text when one of its values is missing.
- `getUserAvatarUrl(user, guildId, canAnimate, size)` {since: 1.2.0}: the address of someone's picture, with the one they have in that server first. It's from Equicord.
- `identity` {since: 1.2.0}: gives back what it gets.
- `pluralize` {since: 1.2.0}: Equicord's name for `pluralise`.

## `@utils/text` {since: 1.2.0}

- `formatDuration(ms, human)`: `90000` becomes `"01:30"`, or `"1m 30s"` with `true`.
- `formatDurationMs(ms, human, seconds)`: Equicord's version, with the days in the row too.
- `formatDurationVerbose(time, unit, short)`: `formatDurationVerbose(3661, "seconds")` is "1 hour, 1 minute and 1 second".
- `humanFriendlyJoin(list, fn)`: `["a", "b", "c"]` becomes "a, b and c".
- `makeCodeblock(text, language)`: puts text into a code block.
- `toInlineCode(text)`: puts text between backticks, whatever is in it.
- `stripIndent`: a template that takes away the space all its lines begin with.
- `escapeRegExp(text)`: makes a text safe to use inside a regular expression.
- `ZWSP`: a character without a width.
- `wordsFromCamel`, `wordsFromSnake`, `wordsFromKebab`, `wordsFromPascal`, `wordsFromTitle`: take a name apart into words.
- `wordsToCamel`, `wordsToSnake`, `wordsToKebab`, `wordsToPascal`, `wordsToTitle`: put words together into a name.

## `@utils/web` {since: 1.2.0}

Files, through the windows of your system. [@api/Upload](/docs-data#api-upload) can do more.

- `chooseFile(mimeTypes)`: lets you choose a file. You get a `File`, or `null` if none was chosen. The window shows every kind of file, so check the type yourself.
- `saveFile(file)`: lets you choose where to save a `File`.

## `@utils/Queue` {since: 1.2.0}

- `Queue`: does one thing after the other. `new Queue(5)` lets 5 wait and then drops the oldest.

## `@shared/debounce` {since: 1.2.0}

- `debounce(fn, delay)`: waits until a function hasn't been called for a while, and then runs it once.

## `@utils/lazy` {since: 1.2.0}

- `makeLazy(fn)`: makes something the first time it's needed, and keeps it.
- `proxyLazy(fn)`: the same, but you use it as if it were there already.
- `SYM_LAZY_GET`, `SYM_LAZY_CACHED`: where such an object keeps its parts.

## `@utils/lazyReact` {since: 1.2.0}

- `LazyComponent(fn)`: a component that's only made when it's first drawn.

## `@utils/onlyOnce` {since: 1.2.0}

- `onlyOnce(fn)`: a function that only runs once, and gives the same result every time.

## `@utils/mergeDefaults` {since: 1.2.0}

- `mergeDefaults(object, defaults)`: adds what is missing in an object, also in the objects inside of it.

## `@utils/guards` {since: 1.2.0}

- `isTruthy`, `isNonNullish`: for `filter()`, to leave out what is empty.

## `@utils/margins` {since: 1.2.0}

- `Margins`: the same as in [@components/margins](/docs-interface#components-margins).

## `@utils/css` {since: 1.2.0}

Cinder has no CSS classes, so these only matter if your plugin also runs on Vencord.

- `classNameFactory(prefix)`: makes a function that puts class names together with the same start.
- `classNameToSelector(name, prefix)`: `"a b"` becomes `".a.b"`.
- `createAndAppendStyle(id)` {stub}: gives an object that you can write a style sheet into.

## `@utils/clipboard`

- `copyWithToast`: copies text and shows a short message.
- `copyToClipboard(text)`: only copies. The result tells you whether it worked, and can be a promise.

## `@utils/Logger`

### `Logger`

Writes to [the log](/docs-files#the-log) with a name in front. `error`, `warn`, `info`, `log` and `debug` are the levels.

```ts
import { Logger } from "@utils/Logger";

const logger = new Logger("MyPlugin");
logger.info("Ready");
```

## `@utils/react`

- `useAwaiter`: loads something for a component. You get `[value, error, pending]`.
- `useForceUpdater`: gives you a function that redraws the component.
- `areStatesTheSame`: compares two objects by their top-level values.
- `areArraysTheSame` {since: 1.2.0}: the same for two lists.
- `useTimer({ interval, deps })` {since: 1.2.0}: how long the component has been there, in milliseconds. It's drawn again each time, at most 20 times a second.
- `useFixedTimer({ interval, initialTime })` {since: 1.2.0}: the same from a time you choose. It's from Equicord.
- `useFluxSubscription(event, fn)` {since: 1.2.0}: listens to an event as long as the component is there.
- `useCleanupEffect(fn, deps)` {since: 1.2.0}: runs when the component goes away.
- `isPrimitiveReactNode` {since: 1.2.0}: tells you whether something is only a text or a number, and not an element.
- `NoopComponent` {since: 1.2.0}: draws nothing.
- `LazyComponent` {since: 1.2.0}: the same as in [@utils/lazyReact](#utils-lazyreact).

## `@utils/constants`

- `IS_WINDOWS`: true on Windows.
- `IS_MAC`: true on a Mac.
- `IS_LINUX`: true on Linux.
- `IS_MOBILE`: true on a phone.
- `Devs`: authors by name, so Vencord plugins keep theirs. In a new plugin, write `{ name: "Alice" }` instead.
- `EquicordDevs`: the same list, for plugins from Equicord.
- `SUPPORT_CHANNEL_ID` {stub}: Vencord's support channel. It's "0" here.

## `@webpack/common`

Vencord finds these inside Discord's web client. Cinder provides its own versions, so some of them can do less than in Vencord.

### Short messages and the clipboard

- `showToast`: shows a short message on screen, for example `showToast("Saved", Toasts.Type.SUCCESS)`.
- `Toasts`: the kinds of short messages, and Vencord's longer way to show one.
- `Clipboard`: `Clipboard.copy(text)` copies text.
- `ClipboardUtils`: the same.

### Moving around and messages

- `NavigationRouter`: opens a server, a channel or a message. Message `0` is the channel's first one. `back` and `forward` do nothing.
- `ChannelRouter` {since: 1.2.0}: `transitionToChannel(id)` opens a channel, `transitionToThread(thread)` a thread.
- `ChannelActionCreators` {since: 1.2.0}: `openPrivateChannel(userId)` opens your DM with someone, and `getOrEnsurePrivateChannel(userId)` only gives you its ID. If you have none yet, Discord makes one. They don't make groups.
- `MessageActions`: sends a message without files, deletes one, jumps to one or starts an edit. You can only start an edit when a message is clicked or in `onKeyDown`.
- `ContextMenuApi`: `openContextMenu(event, render)` opens your own menu at the mouse pointer. Use it in an element's `onContextMenu`.
- `Menu`: the parts of a [menu](/docs-interface#menus).
- `FluxDispatcher`: listens to [events](/docs-data#listen-only-sometimes). `dispatch` shows Discord an event that never happened. With `LOCAL_ACTIVITY_UPDATE` it shows [your plugin's own activity](#webpack-common-an-activity-of-your-own).
- `Flux` {since: 1.2.0}: `Flux.Store`, for a store of your own. Its handlers get events, and it tells its listeners after each one.
- `RestAPI`: asks [Discord's server](/docs-data#ask-discord) for something.
- `Constants` {since: 1.2.0}: `Constants.Endpoints` has the addresses for `RestAPI` that plugins use most, such as `Constants.Endpoints.MESSAGES(channelId)`. `UserFlags` and `FriendsSections` are there too, and nothing else.
- `ComponentDispatch` {since: 1.2.0}: two signals to the message box. `INSERT_TEXT` puts text at its end and `CLEAR_TEXT` empties it. Other names only reach listeners that plugins added.
- `UploadManager`: uploads files the way Vencord plugins do. In a new plugin, use [@api/Upload](/docs-data#api-upload).
- `Parser`: turns Discord's formatting into elements.
- `MessageTypeSets`: `REPLYABLE` has the message types you can reply to.

### An activity of your own {since: 1.2.0}

Shows others what your plugin says you are doing, as Vencord's plugins do it. `activity: null` takes it away.

```ts
import { ApplicationAssetUtils, FluxDispatcher } from "@webpack/common";

const [picture] = await ApplicationAssetUtils.fetchAssetIds("100000000000000001", ["https://example.com/cover.png"]);

FluxDispatcher.dispatch({
    type: "LOCAL_ACTIVITY_UPDATE",
    socketId: "MyPlugin",
    activity: { application_id: "100000000000000001", name: "A good book", type: 3, flags: 1, assets: { large_image: picture } }
});
```

- **It doesn't show at once.** It goes with the next status that Discord sends by itself, for example when a game starts or you change your status.
- **It follows your settings.** Nobody sees it while you are invisible or "Share your detected activities" is off.

For its pictures:

- `ApplicationAssetUtils` {since: 1.2.0}: `fetchAssetIds(applicationId, links)` turns links to pictures, or the names of an application's pictures, into what an activity needs. It sends requests to Discord, one for each new link. Where there is no picture, you get `undefined`.

### Hooks

- `React`: `createElement`, `Fragment` and the hooks in one object.
- `useState`: keeps a value while the element is on screen.
- `useEffect`: runs something when the element appears or a value changes.
- `useLayoutEffect`: the same as `useEffect` here.
- `useMemo`: remembers a result.
- `useCallback`: remembers a function.
- `useRef`: keeps a value without redrawing.
- `useReducer`: like `useState`, but with rules for the changes.
- `useStateFromStores(stores, getState)`: gives you what `getState` returns.
- `useStatusFillColor(status)`: the colour for online, idle and so on.

### Stores

A store knows what Discord has loaded: people, servers, messages. Reading from one is free and doesn't send a request. You only get what this account has seen since Discord started.

```ts
import { ChannelStore, UserStore } from "@webpack/common";

const me = UserStore.getCurrentUser();
const channel = ChannelStore.getChannel("100000000000000001");
```

- `UserStore`: people, including yourself.
- `ChannelStore`: channels, threads and private chats.
- `GuildStore`: servers.
- `GuildChannelStore` {since: 1.2.0}: the channels of a server that you can see, in the order of Discord's list. Channels without a category come first. It's worked out anew each time, so ask once and keep the answer while you need it.
- `SortedGuildStore` {since: 1.2.0}: your servers and folders in the order of the bar on the left.
- `PrivateChannelSortStore` {since: 1.2.0}: the IDs of your DMs and groups, the one with the newest message first.
- `GuildAvailabilityStore` {since: 1.1.0}: servers that Discord can't reach at the moment (an outage). You are still in them.
- `GuildMemberStore`: members of servers, with their nicknames and roles.
- `GuildRoleStore`: roles of a server.
- `GuildMemberCountStore`: how many members a server has.
- `MessageStore`: messages that were loaded.
- `SelectedChannelStore`: the channel that is open, and the voice channel you are in.
- `SelectedGuildStore`: the server that is open.
- `UserProfileStore` {since: 1.0.1}: the profiles that `fetchUserProfile` got in the last 10 minutes, and no others. It never asks Discord, and it doesn't tell you about changes.
- `RelationshipStore`: friends, blocked and ignored people.
- `PresenceStore`: who is online, and what they are doing.
- `PermissionStore`: what someone is allowed to do in a server or channel.
- `VoiceStateStore`: who is in which voice channel, muted or with a camera.
- `ApplicationStreamingStore`: who is streaming.
- `ApplicationStreamPreviewStore`: the preview picture of a stream. This one does send a request.
- `ReadStateStore`: what is unread.
- `TypingStore`: who is typing.
- `UserGuildSettingsStore`: what you muted, and which messages notify you.
- `UserAffinitiesStore`: the people you talk to most.
- `SessionsStore`: where you're currently signed in.
- `AuthenticationStore`: your own ID and the ID of this session. It has no token.
- `SpotifyStore`: the song you are listening to.
- `EmojiStore`: emojis of servers, and your favourites.
- `StickersStore` {since: 1.2.0}: stickers of your servers.
- `LocaleStore` {since: 1.2.0}: `locale` is the language you chose in Discord, for example `"en-US"`.
- `ThemeStore` {since: 1.2.0}: `theme` is `"light"`, `"dark"`, `"darker"` or `"midnight"`.
- `DraftStore`: the text in the message box of the open channel.
- `UploadAttachmentStore`: files that a command asked for.
- `PendingReplyStore` {stub}: always says that no reply was started.
- `EditMessageStore` {stub}: always says that nothing is being edited.
- `WindowStore` {stub}: always says that the window is active.

Discord often doesn't send your server order and language when it starts. Cinder then asks for them the first time a plugin wants to know.

Until the answer is there, the newest server comes first and the language is `"en-US"`. The change listeners of `SortedGuildStore` and `LocaleStore` tell you when it has come.

### `fetchUserLook(id, { profile, size })` {since: 1.0.1; guide: How a person looks}

Gives you what everyone can see about a person: names, avatar, decoration, name colours, banner and server tag. They don't have to be a friend or in one of your servers. Anything they don't have is `null`.

```ts
import { fetchUserLook } from "@webpack/common";

const look = await fetchUserLook("100000000000000001");
if (look) console.log(look.displayName, look.avatarURL);
```

- **It can send a request.** It only asks Discord for what isn't known yet, and remembers an answer for 10 minutes. With `profile: true`, it also asks for the profile, which will be in `look.profile` or stay `undefined`.
- **It can take a moment.** People are looked up one at a time, for all plugins together. If Discord refuses, nobody is looked up for a minute or longer.
- **It can return `undefined`.** That means Discord doesn't know the ID or can't be asked right now. It never throws an error.

To show the person, use [@components/UserLook](/docs-interface#components-userlook).

### Helpers for the stores

- `UserUtils`: `getUser(id)` gives you a person, and asks Discord if they aren't known yet. It throws an error if Discord doesn't know them or can't be asked right now.
- `IconUtils` {since: 1.0.1}: creates the addresses of pictures, such as avatars, banners and server icons. It doesn't send a request.
- `UsernameUtils`: a person's names, as Discord shows them.
- `SnowflakeUtils`: turns an ID into the time it was created, and back.
- `PermissionsBits`: the names of all permissions, for `PermissionStore.can`.
- `DraftType`: which text box a draft belongs to.
- `DateUtils` {since: 1.2.0}: writes dates as Discord does, always in English. `dateFormat(date, "LT")` is "3:05 PM", and `calendarFormat(date)` is "Today at 3:05 PM". `isSameDay` compares two dates.
- `lodash` {since: 1.2.0}: only `chunk`, `clamp`, `debounce`, `findLastIndex`, `isEqual`, `mapValues`, `partition`, `sortBy`, `throttle` and `xor`.

### Elements

- `TextInput`: a text field. `onChange` gets the text itself.
- `TextArea`: a box for text of several lines. `rows` says how many it shows at least, normally 3. Where Cinder can't draw it yet, it's a `TextInput` with a single line.
- `textAreaKeepsLines()`: says whether `TextArea` can hold several lines here. If not, keep line breaks as `\n` in the text.
- `Select`: a list to choose from.
- `SearchableSelect`: a list with a search field.
- `Checkbox`: a box to tick.
- `Switch`: the one from [@components/Switch](/docs-interface#components-switch).
- `Button`: the one from [@components/Button](/docs-interface#components-button).
- `Text`: text with Discord's `variant`, such as `"text-md/normal"`.
- `Heading`: the same as `Text`.
- `TabBar`: tabs. Each one is a `TabBar.Item` with an `id`.
- `Timestamp`: a date in Discord's format.
- `Tooltip`: shows `text` while the mouse is over its child. The child is a function that gets props.
- `TooltipContainer`: the same, but with normal children.
- `Clickable` {since: 1.2.0}: an element that can be clicked. It can't be reached with the keyboard.
- `Avatar` {since: 1.2.0}: a round picture from `src`, with a dot for the `status` if you give one. For a person, [UserAvatar](/docs-interface#components-userlook) is easier.
- `MaskedLink` {since: 1.2.0}: a link that opens `href`. Discord's asks before it opens a site you don't know, and this one doesn't.
- `ScrollerThin` {since: 1.2.0}: a box that scrolls up and down when its `style` has a `height` or `maxHeight`. Without one it's as high as its content, and nothing scrolls sideways.
- `ScrollerAuto` {since: 1.2.0}: the same.
- `ScrollerNone` {since: 1.2.0}: the same, with a scroll bar too.
- `Modal`: a complete window with `title` and `actions`, the way newer Vencord plugins use it.
- `Forms`: the next five in one object.
- `FormTitle`: a small title.
- `FormText`: small grey text.
- `FormSection`: a part with a title.
- `FormDivider`: a line.
- `FormSwitch`: a switch with text.

### Also here

- `Alerts` {since: 1.2.0; on: Not on macOS}: a small window with a question. `Alerts.show({ title, body, confirmText, cancelText, onConfirm })` shows it, and the next one waits until this one is closed. `Alerts.confirm` gives you the answer as a promise, and it's no when your plugin is switched off.
- `ConfirmModal` {since: 1.2.0; on: Not on macOS}: the one from [@components/ConfirmModal](/docs-interface#components-confirmmodal).
- `openModal` {on: Not on macOS; short}: the one from [@utils/modal](/docs-interface#utils-modal).
- `openModalLazy` {on: Not on macOS; short}: the same for a window that still has to load.
- `closeModal`: closes a window.
- `closeAllModals`: closes all windows opened by plugins.
- `openMediaModal` {stub}: use [openImageModal](#utils-discord-openimagemodal).
- `moment` {stub}: `undefined`, because the library isn't included.

## `@webpack`

In Vencord, these search Discord's web code. Discord's native app has none, so they can't find anything. They only exist so Vencord plugins can load.

### Two that find something

- `findStore(name)`: gives you one of [Cinder's stores](#webpack-common-stores) by name. Importing it is easier.
- `findByProps`: finds one of Cinder's own objects that has all these names. From version 1.1.0, two of Discord's work as well: `createFriendInvite`, with `getAllFriendInvites` and `revokeFriendInvites`, and `selectPrivateChannel`.

### The same for lazy plugins

- `findStoreLazy`: the same as `findStore`.
- `findByPropsLazy`: the same as `findByProps`.
- `mapMangledModule`: gives you what Cinder has under the names you ask for.
- `mapMangledModuleLazy`: the same.
- `proxyLazyWebpack(factory)`: runs `factory` right away and gives you the result.

### The rest

- `find` {stub}: finds nothing.
- `findAll` {stub}: gives an empty list.
- `findBulk` {stub}: finds nothing.
- `findLazy` {stub}: finds nothing.
- `findByCode` {stub}: finds nothing.
- `findByCodeLazy` {stub}: finds nothing.
- `findComponentByCode` {stub}: gives an element that shows nothing.
- `findComponentByCodeLazy` {stub}: gives an element that shows nothing.
- `findComponentLazy` {stub}: gives an element that shows nothing.
- `findExportedComponentLazy` {stub}: gives an element that shows nothing.
- `findCssClasses` {stub}: gives the names back.
- `findCssClassesLazy` {stub}: gives the names back.
- `extractAndLoadChunks` {stub}: loads nothing.
- `extractAndLoadChunksLazy` {stub}: loads nothing.
- `waitFor` {stub}: never calls you back.
- `onceReady` {stub}: a promise that is already done.
- `filters` {stub}: the filters for `find`.
- `search` {stub}: finds nothing.
- `wreq` {stub}: `undefined`.
- `cache` {stub}: an empty object.

## `@vencord/discord-types/enums`

Names for Discord's numbers, so you can write `ChannelType.GUILD_TEXT` instead of `0`. In TypeScript, the types come from `@vencord/discord-types`.

### The names

- `ActivityFlags`: what someone can do with an activity, for example join it.
- `ActivityGameMode`: the mode of a game in an activity.
- `ActivityLabelType`: the kinds of labels on an activity.
- `ActivityLayout`: how an activity is laid out.
- `ActivityStatusDisplayType`: which line of an activity is shown next to a name.
- `ActivityType`: playing, streaming, listening, watching and so on.
- `ApplicationCommandHandlerType`: who answers an app's command.
- `ApplicationCommandInputType`: how a command answers.
- `ApplicationCommandOptionType`: the kinds of options of a command.
- `ApplicationCommandPermissionType`: who a permission for a command is about.
- `ApplicationCommandSectionType`: the groups in the list of commands.
- `ApplicationCommandType`: typed commands and the ones in menus.
- `ApplicationFlags`: what an app is allowed to do.
- `ApplicationIntegrationType`: added to a server or to an account.
- `ApplicationType`: the kinds of apps.
- `ButtonStyle`: the colours of buttons under a message.
- `CarouselItemType`: pictures and videos in a store page.
- `ChannelFlags`: properties of a channel, for example a pinned post.
- `ChannelOverrideFlags`: your own settings for a channel.
- `ChannelType`: text, voice, private chat, thread, forum and so on.
- `CloudUploadPlatform`: where an upload comes from.
- `ComponentType`: the kinds of elements under a message, for example a button.
- `ConnectionStatsFlags`: which numbers of a call are collected.
- `DraftType`: which text box a draft belongs to.
- `EmojiIntention`: what an emoji is chosen for.
- `ForumLayout`: list or gallery.
- `GiftIntentType`: why a gift is offered.
- `GoLiveQualityMode`: the quality of a stream.
- `GuildDefaultMessageNotifications`: all messages or only mentions.
- `GuildExplicitContentFilter`: whose pictures a server checks.
- `GuildMFALevel`: whether moderators need two-factor login.
- `GuildMemberFlags`: properties of a member, for example whether they rejoined.
- `GuildNSFWLevel`: the age rating of a server.
- `GuildPremiumTier`: the boost level of a server.
- `GuildScheduledEventEntityType`: where an event of a server takes place.
- `GuildScheduledEventPrivacyLevel`: who can see an event.
- `GuildScheduledEventStatus`: planned, running, over or cancelled.
- `GuildSettingsFlags`: your own settings for a server.
- `GuildVerificationLevel`: what new members need before they can send messages.
- `InteractionContextType`: server, chat with an app or other private chats.
- `InteractionType`: the kinds of actions with an app.
- `InviteTargetType`: what an invite leads to.
- `LinkedGameType`: how a game belongs to a server.
- `LoadState`: not loaded, loading or loaded.
- `MessageActivityType`: the kinds of invites to an activity.
- `MessageFlags`: properties of a message, for example silent.
- `MessageReferenceType`: reply or forwarded message.
- `MessageType`: normal message, reply, join, boost and so on.
- `NotifyHighlights`: notifications about highlights.
- `OrientationLockState`: how the screen of an activity can be turned.
- `ParticipantType`: the kinds of tiles in a call.
- `PermissionOverwriteRowType`: the rows on the permissions page of a channel.
- `PermissionOverwriteSectionType`: the sections on that page.
- `PermissionOverwriteType`: role or member.
- `PollLayoutType`: how a poll is laid out.
- `PremiumType`: the kinds of Nitro.
- `RTCPlatform`: desktop, phone or console in a call.
- `ReadStateType`: what a read mark is about.
- `RecurrenceRuleFrequency`: how often an event repeats.
- `RelationshipType`: friend, blocked, request and so on.
- `RoleFlags`: properties of a role.
- `SafetyWarningType`: the kinds of safety warnings in a chat.
- `SpeakingFlags`: how someone is speaking.
- `StandingState`: the state of an account.
- `StickerAnimationSetting`: when stickers move.
- `StickerFormatType`: the file formats of stickers.
- `StickerType`: Discord's own or a server's.
- `SystemChannelFlags`: which system messages a server has turned off.
- `Theme`: the colour schemes.
- `ToastPosition`: where a short message is shown.
- `UIDensity`: how close things are to each other.
- `UserFlags`: properties of a user, for example a badge.
- `UserNotificationSetting`: which messages of a server notify you.
- `VideoQualityMode`: the quality of a camera.
- `VideoSourceType`: camera or screen.
- `VoiceProcessingStateReason`: why noise reduction is on or off.

## `cinder/host`

What this system can do. Most plugins don't need it, because a missing function does nothing.

- `hostPlatform`: `windows`, `macos`, `linux`, `ios` or `android`.
- `hostHas(feature)`: tells you whether something works here, for example `hostHas("clipboard")`. The names are listed under [requires](/docs-fields#requires).
- `hostWorks(feature)`: the same, and it also looks at what works in the version of Discord that is running. Use it when your plugin can show something in one of two places.
- `hostState(feature)`: the same in more detail: `yes`, `starting`, `no` or `missing`.
- `hostInfo`: everything Cinder knows about this system.

## `cinder/keys`

- `primaryKey(e)`: tells you whether Ctrl is held, or Cmd on a Mac.
- `PRIMARY_KEY`: its name, for a description: "Ctrl" or "Cmd".

## `cinder/native` {since: 1.1.0}

For a plugin's [native.ts](/docs-native#native-ts), instead of the modules of Node and Electron. Every function gives you a promise.

- `readText(name)`, `readBytes(name)`: read one of your plugin's own files. You get `null` if it isn't there.
- `writeFile(name, data)`: writes one. Your plugin can keep up to 50 MB, with up to 10 MB in a file.
- `listFiles()`: tells you what is there, as `{ name, size }`.
- `deleteFile(name)`: deletes one.
- `openFile`, `saveFile`: let the user choose a file, or where to save one.
- `copyText(text)`: puts a text on the clipboard. A plugin can't read what's on it.
- `openLink(url)`: opens a link in the browser.

## `cinder/electron` {since: 1.1.0}

What `native.ts` gets for `import { shell } from "electron"`: `clipboard.writeText`, `shell.openExternal` and `net.fetch`.

- `clipboard`, `shell`, `net`: only have those functions.
- `dialog`, `app`, `session`, `webContents`, `BrowserWindow`, `ipcMain`, `nativeImage`, `desktopCapturer`: using one gives an error that says what isn't allowed.

## `cinder/canvas` {on: Windows and Linux}

Draws pictures, for example for a GIF. There is no `<canvas>`, but this has what you need to draw a single picture.

- `loadImage(source)`: loads a picture from an address or a file.
- `decodeImage(bytes)`: turns the bytes of a picture into its pixels.
- `Canvas`: an area to draw on.

## `cinder/accounts`

For plugins that do something later for the account that's signed in.

- `twoAccounts`: true while two accounts are connected, or while one is disconnecting.
- `isConnected(id)`: tells you whether this account is connected.
- `onAccountsChange(fn)`: runs `fn` when that changes. It gives you a function that stops it.
- `requestTracker` {since: 1.0.1}: tells you which account an answer belongs to if two ask for the same thing.
- `tellRefused` {inner}: tells the user that something wasn't done.

## `cinder/version`

- `version`: the version of Cinder, for example "1.0.0".
- `gitHash`: the commit it was built from.

## Everything at once {group: inner}

Vencord's plugins sometimes import from here. In a new plugin, take the module itself.

- `@api/index` {since: 1.2.0}: each module of `@api` by its name, as in `DataStore.get(...)`.
- `@components/index` {since: 1.2.0}: what is in the modules of `@components`.

## Inner parts {group: inner}

These modules can be imported as well, but they are Cinder's own. They can change with every version, so use the alternatives listed next to them.

- `cinder/stores`: the stores themselves. Import them from `@webpack/common`.
- `cinder/moreStores` {since: 1.2.0}: the stores that only plugins ask for, and `Flux`. Import them from `@webpack/common`.
- `cinder/commonHelpers` {since: 1.2.0}: the helpers that only plugins ask for. Import them from `@webpack/common`.
- `cinder/commonComponents` {since: 1.2.0}: the elements that only plugins ask for, and `Alerts`. Import them from `@webpack/common`.
- `cinder/commonForPlugins` {since: 1.2.0}: what your plugin gets for `@webpack/common`. Cinder's own plugins get a smaller one, so that Discord starts faster without plugins of your own.
- `cinder/webpackForPlugins` {since: 1.2.0}: what your plugin gets for `@webpack`.
- `cinder/ui`: draws the elements. For a menu on the account panel, it has `addElementContextMenu("account-panel", fn)` and `removeElementContextMenu`.
- `cinder/rest`: `RestAPI` itself. Import it from `@webpack/common`.
- `cinder/lookups` {since: 1.0.1}: limits how fast people are looked up. `RestAPI` uses it automatically.
- `cinder/userLook` {since: 1.0.1}: `fetchUserLook` and `UserProfileStore` themselves. Import them from `@webpack/common`.
- `cinder/credits` {since: 1.0.1}: the people in the window that opens from a name on Cinder's page. It has nothing to import.
- `cinder/iconUtils` {since: 1.0.1}: `IconUtils` itself. Import it from `@webpack/common`.
- `cinder/markdown`: `Parser` itself. Import it from `@webpack/common`.
- `cinder/timers`: timers that don't belong to a plugin. Use the normal `setTimeout`.
- `cinder/url`: `URL` and `URLSearchParams`, which are there without an import.
- `cinder/collate`: `Intl.Collator`, which is there without an import.
- `cinder/activities`: what you share about your activity.
- `cinder/localActivity` {since: 1.2.0}: a plugin's own activity. Use [LOCAL_ACTIVITY_UPDATE](#webpack-common-an-activity-of-your-own).
- `cinder/proto` {since: 1.2.0}: reads Discord's packed settings.
- `cinder/fallbackNames`: names for people whose name isn't known yet.
- `cinder/fileTypes`: file extensions.
- `cinder/graphemes` {since: 1.1.0}: groups text so that reversing it keeps common emoji and accents together.
- `cinder/offNotice`: the text shown when a plugin had to be turned off.
- `cinder/safeMode` {since: 1.0.1}: the text for safe mode.
- `cinder/styleSheet` {since: 1.2.0}: what an import of a `.css` file gives.
- `cinder/userplugins`: what the page of one of the user's own plugins does.
- `cinder/vencordGlobals` {since: 1.2.0}: the constants of Vencord's build.
- `cinder/vencordImport` {since: 1.0.1}: brings settings over from Vencord.
- `cinder/welcome`: the first start.
