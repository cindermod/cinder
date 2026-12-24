# Plugins on Linux

What each of Cinder's plugins can do on Linux. The app says the same: a plugin that can do nothing yet has no switch, and
its card says why; one that works in part says what is missing on its page. `cinder --status` names them too. A plugin
that you had switched on stays chosen, and starts by itself once its part is there.

This page is written from the code by `node runtime/test/linux_features_test.mjs --doc 2> docs/linux-plugins.md`, and
the same test keeps it true. It says what Cinder has the way in for, not that somebody tried each plugin: see
[PROGRESS.md](../PROGRESS.md) for that. What the app says comes from the Discord that runs, so a new version of Discord
can take more away.

**63** have all they need, **27** work in part, **46** can't do anything yet.

## Can't do anything yet

| Plugin | What is missing |
|---|---|
| AlwaysExpandRoles | Cinder can't make its change inside Discord there |
| AlwaysTrust | Cinder can't make its change inside Discord there |
| BetterGifPicker | Cinder can't make its change inside Discord there |
| BetterUploadButton | Cinder can't make its change inside Discord there |
| CharacterCounter | Cinder can't make its change inside Discord there |
| CustomCommands | Slash commands: run them when sent, and list them while typing |
| DisableCallIdle | Cinder can't make its change inside Discord there |
| DontRoundMyTimestamps | Cinder can't make its change inside Discord there |
| FavoriteEmojiFirst | Cinder can't make its change inside Discord there |
| ForceOwnerCrown | Text after a name in the member list, and the owner’s crown |
| FriendInvites | Slash commands: run them when sent, and list them while typing |
| GifPaste | Cinder can't make its change inside Discord there |
| ImageLink | Cinder can't make its change inside Discord there |
| IrcColors | The colour of the author’s name on a message |
| LoadingQuotes | The sentences on the loading screen |
| MessageLatency | Text and icons after the time of a message |
| NoF1 | See, change or stop a link Discord is about to open |
| NoMaskedUrlPaste | Cinder can't make its change inside Discord there |
| NoPendingCount | Cinder can't make its change inside Discord there |
| NoServerEmojis | Cinder can't make its change inside Discord there |
| NoSystemBadge | Cinder can't make its change inside Discord there |
| NotificationVolume | Cinder can't make its change inside Discord there |
| NoTypingAnimation | Cinder can't make its change inside Discord there |
| NoUnblockToJump | Cinder can't make its change inside Discord there |
| oneko | Cinder can't make its change inside Discord there |
| OpenInApp | See, change or stop a link Discord is about to open |
| OverrideForumDefaults | Cinder can't make its change inside Discord there |
| petpet | Slash commands: run them when sent, and list them while typing |
| PictureInPicture | Cinder can't make its change inside Discord there |
| PinDMs | Cinder can't make its change inside Discord there |
| PlatformIndicators | Text and icons after the time of a message; text after a name in the member list, and the owner’s crown; text after a name in the list of private chats |
| PreviewMessage | Read, add to and replace the text in the message box |
| QuickReply | Keyboard shortcuts |
| ReplyTimestamp | The name in the line above a reply, of the message it answers |
| RevealAllSpoilers | Show the spoilers in a message’s text as opened |
| SecretRingToneEnabler | Cinder can't make its change inside Discord there |
| ShowAllMessageButtons | Cinder can't make its change inside Discord there |
| ShowMeYourName | The author’s name on a message |
| SpotifyControls | Elements above the account panel |
| SpotifyCrack | Cinder can't make its change inside Discord there |
| SpotifyShareCommands | Slash commands: run them when sent, and list them while typing |
| StickerPaste | Put a sticker picked in the sticker picker into the message box instead of sending it |
| TypingIndicator | The name of a channel in a server’s list |
| UserMessagesPronouns | Text and icons after the time of a message |
| VoiceChatDoubleClick | A click on a channel in a server’s channel list, which a plugin can take over |
| VoiceMessages | Slash commands: run them when sent, and list them while typing |

## Work in part

| Plugin | What is missing |
|---|---|
| AccountPanelServerProfile | Elements above the account panel |
| BetterFormatting | Read, add to and replace the text in the message box; a menu that a plugin’s own element opens |
| BetterRoleContext | Pictures in what Cinder shows: avatars, icons and previews |
| CallTimer | What it changes inside Discord |
| CustomIdle | What it changes inside Discord |
| CustomRPC | Pictures in what Cinder shows: avatars, icons and previews |
| EditUsers | The author’s name on a message; the name in the line above a reply, of the message it answers |
| ExpressionManager | Pictures in what Cinder shows: avatars, icons and previews |
| FakeNitro | Keep a typed message from being sent; stop a message the user sent before it goes out, the message box kept as it was |
| FakeProfileThemes | Pictures in what Cinder shows: avatars, icons and previews |
| GifProviderSwitcher | Slash commands: run them when sent, and list them while typing; pictures in what Cinder shows: avatars, icons and previews |
| ImplicitRelationships | Pictures in what Cinder shows: avatars, icons and previews |
| InRole | Slash commands: run them when sent, and list them while typing |
| MessageLinkEmbeds | Pictures in what Cinder shows: avatars, icons and previews |
| PermissionsViewer | Pictures in what Cinder shows: avatars, icons and previews; a menu that a plugin’s own element opens |
| QuickMention | Read, add to and replace the text in the message box |
| RelationshipNotifier | The bar across the top, with a button |
| ReviewDB | Pictures in what Cinder shows: avatars, icons and previews; the bar across the top, with a button |
| RoleColorEverywhere | The colour of the author’s name on a message; the colour of names in a voice channel’s list |
| SendTimestamps | Read, add to and replace the text in the message box |
| ServerInfo | Pictures in what Cinder shows: avatars, icons and previews |
| ShowHiddenChannels | The name of a channel in a server’s list; keep a typed message from being sent |
| ShowHiddenThings | Text and icons after the time of a message |
| SilentTyping | Slash commands: run them when sent, and list them while typing |
| TypingTweaks | The colour of the author’s name on a message; the text of the typing indicator; what it changes inside Discord; pictures in what Cinder shows: avatars, icons and previews |
| UserVoiceShow | Text after a name in the member list, and the owner’s crown |
| VolumeBooster | What it changes inside Discord |

## Have all they need

AddAttachments, AnonymiseFileNames, AutoDNDWhilePlaying, BetterSearch, BetterSessions, BiggerStreamPreview, BlockKeywords, BlurNSFW, ClearURLs, ClientTheme, CopyEmojiMarkdown, CopyFileContents, CopyUserMention, CopyUserURLs, Dearrow, Experiments, FullSearchContext, GameActivityToggle, GreetStickerPicker, HideMedia, IgnoreActivities, iLoveSpam, ImageFilename, JumpToTop, KeepCurrentChannel, KeywordNotify, MemberCount, MessageClickActions, MessageLogger, MusicRichPresence, MutualGroupDMs, NewGuildSettings, NoBlockedMessages, NoProfileThemes, NoReplyMention, NoTrack, OnePingPerDM, PauseInvitesForever, ReadAllNotificationsButton, ReplaceGoogleSearch, ReverseImageSearch, ServerListIndicators, Settings, ShikiCodeblocks, ShowConnections, ShowTimeoutDuration, SilentMessageToggle, TextReplace, ToneIndicators, Translate, Unindent, UnitConverter, UnsuppressEmbeds, Updater, UpsideDownText, ValidReply, ValidUser, VcNarrator, ViewIcons, ViewRaw, VoiceDownload, WhoReacted, XSOverlay.
