# Cinder progress

Where Cinder (a Vencord-style mod for Discord's native "Phoenix" client) stands, plugin by plugin and part by part.

Last updated: 2026-12-24

## Legend

| Emoji | Meaning |
|:-:|---|
| ✅ | Done and ported. The note says so when nobody has seen it in a real Discord yet |
| 🧩 | Core: built into Cinder itself, nothing to turn on (mostly Vencord's API plugins) |
| ⚠️ | Partial: works, but parts are missing (see the note) |
| 🚧 | In progress: an open PR, or someone is working on it |
| ⌛ | Blocked: waits on something not done yet (the note says what) |
| ❌ | Not possible, unreliable, or only in a very annoying way (the note says why) |
| 🏠 | Discord does it itself now, nothing to port |
| 🚫 | Not applicable: React, Electron, web, CSS, webpack or devtools only |
| ➖ | Not done yet, or nobody has looked at it |

## Summary

✅ 91 · 🧩 9 · ⚠️ 47 · 🚧 0 · ⌛ 4 · ❌ 16 · 🏠 6 · 🚫 29 · ➖ 0

202 plugins: all 188 that Vencord lists (its `_api` and `_core` ones included), plus 9 that are not in current Vencord.

## Plugins

One line per plugin. "What it does" is the plugin's own description from Vencord. Statuses are for Windows unless the note says otherwise; for Linux see [docs/linux-status.md](docs/linux-status.md). The full story of many plugins is in [docs/plugin-status.md](docs/plugin-status.md); what the ones not ported would need is in [docs/vencord-triage.md](docs/vencord-triage.md).

A ❌ marked "Triage:" comes from the triage of 2026-12-14, which called UI-only plugins impossible. Cinder has drawn into Phoenix's UI for many such plugins since (CallTimer, ReplyTimestamp, SpotifyControls), so some of these may be worth a second look.

| Plugin | Status | What it does | Notes |
|---|:-:|---|---|
| AccountPanelServerProfile | ⚠️ | Right click your account panel in the bottom left to view your profile in the current server | Right-click the account panel for your server profile; no Prioritize option. On 2.0.101989 the menu comes from a layer over the account row: it opened there in a test build at 100 % scaling, the profile it opens is not checked live on Windows yet, on Linux both are |
| AddAttachments | ✅ | Allows you to add new attachments while editing messages | Message menu item with a file picker (no hover bar or paste) |
| AlwaysAnimate | ❌ | Animates anything that can be animated | Triage: needs a render hook for animation gating |
| AlwaysExpandRoles | ✅ | Always expands the role list in profile popouts | Profile role lists start expanded, collapse button works |
| AlwaysTrust | ✅ | Removes the annoying untrusted domain and suspicious file popup | Links open without the "Leaving Discord" dialog (domain) and without the "Potential Dangerous Download" warning (file), as in Vencord: Phoenix's link opener (getOnClick) gets "trusted" from its trusted-domain check, and it and the attachment link classifier get "no warning" from the suspicious download check, however the link was reached. The trusted-protocol check for non-web links keeps Phoenix's answer, as in Vencord, and so do the download check's other callers (the video player's link action, Activities' link requests). Both settings apply on the next click, without a restart. Windows and Linux (links and a file link checked live on Linux 2.0.102170 and 2.0.101989, attachments not yet). Links checked live on 2.0.101989, both settings; attachments not yet |
| AnonymiseFileNames | ✅ | Anonymise uploaded file names | Renames uploads; no per-file toggle, the default setting decides |
| AutoDNDWhilePlaying | ⚠️ | Automatically updates your online status (online, idle, dnd) when launching games | Changes the synced status setting while Phoenix's presence has a detected game, puts it back after (as Vencord). Complete, waits for a live check |
| BadgeAPI | ✅ | API to add badges to users | Badges via the profile response. Phoenix limits: it only loads badge images from Discord's CDN and draws badges itself, so no images from other hosts, `component` badges or `onClick` |
| BetterFolders | ❌ | Shows server folders on dedicated sidebar and adds folder related improvements | Triage: needs a render hook for a folder sidebar |
| BetterFormatting | ✅ | Extra text formats when sending: ^^superscript^^, %%smallcaps%%, ##fullwidth##, &&upside down&& and more | Not in Vencord; BetterFormattingRedux port, all ten formats. Phoenix limit: its message box is native, so there is no formatting toolbar |
| BetterGifAltText | ❌ | Change GIF alt text from simply being 'GIF' to containing the gif tags / filename | Triage: DOM alt text, nothing like it on Phoenix |
| BetterGifPicker | ⚠️ | Makes the gif picker open the favourite category by default | The GIF picker opens on Favorites; Windows and Linux (checked live on Linux 2.0.102170 and 2.0.101989, with favourites and without), not checked live on Windows yet |
| BetterRoleContext | ⚠️ | Adds options to copy role color / edit role / view role icon when right clicking roles in the user profile or in the member list | Copy Role Color, View Role Icon, View Role Members in a window (seen live on Linux without members); no Edit Role; needs Developer Mode |
| BetterRoleDot | ❌ | Copy role colour on RoleDot (accessibility setting) click. Also allows using both RoleDot and coloured names simultaneously | Triage: needs a render hook for the role dot |
| BetterSearch | ⚠️ | Allows you to use channel message search options that aren't normally available | `runtime/plugins/betterSearch`: Vencord's filters (`includeNsfw:true`, `repliedToUserId:<id>`, `slop:<n>`, ...) typed as text in the search box are taken out of the search request and sent as Discord's parameters (`@api/Http` "url" handlers, not on macOS). No autocomplete entries for them (Phoenix's search box can't be patched). Checked in node (`test/betterSearch_test.mjs`), not live |
| BetterSessions | ✅ | Enhances the sessions (devices) menu. Allows you to view exact timestamps, give each session a custom name, and receive notifications about new sessions. | New-session notifications; no renaming or exact timestamps |
| BetterSettings | ❌ | Enhances your settings-menu-opening experience | Triage: settings UI changes, needs render hooks |
| BetterUploadButton | ✅ | Upload with a single click, open menu with right click | `runtime/plugins/betterUploadButton` (native: a click passes Phoenix's own double-click-to-upload, a right press on the "+" opens the menu). On Windows and Linux |
| BetterYouTubeEmbeds | 🚫 | Block ads & bypass UMG blocks | Electron webview script injection |
| BiggerStreamPreview | ✅ | This plugin allows you to enlarge stream previews | User menu item; the preview opens in Discord's image window |
| BlockKeywords | ✅ | Blocks messages containing specific user-defined keywords, as if the user sending them was blocked. | Not in Vencord: Such a message is taken out, not folded away. From Equicord; not checked live yet |
| BlurNSFW | ⚠️ | Blur attachments in NSFW channels until hovered | Attachments in NSFW channels become spoilers, so Phoenix blurs them until clicked (no hover). Embeds are not blurred |
| CallTimer | ⚠️ | Adds a timer to vcs | Voice panel timer; "In voice for ..." is in the user's right-click menu instead of the voice hover card (the timer checked live on Linux, that item not) |
| CharacterCounter | ✅ | Adds a character counter to the chat input | Native: Phoenix's composer counter shown whenever the draft is not empty, as "count/max"; colours stay Phoenix's (Vencord's colorEffects setting not ported) |
| ChatInputButtonAPI | ✅ | API to add buttons to the chat input | `@api/ChatButtons`: buttons left of the gift button, Windows, macOS and Linux |
| ClearURLs | ✅ | Automatically removes tracking elements from URLs you send | Ported |
| ClientTheme | ✅ | Recreation of the old client theme experiment. Add a color to your Discord client theme | Tints every theme's grey tokens through Cinder's themes, as Vencord's neutral variables (light from Phoenix's built-in light table); hex field and presets instead of a colour picker; contrast warning without the switch-theme button. Checked live on Linux, not on Windows yet |
| ColorSighted | ❌ | Removes the colorblind-friendly icons from statuses, just like 2015-2017 Discord | Tried with asset overrides (`@api/Assets`): checked live on 2.0.101989, Phoenix never loads `mana/status-*.svg` through its embedded asset lookup (the override hook sees other icons and lottie files, but no `mana/` path), so the idle, dnd and offline badges have to be found where they are drawn |
| CommandsAPI | 🧩 | Api required by anything that uses commands | `@api/Commands`: `/name ...` sent from the message box runs the command (`ui/composer.cpp` hooks Phoenix's submit, and its command picker's Enter, so a command typed in full goes before the row it highlights; Windows); not listed in Phoenix's picker |
| ConcatenatedComponentExtractor | 🚫 | Extract components that have been concatenated by the bundler | Webpack internals |
| ConsoleJanitor | 🚫 | Disables annoying console messages/errors | JS devtools only |
| ConsoleShortcuts | 🚫 | Adds shorter Aliases for many things on the window. Run `shortcutList` for a list. | JS devtools only |
| ContextMenuAPI | 🧩 | API for adding/removing items to/from context menus. | `contextMenus` + `@api/ContextMenu`; `ContextMenuApi.openContextMenu` opens a plugin's menu as a Phoenix menu at the click (Phoenix's context menu opener in its hook table, the one the role menu uses; checked live with SpotifyControls) |
| CopyEmojiMarkdown | ✅ | Allows you to copy emojis as formatted string (<:blobcatcozy:123456789012345678>) | "Copy Emoji Markdown" in the emoji picker's menu (custom emoji), with the Copy icon; checked live, on Linux too; not on Windows 2.0.101989 (its picker's menu takes no items). Needed the builder-chain menu support in `ui/nav_menus.cpp` (navId "expression-picker") |
| CopyFileContents | ✅ | Adds a button to text file attachments to copy their contents | Ported |
| CopyUserMention | ✅ | Adds a 'Copy User Mention' option to the user context menu. | Not in Vencord: from Equicord. User menu item; checked live on Linux |
| CopyUserURLs | ✅ | Adds a 'Copy User URL' option to the user context menu. | Vencord's "Copy User URL" at the end of the user menu (members, avatars, DM list), copying `<https://discord.com/users/ID>`, with Phoenix's Link icon (Vencord's LinkIcon). Checked live on Linux |
| CrashHandler | 🚫 | Utility plugin for handling and possibly recovering from crashes without a restart | React crash recovery |
| CustomCommands | ✅ | Allows you to create custom slash commands / tags | Vencord's tags as slash commands, /tags create dialog; checked live |
| CustomIdle | ⚠️ | Allows you to set the time before Discord goes idle (or disable auto-idle) | Windows and Linux: your minutes (0: never) go into Phoenix's idle timer; a short time also starts phone notifications earlier. macOS: only 0. No "remain in idle". Checked live on Linux (1 minute); on Windows not yet |
| CustomRPC | ⚠️ | Add a fully customisable Rich Presence (Game status) to your Discord profile | Activity added to your presence; shows at the next presence update |
| Dearrow | ✅ | Makes YouTube embed titles and thumbnails less sensationalist, powered by Dearrow | YouTube embeds get DeArrow's title and thumbnail; Vencord's button is a message menu item (Restore Original / Dearrow) |
| Decor | ❌ | Create and use your own custom avatar decorations, or pick your favorite from the presets. | Triage: external decoration assets; Phoenix draws Discord CDN ones only |
| DevCompanion | 🚫 | Dev Companion Plugin | Vencord dev tooling |
| DirectFileDownload | 🏠 | Directly download files from Discord instead of opening them in the browser | Phoenix's own download button already saves through a native Save As dialog (checked live) |
| DisableCallIdle | ⚠️ | Disables automatically getting kicked from a DM voice call after 3 minutes and being moved to an AFK voice channel. | An idle DM call is not left; the move to an AFK channel is not covered. Windows and Linux; checked live on Linux (Phoenix leaves after 3 minutes without the plugin, stays with it), on Windows not yet |
| DisableDeepLinks | 🚫 | Disables Discord's stupid deep linking feature which tries to force you to use their Desktop App | Web only |
| DontRoundMyTimestamps | ✅ | Always rounds relative timestamps down, so 7.6y becomes 7y instead of 8y | Native: replaces Phoenix's relative-time bucket (its port of moment) with the same logic using floor; labels may refresh up to half a unit late |
| DynamicImageModalAPI | 🚫 | Allows you to omit either width or height when opening an image modal | React modals |
| EditUsers | ⚠️ | Customize how users appear in your Discord client. | Names above messages, and pronouns; no colours, pictures, cosmetics or tags. The name above messages checked live on Linux |
| Experiments | ✅ | Enable Access to Experiments & other dev-only features in Discord! | Unlocks Phoenix's DevTools sidebar (Ctrl+Shift+I) |
| ExpressionManager | ⚠️ | Clone Emotes & Stickers. Adds context menu options to quickly clone, edit, or delete them. Also adds Copy & Save options for stickers | Was ExpressionCloner. Clone emoji and stickers through Vencord's dialog (#48, checked live); Edit and Delete with dialogs of Cinder's (opened live on Linux); no picker items on Windows 2.0.101989; no sticker items in the picker or Remove From Recents |
| F8Break | 🚫 | Pause the client when you press F8 with DevTools (+ breakpoints) open. | JS devtools only |
| FakeNitro | ✅ | Allows you to send fake emojis/stickers, use nitro themes, and stream in nitro quality | Ported |
| FakeProfileThemes | ⚠️ | Allows profile theming by hiding the colors in your bio thanks to invisible 3y3 encoding | 3y3 themes shown on profiles; "Copy 3y3" with colour swatches and a small preview in the settings; no section in the profile editor; checked live on Linux |
| FavoriteEmojiFirst | ✅ | Puts your favorite emoji first in the emoji autocomplete. | Native: favourites first in the `:` autocomplete, kept in sync with the account's favourites (frecency settings via Phoenix's REST client and gateway updates). Vencord's maxCount lift is not ported (Phoenix's list looks capped at 50, not Discord's 10) |
| FixCodeblockGap | 🏠 | Removes the gap between codeblocks and text below it | Phoenix leaves no gap under code blocks |
| FixDiscordCss | 🚫 | Fixes Discord's css lag | CSS only |
| FixImagesQuality | ⌛ | Improves quality of images by loading them at their original resolution | Needs a hook on Phoenix's media loader |
| FixSpotifyEmbeds | 🚫 | Fixes spotify embeds being incredibly loud by letting you customise the volume | Electron webview audio |
| FixYoutubeEmbeds | 🚫 | Fixes YouTube embeds that refuse to play ("Video unavailable") | Merged into BetterYouTubeEmbeds; Electron webview |
| ForceOwnerCrown | ✅ | Force the owner crown next to usernames even if the server is large. | Native: member list rows take the crown from GuildStore's owner (MemberRowProps +0x29e), as Vencord's. Checked: a hoisted Administrator role makes Phoenix hide the crown; the plugin brings it back |
| FriendInvites | ✅ | Create and manage friend invite links via slash commands (/create friend invite, /view friend invites, /revoke friend invites). | Vencord's three slash commands, run when sent (Phoenix's picker does not list them); needs the multi-word command names in `js/@api/Commands.js` (`/view friend invites` checked live on Linux) |
| FriendsSince | 🏠 | Shows when you became friends with someone in their profile | Stock Discord feature now (removed from Vencord) |
| FullSearchContext | ⚠️ | Makes the message context menu in message search results have all options you'd expect | Copy Text and plugin menu items on search results; Reply, reactions and Discord's other items missing. Copy Text checked live on Linux |
| FullUserInChatbox | 🏠 | Shows the full user mention (name, colour) in the message box instead of plain text | Stock Discord feature now (removed from Vencord) |
| GameActivityToggle | ✅ | Adds a button next to the mic and deafen button to toggle game activity. Right click it to toggle Spotify activity. | Ported |
| GifPaste | ✅ | Makes picking a gif in the gif picker insert a link into the chatbox instead of instantly sending it | Picking a GIF in the chat box's picker takes Phoenix's own Shift+click path: the link goes into the message box (after a space if the text doesn't end in one), nothing is sent, and the picker closes. Checked live on Linux; not on Windows yet. Not on macOS |
| GifProviderSwitcher | ⚠️ | Allows you to use Tenor or Giphy GIF search instead of Klipy | Phoenix's /gifs responses answered from Tenor or Giphy (waits up to 4 s, else Klipy's stay). Checked live. `/tenor <search>` opens a window with the results, a click sends one (not checked live yet). No provider selector in the picker |
| GreetStickerPicker | ⚠️ | Allows you to use any greet sticker instead of only the random one by right-clicking the 'Wave to say hi!' button | The picker is in the join message's own menu (Phoenix's Wave button takes no right-click): greet mode, the six welcome stickers, multi-greet; checked live on Linux |
| HideMedia | ✅ | Hide attachments and embeds for individual messages via hover button | Was HideAttachments. "Hide Media" / "Show Media" in the message menu (Vencord's hover button); kept across restarts |
| IgnoreActivities | ✅ | Ignore activities from showing up on your status ONLY. You can configure which ones are specifically ignored from the Registered Games and Activities tabs, or use the general settings below | Filters outgoing presence; id/name list instead of per-game toggles |
| iLoveSpam | ✅ | Do not hide messages from 'likely spammers' | Clears the spammer flag in new, edited and history messages |
| ImageFilename | ⚠️ | Display the file name of images & GIFs as a tooltip when hovering over them | A small line under the message, not a tooltip. Checked live on Linux |
| ImageLink | ✅ | Never hide image links in messages, even if it's the only content | The link stays shown above its image or gif, in replies too; Windows (messages checked live) and Linux (messages and replies checked live on 2.0.102170). Message requests not checked yet |
| ImageZoom | ❌ | Lets you zoom in to images and gifs. Use scroll wheel to zoom in and shift + scroll wheel to increase lens radius / size | Triage: needs an image viewer render hook |
| ImplicitRelationships | ⚠️ | Shows your implicit relationships in the Friends tab. | The list is in the plugin's settings instead of the Friends tab (Phoenix's Friends page takes no new section): the people Discord's affinities say you talk to most who aren't friends, blocked, pending or ignored, by affinity or by name, with Message and Profile. Live only seen empty (Linux) |
| InRole | ✅ | Know who is in a role with the role context menu or /inrole command. | Not in Vencord: Only members Discord has loaded; the role menu needs Developer Mode. From Equicord; not checked live yet |
| IrcColors | ⚠️ | Makes username colors in chat unique, like in IRC clients | The name above a message, with Vencord's colours and settings; one that can't be read on the chat's background is made lighter or darker. Not the member list yet, and names with a gradient keep it. Windows (2.0.101989 and 2.0.102170) and Linux. Seen live on Windows 2.0.101989 and Linux 2.0.102170 and 2.0.101989, its settings not yet |
| JumpToTop | ✅ | Adds a button to jump to the first message in a channel | Up arrow in the chat bar (Phoenix's channel header has no plugin slot); opens the first message through Phoenix's discord:// handler. Checked live on Linux |
| KeepCurrentChannel | ✅ | Attempt to navigate to the channel you were in before switching accounts or loading Discord. | Reopens the saved channel at start through Phoenix's discord:// handler, once the channel is known. Checked live on 2.0.101989 |
| KeywordNotify | ✅ | Sends a notification if a given message matches certain keywords or regexes | Not in Vencord: No "Keywords" tab in the inbox. From Equicord; not checked live yet |
| LoadingQuotes | ⚠️ | Replace Discords loading quotes | Quotes in the connecting screen's "Did you know" tip; Windows and Linux, checked live on Linux, not on Windows yet |
| MemberCount | ✅ | Shows the number of online members, total members, and users in voice channels on the server — in the member list and tooltip. | Ported |
| MemberListDecoratorsAPI | ⚠️ | API to add decorators to member list (both in servers and DMs) | Text and icons after names in member list and DM rows; an icon in a Tooltip shows it on hover (Windows; hover not checked live yet) |
| MentionAvatars | ❌ | Shows user avatars and role icons inside mentions | Triage: render-only |
| MessageAccessoriesAPI | 🧩 | API to add message accessories. | `runtime/js/@api/MessageAccessories.js` (a slot per message row, `ui/ui_inject.cpp`; Cinder's `{ top: true }` draws an accessory above the message text instead: `ui/message_top.cpp` on Windows, `platform/mac/message_top_mac.cpp` on macOS, checked live there) |
| MessageClickActions | ✅ | Hold Backspace and click to delete, double click to edit/reply | Double-click edit/reply, Backspace+click delete; not on macOS yet. Linux: both checked live |
| MessageDecorationsAPI | ✅ | API to add decorations to messages | @api/MessageDecorations (text after the header time); a `Tooltip`'s text in a decoration goes under the full date in Phoenix's own tooltip on the time (checked live on 2.0.101652 with PlatformIndicators) |
| MessageEventsAPI | 🧩 | Api required by anything using message events. | `@api/MessageEvents`, `onBeforeMessageSend`; async listeners are awaited, network included, for up to 5 s (`__native.waitIO`) |
| MessageLatency | ✅ | Displays an indicator for messages that took ≥n seconds to send | Vencord's signal-bars icon after the header time (message decorations), its tooltip as a line in the time's tooltip; bars Vencord greys out are drawn faded (icons in text have one colour) |
| MessageLinkEmbeds | ⚠️ | Adds a preview to messages that link another message | A card under the message (message accessory) with the linked message's place, author, time, text, images and a line per other file; fetched when not loaded. Vencord's automod embeds setting picks a smaller card (not checked live yet). The text through Cinder's Parser: code blocks, quotes, headings, lists and all-bold lines drawn; other inline styles shown as plain words, spoilers hidden (not checked live yet). Still missing: inline styles mid-line and message components (Phoenix draws Discord's own embed itself, so the card is Cinder's). Checked live |
| MessageLogger | ⚠️ | Temporarily logs deleted and edited messages. | Deletes (bulk deletes too), edit history and deleted attachments kept, red text or red overlay, grey pictures (Linux); no collapsing |
| MessagePopoverAPI | 🧩 | API to add buttons to message popovers. | Covered by the message context menu (no hover bar buttons) |
| MessageUpdaterAPI | 🧩 | API for updating and re-rendering messages. | `FluxDispatcher.dispatch` of a MESSAGE_UPDATE |
| MoreQuickReactions | ❌ | Increases the number of reactions available in the Quick React hover menu | Triage 2026-12-19: on 2.0.101989 the hover bar draws whatever reactions its props hold; the list comes from a selector (hover_bar::quick::HoverQuickReactions) reached only through the selector machinery's vtables, and no count limit was found near it |
| MusicRichPresence | ⚠️ | Rich Presence for Last.FM/Listenbrainz | Song added to your presence; a new one shows at the next presence update, as with CustomRPC. Last.fm only with your own API key. Checked live on Linux with a made-up ListenBrainz answer |
| MutedServersActivityBadge | ❌ | Keeps the servers activity badge visible even when server is muted. | Triage: server list render condition |
| MutualGroupDMs | ✅ | Shows mutual group dms in profiles | Ported |
| NewGuildSettings | ✅ | Automatically mute new servers and change various other settings upon joining | Ported |
| NoBlockedMessages | ⚠️ | Hides all blocked/ignored messages from chat completely | Drops live messages and filters history pages. On Windows and Linux, pages before or after a message are fetched at twice their size while anyone is blocked or ignored and cut back natively to the size asked (the messages next to the anchor), so scrolling up, or down after a jump, shouldn't stop early (not checked live yet); on macOS, where Cinder rewrites no URLs, a filtered page can come back short |
| NoDevtoolsWarning | 🚫 | Disables the 'HOLD UP' banner in the console. As a side effect, also prevents Discord from hiding your token, which prevents random logouts. | JS devtools only |
| NoF1 | ✅ | Disables F1 help bind. | Ported |
| NoMaskedUrlPaste | ✅ | Pasting a link while having text selected will not paste as masked URL | Pasting a link over selected text pastes the link: the rich text editors' paste-a-link hook answers "not a link", so no `[text](link)` is made. Checked live on Linux; not on Windows yet. Not on macOS |
| NoMiddleClickPaste | 🚫 | Disable Linux middle-click paste - Linux only | Linux DOM only |
| NoMosaic | ❌ | Removes Discord image mosaic | Triage 2026-12-19: on 2.0.101989 no column count to force; the grid is a layout function's rows of tiles (Rust Vecs Phoenix frees), with fixups after it keyed to the item count. 2.0.101321 and 2.0.101652 lay out media with other code (mana_gpui layout_image) |
| NoOnboardingDelay | 🏠 | Skips the slow and annoying onboarding delay | Phoenix's onboarding cover has no fixed delay: it only waits for the onboarding data (static, 2.0.101989); not checked live |
| NoPendingCount | ⚠️ | Removes the ping count of incoming friend requests, message requests, and nitro offers. | No badge on the Friends row; the Message Requests row and the Nitro offers keep theirs. Windows and Linux; the Friends row and switching the plugin on and off checked live on Linux |
| NoProfileThemes | ✅ | Completely removes Nitro profile themes from everyone but yourself | Strips others' Nitro themes from profiles; checked live on Linux |
| NoReplyMention | ✅ | Disables reply pings by default | Decided as the reply is sent; Shift is never seen |
| NormalizeMessageLinks | 🏠 | Rewrites ptb./canary. Discord message links to plain discord.com links | Equicord plugin; Phoenix already copies discord.com links |
| NoServerEmojis | ✅ | Do not show server emojis in the autocomplete menu. | Server emoji left out of the `:` autocomplete (onlyUnicode / currentServer / all, as Vencord). Off on 2.0.101321 (its row drop is not found). Checked live on Linux; not on Windows yet. Not on macOS |
| NoSystemBadge | ⚠️ | Disables the taskbar and system tray unread count badge. | No unread badge on the taskbar button (Phoenix's SetOverlayIcon is set without its icon), and the tray shows its plain icon instead of the unread one (the tray loader's unread state is read as plain; in a call, muted and the rest stay). On Linux only the tray. Not checked live on Windows yet |
| NoticesAPI | 🧩 | Fixes notices being automatically dismissed | `@api/Notices` in Phoenix's notice bar (`core/notice.cpp`): text, colour, button and close, queued like Vencord's |
| NotificationVolume | ⚠️ | Save your ears and set a separate volume for notifications and in-app sounds | The app's own sounds play at the plugin's share of the volume; Windows and Linux; on Linux the volumes were read in the real client, not listened to yet |
| NoTrack | ✅ | Disable Discord's tracking (analytics/'science'), metrics and Sentry crash reporting | Analytics batches go out empty, or not at all with badge tracking off (checked live); crash reports off via the patcher |
| NoTypingAnimation | ⚠️ | Disables the CPU-intensive typing dots animation | The typing dots stay still: their call to gpui's animation driver gets a no-animation spec, so Phoenix draws them as when not animating and schedules no frames for them. Windows and Linux. Checked live on Linux, not on Windows yet |
| NoUnblockToJump | ⚠️ | Allows you to jump to messages of blocked or ignored users and likely spammers without unblocking them | A jump to a blocked or ignored user's message, or a likely spammer's, goes to the message instead of Phoenix's "unblock to jump" dialog (and moderators' "Are you sure?"), as Vencord's (moderators' "Are you sure?" for a likely spammer goes too): Phoenix's jump rejection check answers allowed, for every jump (pins, search, inbox, replies and message links). Windows and Linux (a reply to a blocked person checked live on Linux 2.0.102170, on and off). Not checked live on Windows yet |
| oneko | ⚠️ | Cat follow mouse (real) | The cat of oneko.js walks in a small click-through window of Cinder's own above Discord, while Discord is in front. Windows only. Not checked live yet |
| OnePingPerDM | ✅ | If unread messages are sent by a user in DMs multiple times, you'll only receive one audio ping. Read the messages to reset the limit | Later DM messages marked silent while the DM is unread |
| OpenInApp | ✅ | Open links in their respective apps instead of your browser | Ported |
| OverrideForumDefaults | ✅ | Allows you to override default forum layout/sort order. you can still change it on a per-channel basis | Native: Phoenix's forum default getters answer with the settings, as Vencord; Windows and Linux; checked live on Linux 2.0.102170, not on Windows yet |
| PauseInvitesForever | ✅ | Brings back the option to pause invites indefinitely that stupit Discord removed. | Ported |
| PermissionFreeWill | ⌛ | Disables the client-side restrictions for channel permission management. | Needs hooks on the server settings lockout guards |
| PermissionsViewer | ✅ | View the permissions a user or channel has, and the roles of a server | Modal from user, channel and server menus; no View As Role |
| petpet | ✅ | Adds a /petpet slash command to create headpet gifs from any image | /petpet url:, user: or image (the attachment option opens the system Open dialog when the command runs, @api/Commands); the GIF is sent right away |
| PictureInPicture | ⚠️ | Adds picture in picture to videos (next to the Download button) | Phoenix's floating player: Phoenix's own media picture-in-picture (`2026-11-media-picture-in-picture`) is forced on while the plugin is, so a playing video or voice message keeps playing in a floating card when you switch channels or scroll away (drag, move to a corner, jump to the message, close). Not Vencord's pop-out button (no browser PiP window on Phoenix) and no "loop" setting. Windows and Linux. The player checked live on Linux (a video goes on in the card after a channel change), on Windows not yet |
| PinDMs | ✅ | Allows you to pin private channels to the top of your DM list. To pin/unpin or re-order pins, right click DMs | Pins and categories, grouped by category as Vencord shows them. Closed pinned DMs stay pinned when reopened. Pins sit right under Phoenix's own pinned DMs (checked live on 2.0.101989). Phoenix limit for now: category headers aren't drawn, because Phoenix's DM list can't be made to leave room for them yet (a taller row overlapped the next one, live) |
| PlainFolderIcon | ❌ | Dont show the small guild icons in folders | Triage: render-only |
| PlatformIndicators | ⚠️ | Adds platform indicators (Desktop, Mobile, Web...) to users | Icons in messages, member list and DMs; profile badges as Cinder-server emoji (seen live on Linux); tooltips in messages, and on hover in the member list and DMs on Windows and Linux, hosted by the server list's Home button (checked live on Linux; not on Windows yet, where none showed in DMs on 2.0.101989 before the host listened in the capture phase) |
| PreviewMessage | ⚠️ | Lets you preview your message before sending it. | Chat bar button and /preview; attachments not previewed (Phoenix's pending uploads have no reader; docs/plugin-status.md) |
| QuickMention | ✅ | Adds a quick mention button to the message actions bar | Message menu item (no hover bar for plugins): adds `<@id> ` to the end of the message box. Checked live |
| QuickReply | ⚠️ | Reply to (ctrl + up/down) and edit (ctrl + shift + up/down) messages via keybinds | Ctrl(+Shift)+Up/Down start Phoenix's Reply/Edit on the next message (plugin keybinds; native runs them by id). Checked live on 2.0.101652. Jumps to a message more than 10 from where the view is (Phoenix doesn't tell plugins what is on screen), and back down; the reply starts once the jump has moved the view (a held key's presses wait too). Jump not checked live yet, nor anything on 2.0.101989, where message clicks are on again. Reply and edit checked live on Linux 2.0.102170 (X11) |
| ReactErrorDecoder | 🚫 | Replaces "Minified React Error" with the actual error. | React only |
| ReadAllNotificationsButton | ✅ | Read all server notifications with a single button click! | Ported |
| RelationshipNotifier | ✅ | Notifies you when a friend, group chat, or server removes you. | Ported |
| ReplaceGoogleSearch | ✅ | Replaces the Google search with different Engine(s) | Searches the whole message text (no text selection on Phoenix) |
| ReplyTimestamp | ✅ | Shows a timestamp on replied-message previews | Native: "Name [6:39 PM]" on reply previews (calendar format on other days, Phoenix's 12/24 h clock); the time sits inside the name, so it takes the name's colour |
| RevealAllSpoilers | ⚠️ | Reveal all spoilers in a message by Ctrl-clicking a spoiler, or in the chat with Ctrl+Shift-click | Ctrl+click on a message with spoilers, Ctrl+Shift+click for the channel's last 100 messages and the clicked one, or "Reveal Spoilers" in the message menu, until you open another channel. Spoilers in text, not images and files. Windows (2.0.101989 and 2.0.102170) and Linux. Checked live on Windows 2.0.101989 and Linux 2.0.102170 and 2.0.101989 |
| ReverseImageSearch | ✅ | Adds ImageSearch to image context menus | Ported |
| ReviewDB | ⚠️ | Review other users (Adds a new settings to profiles) | View Reviews in the user and server menus and a profile's "..." menu opens the reviews modal; reviews have Discord's markdown. Logged in (asks first, in the modal or settings): write, vote, delete, report, block, new-review and ReviewDB notices. No profile card (native). Markdown, badge names on hover and the profile menu not checked live yet |
| RoleColorEverywhere | ⚠️ | Adds the top role color anywhere possible | Voice list, mentions, role headers; not reactors, polls, message text |
| SecretRingToneEnabler | ⚠️ | Always play the secret version of the discord ringtone (except during special ringtone events) | The incoming call ring is always a secret one; Windows and Linux; on Linux the ring was seen to be the secret one |
| SendTimestamps | ✅ | Send timestamps easily via chat box button & text shortcuts. Read the extended description! | Text shortcut and picker modal; the date is a text field |
| ServerInfo | ✅ | Allows you to view info about a server | Vencord's modal with its four tabs; the server icon (acronym when there is none), the banner, the owner's avatar and member avatars, user tabs list members Cinder has seen |
| ServerListAPI | 🧩 | Api required for plugins that modify the server list | `@api/ServerList` slots below the Home button |
| ServerListIndicators | ✅ | Add online friend count or server count in the server list | Ported |
| Settings | 🧩 | Adds Settings UI and debug info | Cinder's own settings pages, plus the Cinder version row in the footer |
| ShikiCodeblocks | ⚠️ | Brings vscode-style codeblocks into Discord, powered by Shiki | Theme colours on Phoenix's tokens, in every Discord theme, theme background at bgOpacity, light themes too; no language icons |
| ShowAllMessageButtons | ✅ | Always show all message buttons no matter if you are holding the shift key or not. | Hover bar always has the Shift extras |
| ShowConnections | ✅ | Show connected accounts in user popouts and the DM sidebar | Ported |
| ShowHiddenChannels | ✅ | Shows hidden channels. Discord heavily limited this functionality. More info in the plugin settings. | Local overwrites, on and off without a restart; nothing sent to Discord for a hidden channel (voice join kept out, typing/sending/fetching blocked); lock icon (not on macOS and on categories: a 🔒 prefix); lock screen as a modal (on open and from the channel menu), no paid tiers; list and lock screen checked live on Linux |
| ShowHiddenThings | ⚠️ | Displays various hidden & moderator-only things regardless of permissions. | Timeouts; paused invites as a greyed out row in the server menu, not a tooltip (checked live on Linux). Mod view needs a UI hook |
| ShowMeYourName | ✅ | Display usernames next to nicks, or no nicks at all | Header author name; the suffix is not dimmed |
| ShowTimeoutDuration | ✅ | Shows how much longer a user's timeout will last, either in the timeout icon tooltip or next to it | Ported |
| SilentMessageToggle | ✅ | Adds a button to the chat bar to toggle sending a silent message. | Vencord's chat bar button (bell, crossed out while off; checked live in a test server), flag `SUPPRESS_NOTIFICATIONS` on send. The slash is not red (icons are one colour) |
| SilentTyping | ✅ | Hide that you are typing | The typing request (`POST /channels/:id/typing`) is blocked; Vencord's chat bar button (`showIcon`, checked live: toggles `isEnabled`) and `/silenttype`. Not here: the message box context menu entry (Phoenix's message box has none Cinder can extend) |
| SortFriendRequests | ❌ | Sorts friend requests by date of receipt | Triage: Friends UI |
| SpotifyControls | ✅ | Adds a Spotify player above the account panel | Player above the account panel (on 2.0.101989, where the panel is a frame region, its slot goes into the panel's own cards: seen live on Linux with a made-up song, not on Windows yet). Phoenix limit: its menus have no slider row, so the volume slider is Lower/Raise menu items |
| SpotifyCrack | ⚠️ | Free listen along, no auto-pausing in voice chat, and allows activity to continue playing when idling | No auto-pause (Windows and Linux). Listen-along premium spoof left out on purpose (paid gating). Keep-activity-on-idle: whether Phoenix drops it is not known yet; the setting logs it for a live check |
| SpotifyShareCommands | ✅ | Share your current Spotify track, album or artist via slash command (/track, /album, /artist) | /track, /album, /artist |
| StartupTimings | 🚫 | Adds Startup Timings to the Settings menu | Electron/React timings |
| StickerPaste | ✅ | Makes picking a sticker in the sticker picker insert it into the chatbox instead of instantly sending | A sticker from the picker goes in the message box, as Phoenix does when there is text there. Autocomplete and suggestions keep Phoenix's choice. Windows (2.0.101989 and 2.0.102170) and Linux: elsewhere, or when the client is busy, a picked sticker is still sent at once. Checked live on Linux; not on Windows yet |
| StreamerModeOnStream | ⌛ | Automatically enables streamer mode when you start streaming in Discord | Needs a way to toggle Phoenix's streamer mode |
| Summaries | 🚫 | Shows Discord's AI conversation summaries in channels that have them | Removed from Vencord; Discord killed the feature |
| SuperReactionTweaks | ⌛ | Customize the limit of Super Reactions playing at once, and super react by default | Play limit: nothing to limit (Phoenix played no burst animations for incoming super reactions in the sandbox); super react by default needs Nitro to test, picker toggle not located |
| SupportHelper | 🚫 | Helps us provide support to you | Vencord support server tooling |
| TextReplace | ✅ | Replace text in your messages. You can find pre-made rules in the #textreplace-rules channel in Vencord's Server | Vencord's rules and editor; Move Up/Down instead of dragging |
| ThemeAttributes | 🚫 | Adds data attributes to various elements for theming purposes | CSS only |
| ToneIndicators | ✅ | Show what tone indicators like /srs, /gen, etc. mean, under the message they are in. | Not in Vencord: A line under the message instead of a tooltip. From Equicord; not checked live yet |
| Translate | ✅ | Translate messages with Google Translate, DeepL or Kagi. | Accessory, modal, Auto Translate; no Shift+click |
| TypingIndicator | ⚠️ | Adds an indicator if someone is typing on a channel. | Dots on voice rows; text rows mostly miss typing; not on macOS |
| TypingTweaks | ⚠️ | Show avatars and role colours in the typing indicator | Role colours, avatars, several-typers text with avatars and, on Windows, role colours on its names (not checked live yet); on Linux avatars and colours checked live, no colours in the several-typers text; only colours on macOS |
| Unindent | ✅ | Trims leading indentation from codeblocks | Ported |
| UnitConverter | ✅ | Converts metric units to Imperial units and vice versa | Not in Vencord: An entry in the message menu. From Equicord; not checked live yet |
| UnlockedAvatarZoom | ❌ | Allows you to zoom in further in the image crop tool when changing your avatar | Triage: avatar crop tool UI |
| UnsuppressEmbeds | ✅ | Allows you to unsuppress embeds in messages | Ported |
| UpsideDownText | ✅ | Flips your messages upside down before they are sent | Not in Vencord: a third-party plugin (see THIRD_PARTY_NOTICES.md). Checked live on Linux |
| UserMessagesPronouns | ✅ | Adds pronouns to chat user messages | Pronouns after the header time; checked live on Linux |
| UserSettingsAPI | 🚫 | Patches Discord's UserSettings to expose their group and name. | Discord's web settings proto |
| UserVoiceShow | ✅ | Shows an indicator when a user is in a Voice Channel | Ported; people in a voice channel before you logged in too |
| USRBG | ❌ | Displays user banners from USRBG, allowing anyone to get a banner without Nitro | Triage: external banner URLs; Phoenix loads CDN hashes only |
| ValidReply | ✅ | Fixes "Message could not be loaded" upon hovering over the reply | Ported |
| ValidUser | ✅ | Fix mentions for unknown users showing up as '@unknown-user' (right-click its message to fix it) | "Fix Unknown Mentions" in the message menu; a mention can't be hovered on Phoenix |
| VcNarrator | ✅ | Announces when users join, leave, or move voice channels via narrator | Windows narrator voices (SAPI), speech-dispatcher on Linux (one SSIP connection, spd-say if its socket is missing); own mute/deafen from what Phoenix sends; no macOS yet; not checked live yet |
| VencordToolbox | 🚫 | Adds a button to the titlebar that houses Vencord quick actions | Vencord's own titlebar menu |
| VesktopPatches | 🚫 | Contains patches for Vesktop | Vesktop only |
| ViewIcons | ⚠️ | Makes avatars and banners in user profiles clickable, adds View Icon/Banner/Avatar Decoration entries in the user, server and group channel context menu. | Menu items open icons, also in a profile's "..." menu, with the profile's banner and server banner; a person's and a server's checked live on Linux. Phoenix opens the avatar itself in the full profile (its own image viewer, checked live on 2.0.101989); banner click and popout avatar click not ported (Triage 2026-12-19: both are built inline in the profile renders, with no click target to hook) |
| ViewRaw | ✅ | Copy and view the raw content/data of any message, channel or guild | Vencord's modal from the server, channel, thread, group DM, user, role and message menus; no message popover yet, so the message menu always has View Raw and Copy Raw |
| VoiceChatDoubleClick | ⚠️ | Join voice chats via double click instead of single click | A second click joins a voice or stage channel, invites still join by themselves; Windows and Linux; passed in the Windows sandbox (Narrator not tested) and on Linux |
| VoiceDownload | ✅ | Adds a download to voice messages. (Opens a new browser tab) | Ported |
| VoiceMessages | ✅ | Allows you to send voice messages like on mobile. To do so, right click the upload button and click Send Voice Message | /voicemessage sends an Ogg file. Phoenix records voice messages itself ("Record Voice Message" in the + menu), so Cinder adds no recorder; the waveform estimate for speech-mode audio is kept on purpose |
| VolumeBooster | ⚠️ | Allows you to set the user and stream volume above the default maximum | Above 200% for the session. Across restarts as Vencord: synced as 200, kept here and put back when it comes back unchanged (not checked live; docs/triage/volume-booster.md) |
| WebContextMenus | 🚫 | Re-adds context menus missing in the web version of Discord: Links & Images (Copy/Open Link/Image), Text Area (Copy, Cut, Paste, SpellCheck) | Web only |
| WebKeybinds | 🚫 | Re-adds keybinds missing in the web version of Discord. Only works fully on Vesktop/Legcord, not inside your browser | Web only |
| WebPWA | 🚫 | Makes Discord installable as an App (PWA). Enables notification badges, global key-binds and Discord's custom title bar. | Browser only |
| WebRichPresence (arRPC) | 🚫 | Client plugin for arRPC to enable RPC on Discord Web (experimental) | Web only |
| WebScreenShare | 🚫 | Adds a screenshare options menu. Allows for changing resolution, framerate, encoding hints, and system audio settings. | Browser only |
| WebScreenShareFixes | 🚫 | Removes 2500kbps bitrate cap on chromium and vesktop clients, enables stereo stream audio with a higher bitrate, raises the start bitrate of streams, uses hardware H264 encoding, fixes CPU usage growing endlessly while screensharing and prevents local audio playback during thumbnail generation. | Web only |
| WhoReacted | ✅ | Renders the avatars of users who reacted to a message | Ported |
| XSOverlay | ✅ | Forwards discord notifications to XSOverlay, for easy viewing in VR | WebSocket or UDP from native code; Discord's should-notify rebuilt from the stores (mutes, levels, mentions); UDP checked live on Linux |
| YoutubeAdblock | 🚫 | Blocks ads in YouTube embeds | Merged into BetterYouTubeEmbeds; Electron webview |

## Platforms

| Platform | Status | Notes |
|---|:-:|---|
| Windows (x64) | ✅ | Main platform: plugin statuses above are for Windows unless the note says otherwise |
| macOS (arm64) | ⚠️ | Installer, gateway, REST, settings pages, chat bar buttons, decorations, message menu, toasts and notices work. Stubbed for now (`runtime/platform/mac/unported_mac.cpp`): themes, modals, reading or writing the message box draft, MessageClickActions' click position, menus opened by plugins, images inside text |
| Linux (x86-64) | ⚠️ | Works, tried in Discord 2.0.102170 and 2.0.101989 against a made-up server ([live rig](runtime/test/live/README.md); [each feature and plugin, against Windows](docs/linux-status.md)): JS plugins, gateway and REST hooks, instant delivery of Cinder's own events, the settings pages and their search, themes, toasts, notices, dialogs, pictures in text, plugin items in all eight right-click menus and menus that plugins open, message decorations, names, colours and times, elements above and below a message, the hover bar, spoilers, links, the loading screen's tip, Discord's own icons (`@api/Assets`), member, DM, channel (with clicks) and voice rows, the place above the account panel, Cinder's slash commands and cancelled messages at Enter, the message box's text, stickers, GIFs, counter, `:` autocomplete and "+" button, plugin keybinds on X11, and opening a channel or message. Not there: icons on names whose effect runs. Not tried yet: sound, a tray, a real graphics card. Where a build's Enter hook is not found, a typed slash command of Cinder's runs from the request of its message, which is refused, so its text is not posted |
| Windows (arm64) | 🚧 | In progress. Patch maps from the mac arm64 finders and win arm64 locators (63 symbols on stable 2.0.101989, every required one) with ARM64 entry-loader and crash-reports-off edits, and a runtime that builds for ARM64 ([docs/building.md](docs/building.md)). Not yet: its hooks into Discord, the installer, a run on a device |
| macOS (Intel x64) | ➖ | Planned. Not started |
| Linux (arm64) | ➖ | Planned. Not started |
| iOS (`.ipa`) | ➖ | Planned for later: a Cinder build of the mobile app. Not started |
| Android (`.apk`) | ➖ | Planned for later: a Cinder build of the mobile app. Not started |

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
| Linux: Phoenix builds | ⚠️ | `install.sh` downloads Discord's own build when there is none; `install-linux.sh` needs one that is already there |
| Sandbox test runs | ✅ | Windows Sandbox configs for offline test runs (`sandbox/`) |

## Settings

| Part | Status | Notes |
|---|:-:|---|
| Cinder pages in Discord's settings | ✅ | "Cinder" row in User Settings (or Ctrl+Shift+F10 on Windows): Cinder, Plugins, Themes |
| Plugin settings | ✅ | Per-plugin settings modals from `definePluginSettings` |
| Backup and Restore | ✅ | Export to a file; import a Cinder or a Vencord settings backup, which shows its changes first |
| Settings footer | ✅ | "Cinder X.Y.Z (commit)" under Discord's build line, like Vencord's row |
| Themes page on macOS | ⌛ | Needs another settings page source on macOS (only Cinder and Plugins are borrowed) |
| Cloud settings sync | ➖ | Vencord's SettingsSync; nothing in Cinder yet |

## Plugin API

What Cinder gives plugins, next to what Vencord's `src/api` has. Built-in plugins live in `runtime/plugins/<name>/` like Vencord's; how to write one is in [docs/writing-plugins.md](docs/writing-plugins.md).

| Vencord API | Status | Cinder |
|---|:-:|---|
| Badges | ✅ | `@api/Badges`. Phoenix limits: images from Discord's CDN only, no components or onClick |
| ChatButtons | ✅ | `@api/ChatButtons` |
| Commands | 🧩 | `@api/Commands`, subcommands included; not listed in Phoenix's command picker |
| ContextMenu | ✅ | `@api/ContextMenu`, `openContextMenu` |
| DataStore | ✅ | `@api/DataStore` |
| MemberListDecorators | ⚠️ | `@api/MemberListDecorators`: member list and DM rows, icon tooltips on hover on Windows (not checked live yet) |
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
| Themes on Linux | ✅ | Checked live on 2.0.102170 and 2.0.101989 |
| Themes on macOS | ⌛ | Needs a Themes page source and the theme symbols mapped on macOS ([docs/mac-ui-abi.md](docs/mac-ui-abi.md)) |

Details: [docs/themes.md](docs/themes.md), [docs/themes-research.md](docs/themes-research.md).

## Updates and versions

| Part | Status | Notes |
|---|:-:|---|
| Version from commit titles | ✅ | `tools/version.py` works out X.Y.Z from Conventional Commit titles ([CONTRIBUTING.md](CONTRIBUTING.md)) |
| Commit title checks | ✅ | `tools/commit-title.mjs`, a `commit-msg` hook, and review of PR titles |
| Following Discord updates | ✅ | Each start (or the Windows watcher) repatches a new Phoenix build; Linux rescans it |
| Updating Cinder on Windows | ✅ | Checks every 6 hours and asks before it installs; can also do it by itself or stay off. Goes back to the last version if the new one can't patch Discord |
| Updating Cinder on Linux | ✅ | `cinder --update`; tells you about a new release when you open Discord, and the Updater page installs it (seen with a made-up release). An install from a git checkout pulls and reinstalls |
| Updating Cinder on macOS | ⚠️ | Run a newer installer and click Repair / Update; Cinder doesn't update itself there yet |
| Updater page | ⚠️ | **Plugins → Updater**: check, update now, restart. Windows and Linux; not on macOS yet |
| Public release | ➖ | None yet, so there is nothing to update to. Until then, build from source ([docs/development.md](docs/development.md)) |

## Known issues

| Issue | Status | Notes |
|---|:-:|---|
| Toasts on Windows 2.0.101652 | 🚧 | `showToast` reaches Phoenix's toast function without an error, but nothing shows (Phoenix's own "Copy Message Link" shows none either); being looked into |
| Sending our own presence | ⌛ | Cinder only changes the presence updates Discord sends, so CustomRPC's and MusicRichPresence's changes show with the next one |

## Keeping this up to date

Every PR that changes a plugin's status updates its row here and its row, if it has one, in [docs/plugin-status.md](docs/plugin-status.md) in the same PR, and moves the "Last updated" date. Keep notes to one short line; one of more than 300 characters goes in `plugin-status.md`, by name, with a short one here. Recount the Summary when a status changes. New parts of Cinder that aren't plugins get a row in the section they belong to (or a new section).
