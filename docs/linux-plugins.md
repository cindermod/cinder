# Plugins on Linux

What each of Cinder's plugins can do on Linux. The app says the same: a plugin that can do nothing yet has no switch, and
its card says why; one that works in part says what is missing on its page. `cinder --status` names them too. A plugin
that you had switched on stays chosen, and starts by itself once its part is there.

This page says what Cinder can do for each plugin, not that somebody tried each one: see [PROGRESS.md](../PROGRESS.md) for
that. What the app says comes from the Discord that runs, so a new version of Discord can take more away.

**53** have all they need, **37** work in part, **47** can't do anything yet.

## Can't do anything yet

| Plugin | What is missing |
|---|---|
| AlwaysExpandRoles | Cinder can't change this part of Discord |
| AlwaysTrust | Cinder can't change this part of Discord |
| BetterGifPicker | Cinder can't change this part of Discord |
| BetterUploadButton | Cinder can't change this part of Discord |
| CharacterCounter | Cinder can't change this part of Discord |
| CustomCommands | Run plugin slash commands when you submit them |
| DisableCallIdle | Cinder can't change this part of Discord |
| DontRoundMyTimestamps | Cinder can't change this part of Discord |
| FavoriteEmojiFirst | Cinder can't change this part of Discord |
| ForceOwnerCrown | Text after a name in the member list, and the owner’s crown |
| FriendInvites | Run plugin slash commands when you submit them |
| GifPaste | Cinder can't change this part of Discord |
| ImageLink | Cinder can't change this part of Discord |
| IrcColors | The colour of the author’s name on a message |
| LoadingQuotes | The sentences on the loading screen |
| MessageLatency | Text and icons after the time of a message |
| MoreQuickReactions | Cinder can't change this part of Discord |
| NoF1 | Keyboard shortcuts |
| NoMaskedUrlPaste | Cinder can't change this part of Discord |
| NoPendingCount | Cinder can't change this part of Discord |
| NoServerEmojis | Cinder can't change this part of Discord |
| NoSystemBadge | Cinder can't change this part of Discord |
| NotificationVolume | Cinder can't change this part of Discord |
| NoTypingAnimation | Cinder can't change this part of Discord |
| NoUnblockToJump | Cinder can't change this part of Discord |
| oneko | Cinder can't change this part of Discord |
| OpenInApp | See, change or stop a link Discord is about to open |
| OverrideForumDefaults | Cinder can't change this part of Discord |
| petpet | Run plugin slash commands when you submit them |
| PictureInPicture | Cinder can't change this part of Discord |
| PinDMs | Cinder can't change this part of Discord |
| PlatformIndicators | Text and icons after the time of a message; text after a name in the member list, and the owner’s crown; text after a name in the list of private chats |
| PreviewMessage | Read, add to and replace the text in the message box |
| QuickReply | Keyboard shortcuts |
| ReplyTimestamp | The name in the line above a reply, of the message it answers |
| RevealAllSpoilers | Show the spoilers in a message’s text as opened |
| SecretRingToneEnabler | Cinder can't change this part of Discord |
| ShowAllMessageButtons | Cinder can't change this part of Discord |
| ShowMeYourName | The author’s name on a message; the name in the line above a reply, of the message it answers |
| SpotifyControls | Elements above the account panel |
| SpotifyCrack | Cinder can't change this part of Discord |
| SpotifyShareCommands | Run plugin slash commands when you submit them |
| StickerPaste | Put a sticker picked in the sticker picker into the message box instead of sending it |
| TypingIndicator | The name of a channel in a server’s list |
| UserMessagesPronouns | Text and icons after the time of a message |
| VoiceChatDoubleClick | A click on a channel in a server’s channel list, which a plugin can take over |
| VoiceMessages | Run plugin slash commands when you submit them |

## Work in part

| Plugin | What is missing |
|---|---|
| AccountPanelServerProfile | Elements above the account panel |
| AddAttachments | Buttons in the bar over a message under the mouse |
| BetterFormatting | Read, add to and replace the text in the message box; a menu that a plugin’s own element opens |
| BetterRoleContext | Pictures in what Cinder shows: avatars, icons and previews |
| BiggerStreamPreview | Pictures in what Cinder shows: avatars, icons and previews |
| CallTimer | What it changes inside Discord |
| CustomIdle | What it changes inside Discord |
| CustomRPC | Pictures in what Cinder shows: avatars, icons and previews |
| EditUsers | The author’s name on a message; the name in the line above a reply, of the message it answers; the colour of the author’s name on a message; the colour of a name in the member list |
| ExpressionManager | Pictures in what Cinder shows: avatars, icons and previews |
| FakeNitro | Keep a typed message from being sent; stop a message the user sent before it goes out, the message box kept as it was |
| FakeProfileThemes | Pictures in what Cinder shows: avatars, icons and previews |
| GifProviderSwitcher | Run plugin slash commands when you submit them; pictures in what Cinder shows: avatars, icons and previews |
| HideMedia | Buttons in the bar over a message under the mouse |
| ImplicitRelationships | Pictures in what Cinder shows: avatars, icons and previews |
| InRole | Run plugin slash commands when you submit them |
| JumpToTop | Buttons at the top of a channel |
| MemberCount | Elements above the member list |
| MessageLinkEmbeds | Pictures in what Cinder shows: avatars, icons and previews |
| MessageLogger | Buttons in the bar over a message under the mouse |
| PermissionsViewer | Pictures in what Cinder shows: avatars, icons and previews; a menu that a plugin’s own element opens |
| QuickMention | Buttons in the bar over a message under the mouse; read, add to and replace the text in the message box |
| RelationshipNotifier | The bar across the top, with a button |
| ReviewDB | Pictures in what Cinder shows: avatars, icons and previews; the bar across the top, with a button |
| RoleColorEverywhere | The colour of the author’s name on a message; the colour of names in a voice channel’s list |
| SendTimestamps | Read, add to and replace the text in the message box |
| ServerInfo | Pictures in what Cinder shows: avatars, icons and previews |
| ShowHiddenChannels | The name of a channel in a server’s list; keep a typed message from being sent; pictures in what Cinder shows: avatars, icons and previews |
| ShowHiddenThings | Text and icons after the time of a message |
| SilentTyping | Run plugin slash commands when you submit them |
| Translate | Buttons in the bar over a message under the mouse |
| TypingTweaks | The colour of the author’s name on a message; the text of the typing indicator; what it changes inside Discord; pictures in what Cinder shows: avatars, icons and previews |
| UserVoiceShow | Text after a name in the member list, and the owner’s crown |
| ViewIcons | Pictures in what Cinder shows: avatars, icons and previews |
| ViewRaw | Buttons in the bar over a message under the mouse |
| VolumeBooster | What it changes inside Discord |
| WhoReacted | Pictures in what Cinder shows: avatars, icons and previews |

- **BetterFormatting** has no button in the chat bar: all it does is open a menu, and Linux's map doesn't have the function for that yet (`context_menu_open`). Text between the wrappers (`^^like this^^`) is changed when you send it.
- **JumpToTop** works: its button is in the chat bar instead.
- JumpToTop and **KeepCurrentChannel** (below) go to a channel through Discord's own link handler, so the regular Discord isn't opened for it.

## Have all they need

AnonymiseFileNames, AutoDNDWhilePlaying, BetterSearch, BetterSessions, BlockKeywords, BlurNSFW, ClearURLs, ClientTheme, CopyEmojiMarkdown, CopyFileContents, CopyUserMention, CopyUserURLs, Dearrow, Experiments, FullSearchContext, GameActivityToggle, GreetStickerPicker, IgnoreActivities, iLoveSpam, ImageFilename, KeepCurrentChannel, KeywordNotify, MessageClickActions, MusicRichPresence, MutualGroupDMs, NewGuildSettings, NoBlockedMessages, NoProfileThemes, NoReplyMention, NoTrack, OnePingPerDM, PauseInvitesForever, ReadAllNotificationsButton, ReplaceGoogleSearch, ReverseImageSearch, ServerListIndicators, Settings, ShikiCodeblocks, ShowConnections, ShowTimeoutDuration, SilentMessageToggle, TextReplace, ToneIndicators, Unindent, UnitConverter, UnsuppressEmbeds, Updater, UpsideDownText, ValidReply, ValidUser, VcNarrator, VoiceDownload, XSOverlay.

## For developers

This page is written from the code by `node runtime/test/linux_features_test.mjs --doc 2> docs/linux-plugins.md`. The same
test checks that it is up to date.
