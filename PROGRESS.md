# Cinder progress

Where Cinder (a Vencord-style mod for Discord's native "Phoenix" client) stands, plugin by plugin and part by part.

Last updated: 2026-12-18

## Legend

| Emoji | Meaning |
|:-:|---|
| ✅ | Done and ported: a Cinder plugin or feature that works |
| 🧩 | Core: built into Cinder itself, nothing to turn on (mostly Vencord's API plugins) |
| ⚠️ | Partial: works, but parts are missing (see the note) |
| 🚧 | In progress: an open PR, or someone is working on it |
| ⌛ | Blocked: waits on something not done yet (the note says what) |
| ❌ | Not possible, unreliable, or only in a very annoying way (the note says why) |
| 🏠 | Discord does it itself now, nothing to port |
| 🚫 | Not applicable: React, Electron, web, CSS, webpack or devtools only |
| ➖ | Not done yet, or nobody has looked at it |
| ⭐ | In Inimi's own Vencord setup (`docs/priority-plugins.txt`), so it must work on Cinder |

## Summary

✅ 66 · 🧩 9 · ⚠️ 23 · 🚧 5 · ⌛ 19 · ❌ 26 · 🏠 4 · 🚫 30 · ➖ 14

196 plugins: all 188 that Vencord lists (its `_api` and `_core` ones included), plus 8 from Inimi's list that are not in current Vencord. 105 rows have a ⭐ (the 105 in `priority-plugins.txt`; ExpressionCloner is ExpressionManager's row).

## Plugins

One line per plugin. Statuses are for Windows unless the note says otherwise. The full story for each ⭐ plugin is in [docs/priority-status.md](docs/priority-status.md); what the rest would need is in [docs/vencord-triage.md](docs/vencord-triage.md).

A ❌ marked "Triage:" comes from the triage of 2026-12-14, which called UI-only plugins impossible. Cinder has drawn into Phoenix's UI for many such plugins since (CallTimer, ReplyTimestamp, SpotifyControls), so some of these may be worth a second look.

| Plugin | Status | ⭐ | Notes |
|---|:-:|:-:|---|
| AccountPanelServerProfile | ⚠️ | ⭐ | Right-click the account panel for your server profile; no Prioritize option |
| AddAttachments | ✅ | ⭐ | Message menu item with a file picker (no hover bar or paste) |
| AlwaysAnimate | ❌ |  | Triage: needs a render hook for animation gating |
| AlwaysExpandRoles | ✅ | ⭐ | Profile role lists start expanded, collapse button works |
| AlwaysTrust | ⌛ |  | Needs a hook on Phoenix's link-trust check |
| AnonymiseFileNames | ✅ |  | Renames uploads; no per-file toggle, the default setting decides |
| AutoDNDWhilePlaying | ➖ |  | Triage: portable via outgoing presence; real status change needs more |
| BadgeAPI | ⚠️ | ⭐ | Badges via the profile response; no non-CDN images, components or onClick |
| BetterFolders | ❌ |  | Triage: needs a render hook for a folder sidebar |
| BetterFormatting | ⚠️ | ⭐ | Not in Vencord; BetterFormattingRedux port, no formatting toolbar |
| BetterGifAltText | ❌ |  | Triage: DOM alt text, nothing like it on Phoenix |
| BetterGifPicker | ❌ |  | Triage: needs a GIF picker hook |
| BetterRoleContext | ⚠️ | ⭐ | Copy Role Color, View Role Icon; no Edit Role; needs Developer Mode |
| BetterRoleDot | ❌ |  | Triage: needs a render hook for the role dot |
| BetterSearch | ❌ |  | Triage: needs a search autocomplete hook |
| BetterSessions | ✅ | ⭐ | New-session notifications; no renaming or exact timestamps |
| BetterSettings | ❌ |  | Triage: settings UI changes, needs render hooks |
| BetterSubstitutions | 🚫 | ⭐ | Not in Vencord, Equicord or BetterDiscord; skipped |
| BetterUploadButton | ✅ | ⭐ | Click uploads, right press opens the menu |
| BetterYouTubeEmbeds | 🚫 |  | Electron webview script injection |
| BiggerStreamPreview | ✅ | ⭐ | User menu item; the preview opens in the browser |
| BlurNSFW | 🚧 |  | #52 in review: NSFW attachments become spoilers (no embeds) |
| CallTimer | ⚠️ | ⭐ | Voice panel timer; voice member hover-card timer not ported |
| CharacterCounter | ✅ | ⭐ | Phoenix's composer counter shown as count/max |
| ChatInputButtonAPI | ✅ | ⭐ | `@api/ChatButtons`: buttons left of the gift button, Windows and macOS |
| ClearURLs | ✅ | ⭐ | Ported |
| ClientTheme | ➖ |  | Not started; triage: needs writing Phoenix's custom theme setting |
| ColorSighted | ❌ |  | Triage: render-only status icon shapes |
| CommandsAPI | 🧩 | ⭐ | `@api/Commands`: /commands run on send; not listed in Phoenix's picker |
| ConcatenatedComponentExtractor | 🚫 | ⭐ | Webpack internals |
| ConsoleJanitor | 🚫 |  | JS devtools only |
| ConsoleShortcuts | 🚫 |  | JS devtools only |
| ContextMenuAPI | 🧩 | ⭐ | `@api/ContextMenu`; `openContextMenu` opens a Phoenix menu |
| CopyEmojiMarkdown | ✅ | ⭐ | In the emoji picker's menu |
| CopyFileContents | ✅ | ⭐ | Ported |
| CopyUserURLs | ✅ |  | User menu item; not checked live yet |
| CrashHandler | 🚫 | ⭐ | React crash recovery |
| CustomCommands | ✅ |  | Vencord's tags as slash commands, /tags create dialog; checked live |
| CustomIdle | 🚧 |  | Nathan's AI: never-idle part; the custom timeout needs an idle-timer hook |
| CustomRPC | ⚠️ |  | Activity added to your presence; shows at the next presence update |
| Dearrow | 🚧 |  | #53 in review; open question: do DeArrow thumbnails load |
| Decor | ❌ |  | Triage: external decoration assets; Phoenix draws Discord CDN ones only |
| DevCompanion | 🚫 |  | Vencord dev tooling |
| DirectFileDownload | ➖ |  | Triage: portable via the message menu; Phoenix may download natively |
| DisableCallIdle | ⌛ |  | Needs a hook on Phoenix's call idle timer |
| DisableDeepLinks | 🚫 |  | Web only |
| DontRoundMyTimestamps | ✅ | ⭐ | Native: relative times round down |
| DynamicImageModalAPI | 🚫 | ⭐ | React modals |
| EditUsers | ⌛ |  | Parked: needs native hooks (avatars from URLs, role colour) |
| Experiments | ✅ | ⭐ | Unlocks Phoenix's DevTools sidebar (Ctrl+Shift+I) |
| ExpressionManager | ✅ | ⭐ | Was ExpressionCloner. Clone emoji and stickers through Vencord's dialog (#48, checked live) |
| F8Break | 🚫 |  | JS devtools only |
| FakeNitro | ✅ | ⭐ | Ported |
| FakeProfileThemes | ⚠️ |  | 3y3 themes shown on profiles; no editor section; not checked live |
| FavoriteEmojiFirst | ✅ | ⭐ | Favourites first in the `:` autocomplete |
| FixCodeblockGap | 🏠 | ⭐ | Phoenix leaves no gap under code blocks |
| FixDiscordCss | 🚫 | ⭐ | CSS only |
| FixImagesQuality | ⌛ |  | Needs a hook on Phoenix's media loader |
| FixSpotifyEmbeds | 🚫 | ⭐ | Electron webview audio |
| FixYoutubeEmbeds | 🚫 | ⭐ | Merged into BetterYouTubeEmbeds; Electron webview |
| ForceOwnerCrown | ✅ | ⭐ | Native: crown from the server's owner, even with hoisted admins |
| FriendInvites | ✅ | ⭐ | Vencord's three slash commands; not checked live yet |
| FriendsSince | 🏠 | ⭐ | Stock Discord feature now (removed from Vencord) |
| FullSearchContext | ⚠️ | ⭐ | Plugin menu items on search results; Phoenix's stock items missing |
| FullUserInChatbox | 🏠 | ⭐ | Stock Discord feature now (removed from Vencord) |
| GameActivityToggle | ✅ | ⭐ | Ported |
| GifPaste | ➖ |  | Not started; needs a GIF picker hook, then insertTextIntoChatInputBox |
| GifProviderSwitcher | ➖ |  | Triage: portable by replacing GIF search responses |
| GreetStickerPicker | ❌ |  | Triage: picker UI only |
| HideMedia | 🚧 |  | #49: fix pushed, live re-check pending |
| IgnoreActivities | ✅ |  | Filters outgoing presence; id/name list instead of per-game toggles |
| iLoveSpam | ✅ |  | Clears the spammer flag in new, edited and history messages |
| ImageFilename | ❌ |  | Triage: tooltip UI only |
| ImageLink | ❌ |  | Triage: needs a hook in Phoenix's embed render logic |
| ImageZoom | ❌ |  | Triage: needs an image viewer render hook |
| ImplicitRelationships | ⌛ | ⭐ | Needs a Cinder-drawn Friends list; local relationships don't show |
| IrcColors | ➖ |  | Triage: portable by painting author names |
| JumpToTop | ⌛ |  | Needs a jump-to-message action Cinder can call |
| KeepCurrentChannel | ⌛ |  | Needs a channel navigation action Cinder can call |
| LoadingQuotes | ❌ |  | Triage: loading screen UI |
| MemberCount | ✅ | ⭐ | Ported |
| MemberListDecoratorsAPI | ⚠️ | ⭐ | Text and icons after names in member list and DM rows; no tooltips |
| MentionAvatars | ❌ |  | Triage: render-only |
| MessageAccessoriesAPI | 🧩 | ⭐ | Slot per message row, plus Cinder's above-the-text slot |
| MessageClickActions | ✅ | ⭐ | Double-click edit/reply, Backspace+click delete; not on macOS yet |
| MessageDecorationsAPI | ✅ | ⭐ | Text after the header time; tooltips go in the time's tooltip |
| MessageEventsAPI | 🧩 | ⭐ | `onBeforeMessageSend`; async listeners awaited for up to 5 s |
| MessageLatency | ✅ | ⭐ | Delay as text after the header time; no icon |
| MessageLinkEmbeds | ➖ |  | Not started; fetch the linked message and add an embed |
| MessageLogger | ⚠️ | ⭐ | Deletes and edit history kept; no overlay style or deleted attachments |
| MessagePopoverAPI | 🧩 | ⭐ | Covered by the message context menu (no hover bar buttons) |
| MessageUpdaterAPI | 🧩 | ⭐ | `FluxDispatcher.dispatch` of a MESSAGE_UPDATE |
| MoreQuickReactions | ❌ |  | Triage: hover bar UI |
| MusicRichPresence | ⌛ |  | Needs Cinder to send its own presence updates (gateway op 3), like CustomRPC |
| MutedServersActivityBadge | ❌ |  | Triage: server list render condition |
| MutualGroupDMs | ✅ | ⭐ | Ported |
| NewGuildSettings | ✅ | ⭐ | Ported |
| NoBlockedMessages | ⚠️ |  | Drops live messages; history loaded over HTTP not filtered yet |
| NoDevtoolsWarning | 🚫 | ⭐ | JS devtools only |
| NoF1 | ✅ | ⭐ | Ported |
| NoMaskedUrlPaste | ❌ |  | Triage: composer paste behaviour |
| NoMiddleClickPaste | 🚫 |  | Linux DOM only |
| NoMosaic | ❌ |  | Triage: image layout |
| NoOnboardingDelay | ⌛ | ⭐ | Needs a server with onboarding to test; delay not located |
| NoPendingCount | ⌛ |  | Needs a hook on Phoenix's badge counts |
| NoProfileThemes | ✅ |  | Strips others' Nitro themes from profiles; not checked live yet |
| NoReplyMention | ✅ |  | Decided as the reply is sent; Shift is never seen |
| NormalizeMessageLinks | 🏠 | ⭐ | Equicord plugin; Phoenix already copies discord.com links |
| NoServerEmojis | ❌ |  | Triage: autocomplete UI |
| NoSystemBadge | ⌛ |  | Needs a hook on the taskbar/tray badge |
| NoticesAPI | 🧩 | ⭐ | `@api/Notices` in Phoenix's notice bar |
| NotificationVolume | ⌛ |  | Needs control of Phoenix's sound volume |
| NoTrack | ✅ | ⭐ | Analytics batches blocked (checked live); crash reports off via the patcher |
| NoTypingAnimation | ❌ |  | Triage: render-only |
| NoUnblockToJump | ⌛ | ⭐ | Needs a blocked user's message to test; dialog builder found |
| oneko | ❌ |  | Triage: overlay DOM |
| OnePingPerDM | ✅ |  | Later DM messages marked silent while the DM is unread |
| OpenInApp | ✅ | ⭐ | Ported |
| OverrideForumDefaults | ⌛ |  | Needs a native hook on the forum default getter |
| PauseInvitesForever | ✅ | ⭐ | Ported |
| PermissionFreeWill | ⌛ |  | Needs hooks on the server settings lockout guards |
| PermissionsViewer | ✅ | ⭐ | Modal from user, channel and server menus; no View As Role |
| petpet | ✅ | ⭐ | /petpet sends the GIF; no image attachment option |
| PictureInPicture | ⌛ | ⭐ | Needs video player UI hooks |
| PinDMs | ✅ | ⭐ | Pins and categories; categories have no headers yet |
| PlainFolderIcon | ❌ |  | Triage: render-only |
| PlatformIndicators | ⚠️ | ⭐ | Icons in messages, member list and DMs; no profile badges |
| PreviewMessage | ⚠️ | ⭐ | Chat bar button and /preview; attachments not previewed |
| QuickMention | ➖ |  | Not started; would use insertTextIntoChatInputBox from the message menu |
| QuickReply | ➖ |  | Not started; key hooks (NoF1) and reply/edit (MessageClickActions) exist |
| ReactErrorDecoder | 🚫 | ⭐ | React only |
| ReadAllNotificationsButton | ✅ | ⭐ | Ported |
| RelationshipNotifier | ✅ | ⭐ | Ported |
| ReplaceGoogleSearch | ✅ |  | Searches the whole message text (no text selection on Phoenix) |
| ReplyTimestamp | ✅ | ⭐ | Time on reply previews |
| RevealAllSpoilers | ➖ |  | Not started; needs a Ctrl+click hook on spoilers |
| ReverseImageSearch | ✅ | ⭐ | Ported |
| ReviewDB | 🚧 |  | #54 in review: read-only; writing reviews needs ReviewDB's OAuth |
| RoleColorEverywhere | ⚠️ | ⭐ | Voice list, mentions, role headers; not reactors, polls, message text |
| SecretRingToneEnabler | ⌛ |  | Needs control of Phoenix's sound selection |
| SendTimestamps | ✅ | ⭐ | Text shortcut and picker modal; the date is a text field |
| ServerInfo | ✅ | ⭐ | Vencord's modal with its four tabs |
| ServerListAPI | 🧩 | ⭐ | `@api/ServerList` slots below the Home button |
| ServerListIndicators | ✅ | ⭐ | Ported |
| Settings | 🧩 | ⭐ | Cinder's own settings pages, plus the Cinder version row in the footer |
| ShikiCodeblocks | ⚠️ | ⭐ | Theme colours on Phoenix's tokens; no light themes or language icons |
| ShowAllMessageButtons | ✅ | ⭐ | Hover bar always has the Shift extras |
| ShowConnections | ✅ | ⭐ | Ported |
| ShowHiddenChannels | ✅ | ⭐ | Local overwrites; no lock screen, changes show after a restart |
| ShowHiddenThings | ⚠️ | ⭐ | Timeouts only; invites-paused tooltip and mod view need UI hooks |
| ShowMeYourName | ✅ |  | Header author name; the suffix is not dimmed |
| ShowTimeoutDuration | ✅ | ⭐ | Ported |
| SilentMessageToggle | ✅ | ⭐ | Chat bar button, sends with SUPPRESS_NOTIFICATIONS |
| SilentTyping | ✅ | ⭐ | Typing blocked; chat bar button and /silenttype |
| SortFriendRequests | ❌ |  | Triage: Friends UI |
| SpotifyControls | ⚠️ | ⭐ | Player above the account panel; volume slider is menu items |
| SpotifyCrack | ⚠️ | ⭐ | No auto-pause; no premium spoof or keep-activity-on-idle |
| SpotifyShareCommands | ✅ | ⭐ | /track, /album, /artist |
| StartupTimings | 🚫 | ⭐ | Electron/React timings |
| StickerPaste | ➖ |  | Not started; needs a sticker picker hook, then insertTextIntoChatInputBox |
| StreamerModeOnStream | ⌛ |  | Needs a way to toggle Phoenix's streamer mode |
| Summaries | 🚫 | ⭐ | Removed from Vencord; Discord killed the feature |
| SuperReactionTweaks | ⌛ | ⭐ | Needs Nitro super reactions to test; picker toggle not located |
| SupportHelper | 🚫 | ⭐ | Vencord support server tooling |
| TextReplace | ✅ |  | Vencord's rules and editor; Move Up/Down instead of dragging |
| ThemeAttributes | 🚫 |  | CSS only |
| Translate | ✅ | ⭐ | Accessory, modal, Auto Translate; no Shift+click |
| TypingIndicator | ⚠️ | ⭐ | Dots on voice rows; text rows mostly miss typing; not on macOS |
| TypingTweaks | ⚠️ | ⭐ | Role colours, avatars, several-typers text; only colours on macOS |
| Unindent | ✅ | ⭐ | Ported |
| UnlockedAvatarZoom | ❌ |  | Triage: avatar crop tool UI |
| UnsuppressEmbeds | ✅ | ⭐ | Ported |
| UserMessagesPronouns | ✅ |  | Pronouns after the header time; not checked live yet |
| UserSettingsAPI | 🚫 | ⭐ | Discord's web settings proto |
| UserVoiceShow | ✅ | ⭐ | Ported |
| USRBG | ❌ |  | Triage: external banner URLs; Phoenix loads CDN hashes only |
| ValidReply | ✅ | ⭐ | Ported |
| ValidUser | ✅ | ⭐ | Ported |
| VcNarrator | ➖ |  | Triage: fully portable (voice events plus system TTS) |
| VencordToolbox | 🚫 |  | Vencord's own titlebar menu |
| VesktopPatches | 🚫 |  | Vesktop only |
| ViewIcons | ⚠️ |  | Menu items open icons; clicking avatars not ported; not checked live |
| ViewRaw | ✅ | ⭐ | Modal from server, channel, user, role and message menus |
| VoiceChatDoubleClick | ➖ |  | Not started; needs double-click on channel list rows |
| VoiceDownload | ✅ | ⭐ | Ported |
| VoiceMessages | ⚠️ | ⭐ | /voicemessage sends an Ogg file; recording is stock Phoenix |
| VolumeBooster | ⚠️ | ⭐ | Above 200% for the session; back to 200% after a restart |
| WebContextMenus | 🚫 |  | Web only |
| WebKeybinds | 🚫 |  | Web only |
| WebPWA | 🚫 |  | Browser only |
| WebRichPresence (arRPC) | 🚫 |  | Web only |
| WebScreenShare | 🚫 |  | Browser only |
| WebScreenShareFixes | 🚫 |  | Web only |
| WhoReacted | ✅ | ⭐ | Ported |
| XSOverlay | ➖ |  | Triage: portable (notifications to XSOverlay's local WebSocket) |
| YoutubeAdblock | 🚫 | ⭐ | Merged into BetterYouTubeEmbeds; Electron webview |

## Platforms

| Platform | Status | Notes |
|---|:-:|---|
| Windows (x64) | ✅ | Main platform: plugin statuses above are for Windows unless the note says otherwise |
| macOS (arm64) | ⚠️ | Installer, gateway, REST, settings pages, chat bar buttons, decorations, message menu, toasts and notices work. Stubbed for now (`runtime/platform/mac/unported_mac.cpp`): themes, modals, reading or writing the message box draft, MessageClickActions' click position, menus opened by plugins, images inside text |
| Linux (x86-64) | ⚠️ | Early. Works: the runtime, JS plugins, incoming gateway events and rewrites, the Cinder settings pages, themes. README lists as not yet: REST, instant event delivery, outgoing rewrites, message decorations and other rendering hooks, context-menu items, composer and chat-bar hooks, toasts. Text icons on Linux landed later (#45) |

## Installer and patcher

| Part | Status | Notes |
|---|:-:|---|
| Anchor-based patcher | ✅ | Finds code by string anchors, not fixed offsets, so it survives Discord updates ([docs/discord-updates.md](docs/discord-updates.md)) |
| Official Discord left untouched | ✅ | Cinder patches a copy (Windows, macOS) or uses `LD_PRELOAD` (Linux) |
| Windows installer | ✅ | `CinderInstaller.exe`: per user, no admin, Install / Repair / Update / Uninstall, keeps settings unless asked |
| Windows launcher | ✅ | Rebuilds the patched copy when stale; offers stock Phoenix if patching fails |
| Windows update watcher | ✅ | Started at sign-in (`--watch`), patches each Discord update as it installs |
| macOS installer | ✅ | `CinderInstaller.dmg` (not notarized); "Open Cinder when Discord opens" takes over Dock, links and login item ([docs/mac-install.md](docs/mac-install.md)) |
| macOS: stock and Cinder at once | ➖ | Should work (separate data folders), not tested yet |
| Linux install | ✅ | `install-linux.sh` plus the `cinder` launcher (`--status`, `--doctor`, `--rescan`, `--update`, `--uninstall`) |
| Linux: Phoenix builds | ⚠️ | Needs a Phoenix build from DiscordPhoenixPatcher; those expire after a few weeks |
| Sandbox test runs | ✅ | Windows Sandbox configs for offline test runs (`sandbox/`) |

## Settings

| Part | Status | Notes |
|---|:-:|---|
| Cinder pages in Discord's settings | ✅ | "Cinder" row in User Settings (or Ctrl+Shift+F10): Cinder, Plugins, Themes |
| Plugin settings | ✅ | Per-plugin settings modals from `definePluginSettings` |
| Backup and Restore | ✅ | Export to a file; import a Cinder or a Vencord settings backup |
| Settings footer | ✅ | "Cinder X.Y.Z (commit)" under Discord's build line, like Vencord's row |
| Themes page on macOS | ⌛ | Needs another settings page source on macOS (only Cinder and Plugins are borrowed) |
| Cloud settings sync | ➖ | Vencord's SettingsSync; nothing in Cinder yet |

## Plugin API

What Cinder gives plugins, next to what Vencord's `src/api` has. Built-in plugins live in `runtime/plugins/<name>/` like Vencord's; how to write one is in [docs/writing-plugins.md](docs/writing-plugins.md).

| Vencord API | Status | Cinder |
|---|:-:|---|
| Badges | ⚠️ | `@api/Badges`: CDN images only, no components or onClick |
| ChatButtons | ✅ | `@api/ChatButtons` |
| Commands | 🧩 | `@api/Commands`, subcommands included; not listed in Phoenix's command picker |
| ContextMenu | ✅ | `@api/ContextMenu`, `openContextMenu` |
| DataStore | ✅ | `@api/DataStore` |
| MemberListDecorators | ⚠️ | `@api/MemberListDecorators`: member list and DM rows, no tooltips |
| MessageAccessories | ✅ | `@api/MessageAccessories`, plus `{ top: true }` to draw above the message text |
| MessageDecorations | ✅ | `@api/MessageDecorations` |
| MessageEvents | ✅ | `@api/MessageEvents` |
| MessagePopover | 🧩 | Covered by the message context menu (no hover bar buttons, no `@api/MessagePopover`) |
| MessageUpdater | ✅ | `@api/MessageUpdater` |
| Notices | ✅ | `@api/Notices` |
| Notifications | ✅ | `@api/Notifications` |
| PluginManager | ✅ | `@api/PluginManager` |
| ServerList | ✅ | `@api/ServerList` |
| Settings | ✅ | `@api/Settings`, `definePluginSettings` |
| Styles | 🚫 | Phoenix has no CSS |
| Themes | 🧩 | Cinder's own theme engine (see Themes), not a JS API |
| SettingsSync | ➖ | Not in Cinder |
| UserSettings | 🚫 | Discord's web settings proto |

Cinder extras with no Vencord counterpart:

| API | Status | What |
|---|:-:|---|
| `@api/Gateway` | ✅ | See, change or drop gateway events before Phoenix handles them |
| `@api/Http` | ✅ | See or change Phoenix's own API request and response bodies, or block requests |
| `@api/Upload` | ✅ | File uploads (AddAttachments, petpet) |
| `RestAPI` (`cinder/rest`) | ✅ | Vencord's RestAPI over Phoenix's own REST client (no token read), multipart included |
| `native.cpp` per plugin | ✅ | Native hooks and helpers next to a plugin's `index.tsx`, like Vencord's `native.ts` |
| User plugins | ✅ | Plain JS files in the user plugins folder, no build needed |

## Themes

| Part | Status | Notes |
|---|:-:|---|
| Phoenix theme files (`.json`) | ✅ | Phoenix's own format: named colour tokens per base (dark, light, midnight, darker) |
| Vencord-style themes (`.css`) | ⚠️ | Only `--name: colour;` custom properties; selectors, layout rules and `@import` do nothing |
| Brand colour | ✅ | `"brand"` (or `--brand-experiment`) recolours every blurple shade |
| Themes on Linux | ✅ | Per the README |
| Themes on macOS | ⌛ | Needs a Themes page source and the theme symbols mapped on macOS ([docs/mac-ui-abi.md](docs/mac-ui-abi.md)) |

Details: [docs/themes.md](docs/themes.md), [docs/themes-research.md](docs/themes-research.md).

## Updates and versions

| Part | Status | Notes |
|---|:-:|---|
| Version from commit titles | ✅ | `tools/version.py` works out X.Y.Z from Conventional Commit titles ([CONTRIBUTING.md](CONTRIBUTING.md)) |
| Commit title checks | ✅ | `tools/commit-title.mjs`, a `commit-msg` hook, and review of PR titles |
| Following Discord updates | ✅ | Each start (or the Windows watcher) repatches a new Phoenix build; Linux rescans it |
| Updating Cinder on Linux | ✅ | `cinder --update`: git pull and reinstall |
| Updating Cinder on Windows and macOS | ⚠️ | Run a newer installer and click Repair / Update; no in-app check |
| In-app updater | ➖ | Nothing yet |

## Known issues

| Issue | Status | Notes |
|---|:-:|---|
| Toasts on Windows 2.0.101652 | 🚧 | `showToast` draws nothing (the hook installs, nothing shows); being fixed in core |
| Sorting by name | 🚧 | QuickJS's `localeCompare` sorts uppercase first, unlike Chromium; being fixed in core |
| Sending our own presence | ⌛ | Cinder can't send a presence update yet; blocks MusicRichPresence and live CustomRPC changes |

## Keeping this up to date

Every PR that changes a plugin's status updates its row here and its row in [docs/priority-status.md](docs/priority-status.md) in the same PR, and moves the "Last updated" date. Keep notes to one short line; the detail goes in `priority-status.md`. Recount the Summary when a status changes. New parts of Cinder that aren't plugins get a row in the section they belong to (or a new section).
