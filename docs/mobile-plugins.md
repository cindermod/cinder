# Plugins on phones

Made by `node runtime/host/table.mjs` from `runtime/host/contract.json` and `runtime/host/plugins.json`. Change those, not this page. What the names mean is in [host-contract.md](host-contract.md).

This is a plan from reading the code. Nothing in it has been tested on a phone yet, except TextReplace and SendTimestamps.

| | Plugins |
| --- | --- |
| Work from their normal file once the host functions exist | 77 |
| Also need a hook of their own in the phone client | 18 |
| Need something phones don’t have for now | 2 |
| Left out of the port | 5 |
| Make no sense on a phone | 17 |
| **All** | **119** |

## What plugins protect

While such a plugin is on and can’t do its work, exactly this waits for the user, or isn’t sent ([host-contract.md](host-contract.md)).

| Word | What waits | Plugins |
| --- | --- | --- |
| file names | An upload, and a message, an edit, a forum post or a command with a file. | AnonymiseFileNames |
| message text | Every message and every edit. | - |
| typing | The sign that you are typing. | SilentTyping |
| tracking | What Discord reports about its use. | NoTrack |
| activities | Games, music and other activities. Your status and your custom status go out. | GameActivityToggle, IgnoreActivities |

## Today

What Discord’s React Native client on iOS has now, counted from the files in this repository. "Works" means that every part a plugin needs is there. It doesn’t mean that somebody has tried it on a phone.

| | Plugins |
| --- | --- |
| Works from the same file as on desktop | 63 |
| Works, with a part of its own for phones | 18 |
| Waits for something | 16 |
| Left out on purpose | 5 |
| Makes no sense on a phone, or can’t be there | 17 |

| Waits | For |
| --- | --- |
| BetterSessions | `signin` |
| BlurNSFW | `gateway.rewrite` `gateway.inject` |
| CustomCommands | `gateway.inject` |
| Dearrow | `gateway.rewrite` `gateway.inject` |
| FriendInvites | `gateway.inject` |
| GifProviderSwitcher | `gateway.rewrite` |
| HideMedia | `gateway.rewrite` `gateway.inject` |
| iLoveSpam | `gateway.rewrite` |
| MessageClickActions | `gateway.inject` |
| NoBlockedMessages | `gateway.rewrite` |
| OnePingPerDM | `gateway.rewrite` |
| petpet | `gateway.inject` |
| PreviewMessage | `gateway.inject` |
| SpotifyControls | `signin` |
| ValidReply | `gateway.inject` |
| ValidUser | `gateway.inject` |

## Order of the work

"New" is how many plugins have everything they need once that part is there too, if the parts are built in this order.

| Part | Host functions | New | Total | Plugins |
| --- | --- | --- | --- | --- |
| Foundation (phase 2) | `core` `settings.open` `settings.pages` `settings.component` `message.send` `fetch` `clipboard` `links` | 4 | 4 | ClearURLs, SendTimestamps, TextReplace, Unindent |
| 1. Reading events, requests to Discord | `gateway.events` `rest` `http.request` `http.block` `http.url` | 5 | 9 | AnonymiseFileNames, BetterSearch, NoReplyMention, NoTrack, SilentTyping |
| 2. Menus, windows, messages to the user | `toast` `notice` `notify` `navigate` `modal` `menu.message` `menu.user` `menu.channel` `menu.guild` `menu.role` `menu.expression` `menu.element` | 27 | 36 | AccountPanelServerProfile, BetterRoleContext, BiggerStreamPreview, CopyEmojiMarkdown, CopyFileContents, CopyUserURLs, ExpressionManager, GreetStickerPicker, ImplicitRelationships, KeepCurrentChannel, MemberCount, MutualGroupDMs, PauseInvitesForever, PermissionsViewer, ReadAllNotificationsButton, RelationshipNotifier, ReplaceGoogleSearch, ReverseImageSearch, ReviewDB, ServerInfo, ShowTimeoutDuration, UnsuppressEmbeds, UserVoiceShow, ViewIcons, ViewRaw, VoiceDownload, WhoReacted |
| 3. Message box and commands | `commands` `composer.text` `composer.refuse` `slot.chatbar` | 5 | 41 | BetterFormatting, JumpToTop, QuickMention, SilentMessageToggle, SpotifyShareCommands |
| 4. Message rows | `text.messageHeader` `text.authorName` `text.replyName` `slot.message` `image.inline` `redraw` `message.click` | 6 | 47 | MessageLatency, MessageLinkEmbeds, ReplyTimestamp, ShowHiddenThings, ShowMeYourName, Translate |
| 5. Lists and other places | `text.memberRow` `text.dmRow` `text.channelRow` `text.typing` `color.user` `slot.serverList` `slot.account` `slot.settingsFooter` | 6 | 53 | ForceOwnerCrown, RoleColorEverywhere, ServerListIndicators, Settings, TypingIndicator, TypingTweaks |
| 6. System | `files.pick` `image.decode` `speech` `links.hook` | 2 | 55 | AddAttachments, VcNarrator |
| 7. Changing what Discord receives and shows of you | `activity.hide` `activity.own` `gateway.rewrite` `gateway.inject` `http.response` | 22 | 77 | BlurNSFW, CustomCommands, CustomRPC, Dearrow, FriendInvites, GameActivityToggle, GifProviderSwitcher, HideMedia, IgnoreActivities, iLoveSpam, MessageClickActions, NewGuildSettings, NoBlockedMessages, NoProfileThemes, OnePingPerDM, petpet, PlatformIndicators, PreviewMessage, ShowConnections, UserMessagesPronouns, ValidReply, ValidUser |
| 8. One hook per plugin | `choices` `voice.elapsed` `native.lists` `theme` | 18 | 95 | AlwaysTrust, BetterGifPicker, CallTimer, CharacterCounter, DisableCallIdle, DontRoundMyTimestamps, FavoriteEmojiFirst, GifPaste, ImageLink, MessageLogger, NoPendingCount, NoServerEmojis, NoSystemBadge, NotificationVolume, NoTypingAnimation, OverrideForumDefaults, PinDMs, VolumeBooster |

## Host functions by number of plugins

"Needed by" are plugins that don't work without it. "Better with" are plugins that lose a part. Size is a guess for the React Native client: S small, M medium, L large.

| Host function | Needed by | Better with | Size | Where in the React Native client |
| --- | --- | --- | --- | --- |
| `gateway.events` | 56 | 0 | M | modules/gateway: where the socket hands over a decoded dispatch. |
| `menu.message` | 23 | 1 | M | LongPressMessageActionSheet: long press on a message. |
| `rest` | 23 | 0 | S | Discord’s HTTP module. |
| `toast` | 18 | 2 | S | design/components/Toast/toastUtils.shared.tsx: showToast({ text, variant }). |
| `choices` | 16 | 0 | S | No hook of its own: lib/choices.js keeps the values, and each hook.* that has a choice reads them. |
| `http.response` | 11 | 0 | M | Discord’s HTTP module. |
| `modal` | 10 | 4 | M | No hook. A sheet of our own, drawn as settings.component is. |
| `gateway.inject` | 10 | 2 | M | lib/ChannelMessages: Discord’s list of messages, without its dispatcher, which would also save the message and mark it as read. |
| `clipboard` | 9 | 1 | S | No hook. The system clipboard, or utils/ClipboardUtils. |
| `fetch` | 9 | 0 | S | No hook. The system’s HTTP client. |
| `message.send` | 7 | 1 | S | In place: MessageActionCreators.sendMessage and editMessage. |
| `gateway.rewrite` | 7 | 0 | S | The same place as gateway.events, before the hand-over. Which events and fields: runtime/host/changes.json. |
| `navigate` | 7 | 0 | S | modules/routing/router_utils.transitionTo, showUserProfileActionSheet, and SelectedChannelStore for the open channel. |
| `menu.user` | 6 | 3 | M | UserProfileOverflowMenu (the “...” of a profile), and ChannelLongPressActionSheet for a private chat. |
| `settings.component` | 6 | 1 | M | No hook. The element tree drawn in Cinder’s own screen. |
| `commands` | 5 | 1 | M | ApplicationCommandBuiltIns.getBuiltInCommands: among Discord’s own commands. Typed ones: ChatInputSendUtils. |
| `slot.chatbar` | 4 | 3 | M | ChatInputActions, right of Discord’s own buttons, with Discord’s ChatInputActionButton. |
| `menu.guild` | 4 | 2 | S | GuildActionSheetActions, the groups of GuildActionSheet. |
| `links` | 4 | 1 | S | Discord’s own links: its router and its in-app browser, never the system. Others: the system, or modules/links/handleURL. |
| `http.request` | 4 | 0 | M | Discord’s HTTP module. |
| `text.messageHeader` | 4 | 0 | M | modules/messages/native/renderer/MessageWithContent.tsx, generateMessageRowData: a row is a native view that gets data. The time is a text there, so only text can follow it. Drawn again the way modules/messages/native/hooks/useRelativeTimestampUpdates.tsx does. |
| `menu.channel` | 3 | 2 | S | ChannelLongPressActionSheet, ThreadLongPressActionSheet, LongPressForumPostActionSheet. |
| `composer.text` | 3 | 1 | S | useChatInputRefs: the object with which Discord itself reads and changes the box. |
| `redraw` | 3 | 1 | S | Nothing. The runtime’s half does it alone. |
| `slot.message` | 2 | 1 | L | modules/messages/native/renderer/MessageWithContent.tsx (rows, as below). Text becomes part of the message's own, a box with a background an embed. Pictures, links and taps on text work; text fields and buttons with a look of their own don't. |
| `activity.hide` | 2 | 0 | S | stores/SelfPresenceStore.tsx: what is sent, and what your own profile shows. |
| `files.pick` | 2 | 0 | S | Nothing. The system’s file and photo picker; the messages are in features/files.pick.js. |
| `http.block` | 2 | 0 | S | Discord’s HTTP module. |
| `menu.expression` | 2 | 0 | S | MessageEmojiActionSheet. The runtime describes no stickers yet. |
| `text.memberRow` | 2 | 0 | M | modules/main_tabs_v2/native/shared_components/user_list/UserRow.tsx: the row of UsersFastList, only where it has a server. |
| `image.inline` | 1 | 3 | M | Rows take icons as data. Says ready when it can draw them; it gets them inside texts. |
| `menu.element` | 1 | 2 | S | No hook. A sheet of our own with Discord’s rows, on long press. |
| `color.user` | 1 | 1 | M | Each place on its own: VoiceUserNameItem, useTypingText, the titles in GuildChannelUserList, and mentions in the rows of messages. |
| `http.url` | 1 | 1 | S | Discord’s HTTP module. |
| `menu.role` | 1 | 1 | S | UserProfileRolesCard: the long press of a RoleItem, or one we add. |
| `activity.own` | 1 | 0 | S | The event LOCAL_ACTIVITY_UPDATE, as Discord takes activities from apps. |
| `image.decode` | 1 | 0 | S | Nothing. The system’s decoder, which answers at once; see features/image.decode.js. |
| `message.click` | 1 | 0 | M | modules/messages/native/MessagesHandlers.tsx, handleDoubleTapMessage: a double tap. double_tap_to_react only adds the reaction, and is called from there. |
| `slot.serverList` | 1 | 0 | M | modules/guilds_bar/native/hooks/useGuildsBarProps.tsx: the list’s header, and below the line in front of the servers. |
| `slot.settingsFooter` | 1 | 0 | S | createList: the text below the section with Log Out. |
| `speech` | 1 | 0 | S | No hook. The system’s speech. |
| `text.authorName` | 1 | 0 | S | The same as text.messageHeader. |
| `text.channelRow` | 1 | 0 | S | modules/channel_list_v2/native/items/TextChannel.tsx, and modules/guild_sidebar/native/ChannelItem.tsx for voice channels, stages and threads. |
| `text.replyName` | 1 | 0 | S | The same as text.messageHeader. |
| `text.typing` | 1 | 0 | S | modules/chat/useTypingText.tsx, for the open chat. |
| `notify` | 0 | 10 | S | No hook. The system’s local notifications; asks the user for permission. Without them, our own bar at the top while the app is open. |
| `gateway.send` | 0 | 1 | S | Not on phones for now. |
| `notice` | 0 | 1 | M | Phones have no such bar. Our own, next to modules/toast/AppToastContainer. |
| `text.dmRow` | 0 | 1 | S | modules/main_tabs_v2/native/tabs/messages/items/channel/MessagesItemChannelContent.tsx, and MessagesItemChannelBase.tsx for VoiceOver. |

## Plugins that work from their normal file

"Android" says whether the same contract is enough there: *different* means the Android host needs its own code for something that iOS solves in another way.

| Plugin | Needs | Better with | On a phone | Android |
| --- | --- | --- | --- | --- |
| AccountPanelServerProfile | `menu.user` `navigate` `gateway.events` | - | No account panel. An entry in your own profile sheet, which needs navigate to open a profile in one server. | same |
| AddAttachments | `menu.message` `files.pick` `rest` `fetch` `toast` `gateway.events` | `notify` | Same as on desktop. | same |
| AnonymiseFileNames | `http.request` | - | Same as on desktop. | same |
| BetterFormatting | `message.send` `slot.chatbar` `composer.text` `menu.element` `toast` `clipboard` `gateway.events` | - | The right click on its button becomes a long press. | same |
| BetterRoleContext | `menu.role` `clipboard` `modal` `gateway.events` | - | Long press on a role in a profile. | same |
| BetterSearch | `http.url` | - | Same as on desktop. | same |
| BiggerStreamPreview | `menu.user` `modal` `rest` `gateway.events` | - | Same as on desktop. | same |
| BlurNSFW | `http.response` `gateway.rewrite` `gateway.inject` `gateway.events` | - | Shown on tap, like a spoiler, instead of on hover. | same |
| ClearURLs | `message.send` `fetch` | - | Same as on desktop. | same |
| CopyEmojiMarkdown | `menu.expression` `clipboard` `toast` | - | Long press on an emoji. | same |
| CopyFileContents | `menu.message` `fetch` `clipboard` `toast` | `notify` | Same as on desktop. | same |
| CopyUserURLs | `menu.user` `clipboard` | - | Same as on desktop. | same |
| CustomCommands | `commands` `rest` `gateway.inject` `settings.component` `modal` `gateway.events` | - | Same as on desktop. | same |
| CustomRPC | `activity.own` `settings.component` | `modal` | Texts, links, buttons, party and time. No pictures: they would need requests to Discord that are closed on phones. | same |
| Dearrow | `fetch` `menu.message` `http.response` `gateway.rewrite` `gateway.inject` `gateway.events` | - | Same as on desktop. | same |
| ExpressionManager | `menu.message` `menu.expression` `rest` `fetch` `modal` `toast` `clipboard` `gateway.events` | - | Same as on desktop. | same |
| ForceOwnerCrown | `text.memberRow` `gateway.events` | - | Same as on desktop. | same |
| FriendInvites | `commands` `rest` `gateway.inject` `gateway.events` | - | Same as on desktop. | same |
| GameActivityToggle | `activity.hide` | - | Only what this phone shows. Phones report little: Spotify, activities in Discord, and games that tell Discord themselves. | same |
| GifProviderSwitcher | `http.request` `http.response` `fetch` `gateway.rewrite` `gateway.events` | - | Its answers come later (docs/host-contract.md). | same |
| GreetStickerPicker | `menu.message` `rest` `toast` `gateway.events` | - | Same as on desktop. | same |
| HideMedia | `menu.message` `http.response` `gateway.rewrite` `gateway.inject` `gateway.events` | `slot.message` | The hover button becomes the menu entry it already has. | same |
| IgnoreActivities | `activity.hide` | - | Only what this phone shows. What a computer shows on the same account is hidden there. | same |
| iLoveSpam | `gateway.rewrite` `http.response` | - | Same as on desktop. | same |
| ImplicitRelationships | `settings.component` `rest` `toast` `navigate` `gateway.events` | - | Same as on desktop. | same |
| JumpToTop | `slot.chatbar` `rest` `navigate` `gateway.events` | - | Same as on desktop. | same |
| KeepCurrentChannel | `navigate` `gateway.events` | - | Same as on desktop. | same |
| MemberCount | `menu.message` `rest` `gateway.events` | - | Same as on desktop. | same |
| MessageClickActions | `message.click` `rest` `gateway.inject` `gateway.events` | - | Double tap to reply or edit. It counts as one with Ctrl held, so “only when shift/ctrl is held” works. Discord uses the double tap for a reaction, so an option decides. Delete needs something else than holding Backspace. | same |
| MessageLatency | `text.messageHeader` `gateway.events` | `image.inline` | Rows can't show icons: the delay is written after the time (“delay of 3 seconds”). | same |
| MessageLinkEmbeds | `slot.message` `rest` `navigate` `gateway.events` | `settings.component` | Same as on desktop. | same |
| MutualGroupDMs | `menu.message` `gateway.events` | - | Same as on desktop. | same |
| NewGuildSettings | `http.response` `rest` `menu.guild` `gateway.events` | - | Same as on desktop. | same |
| NoBlockedMessages | `gateway.rewrite` `http.response` `gateway.events` | `http.url` | Same as on desktop. | same |
| NoProfileThemes | `http.response` `gateway.events` | - | Same as on desktop. | same |
| NoReplyMention | `message.send` `gateway.events` | - | Needs the reply and its mentions from message.send, not only the text. As on desktop it can’t see how you started the reply, so it also overrides the ping switch in the reply bar. | same |
| NoTrack | `http.block` `http.request` | - | Discord’s native crash reporter starts before Cinder and is not covered. | same |
| OnePingPerDM | `gateway.rewrite` `gateway.events` | - | Only while the app is open. Pushes come from Discord’s servers. | same |
| PauseInvitesForever | `menu.message` `rest` `toast` `gateway.events` | `notify` | Same as on desktop. | same |
| PermissionsViewer | `menu.user` `menu.channel` `menu.guild` `modal` `rest` `toast` `clipboard` `gateway.events` | `menu.element` `notify` | Same as on desktop. | same |
| petpet | `commands` `files.pick` `image.decode` `fetch` `rest` `gateway.inject` `gateway.events` | - | Same as on desktop. | same |
| PlatformIndicators | `text.memberRow` `text.messageHeader` `http.response` `redraw` `gateway.events` | `text.dmRow` `image.inline` | On messages the platform is written after the time (“Mobile”). | same |
| PreviewMessage | `slot.chatbar` `composer.text` `commands` `gateway.inject` `gateway.events` | - | Same as on desktop. | same |
| QuickMention | `menu.message` `composer.text` `gateway.events` | - | Same as on desktop. | same |
| ReadAllNotificationsButton | `menu.message` `rest` `toast` `gateway.events` | `notify` | Same as on desktop. | same |
| RelationshipNotifier | `http.request` `toast` `navigate` `gateway.events` | `notify` `notice` | Same as on desktop. | same |
| ReplaceGoogleSearch | `menu.message` `links` | - | Same as on desktop. | same |
| ReplyTimestamp | `text.replyName` | - | Same as on desktop. | same |
| ReverseImageSearch | `menu.message` `links` | - | Same as on desktop. | same |
| ReviewDB | `modal` `fetch` | `menu.user` `menu.guild` `links` `toast` | Reading only. Writing needs a login, whose codes and tokens Cinder doesn’t handle on phones. | same |
| RoleColorEverywhere | `color.user` `gateway.events` | - | Needs the members in Cinder’s stores. Many come with the member list, and a phone may ask Discord for less of it. Check that early; names without a known member stay as they are. | same |
| SendTimestamps | `message.send` | `slot.chatbar` `modal` `composer.text` `clipboard` | Same as on desktop. | same |
| ServerInfo | `menu.guild` `modal` `rest` `navigate` `gateway.events` | - | Same as on desktop. | same |
| ServerListIndicators | `slot.serverList` `gateway.events` | - | Same as on desktop. | same |
| Settings | `slot.settingsFooter` | - | Same as on desktop. | same |
| ShowConnections | `menu.message` `http.response` `rest` `clipboard` `links` `toast` | `notify` | Same as on desktop. | same |
| ShowHiddenThings | `text.messageHeader` `gateway.events` | - | Same as on desktop. | same |
| ShowMeYourName | `text.authorName` `gateway.events` | - | Same as on desktop. | same |
| ShowTimeoutDuration | `menu.message` `gateway.events` | - | Same as on desktop. | same |
| SilentMessageToggle | `slot.chatbar` `message.send` `gateway.events` | - | Same as on desktop. | same |
| SilentTyping | `http.block` | `slot.chatbar` `commands` `gateway.inject` | Same as on desktop. | same |
| SpotifyShareCommands | `commands` `rest` `gateway.events` | `gateway.inject` `toast` | The track is in the activity your account shows. Answers that only you see are toasts until gateway.inject is there. | same |
| TextReplace | `message.send` `settings.component` | - | Same as on desktop. | same |
| Translate | `menu.message` `slot.message` `fetch` `settings.component` `toast` `gateway.events` | `slot.chatbar` `message.send` `modal` | Translating before sending answers later (docs/host-contract.md). | same |
| TypingIndicator | `text.channelRow` `redraw` `image.inline` `gateway.events` | - | Same as on desktop. | same |
| TypingTweaks | `text.typing` `gateway.events` | `color.user` `image.inline` | Same as on desktop. | same |
| Unindent | `message.send` | - | Same as on desktop. | same |
| UnsuppressEmbeds | `menu.message` `rest` `toast` `gateway.events` | - | Same as on desktop. | same |
| UserMessagesPronouns | `text.messageHeader` `http.response` `redraw` `gateway.events` | - | Same as on desktop. | same |
| UserVoiceShow | `menu.message` `gateway.events` | - | Same as on desktop. | same |
| ValidReply | `menu.message` `rest` `gateway.inject` `toast` `gateway.events` | `notify` | Same as on desktop. | same |
| ValidUser | `menu.message` `rest` `gateway.inject` `toast` `gateway.events` | `notify` | Same as on desktop. | same |
| VcNarrator | `speech` `settings.component` `gateway.events` | `gateway.send` | Same as on desktop. | different |
| ViewIcons | `menu.user` `menu.guild` `menu.channel` `modal` `gateway.events` | - | Same as on desktop. | same |
| ViewRaw | `menu.message` `modal` `clipboard` `toast` `gateway.events` | `menu.user` `menu.channel` `menu.guild` `menu.role` | Same as on desktop. | same |
| VoiceDownload | `menu.message` `links` | - | Same as on desktop. | same |
| WhoReacted | `menu.message` `rest` `toast` `gateway.events` | `redraw` `notify` | Same as on desktop. | same |

## Plugins that need a hook of their own

Their work is done in C++ on desktop, inside one Discord view. The phone client needs its own version of that hook, kept in the host.

| Plugin | Hook | Needs | On a phone | Android |
| --- | --- | --- | --- | --- |
| AlwaysTrust | MaskedLinkStore: every domain counts as trusted | `choices` | Only the “leaving Discord” question. Discord’s warning about dangerous files stays, so the second option does nothing on phones. | same |
| BetterGifPicker | The GIF picker: the page it opens on, and what a tap on a GIF does | `choices` | Same as on desktop. | same |
| CallTimer | VoicePanelTitleButton and DockChannelTitle: the time behind the title | `choices` | Behind the title of the voice panel and of the small bar. The time comes from Discord’s connection, so it starts anew after a move to another channel. | same |
| CharacterCounter | ChatInputCharCounter: always shown | `choices` | “123/2000” while there is text. Close to the limit, Discord’s own counter shows what is left. | same |
| DisableCallIdle | CallIdleManager: the timer that ends a call nobody else is in | `choices` | Same as on desktop. Only the timer is stopped; the experiment that Discord reads isn’t touched. | same |
| DontRoundMyTimestamps | moment’s own setting for rounding | `choices` | Same as on desktop. | same |
| FavoriteEmojiFirst | AutocompleteUtils, queryEmojiResults: the emoji list while typing “:” | `choices` | Same as on desktop. | same |
| GifPaste | The GIF picker: the page it opens on, and what a tap on a GIF does | `choices` | Same as on desktop. Only in chats. | same |
| ImageLink | MarkupParsers: keep the link of a picture | `choices` | Same as on desktop. | same |
| MessageLogger | Dispatcher.addInterceptor and ChannelMessages: deleted messages stay in the chat. MessageWithContent: their look, and old versions of edited ones | - | Discord’s side keeps, marks and draws the messages itself, only in memory. No message text goes to the plugins, except the history a tap on “(edited)” opens. | same |
| NoPendingCount | MessageRequestsButton and FriendsScreen: how many requests there are | `choices` | Message requests: the number on their button. Friend requests: the line “3 incoming, 1 outgoing”; phones have no badge for them. | same |
| NoServerEmojis | AutocompleteUtils, queryEmojiResults: the emoji list while typing “:” | `choices` | Same as on desktop. | same |
| NoSystemBadge | PushNotification: the number on the app icon | `choices` | The number on the app icon. One that comes with a push is set by the system, which Cinder can’t stop. | different |
| NotificationVolume | SoundUtils: the volume of Discord’s own sounds | `choices` | Only sounds inside the app while it is open. The system plays those of notifications. | same |
| NoTypingAnimation | Ellipsis: the dots of the typing indicator | `choices` | Same as on desktop. | same |
| OverrideForumDefaults | ForumChannelStore: how a forum opens. Not the channel’s own defaults: Discord’s settings page sends those back | `choices` | Same as on desktop. | same |
| PinDMs | useMessagesData: the order of the private chats, on this device only | `menu.user` `menu.channel` `modal` `gateway.events` | A category’s title is a row of its own. A tap folds the category, a long press opens its menu. Discord’s favorites stay above. | same |
| VolumeBooster | UserProfileVoiceSettings: where the volume sliders end. AudioSettingsPending: what the account gets | `choices` | The account never gets more than 200%. Check on a phone whether the sound engine plays more than that. | same |

## Plugins that have to wait

Changing what this device tells Discord about itself (`gateway.send`) isn’t available on phones for now. Neither are addresses that sign in, list logins or give a token (`signin`), and there are no exceptions for one plugin.

| Plugin | Waits for | On a phone |
| --- | --- | --- |
| BetterSessions | `signin` | Not available: it reads the list of the account’s logins. |
| SpotifyControls | `signin` | Not available for now: it needs a sign-in token for Spotify. |

## Plugins left out of the port

Nothing on phones works around paid features, DRM or Discord’s rollout. These come close to that or cross it.

| Plugin | Why |
| --- | --- |
| ClientTheme | Discord sells custom client themes with Nitro. It is also the largest hook for one plugin. |
| Experiments | Turns on features that Discord has not rolled out to the account. |
| FakeNitro | Stands in for paid features. |
| FakeProfileThemes | Imitates Nitro’s profile themes. |
| SpotifyCrack | Stops Discord from pausing your Spotify in calls. Left out of the port. |

## Plugins that make no sense on a phone

| Plugin | Why |
| --- | --- |
| AlwaysExpandRoles | A profile on a phone always shows all roles. |
| AutoDNDWhilePlaying | Phones don’t detect running games. |
| BetterUploadButton | The “+” on phones already opens the picker with one tap. |
| CustomIdle | Phones have no idle timer. Leaving the app is what counts. |
| FullSearchContext | A long press in search results should already open the full message sheet. Check it once on a phone. |
| LoadingQuotes | Phones have no loading screen with quotes. |
| NoF1 | There is no F1 key. |
| NoMaskedUrlPaste | Discord’s React Native client doesn’t turn a pasted link and selected text into a masked link. |
| OpenInApp | Discord on iPhones already opens a link in its own app when that is installed, and uses the browser only if not. |
| PictureInPicture | It turns on Phoenix's floating player on Windows. Phones have the system's picture in picture. |
| QuickReply | Made of keyboard shortcuts. Phones already reply and edit with a swipe. |
| ShikiCodeblocks | On phones the native side picks the colours, and only for accounts in Discord’s experiment for coloured code. Experiments are off limits. |
| ShowAllMessageButtons | Phones have no hover bar. The message sheet always shows everything. |
| ShowHiddenChannels | It changes the permissions that Discord gets from its servers. On phones nothing of Cinder's touches those. |
| Updater | An app on a phone can’t replace itself. Cinder’s screen shows the version. |
| VoiceMessages | Phones record voice messages themselves. |
| XSOverlay | Sends notifications to a VR overlay on the same PC. |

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
| MessageLogger | Keeps messages, turns deletes into marked edits, stores the history, colours the marks. | No. On phones the same work is JavaScript on Discord’s side, so that message texts stay there. |
| NoMaskedUrlPaste | Answers “not a link” when pasting over a selection. | Not needed on phones. |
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
