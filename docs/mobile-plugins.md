# Plugins on phones

**A plugin is one file.** The build for phones takes every plugin in `runtime/plugins` as it is and finds out from that file what it is called, what its settings are and what it needs from the phone. There is no list to add a plugin to.

- A plugin needs one of the things that can start it: a hook, a menu entry, a command. If the phone has none of them, its switch is off and its page says why. One with a `start()` runs anyway.
- What else it uses can be missing. Then it runs without, and its page says what doesn’t work.
- `requires: ["message.send"]` in the plugin names what it makes no sense without. The names are in [host-contract.md](host-contract.md#all-features).
- C++ next to a plugin doesn’t run on phones. A plugin whose C++ only changes one decision of Discord’s can offer the same as a [choice](host-contract.md#choices).

`node runtime/host/table.mjs --plugins` shows what the build found out about each plugin, what it still waits for on iOS, and how many work. "Work" means that every part a plugin needs is there. It doesn’t mean that somebody has tried it on a phone. `runtime/host/needs.mjs` is where it does that.

Most of this has only been tested with a copy of Discord’s modules in Node, not on a phone.

## What we decided

Some things can’t be seen in a file, so a person decides them, with the reason: `runtime/host/plugins.json`. These tables are made from it by `node runtime/host/table.mjs`.

<!-- decided -->

**No use on a phone** (`leftOut`)

| Plugin | Why |
| --- | --- |
| `alwaysExpandRoles` | A profile on a phone always shows all roles. |
| `autoDndWhilePlaying` | Phones don’t detect running games. |
| `betterUploadButton` | The “+” on phones already opens the picker with one tap. |
| `customIdle` | Phones have no idle timer. Leaving the app is what counts. |
| `fullSearchContext` | A long press in search results already opens the full message sheet. |
| `loadingQuotes` | Phones have no loading screen with quotes. |
| `noF1` | There is no F1 key. |
| `noMaskedUrlPaste` | Discord’s React Native client doesn’t turn a pasted link and selected text into a masked link. |
| `openInApp` | Discord on iPhones already opens a link in its own app when that is installed, and uses the browser only if not. |
| `pictureInPicture` | It turns on Phoenix’s floating player on Windows. Phones have the system’s picture in picture. |
| `quickReply` | Made of keyboard shortcuts. Phones already reply and edit with a swipe. |
| `shikiCodeblocks` | On phones the native side picks the colours, and only for accounts in Discord’s experiment for coloured code. Experiments are off limits. |
| `showAllMessageButtons` | Phones have no hover bar. The message sheet always shows everything. |
| `updater` | An app on a phone can’t replace itself. Cinder’s screen shows the version. |
| `voiceMessages` | Phones record voice messages themselves. |
| `xsOverlay` | Sends notifications to a VR overlay on the same PC. |

**Not something Cinder does on phones** (`offLimits`). Nothing there works around paid features, DRM or Discord’s rollout.

| Plugin | Why |
| --- | --- |
| `clientTheme` | Discord sells custom client themes with Nitro. |
| `experiments` | Turns on features that Discord has not rolled out to the account. |
| `fakeNitro` | Stands in for paid features. |
| `fakeProfileThemes` | Imitates Nitro’s profile themes. |
| `showHiddenChannels` | It changes the permissions that Discord gets from its servers. On phones nothing of Cinder’s touches those. |
| `spotifyCrack` | Stops Discord from pausing your Spotify in calls. |

**Said on the plugin’s page** (`notes`)

| Plugin | Note |
| --- | --- |
| `alwaysTrust` | On phones, only the “You are leaving Discord” question goes away. Discord still warns about files that can be dangerous. |
| `blurNsfw` | On phones, a tap shows a picture. While Cinder starts or doesn’t answer, every picture in an NSFW channel is blurred. |
| `customRPC` | Everyone who can see your profile sees this. It shows what you type here and nothing else from your phone. Each account on this phone has its own. Discord’s “Share your activity” has to be on. There are no pictures on phones. |
| `gameActivityToggle` | Others don’t see on your profile what this hides. It is only about what this phone shows: a computer with your account shows its own. |
| `hideMedia` | On phones, it is in the menu of a message. While Cinder starts or doesn’t answer, every picture is blurred, and what can’t be is behind a link. |
| `ignoreActivities` | Others don’t see on your profile what this hides. It is only about what this phone shows: a computer with your account shows its own. |
| `messageClickActions` | On phones, you double tap a message. Deleting one needs a held Backspace key, so that isn’t there. |
| `messageLogger` | On phones, it logs chats you have opened since Discord started. It can miss what is deleted while Discord is closed or in the background. Everything is forgotten when Discord closes or you turn the plugin off, and there is no log file. |
| `reviewDB` | On phones, you can read reviews but not write them. When you open the reviews of a person or a server, ReviewDB’s own server is asked for them, so it learns whose you opened. It isn’t asked before that. |
| `spotifyShareCommands` | It shares what your account shows as “Listening to Spotify”, so that has to be on in Discord. |
| `vcNarrator` | On phones, it doesn’t say when you mute or deafen yourself. |
| `volumeBooster` | Louder than 200% is only for this phone. Your account keeps 200%. |

<!-- /decided -->

## What plugins protect

A plugin that keeps something private says so in its file with one or more of these words: `protects: ["file names"]`. While it is on and can’t do its work, exactly this waits for the user, or isn’t sent ([host-contract.md](host-contract.md)). `--plugins` says which plugin protects what.

That is so in Discord’s React Native client. In its Phoenix client on iOS none of this waits yet, and all of it goes out. The page of each such plugin says so there.

<!-- protects -->

| Word | What waits |
| --- | --- |
| `file names` | An upload, and a message, an edit, a forum post or a command with a file. |
| `message text` | Every message and every edit. |
| `typing` | The sign that you are typing. |
| `tracking` | What Discord reports about its use. |
| `pictures` | Every picture and file in a chat is blurred until you tap it. Link previews, stickers and buttons are behind a link. |
| `NSFW pictures` | Every picture and file in an NSFW channel is blurred until you tap it. |
| `activities` | Games, music and other activities. Your status and your custom status go out. |

<!-- /protects -->

## What is different on a phone

| Plugin | On a phone |
| --- | --- |
| AccountPanelServerProfile | No account panel. An entry in your own profile sheet, which needs navigate to open a profile in one server. |
| AlwaysTrust | Only the “leaving Discord” question. Discord’s warning about dangerous files stays, so the second option does nothing. |
| BetterFormatting | The right click on its button becomes a long press. |
| BetterRoleContext | Long press on a role in a profile. |
| BlurNSFW | Shown on tap, like a spoiler, instead of on hover. Blurred from the first moment, also while Cinder doesn’t answer. |
| CallTimer | Behind the title of the voice panel and of the small bar. The time comes from Discord’s connection, so it starts anew after a move to another channel. |
| CharacterCounter | “123/2000” while there is text. Close to the limit, Discord’s own counter shows what is left. |
| CopyEmojiMarkdown | Long press on an emoji. |
| DisableCallIdle | Only the timer is stopped. The experiment that Discord reads isn’t touched. |
| GifPaste | Only in chats. |
| GifProviderSwitcher | Its answers come later ([host-contract.md](host-contract.md)). |
| HideMedia | The hover button becomes the menu entry it already has. While Cinder doesn’t answer, every picture is blurred. |
| MessageClickActions | Double tap to reply or edit. It counts as one with Ctrl held, so “only when shift/ctrl is held” works. Discord uses the double tap for a reaction, so an option decides. Delete needs something else than holding Backspace. |
| MessageLatency | The delay is written after the time (“delay of 3 seconds”), without an icon. |
| NoMaskedUrlPaste | Nothing in the phone client seems to make a masked link when pasting. To look at on a phone; if so, there is nothing to switch off. |
| MessageLogger | Discord’s side keeps, marks and draws the messages itself, only in memory. No message text goes to the plugins, except the history a tap on “(edited)” opens. |
| NoPendingCount | Message requests: the number on their button. Friend requests: the line “3 incoming, 1 outgoing”; phones have no badge for them. |
| NoReplyMention | Needs the reply and its mentions from message.send, not only the text. As on desktop it can’t see how you started the reply, so it also overrides the ping switch in the reply bar. |
| NoSystemBadge | The number on the app icon. One that comes with a push is set by the system, which Cinder can’t stop. |
| NotificationVolume | Only sounds inside the app while it is open. The system plays those of notifications. |
| NoTrack | Discord’s native crash reporter starts before Cinder and is not covered. |
| OnePingPerDM | Only while the app is open. Pushes come from Discord’s servers. |
| PinDMs | A category’s title is a row of its own. A tap folds the category, a long press opens its menu. Discord’s favorites stay above. |
| PlatformIndicators | On messages the platform is written after the time (“Mobile”). |
| RoleColorEverywhere | Needs the members in Cinder’s stores. Many come with the member list, and a phone may ask Discord for less of it. Check that early; names without a known member stay as they are. |
| Translate | Translating before sending answers later ([host-contract.md](host-contract.md)). |
| VolumeBooster | The account never gets more than 200%. Whether the sound engine plays more than that isn’t checked on a phone yet. |

Changing what this device tells Discord about itself (`gateway.send`) isn’t available on phones for now. Neither are addresses that sign in, list logins or give a token (`signin`), and there are no exceptions for one plugin.

## Plugins with C++

"One file" says whether the C++ could move into the shared core, so that the plugin is a single file on every platform.

| Plugin | What the C++ does | One file? |
| --- | --- | --- |
| AlwaysExpandRoles | Turns the “expanded” flag of the profile’s role list around. | Not needed on phones. |
| AlwaysTrust | Answers yes to “is this domain trusted” and skips the download warning. | Yes, as a value: it can read the choice `links.trusted`. The file warning stays its own option. |
| BetterGifPicker | Sets the picker’s start page to Favorites. | Yes, as a value: the choice `gifs.startPage`. |
| BetterUploadButton | Makes a click upload and a right click open the menu. | Not needed on phones. |
| CallTimer | Adds the time to the voice panel’s status text. | Yes, as a value: the choice `calls.timer`. |
| CharacterCounter | Makes the counter visible and writes “123/2000”. | Yes, as a value: the choice `composer.counter`. |
| DisableCallIdle | Makes the check for an idle call never say yes. | Yes, as a value: the choice `calls.idle`. |
| DontRoundMyTimestamps | Replaces the rounding of relative times with rounding down. | Yes, as a value: the choice `time.rounding`. |
| FavoriteEmojiFirst | Sorts the rows of the emoji list while typing. | Yes, as a value: the choice `emojis.first`. |
| GifPaste | Passes “insert” instead of “send” when a GIF is picked. | Yes, as a value: the choice `gifs.tap`. |
| ImageLink | Answers no to “hide the text that is only this picture’s link”. | Yes, as a value: the choice `messages.imageLink`. |
| MessageLogger | Keeps messages, turns deletes into marked edits, stores the history, colours the marks. | Mostly. Everything but the colour can be JavaScript over gateway.rewrite. Its own PR: 1145 lines. |
| NoMaskedUrlPaste | Answers “not a link” when pasting over a selection. | No. Inside Discord’s editor. |
| NoPendingCount | Answers 0 for the number of friend requests and takes message requests out of the total. | Yes, as a value: the choice `requests.friendCount`. |
| NoServerEmojis | Filters the rows of the emoji list while typing. | Yes, as a value: the choice `emojis.shown`. The core would need to know which server an emoji is from, as the C++ is told now. |
| NoSystemBadge | Stops the taskbar and tray badge. | Yes, as a value: the choice `app.badge`. |
| NotificationVolume | Multiplies the volume of each sound Discord plays. | Yes, as a value: the choice `sounds.volume`. |
| NoTypingAnimation | Makes the dots’ animation answer “not running”. | Yes, as a value: the choice `typing.dots`. |
| OverrideForumDefaults | Answers Discord’s two questions for a forum’s defaults with the settings. | Yes, as a value: the choices `forums.layout` and `forums.order`. |
| PictureInPicture | Asks core for the experiment that shows the floating player. | Not needed on phones. |
| PinDMs | Changes the sort key of pinned chats and makes the list sort again. | Partly. A call dms.order(ids) leaves a few lines per client. |
| ReplyTimestamp | Adds the time to the name in a reply’s preview. | Yes. The text is made in JavaScript now (messageReplyName); the C++ can ask for it with the reply it draws. |
| ShikiCodeblocks | Recolours the text of code blocks while it is drawn. | No. Only the theme download is JavaScript already. |
| ShowAllMessageButtons | Adds the extra buttons to the hover bar. | Not needed on phones. |
| SpotifyCrack | Stops Discord from pausing Spotify in calls. | No. A task inside Discord. |
| TypingTweaks | Swaps the strings of the typing bar. | Yes. The texts already come from JavaScript, so with text.typing it is one file. |
| VcNarrator | Speaks through the system’s voices. | Yes. With the function speech it is one file on every system. |
| VolumeBooster | Raises the end of the volume slider. | Yes, as a value: the choice `calls.maxVolume`. |
| XSOverlay | Talks to the overlay over a local socket. | Not needed on phones. |

## Where a host function lives in the React Native client

Size is a guess: S small, M medium, L large. "Android" says whether the same contract is enough there: *different* means the Android host needs its own code for something that iOS solves in another way.

<!-- places -->

| Host function | Size | Where in the React Native client | Android |
| --- | --- | --- | --- |
| `core` | M | No hook. Files and preferences in the app. | same |
| `settings.open` | S | createList and SETTING_RENDERER_CONFIG, already hooked. | same |
| `settings.pages` | M | No hook. Cinder’s own screen. | same |
| `settings.component` | M | No hook. The element tree drawn in Cinder’s own screen. | different. Android draws the same tree with its own views. |
| `fetch` | S | No hook. The system’s HTTP client. | same |
| `gateway.events` | M | modules/gateway: where the socket hands over a decoded dispatch. | same |
| `gateway.rewrite` | S | The same place as gateway.events, before the hand-over. Which events and fields: runtime/host/changes.json. | same |
| `activity.hide` | S | stores/SelfPresenceStore.tsx: what is sent, and what your own profile shows. | same |
| `activity.own` | S | The event LOCAL_ACTIVITY_UPDATE, as Discord takes activities from apps. | same |
| `gateway.inject` | M | lib/ChannelMessages: Discord’s list of messages, without its dispatcher, which would also save the message and mark it as read. | same |
| `rest` | S | Discord’s HTTP module. | same |
| `http.request` | M | Discord’s HTTP module. | same |
| `http.response` | M | Discord’s HTTP module. | same |
| `http.block` | S | Discord’s HTTP module. | same |
| `http.url` | S | Discord’s HTTP module. | same |
| `message.send` | S | In place: MessageActionCreators.sendMessage and editMessage. | same |
| `message.cancel` | S | The same place as message.send. | same |
| `clipboard` | S | No hook. The system clipboard, or utils/ClipboardUtils. | same |
| `links` | S | Discord’s own links: its router and its in-app browser, never the system. Others: the system, or modules/links/handleURL. | same |
| `navigate` | S | modules/routing/router_utils.transitionTo, showUserProfileActionSheet, and SelectedChannelStore for the open channel. | same |
| `links.hook` | S | lib/openURL.tsx. | different. Android opens apps with intents. |
| `toast` | S | design/components/Toast/toastUtils.shared.tsx: showToast({ text, variant }). | same |
| `notice` | M | Phones have no such bar. Our own, next to modules/toast/AppToastContainer. | same |
| `notify` | S | No hook. The system’s local notifications; asks the user for permission. Without them, our own bar at the top while the app is open. | different. Android needs a notification channel. |
| `menu.message` | M | LongPressMessageActionSheet: long press on a message. | same |
| `menu.user` | M | UserProfileOverflowMenu (the “...” of a profile), and ChannelLongPressActionSheet for a private chat. | same |
| `menu.channel` | S | ChannelLongPressActionSheet, ThreadLongPressActionSheet, LongPressForumPostActionSheet. | same |
| `menu.guild` | S | GuildActionSheetActions, the groups of GuildActionSheet. | same |
| `menu.role` | S | UserProfileRolesCard: the long press of a RoleItem, or one we add. | same |
| `menu.expression` | S | MessageEmojiActionSheet. The runtime describes no stickers yet. | same |
| `menu.element` | S | No hook. A sheet of our own with Discord’s rows, on long press. | same |
| `modal` | M | No hook. A sheet of our own, drawn as settings.component is. | same |
| `commands` | M | ApplicationCommandBuiltIns.getBuiltInCommands: among Discord’s own commands. Typed ones: ChatInputSendUtils. | same |
| `composer.text` | S | useChatInputRefs: the object with which Discord itself reads and changes the box. | same |
| `composer.refuse` | S | ChatInputSendUtils.chatInputHandleSendText, before the box is emptied. | same |
| `slot.chatbar` | M | ChatInputActions, right of Discord’s own buttons, with Discord’s ChatInputActionButton. | same |
| `slot.message` | L | modules/messages/native/renderer/MessageWithContent.tsx (rows, as below). Text becomes part of the message's own, a box with a background an embed. Pictures, links and taps on text work; text fields and buttons with a look of their own don't. | same |
| `message.look` | M | modules/messages/native/renderer/MessageWithContent.tsx (rows, as slot.message). Discord makes the row from another record. | same |
| `slot.serverList` | M | modules/guilds_bar/native/hooks/useGuildsBarProps.tsx: the list’s header, and below the line in front of the servers. | same |
| `slot.account` | M | Phones have no such panel. The own profile that the bar at the bottom opens: YouScreenUserProfileContent. | same |
| `slot.settingsFooter` | S | createList: the text below the section with Log Out. | same |
| `message.click` | M | modules/messages/native/MessagesHandlers.tsx, handleDoubleTapMessage: a double tap. double_tap_to_react only adds the reaction, and is called from there. | same |
| `text.messageHeader` | M | modules/messages/native/renderer/MessageWithContent.tsx, generateMessageRowData: a row is a native view that gets data. The time is a text there, so only text can follow it. Drawn again the way modules/messages/native/hooks/useRelativeTimestampUpdates.tsx does. | same |
| `text.authorName` | S | The same as text.messageHeader. | same |
| `text.replyName` | S | The same as text.messageHeader. | same |
| `text.memberRow` | M | modules/main_tabs_v2/native/shared_components/user_list/UserRow.tsx: the row of UsersFastList, only where it has a server. | same |
| `text.dmRow` | S | modules/main_tabs_v2/native/tabs/messages/items/channel/MessagesItemChannelContent.tsx, and MessagesItemChannelBase.tsx for VoiceOver. | same |
| `text.channelRow` | S | modules/channel_list_v2/native/items/TextChannel.tsx, and modules/guild_sidebar/native/ChannelItem.tsx for voice channels, stages and threads. | same |
| `text.typing` | S | modules/chat/useTypingText.tsx, for the open chat. | same |
| `color.user` | M | Each place on its own: VoiceUserNameItem, useTypingText, the titles in GuildChannelUserList, and mentions in the rows of messages. | same |
| `redraw` | S | Nothing. The runtime’s half does it alone. | same |
| `image.inline` | M | Rows take icons as data. Says ready when it can draw them; it gets them inside texts. | same |
| `image.decode` | S | Nothing. The system’s decoder, which answers at once; see features/image.decode.js. | same |
| `files.pick` | S | Nothing. The system’s file and photo picker; the messages are in features/files.pick.js. | different. Android has its own picker. |
| `speech` | S | No hook. The system’s speech. | different. Android’s text to speech. |
| `theme` | L | The theme context provider. | same |
| `assets` | M | The asset registry. | same |
| `voice.elapsed` | S | Part of the CallTimer hook. | same |
| `choices` | S | No hook of its own: lib/choices.js keeps the values, and each hook.* that has a choice reads them. | same |
| `native.lists` | S | Part of the hooks that need them. | same |

<!-- /places -->
