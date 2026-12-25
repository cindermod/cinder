# All imports

Every module that a plugin can import, with everything in it. Vencord's names work here where Cinder has the same thing.

```ts
import { definePluginSettings } from "@api/Settings";
import { showToast, UserStore } from "@webpack/common";
```

## The modules

[modules]

A module that isn't in this list doesn't exist in Cinder. A plugin that imports it doesn't load, and the log says which one it was. [Vencord plugins](/docs-vencord#modules-that-don-t-exist-here) has the names that Vencord knows and Cinder doesn't.

## Without an import

These are always there: `console`, `fetch`, `Headers`, `Response`, `URL`, `URLSearchParams`, `FormData`, `Blob`, `File`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `queueMicrotask` and `open` for links.

There is no `document`, no `localStorage` and no `navigator`. Of `Intl` there is only `Intl.Collator`, so format dates and numbers yourself.

## `@utils/types`

- `default`: `definePlugin`, usually written as `import definePlugin from "@utils/types"`.
- `definePlugin`: makes a plugin from its [fields](/docs-fields).
- `OptionType`: the [types of settings](/docs-settings#types-of-settings).
- `makeRange(start, end, step)`: a list of steps for a slider. `makeRange(0, 10, 5)` is `[0, 5, 10]`.
- `defineDefault(value)`: gives the value back. Vencord uses it for its types.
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

Asks the user in a window, and gives you `true` or `false`. Where Cinder can't open a window, the answer is `false`.

```ts
import { confirmAction } from "@utils/discord";

const yes = await confirmAction({
    title: "Delete your notes?",
    subtitle: "They can't be brought back.",
    confirmText: "Delete"
});
```

### `openImageModal` {on: Not on macOS}

Shows a picture in a window, with a link to open it in the browser. It takes an address, or `{ url, width, height }`.

### More of `@utils/discord`

- `getCurrentChannel`: the channel that is open.
- `getCurrentGuild`: the server that is open.
- `getUniqueUsername(user)`: the name that only this person has.
- `getGuildAcronym(guild)`: the letters Discord shows for a server without a picture.
- `hasGuildFeature(guild, feature)`: says if a server has a feature.
- `insertTextIntoChatInputBox(text)`: puts text at the end of the message box, or on the clipboard where that isn't possible.
- `copyWithToast`: copies text and says so.
- `openUserProfile(id)`: opens a profile. On a computer it opens in the browser.
- `openPrivateChannel(userId)`: does the same as `openUserProfile`.
- `openInviteModal(code)`: opens an invite in the browser.
- `fetchUserProfile(id)` {since: 1.0.1}: asks Discord for somebody's profile, with pronouns, bio and badges. Discord refuses that for many people you share nothing with, and then you get `undefined`. The [limits for looking people up](#webpack-common-fetchuserlook) count here too.
- `Theme`: the names `Dark` and `Light`.
- `getTheme` {stub}: always says dark.
- `getIntlMessage` {stub}: gives you the key back, because Discord's texts can't be read.

## `@utils/misc`

### `redrawChannelNames` {since: 1.0.1}

Asks for the names in the list of channels again. Call it when your [channelListName](/docs-fields#channellistname) would answer something else now.

### More of `@utils/misc`

- `sleep(ms)`: waits, as in `await sleep(500)`.
- `openUrl(url)`: opens a link in the browser, or in Discord when it leads to a channel.
- `requestRedraw`: draws Discord's windows again. That is slow, so only call it when something changed.
- `pluralise(amount, singular, plural)`: `pluralise(2, "message")` is "2 messages".
- `classes`: puts class names together. Cinder has no CSS classes, so you rarely need it.
- `isObject`: says if a value is an object, and not a list.
- `isNonNullish`: says if a value is neither `null` nor `undefined`.

## `@utils/clipboard`

- `copyWithToast`: copies text and shows a short message.
- `copyToClipboard(text)`: only copies. The answer says if it worked, and can be a promise.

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
- `useForceUpdater`: gives you a function that draws the component again.
- `areStatesTheSame`: compares two objects by their direct values.

## `@utils/constants`

- `IS_WINDOWS`: true on Windows.
- `IS_MAC`: true on a Mac.
- `IS_LINUX`: true on Linux.
- `IS_MOBILE`: true on a phone.
- `Devs`: authors by name, so that Vencord plugins keep theirs. In a new plugin, write `{ name: "Alice" }` instead.
- `EquicordDevs`: the same list, for plugins from Equicord.
- `SUPPORT_CHANNEL_ID` {stub}: Vencord's support channel. It's "0" here.

## `@webpack/common`

Vencord finds these inside Discord's web client. Cinder makes them itself, so some can do less than you know from Vencord.

### Short messages and the clipboard

- `showToast`: shows a short message on screen, for example `showToast("Saved", Toasts.Type.SUCCESS)`.
- `Toasts`: the kinds of short messages, and Vencord's longer way to show one.
- `Clipboard`: `Clipboard.copy(text)` copies text.
- `ClipboardUtils`: the same.

### Moving around and messages

- `NavigationRouter`: opens a server, a channel or a message. `back` and `forward` do nothing.
- `MessageActions`: deletes a message, jumps to one or starts an edit. Starting an edit only works in a click on a message or in `onKeyDown`.
- `ContextMenuApi`: `openContextMenu(event, render)` opens your own menu at the mouse. Use it in `onContextMenu` of an element.
- `Menu`: the parts of a [menu](/docs-interface#menus).
- `FluxDispatcher`: listens to [events](/docs-data#listen-only-sometimes). `dispatch` shows Discord an event that never happened.
- `RestAPI`: asks [Discord's server](/docs-data#ask-discord) for something.
- `UploadManager`: uploads files as Vencord plugins do. In a new plugin, use [@api/Upload](/docs-data#api-upload).
- `Parser`: turns Discord's formatting into elements.
- `MessageTypeSets`: `REPLYABLE` has the types of messages that can be replied to.

### Hooks

- `React`: `createElement`, `Fragment` and the hooks in one object.
- `useState`: keeps a value while the element is on screen.
- `useEffect`: runs something when the element appears or a value changes.
- `useLayoutEffect`: the same as `useEffect` here.
- `useMemo`: remembers a result.
- `useCallback`: remembers a function.
- `useRef`: keeps a value without drawing again.
- `useReducer`: a `useState` with rules for the changes.
- `useStateFromStores(stores, getState)`: gives you what `getState` returns.
- `useStatusFillColor(status)`: the colour of online, idle and so on.

### Stores

A store knows what Discord has loaded: people, servers, messages. Asking one costs nothing and sends no request. You only get what this account has seen since the start.

```ts
import { ChannelStore, UserStore } from "@webpack/common";

const me = UserStore.getCurrentUser();
const channel = ChannelStore.getChannel("100000000000000001");
```

- `UserStore`: people, and yourself.
- `ChannelStore`: channels, threads and private chats.
- `GuildStore`: servers.
- `GuildAvailabilityStore` {since: 1.0.1}: servers that Discord can't reach at the moment (an outage). You are still in them.
- `GuildMemberStore`: members of servers, with their nicknames and roles.
- `GuildRoleStore`: roles of a server.
- `GuildMemberCountStore`: how many members a server has.
- `MessageStore`: messages that were loaded.
- `SelectedChannelStore`: the channel that is open, and the voice channel you are in.
- `SelectedGuildStore`: the server that is open.
- `UserProfileStore` {since: 1.0.1}: the profiles that `fetchUserProfile` got in the last 10 minutes, and no others. It never asks Discord, and it doesn't tell you about changes.
- `RelationshipStore`: friends, blocked and ignored people.
- `PresenceStore`: who is online, and what they are doing.
- `PermissionStore`: what somebody may do in a server or channel.
- `VoiceStateStore`: who is in which voice channel, muted or with a camera.
- `ApplicationStreamingStore`: who is streaming.
- `ApplicationStreamPreviewStore`: the small picture of a stream. This one does send a request.
- `ReadStateStore`: what is unread.
- `TypingStore`: who is typing.
- `UserGuildSettingsStore`: what you muted, and which messages notify you.
- `UserAffinitiesStore`: the people you write with most.
- `SessionsStore`: where you are signed in at the moment.
- `AuthenticationStore`: your own ID and the ID of this session. It has no token.
- `SpotifyStore`: the song you are listening to.
- `EmojiStore`: emojis of servers, and your favourites.
- `DraftStore`: the text in the message box of the open channel.
- `UploadAttachmentStore`: files that a command asked for.
- `PendingReplyStore` {stub}: always says that no reply was started.
- `EditMessageStore` {stub}: always says that nothing is being edited.
- `WindowStore` {stub}: always says that the window is in front.

### `fetchUserLook(id, { profile, size })` {since: 1.0.1; guide: How a person looks}

Gives you what everybody can see of a person: names, avatar, decoration, name colours, banner and server tag. They don't have to be a friend or on one of your servers. What somebody doesn't have is `null`.

```ts
import { fetchUserLook } from "@webpack/common";

const look = await fetchUserLook("100000000000000001");
if (look) console.log(look.displayName, look.avatarURL);
```

- **It can send a request.** It asks Discord only for what isn't known yet, and remembers an answer for 10 minutes. With `profile: true` it asks for the profile too, which is in `look.profile` or stays `undefined`.
- **It can take a moment.** People are looked up one after the other, for all plugins together. After a refusal, nobody is looked up for a minute or longer.
- **It can give `undefined`.** Then Discord doesn't know the ID, or can't be asked now. It never throws.

To show the person, use [@components/UserLook](/docs-interface#components-userlook).

### Helpers for the stores

- `UserUtils`: `getUser(id)` gives you a person, and asks Discord if they aren't known yet. It throws if Discord doesn't know them or can't be asked now.
- `IconUtils` {since: 1.0.1}: makes the addresses of pictures, such as avatars, banners and server icons. It sends no request.
- `UsernameUtils`: the names of a person, as Discord shows them.
- `SnowflakeUtils`: turns an ID into the time it was made, and back.
- `PermissionsBits`: the names of all permissions, for `PermissionStore.can`.
- `DraftType`: which text box a draft belongs to.

### Elements

- `TextInput`: a text field. `onChange` gets the text itself.
- `TextArea`: the same here, with a single line.
- `Select`: a list to choose from.
- `SearchableSelect`: a list with a search field.
- `Checkbox`: a box to tick.
- `Switch`: the one from [@components/Switch](/docs-interface#components-switch).
- `Button`: the one from [@components/Button](/docs-interface#components-button).
- `Text`: a text with Discord's `variant`, such as `"text-md/normal"`.
- `Heading`: the same as `Text`.
- `TabBar`: tabs. Each one is a `TabBar.Item` with an `id`.
- `Timestamp`: a date as Discord writes it.
- `Tooltip`: shows `text` while the mouse is over its child. The child is a function that gets props.
- `TooltipContainer`: the same, but with normal children.
- `Modal`: a whole window with `title` and `actions`, as newer Vencord plugins use it.
- `Forms`: the next five in one object.
- `FormTitle`: a small title.
- `FormText`: a small grey text.
- `FormSection`: a part with a title.
- `FormDivider`: a line.
- `FormSwitch`: a switch with a text.

### Also here

- `openModal` {on: Not on macOS; short}: the one from [@utils/modal](/docs-interface#utils-modal).
- `openModalLazy` {on: Not on macOS; short}: the same for a window that still has to load.
- `closeModal`: closes a window.
- `closeAllModals`: closes all windows of plugins.
- `openMediaModal` {stub}: use [openImageModal](#utils-discord-openimagemodal).
- `moment` {stub}: `undefined`, because the library isn't included.

## `@webpack`

In Vencord, these search Discord's web code. Discord's native app has none, so they can't find anything. They only exist so that a Vencord plugin loads.

### Two that find something

- `findStore(name)`: gives you one of [Cinder's stores](#webpack-common-stores) by name. Importing it is easier.
- `findByProps`: finds one of Cinder's own objects that has all these names.

### The same for lazy plugins

- `findStoreLazy`: the same as `findStore`.
- `findByPropsLazy`: the same as `findByProps`.
- `mapMangledModule`: gives you what Cinder has under the names you ask for.
- `mapMangledModuleLazy`: the same.
- `proxyLazyWebpack(factory)`: runs `factory` at once and gives you the result.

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

Names for Discord's numbers, so that you can write `ChannelType.GUILD_TEXT` instead of `0`. In TypeScript, the types come from `@vencord/discord-types`.

### The names

- `ActivityFlags`: what somebody can do with an activity, for example join it.
- `ActivityGameMode`: the mode of a game in an activity.
- `ActivityLabelType`: the kinds of labels on an activity.
- `ActivityLayout`: how an activity is laid out.
- `ActivityStatusDisplayType`: which line of an activity is shown next to a name.
- `ActivityType`: playing, streaming, listening, watching and so on.
- `ApplicationCommandHandlerType`: who answers a command of an app.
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
- `GuildMFALevel`: if moderators need two-factor login.
- `GuildMemberFlags`: properties of a member, for example if they came back.
- `GuildNSFWLevel`: the age rating of a server.
- `GuildPremiumTier`: the boost level of a server.
- `GuildScheduledEventEntityType`: where an event of a server takes place.
- `GuildScheduledEventPrivacyLevel`: who can see an event.
- `GuildScheduledEventStatus`: planned, running, over or cancelled.
- `GuildSettingsFlags`: your own settings for a server.
- `GuildVerificationLevel`: what new members need before they can write.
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
- `SpeakingFlags`: how somebody is speaking.
- `StandingState`: the state of an account.
- `StickerAnimationSetting`: when stickers move.
- `StickerFormatType`: the file formats of stickers.
- `StickerType`: Discord's own or a server's.
- `SystemChannelFlags`: which system messages a server switched off.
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
- `hostHas(feature)`: says if something works here, for example `hostHas("clipboard")`. The names are at [requires](/docs-fields#requires).
- `hostState(feature)`: the same in more detail: `yes`, `starting`, `no` or `missing`.
- `hostInfo`: everything Cinder knows about this system.

## `cinder/keys`

- `primaryKey(e)`: says if Ctrl is held, or Cmd on a Mac.
- `PRIMARY_KEY`: its name, for a description: "Ctrl" or "Cmd".

## `cinder/canvas` {on: Windows and Linux}

Draws pictures, for example for a GIF. There is no `<canvas>`, but this has the parts you need for one picture.

- `loadImage(source)`: loads a picture from an address or a file.
- `decodeImage(bytes)`: turns the bytes of a picture into its pixels.
- `Canvas`: an area to draw on.

## `cinder/accounts`

For plugins that do something later for the account that is signed in.

- `twoAccounts`: true while two accounts are connected, or one is just leaving.
- `isConnected(id)`: says if this account is connected.
- `onAccountsChange(fn)`: runs `fn` when that changes. It gives you a function that stops it.
- `requestTracker` {since: 1.0.1}: tells which account an answer belongs to, when two ask for the same.
- `tellRefused` {inner}: tells the user that something wasn't done.

## `cinder/version`

- `version`: the version of Cinder, for example "1.0.0".
- `gitHash`: the commit it was built from.

## Inner parts {group: inner}

These modules can be imported as well, but they are Cinder's own. They can change with every version, so use what is next to them.

- `cinder/stores`: the stores themselves. Import them from `@webpack/common`.
- `cinder/ui`: draws the elements. For a menu on the account panel, it has `addElementContextMenu("account-panel", fn)` and `removeElementContextMenu`.
- `cinder/rest`: `RestAPI` itself. Import it from `@webpack/common`.
- `cinder/lookups` {since: 1.0.1}: slows down looking people up. `RestAPI` uses it by itself.
- `cinder/userLook` {since: 1.0.1}: `fetchUserLook` and `UserProfileStore` themselves. Import them from `@webpack/common`.
- `cinder/credits` {since: 1.0.1}: the people in the window that opens from a name on Cinder's page. It has nothing to import.
- `cinder/iconUtils` {since: 1.0.1}: `IconUtils` itself. Import it from `@webpack/common`.
- `cinder/markdown`: `Parser` itself. Import it from `@webpack/common`.
- `cinder/timers`: timers that don't belong to a plugin. Use the normal `setTimeout`.
- `cinder/url`: `URL` and `URLSearchParams`, which are there without an import.
- `cinder/collate`: `Intl.Collator`, which is there without an import.
- `cinder/activities`: what you share about your activity.
- `cinder/fallbackNames`: names for people whose name isn't known yet.
- `cinder/fileTypes`: the endings of files.
- `cinder/offNotice`: the text when a plugin had to be switched off.
- `cinder/safeMode` {since: 1.0.1}: the text of safe mode.
- `cinder/userplugins`: the question about new user plugins.
- `cinder/vencordImport` {since: 1.0.1}: brings settings over from Vencord.
- `cinder/welcome`: the first start.
