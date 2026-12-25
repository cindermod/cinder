# Cinder on Linux: what works

What a user sees on Linux x86-64, feature by feature and plugin by plugin, and how it compares with Windows. Looked at
on 2026-12-24 in Discord's own Linux client, 2.0.102170 and 2.0.101989, with Cinder on the [live rig](../runtime/test/live/README.md):
a made-up account and server on the same machine, X11, drawn by the CPU, no sound, no tray, no desktop (only a window
manager, zenity and dunst). Nothing here was
seen with a real account, and answers of other sites (YouTube titles, Spotify, reviews, translations) were made up too.

- **works**: seen working, in a picture, a log or in what the made-up server got.
- **partly**: something is missing, or only a part of it was seen; the row says which.
- **off, says so**: does nothing on Linux, and its settings say that.
- **not testable here**: needs something this setup lacks. It may work.

"Same" means the same code and the same limits as on Windows, not that both were compared side by side. The Windows side
is what [PROGRESS.md](../PROGRESS.md) and [plugin-status.md](plugin-status.md) say; no Windows client ran for this.

## In short

Of 136 bundled plugins: 112 work, 15 work partly, 1 is off and says so, 8 can't be tested here. None is known to be
broken.

- **Less than Windows**: NoSystemBadge, oneko, TypingTweaks; also Ctrl+Shift+F10.
- **More than Windows 2.0.101989**: plugin items in the emoji picker's menu
  (CopyEmojiMarkdown, ExpressionManager).
- **Needs a program**: zenity or kdialog to pick files, xdg-open for links, notify-send for notifications, speech-dispatcher
  for VcNarrator. `cinder --doctor` names what is missing.

## Cinder itself

| Feature | On Linux | Seen | On | Against Windows |
|---|---|---|---|---|
| Start, login, restart, Ctrl+Q | works | 76 starts without a crash | both | Same |
| Wayland | partly | starts, settings, copying text, 6 minutes of use. Not every plugin. In an idle window a plugin's change can wait for the next mouse move | both | Has no counterpart |
| Settings pages, plugin search, a plugin's own settings | works | - | both | Same |
| Privacy and security notes of plugins | works | on the plugin cards | 2.0.101989 | Same |
| Your own plugins (`userplugins`) | works | a new file is asked about first; each has a card, also one that is off or doesn't load | 2.0.101989 | Same |
| Backup and restore | works | settings saved to a file and read back, with zenity | both | Same |
| Themes (.json, .css) | works | colours of the whole client, switched while it runs | both | Same |
| Toasts, the bar across the top, dialogs | works | - | both | Same. Toasts don't show on Windows 2.0.101652 |
| Desktop notifications | works | with notify-send and dunst. Other desktops not tried | both | Same |
| Plugin items in menus | works | messages, search results, people, profiles, channels, group chats, servers, roles, the emoji picker | both | **Better** in one place: nothing in the emoji picker's menu on Windows 2.0.101989 |
| Menus that plugins open | works | - | both | Same |
| Buttons next to the message box, elements under and above messages | works | - | both | Same. Above messages was not checked on Windows |
| Icons after names (messages, member list, DMs) | works | several plugins' icons fit on one row, and one in a list says what it is when the mouse rests on it (in DMs Discord's own box with the person's name can cover that) | both | Same code. The text on hover was not checked on Windows |
| Channel rows for plugins | works | names and icons on text, voice and forum channels, threads and posts; clicks on text and voice channels, also stopped by a plugin. Discord keeps a text row as it is until something of the channel changes | both | Same |
| Slash commands | works | typed in full and sent; Discord's list doesn't show them | both | Same |
| Plugin keys | works | on X11. Not tried on Wayland | both | Same. Ctrl+Shift+F10 only on Windows |
| Files picked by a plugin | works | with zenity (kdialog not tried); without either the plugin says so | both | Windows has its own dialog |
| Replacing Discord's own icons (`@api/Assets`) | works | another of Discord's icons, and a drawing of the plugin's own, in the channel list and in mentions. The dots that show who is online are shapes, not files | both | Same code |
| Sentences on the loading screen | works | from the first frame on | both | Same code. Not checked on Windows |
| Sounds, speech, tray | not testable here | no sound card, no tray | - | Written for both |
| Updates | works | with a made-up release, signed with a key of its own: `install.sh`, then the Updater page: "available" and what is new, Update now, "ready", and after the next start "Cinder updated". Restart closed Discord; that it starts again was not seen, as the rig ends with it. There is no real release yet | 2.0.102170 | Both check every 6 hours and ask, on Linux when Discord starts. Installed from a checkout: `cinder --update` |
| Plugins of your own | works | `cinder-plugin new` and `dev` in a folder outside the repo: the question before it runs first, then the new version at each save | 2.0.102170 | Same code |
| `cinder --doctor` | works | names the helpers that are missing (zenity, xdg-open) | any | Windows has its own |

## Plugins

| Plugin | On Linux | Seen | On | Against Windows |
|---|---|---|---|---|
| AccountPanelServerProfile | works | the menu and the profile it opens | both | Same. On Windows 2.0.101989 the profile it opens was not checked |
| AddAttachments | works | a picture chosen in zenity was added to a sent message | both | Same |
| AlwaysExpandRoles | works | the roles are open | 2.0.101989 | Same |
| AlwaysTrust | works | links and a file link open without the question | both | Same |
| AnonymiseFileNames | works | `image.png` was sent as `hh0bw4p.png` | 2.0.102170 | Same |
| AutoDNDWhilePlaying | not testable here | needs a game that Discord detects | - | Not checked on Windows either |
| BetterFormatting | works | the text is changed as it is sent | 2.0.102170 | Same |
| BetterGifPicker | works | opens on Favorites, with and without any | both | Same code. Not checked on Windows |
| BetterRoleContext | partly | Copy Role Color; the members window opens and says it couldn't load (the made-up server has no such answer) | both | Same |
| BetterSearch | works | `slop` and `includeNsfw` in the search request | 2.0.102170 | Same code. Not checked on Windows |
| BetterSessions | partly | a notification for a new session. No renaming, no exact times | both | Same |
| BetterUploadButton | works | a click opens Discord's file dialog, and the picture was sent; right click opens the menu | both | Same |
| BiggerStreamPreview | works | opens in Discord's image window | both | Same |
| BlockKeywords | works | a message with a blocked word is not there | 2.0.102170 | Same code. Not checked on Windows |
| BlurNSFW | works | a picture in an age-gated channel is a spoiler | 2.0.102170 | Same code. Not checked on Windows |
| CallTimer | works | the time in the voice panel | both | Same |
| CharacterCounter | works | the count in the message box | both | Same |
| ClearURLs | works | tracking parts are gone from a sent link | 2.0.102170 | Same |
| ClientTheme | works | the whole client is tinted | 2.0.102170 | Same |
| CopyEmojiMarkdown | works | the item in the emoji picker for messages and for reactions; the pasted text is the emoji | both | Better: on Windows 2.0.101989 plugins get no items in that menu |
| CopyFileContents | works | the text of a file was copied | 2.0.102170 | Same |
| CopyUserMention | works | copied | 2.0.102170 | Same |
| CopyUserURLs | works | copied | 2.0.102170 | Same |
| CustomCommands | works | a tag was made and sent | 2.0.102170 | Same |
| CustomIdle | works | idle after 1 minute | 2.0.102170 | Same code. Not checked on Windows |
| CustomRPC | works | the activity goes out with the next status change | 2.0.102170 | Same |
| Dearrow | works | a made-up title and picture (its server was not asked) | 2.0.102170 | Same |
| DisableCallIdle | works | still in the call after 3.5 minutes; without it Discord leaves after 3 | 2.0.102170 | Same code. Not checked on Windows |
| DontRoundMyTimestamps | works | the times are rounded down | 2.0.101989 | Same |
| EditUsers | works | another name above messages | 2.0.102170 | Same code. Not checked on Windows |
| Experiments | works | Discord's own developer buttons appear | 2.0.102170 | Same |
| ExpressionManager | partly | Edit and Delete in the emoji picker (the dialog opens), the clone items on a message; no upload seen | both | Better in the emoji picker: on Windows 2.0.101989 plugins get no items in that menu |
| FakeNitro | works | an account without Nitro sent an emoji as a picture | both | Same |
| FakeProfileThemes | partly | a profile in the colours hidden in its bio; the settings page. No section in the profile editor | both | Same code. Not checked on Windows |
| FavoriteEmojiFirst | works | favourites first after `:` | 2.0.102170 | Same |
| ForceOwnerCrown | works | the crown is there | both | Same |
| FriendInvites | works | `/view friend invites` answers | 2.0.102170 | Same code. Not checked on Windows |
| FullSearchContext | works | Copy Text and the plugins' items on a search result | 2.0.102170 | Same |
| GameActivityToggle | not testable here | needs a game that Discord detects | - | Same |
| GifPaste | works | the link goes into the message box | both | Same code. Not checked on Windows |
| GifProviderSwitcher | works | the picker shows the other provider's GIFs (made-up answers) | 2.0.102170 | Same |
| GreetStickerPicker | works | the menu; the greeting is asked for | 2.0.102170 | Same code. Not checked on Windows |
| HideMedia | works | Hide Media and Show Media | 2.0.102170 | Same code. Not checked on Windows |
| IgnoreActivities | not testable here | needs a game that Discord detects | - | Same |
| iLoveSpam | works | a spammer's messages show | 2.0.102170 | Same |
| ImageFilename | works | the name under the picture | 2.0.102170 | Same code. Not checked on Windows |
| ImageLink | works | the link stays above its picture, in replies too | both | Same |
| ImplicitRelationships | partly | the list in its settings, which was empty and said so | 2.0.102170 | Not checked on Windows either |
| InRole | works | "View Members in ..." in the menu of a message that names a role, and the window with the members | 2.0.102170 | Same code. Not checked on Windows |
| IrcColors | works | names above messages have their colours | both | Same |
| JumpToTop | works | opens the first message | 2.0.102170 | Same |
| KeepCurrentChannel | works | the channel is open again after a restart | 2.0.102170 | Same |
| KeywordNotify | works | the message is marked, counted and announced | 2.0.102170 | Same code. Not checked on Windows |
| LoadingQuotes | works | its sentences under "Did you know" while Discord connects | both | Same code. Not checked on Windows |
| MemberCount | works | the numbers | both | Same |
| MessageClickActions | works | double-click to edit or reply, Backspace+click to delete | 2.0.102170 | Same |
| MessageLatency | works | the icon after the time | 2.0.102170 | Same |
| MessageLinkEmbeds | works | the card under the message | 2.0.102170 | Same |
| MessageLogger | works | deleted messages in red and their pictures in grey (2.0.102170), edits above the text (both). A deleted GIF that moves keeps its colours | both | Same. Above the text was not checked on Windows |
| MusicRichPresence | works | a made-up song from ListenBrainz goes out with the next status change | 2.0.102170 | Same code. Not checked on Windows |
| MutualGroupDMs | works | the list | 2.0.102170 | Same |
| NewGuildSettings | works | the settings are asked for from the server's menu | 2.0.102170 | Same |
| NoBlockedMessages | works | a blocked person's messages are not there | 2.0.102170 | Same |
| NoF1 | works | F1 opens Discord's help without it, nothing with it | 2.0.102170 | Same |
| NoMaskedUrlPaste | works | a pasted link replaces the selected text | both | Same code. Not checked on Windows |
| NoPendingCount | works | no number on the Friends row | 2.0.102170 | Same code. Not checked on Windows |
| NoProfileThemes | works | a Nitro profile without its colours | both | Same code. Not checked on Windows |
| NoReplyMention | works | replies start with the mention off | 2.0.102170 | Same |
| NoServerEmojis | works | server emoji are left out after `:` | 2.0.102170 | Same code. Not checked on Windows |
| NoSystemBadge | not testable here | there is no tray here | - | Less: on Linux only the tray, on Windows the taskbar button too |
| NotificationVolume | not testable here | the volumes Discord gets were right; there is no sound here | 2.0.102170 | Same code. Not listened to on Windows either |
| NoTrack | works | Discord's analytics go out empty (`events: []`) | 2.0.102170 | Same |
| NoTypingAnimation | works | the dots stand still | 2.0.102170 | Same code. Not checked on Windows |
| NoUnblockToJump | works | a reply to a blocked person's message jumps to it | 2.0.102170 | Same code. Not checked on Windows |
| oneko | off, says so | - | - | **Only on Windows** |
| OnePingPerDM | works | later messages of a chat come as silent ones; the sound itself was not heard | 2.0.102170 | Same |
| OpenInApp | works | a Spotify link is handed to the app | 2.0.102170 | Same |
| OverrideForumDefaults | works | both defaults | 2.0.102170 | Same code. Not checked on Windows |
| PauseInvitesForever | works | after its question, invites are paused | both | Same |
| PermissionsViewer | works | the window | 2.0.102170 | Same |
| petpet | works | `/petpet` with a user sent the GIF | 2.0.102170 | Same |
| PictureInPicture | works | a video goes on in the floating card | 2.0.102170 | Same code. Not checked on Windows |
| PinDMs | partly | pinning, the order, Add Category. Category headers are not drawn | 2.0.102170 | Same |
| PlatformIndicators | works | icons in messages, the member list and DMs, badges on profiles; the platform's name when the mouse rests on an icon | both; in DMs on 2.0.102170 | Same code. The name on hover in lists was not checked on Windows |
| PreviewMessage | partly | the preview; no attachments in it | 2.0.102170 | Same |
| QuickMention | works | the mention is put in the message box | 2.0.102170 | Same |
| QuickReply | works | reply and edit by keys on X11; Wayland not tried | 2.0.102170 | Same |
| ReadAllNotificationsButton | works | everything is marked as read | 2.0.102170 | Same |
| RelationshipNotifier | works | "You were removed from the server ..."; a lost friend was not seen | 2.0.102170 | Same |
| ReplaceGoogleSearch | works | the chosen search page opens | 2.0.102170 | Same |
| ReplyTimestamp | works | the time on the reply line | both | Same |
| RevealAllSpoilers | works | Ctrl+click and the menu item | both | Same |
| ReverseImageSearch | works | the chosen page opens | 2.0.102170 | Same |
| ReviewDB | partly | the window with made-up reviews; logging in and writing need the real site | 2.0.102170 | Same |
| RoleColorEverywhere | works | voice list, mentions, role headers | both | Same |
| SecretRingToneEnabler | not testable here | the secret ring was picked; there is no sound here | 2.0.102170 | Same code. Not checked on Windows |
| SendTimestamps | works | the shortcut and the window | 2.0.102170 | Same |
| ServerInfo | works | the window | 2.0.102170 | Same |
| ServerListIndicators | works | the number of friends online, and it changes | 2.0.102170 | Same |
| Settings | works | the Cinder, Plugins and Themes pages, the search, the version line | both | Same. Ctrl+Shift+F10 opens them on Windows only |
| ShikiCodeblocks | works | the chosen theme's colours in every Discord theme | 2.0.102170 | Same colours. No language icons on either |
| ShowAllMessageButtons | works | all buttons | both | Same |
| ShowConnections | works | the connections on a profile | 2.0.102170 | Same |
| ShowHiddenChannels | works | hidden text, voice, forum and announcement channels in the list with a lock, and the lock window | 2.0.102170 | Same: Discord's lock icon on channels, a 🔒 on categories |
| ShowHiddenThings | partly | the clock of somebody else's timeout, "Invites Paused" in the server's menu. No mod view | both | Same. The menu row was not checked on Windows |
| ShowMeYourName | works | the names above messages | both | Same |
| ShowTimeoutDuration | works | the time left in the message menu | 2.0.102170 | Same |
| SilentMessageToggle | works | the button; the message is sent as silent | 2.0.102170 | Same |
| SilentTyping | works | the typing request is stopped | 2.0.102170 | Same |
| SpotifyControls | partly | the player as a card in the account panel, its menus, with a made-up song. Never with the real Spotify | both | Same code since 2.0.101989. Older Windows builds: checked with real playback |
| SpotifyCrack | not testable here | needs Spotify playing and a voice call with sound | - | Same |
| SpotifyShareCommands | works | `/track` sends the made-up song | both | Same |
| StickerPaste | works | the sticker goes into the message box | both | Same code. Not checked on Windows |
| TextReplace | works | "brb" was sent as "be right back" | 2.0.102170 | Same |
| ToneIndicators | works | what the tone means, in a line under the message | 2.0.102170 | Same code. Not checked on Windows |
| Translate | works | a made-up translation under the message | 2.0.102170 | Same |
| TypingIndicator | partly | dots and the picture on a voice channel's row. Text channels mostly miss it | 2.0.102170 | Same |
| TypingTweaks | partly | colours, pictures and the text for several people. No colours inside that text | both | Less: Windows colours those names too (not checked there) |
| Unindent | works | the code is moved left | 2.0.102170 | Same |
| UnitConverter | works | Convert Units in the menu, then the converted line | 2.0.102170 | Same code. Not checked on Windows |
| UnsuppressEmbeds | works | both ways | both | Same |
| Updater | partly | its page with the version. No release exists to update to | 2.0.102170 | Same for a release: it asks, or updates by itself. Installed from a checkout: `cinder --update` |
| UpsideDownText | works | sent upside down | 2.0.102170 | Same code. Not checked on Windows |
| UserMessagesPronouns | works | after the time | 2.0.102170 | Same code. Not checked on Windows |
| UserVoiceShow | works | the icon in the member list and DMs | both | Same |
| ValidReply | works | Load Replied Message puts the reply line back | 2.0.102170 | Same |
| ValidUser | works | "Fix Unknown Mentions" on a message: the mention gets its name | both | Same |
| VcNarrator | not testable here | the text reached speech-dispatcher; there is no sound here. Without one its settings say so | both | Other voices: speech-dispatcher, on Windows SAPI. Not listened to on either |
| ViewIcons | works | a person's and a server's picture | 2.0.102170 | Same code. Not checked on Windows |
| ViewRaw | works | the window | 2.0.102170 | Same |
| VoiceChatDoubleClick | works | the second click joins | 2.0.102170 | Same |
| VoiceDownload | works | the file's address opens | both | Same |
| VoiceMessages | works | an Ogg file chosen in zenity was sent as a voice message, with its waveform and length; a file of another kind is refused. Without a dialog program it says that it needs one | both | Same |
| VolumeBooster | partly | the slider goes to 308 %; there is no sound here | 2.0.102170 | Same |
| WhoReacted | works | the pictures next to a reaction | 2.0.102170 | Same |
| XSOverlay | partly | a packet over UDP; WebSocket not tried | 2.0.102170 | Same code. Not checked on Windows |
