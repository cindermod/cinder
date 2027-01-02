# Cinder progress

Where Cinder (a Vencord-style mod for Discord's native "Phoenix" client) stands, plugin by plugin and part by part.

Last updated: 2026-12-28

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

✅ 86 · 🧩 9 · ⚠️ 53 · 🚧 0 · ⌛ 4 · ❌ 15 · 🏠 6 · 🚫 30 · ➖ 0

203 plugins: 189 from [Vencord at 39263b0](https://github.com/Vendicated/Vencord/tree/39263b01c71bc93d0c31dab5df4d28dfc99f29aa/src/plugins), including its `_api` and `_core` entries, nine additions from other sources and five older entries that Vencord removed or merged.

Cinder bundles 136 plugin folders. The table also tracks built-in features, alternatives and plugins that do not apply to Phoenix.

## Plugins

The statuses refer to Windows unless a row says otherwise. See [Linux support](docs/linux-plugins.md), [detailed plugin notes](docs/plugin-status.md) and [what it would take to port more plugins](docs/vencord-triage.md).

A ❌ marked "Triage:" comes from the triage of 2026-12-14, which called UI-only plugins impossible. Cinder has drawn into Phoenix's UI for many such plugins since (CallTimer, ReplyTimestamp, SpotifyControls), so some of these may be worth a second look.

| Plugin | Status | What it does | Notes |
|---|:-:|---|---|
| AccountPanelServerProfile | ⚠️ | Right click your account panel in the bottom left to view your profile in the current server | Right-click the account panel for your server profile; no Prioritize option. On 2.0.101989 the menu comes from a layer over the account row: it opened there in a test build at 100 % scaling. The full profile opens (live, 2.0.102170); Vencord: the small one |
| AddAttachments | ✅ | Allows you to add new attachments while editing messages | Vencord's button over your messages (Windows; elsewhere in the message menu) with a file picker; no paste |
| AlwaysAnimate | ❌ | Animates anything that can be animated | Triage: needs a render hook for animation gating |
| AlwaysExpandRoles | ✅ | Always expands the role list in profile popouts | Profile role lists start expanded, collapse button works |
| AlwaysTrust | ✅ | Removes the annoying untrusted domain and suspicious file popup | Links open without the "Leaving Discord" dialog (domain) and without the "Potential Dangerous Download" warning (file), as in Vencord: Phoenix's link opener (getOnClick) gets "trusted" from its trusted-domain check, and it and the attachment link classifier get "no warning" from the suspicious download check, however the link was reached. The trusted-protocol check for non-web links keeps Phoenix's answer, as in Vencord, and so do the download check's other callers (the video player's link action, Activities' link requests). Both settings apply on the next click, without a restart. Windows only. Links checked live on 2.0.101989, both settings; attachments not yet |
| AnonymiseFileNames | ✅ | Anonymise uploaded file names | Renames uploads; no per-file toggle, the default setting decides. Checked live on Linux (2.0.102204) |
| AutoDNDWhilePlaying | ⚠️ | Automatically updates your online status (online, idle, dnd) when launching games | Changes the synced status setting while Phoenix's presence has a detected game, puts it back after (as Vencord), with Vencord's rules per game (listed once they were played). Checked live on Linux (2.0.102204) with a made-up game |
| BadgeAPI | ✅ | API to add badges to users | Badges via the profile response. Phoenix limits: it only loads badge images from Discord's CDN and draws badges itself, so no images from other hosts, `component` badges or `onClick` |
| BetterFolders | ❌ | Shows server folders on dedicated sidebar and adds folder related improvements | Triage: needs a render hook for a folder sidebar |
| BetterFormatting | ✅ | Extra text formats when sending: ^^superscript^^, %%smallcaps%%, ##fullwidth##, &&upside down&& and more | Not in Vencord; BetterFormattingRedux port, all ten formats. Phoenix limit: its message box is native, so there is no formatting toolbar. A button in the chat bar has a menu of the formats; on Linux it copies the one you pick, as Cinder can't read the message box there yet |
| BetterGifAltText | ❌ | Change GIF alt text from simply being 'GIF' to containing the gif tags / filename | Triage: DOM alt text, nothing like it on Phoenix |
| BetterGifPicker | ⚠️ | Makes the gif picker open the favourite category by default | The GIF picker opens on Favorites; Windows only, checked live (2.0.102170) |
| BetterRoleContext | ⚠️ | Copy a role's colour, open its icon or view its members from the role menu. | Copy Role Color, View Role Icon, View Role Members in a window (checked live); no Edit Role; needs Developer Mode |
| BetterRoleDot | ❌ | Copy role colour on RoleDot (accessibility setting) click. Also allows using both RoleDot and coloured names simultaneously | Triage: needs a render hook for the role dot |
| BetterSearch | ⚠️ | Allows you to use channel message search options that aren't normally available | `runtime/plugins/betterSearch`: Vencord's filters (`includeNsfw:true`, `repliedToUserId:<id>`, `slop:<n>`, ...) typed as text in the search box are taken out of the search request and sent as Discord's parameters (`@api/Http` "url" handlers, not on macOS). No autocomplete entries for them (Phoenix's search box can't be patched). `test/betterSearch_test.mjs`; `slop:2 test` checked live on Windows (2.0.102170): results for "test", none with the plugin off; on Linux (2.0.102204) too |
| BetterSessions | ✅ | Name your signed-in devices, see when each was last used, and get notified about new ones. | New-session notifications. Names, exact times and the NEW mark are in a list in the plugin's settings, because Cinder can't draw into Discord's Devices page. No system and browser icons. List and Rename window checked live |
| BetterSettings | ❌ | Enhances your settings-menu-opening experience | Triage: settings UI changes, needs render hooks |
| BetterUploadButton | ✅ | Upload with a single click, open menu with right click | `runtime/plugins/betterUploadButton` (native: a click passes Phoenix's own double-click-to-upload, a right press on the "+" opens the menu) |
| BetterYouTubeEmbeds | 🚫 | Block ads & bypass UMG blocks | Electron webview script injection |
| BiggerStreamPreview | ✅ | Open a larger stream preview from the streamer's user menu. | Choose View Stream Preview to open a preview window. Open in Browser is a separate action. Cinder discards late previews after the stream ends. |
| BlockKeywords | ✅ | Blocks messages containing specific user-defined keywords, as if the user sending them was blocked. | Not in Vencord: Such a message is taken out, not folded away. From Equicord; loaded messages checked live on Linux (2.0.102204), arriving ones on Windows (2.0.102170) |
| BlockPhoenix | 🚫 | Keeps the desktop app from switching to Phoenix | Cinder runs on Phoenix itself |
| BlurNSFW | ⚠️ | Use Discord's spoiler blur for attachments in age-restricted channels. | Click to reveal an attachment. Link previews stay visible, and Discord's setting to always show spoilers still applies. |
| CallTimer | ⚠️ | Adds a timer to vcs | Voice panel timer; "In voice for ..." is in the user's right-click menu instead of the voice hover card (not checked live yet) |
| CharacterCounter | ✅ | Adds a character counter to the chat input | Native: The composer shows "count/max" starting at zero to keep the chat still. Yellow, orange and red near the limit, as Vencord. The number of selected characters isn't shown |
| ChatInputButtonAPI | ✅ | API to add buttons to the chat input | `@api/ChatButtons`: buttons left of the gift button, Windows and macOS |
| ClearURLs | ✅ | Automatically removes tracking elements from URLs you send | Ported |
| ClientTheme | ✅ | Recreation of the old client theme experiment. Add a color to your Discord client theme | Tints every theme's grey tokens through Cinder's themes, as Vencord's neutral variables (light from Phoenix's built-in light table); hex field and presets instead of a colour picker; contrast warning without the switch-theme button. Compared live in Darker; its darker shades since then not seen live yet |
| ColorSighted | ❌ | Removes the colorblind-friendly icons from statuses, just like 2015-2017 Discord | Tried with asset overrides (`@api/Assets`): checked live on 2.0.101989, Phoenix never loads `mana/status-*.svg` through its embedded asset lookup (the override hook sees other icons and lottie files, but no `mana/` path), so the idle, dnd and offline badges have to be found where they are drawn |
| CommandsAPI | 🧩 | Api required by anything that uses commands | `@api/Commands`: `/name ...` sent from the message box runs the command (`ui/composer.cpp` hooks Phoenix's submit, and its command picker's Enter, so a command typed in full goes before the row it highlights; Windows); not listed in Phoenix's picker |
| ConcatenatedComponentExtractor | 🚫 | Extract components that have been concatenated by the bundler | Webpack internals |
| ConsoleJanitor | 🚫 | Disables annoying console messages/errors | JS devtools only |
| ConsoleShortcuts | 🚫 | Adds shorter Aliases for many things on the window. Run `shortcutList` for a list. | JS devtools only |
| ContextMenuAPI | 🧩 | API for adding/removing items to/from context menus. | `contextMenus` + `@api/ContextMenu`; `ContextMenuApi.openContextMenu` opens a plugin's menu as a Phoenix menu at the click (Phoenix's context menu opener in its hook table, the one the role menu uses; checked live with SpotifyControls) |
| CopyEmojiMarkdown | ✅ | Copy a custom emoji as Discord markdown from the emoji picker menu. | "Copy Emoji Markdown" in the emoji picker's menu (custom emoji), with the Copy icon; checked live (the pasted text renders as the emoji). Needed the builder-chain menu support in `ui/nav_menus.cpp` (navId "expression-picker") |
| CopyFileContents | ✅ | Copy the contents of a text attachment from the message menu. | Ported. Checked live on Linux (2.0.102204) |
| CopyUserMention | ✅ | Adds a 'Copy User Mention' option to the user context menu. | Not in Vencord: from Equicord. User menu item; checked live on Windows (2.0.102170) |
| CopyUserURLs | ✅ | Adds a 'Copy User URL' option to the user context menu. | Vencord's "Copy User URL" at the end of the user menu (members, avatars, DM list), copying `<https://discord.com/users/ID>`, with Phoenix's Link icon (Vencord's LinkIcon). Checked live (Windows 2.0.102170, Linux 2.0.102204) |
| CrashHandler | 🚫 | Utility plugin for handling and possibly recovering from crashes without a restart | React crash recovery |
| CustomCommands | ✅ | Allows you to create custom slash commands / tags | Use tags as slash commands. The `/tags create` command opens a dialog. Verify the dialog and tag replies in Discord. |
| CustomIdle | ⚠️ | Allows you to set the time before Discord goes idle (or disable auto-idle) | Windows: your minutes (0: never) go into Phoenix's idle timer; a short time also starts phone notifications earlier. Linux and macOS: only 0. No "remain in idle". The settings are checked live on Linux (2.0.102204); neither the timer nor 0 on Linux is yet |
| CustomRPC | ⚠️ | Add a fully customisable Rich Presence (Game status) to your Discord profile | Activity added to your presence; shows at the next presence update |
| Dearrow | ✅ | Makes YouTube embed titles and thumbnails less sensationalist, powered by Dearrow | YouTube embeds get DeArrow's title and thumbnail; Vencord's button is a message menu item (Restore Original / Dearrow). Checked live on Linux (2.0.102204) |
| Decor | ❌ | Create and use your own custom avatar decorations, or pick your favorite from the presets. | Triage: external decoration assets; Phoenix draws Discord CDN ones only |
| DevCompanion | 🚫 | Dev Companion Plugin | Vencord dev tooling |
| DirectFileDownload | 🏠 | Directly download files from Discord instead of opening them in the browser | Phoenix's own download button already saves through a native Save As dialog (checked live) |
| DisableCallIdle | ⚠️ | Stay in an idle DM voice call after three minutes. | An idle DM call is not left; the move to an AFK channel is not covered. Windows and Linux Stable (2.0.102204), its effect in a real call hasn't been seen on Linux yet |
| DisableDeepLinks | 🚫 | Disables Discord's stupid deep linking feature which tries to force you to use their Desktop App | Web only |
| DontRoundMyTimestamps | ✅ | Always rounds relative timestamps down, so 7.6y becomes 7y instead of 8y | Native: replaces Phoenix's relative-time bucket (its port of moment) with the same logic using floor; labels may refresh up to half a unit late |
| DynamicImageModalAPI | 🚫 | Allows you to omit either width or height when opening an image modal | React modals |
| EditUsers | ⚠️ | Customize how users appear in your Discord client. | Names above messages, in the member list and in the DM list (Windows), a color for the name (above messages and in the member list, Windows), and pronouns. Edit User is in the user menu and a profile's "..." menu. Not in mentions; no pictures, cosmetics or tags. The menus and the color above messages are checked live; names and the member list's color not yet |
| Experiments | ✅ | Enable Access to Experiments & other dev-only features in Discord! | Unlocks Phoenix's DevTools sidebar (Ctrl+Shift+I). It also shows Discord's own Report a Bug button, which attaches a screenshot of your Discord to the report. Checked live on Linux (2.0.102204) |
| ExpressionManager | ⚠️ | Manage custom emojis and stickers, and copy or open sticker links. | Cloning an emoji uploads it straight to the selected server. Cloning a sticker opens a destination picker. Static emoji cloning and deletion were checked live. Sticker controls are in the message menu. Remove From Recents is unavailable. |
| F8Break | 🚫 | Pause the client when you press F8 with DevTools (+ breakpoints) open. | JS devtools only |
| FakeNitro | ✅ | Change how custom emoji and sticker links appear in the client. | The client has no separate stream quality switch. Higher quality streaming is unverified. |
| FakeProfileThemes | ⚠️ | Allows profile theming by hiding the colors in your bio thanks to invisible 3y3 encoding | 3y3 themes shown on profiles; "Copy 3y3" with colour swatches and a small preview in the settings; no section in the profile editor; the settings and "Copy 3y3" checked live on Linux (2.0.102204), a theme on a profile not yet |
| FavoriteEmojiFirst | ✅ | Puts your favorite emoji first in the emoji autocomplete. | Native: favourites first in the `:` autocomplete, kept in sync with the account's favourites (frecency settings via Phoenix's REST client and gateway updates). Vencord's maxCount lift is not ported (Phoenix's list looks capped at 50, not Discord's 10) |
| FixCodeblockGap | 🏠 | Removes the gap between codeblocks and text below it | Phoenix leaves no gap under code blocks |
| FixDiscordCss | 🚫 | Fixes Discord's css lag | CSS only |
| FixImagesQuality | ⌛ | Improves quality of images by loading them at their original resolution | Needs a hook on Phoenix's media loader |
| FixSpotifyEmbeds | 🚫 | Fixes spotify embeds being incredibly loud by letting you customise the volume | Electron webview audio |
| FixYoutubeEmbeds | 🚫 | Fixes YouTube embeds that refuse to play ("Video unavailable") | Merged into BetterYouTubeEmbeds; Electron webview |
| ForceOwnerCrown | ✅ | Force the owner crown next to usernames even if the server is large. | Native: member list rows take the crown from GuildStore's owner (MemberRowProps +0x29e), as Vencord's. Checked: a hoisted Administrator role makes Phoenix hide the crown; the plugin brings it back |
| FriendInvites | ✅ | Create and manage friend invite links via slash commands (/create friend invite, /view friend invites, /revoke friend invites). | Vencord's three slash commands, run when sent (Phoenix's picker does not list them); needs the multi-word command names in `js/@api/Commands.js` (not checked live) |
| FriendsSince | 🏠 | Shows when you became friends with someone in their profile | Stock Discord feature now (removed from Vencord) |
| FullSearchContext | ⚠️ | Add plugin actions to search results and Copy Text when the message text is available. | Copy Text and plugin menu items on search results; Reply, reactions and Discord's other items missing. Checked live on Windows and Linux (2.0.102204) |
| FullUserInChatbox | 🏠 | Shows the full user mention (name, colour) in the message box instead of plain text | Stock Discord feature now (removed from Vencord) |
| GameActivityToggle | ✅ | Choose whether your status shows game and Spotify activity in Cinder Settings. | The switches are in the plugin's settings. Changes may take until the next activity or status update to appear. |
| GifPaste | ⚠️ | Makes picking a gif in the gif picker insert a link into the chatbox instead of instantly sending it | Picking a GIF in the chat box's picker takes Phoenix's own Shift+click path: the link goes into the message box (after a space if the text doesn't end in one), nothing is sent. The picker closes. Windows only, checked live (2.0.102170) |
| GifProviderSwitcher | ⚠️ | Allows you to use Tenor or Giphy GIF search instead of Klipy | Phoenix's /gifs responses answered from Tenor or Giphy (waits up to 4 s, else Klipy's stay). Checked live. `/tenor <search>` opens a window with the results, a click sends one (not checked live yet). No provider selector in the picker |
| GreetStickerPicker | ⚠️ | Choose a welcome sticker from a join message's menu. | The picker is in the join message's own menu (Phoenix's Wave button takes no right-click): greet mode, the six welcome stickers, multi-greet; the menu checked live on Linux (2.0.102204) (multi-greet off), sending one greet on Windows (2.0.102170) |
| HideMedia | ✅ | Hide attachments and embeds for individual messages via the hover button | Was HideAttachments. Vencord's button over a message (Windows; elsewhere "Hide Media" / "Show Media" in the message menu); kept across restarts |
| IgnoreActivities | ✅ | Hide activities from your status by type, application ID or name. | Filters outgoing activity using the lists in the plugin's settings. Checked live on Linux (2.0.102204) |
| iLoveSpam | ✅ | Do not hide messages from 'likely spammers' | Clears the spammer flag in new, edited and history messages |
| ImageFilename | ⚠️ | Show image and GIF file names or links below messages. | Tenor, Giphy and Imgur always show links. A file name checked live. |
| ImageLink | ✅ | Never hide image links in messages, even if it's the only content | The link stays shown above its image or gif, in replies too; Windows only, messages checked live, replies and message requests not yet |
| ImageZoom | ❌ | Lets you zoom in to images and gifs. Use scroll wheel to zoom in and shift + scroll wheel to increase lens radius / size | Triage: needs an image viewer render hook |
| ImplicitRelationships | ⚠️ | See frequent contacts who aren't friends. Open the list in the plugin's settings. | The list is in the plugin's settings instead of the Friends tab (Phoenix's Friends page takes no new section): the people Discord's affinities say you talk to most who aren't friends, blocked, pending or ignored, by affinity or by name, with Message and Profile. The list and its sorting checked live on Linux (2.0.102204), Message and Profile not yet |
| InRole | ✅ | Find loaded members of a role from the role menu or /inrole. | Not in Vencord: Only members Discord has loaded; the role menu needs Developer Mode. From Equicord; the window from the role menu checked live |
| IrcColors | ⚠️ | Makes username colors in chat unique, like in IRC clients | The name above a message and in the member list (that not seen live yet), with Vencord's colours and settings; one that can't be read on the chat's background is made lighter or darker. Names with a gradient keep it. Windows only (2.0.101989 and 2.0.102170). Seen live on 2.0.101989, its settings not yet |
| JumpToTop | ✅ | Adds a button to jump to the first message in a channel | Up arrow before the buttons at the top of the channel, as Vencord (Windows; elsewhere in the chat bar); opens the first message through Phoenix's discord:// handler. Both arrows checked live, the one at the top on Windows 2.0.102170 |
| KeepCurrentChannel | ✅ | Attempt to navigate to the channel you were in before switching accounts or loading Discord. | Reopens the saved channel at start through Phoenix's discord:// handler, once the channel is known. Checked live on 2.0.101989 |
| KeywordNotify | ✅ | Sends a notification if a given message matches certain keywords or regexes | Not in Vencord: No "Keywords" tab in the inbox. From Equicord; the settings and the highlight on loaded messages checked live on Linux (2.0.102204), on Windows (2.0.102170) an arriving message is marked as a mention; that a desktop notification comes of it is not proven yet |
| LoadingQuotes | ⚠️ | Replace Discords loading quotes | Quotes in the connecting screen's "Did you know" tip; Windows only, not checked live yet |
| MemberCount | ✅ | Shows how many members a server has, how many are online and how many are in voice channels | Above the member list, as Vencord (on Windows, needs the next signed map; elsewhere in the menu on a message). Not in the server's tooltip |
| MemberListDecoratorsAPI | ⚠️ | API to add decorators to member list (both in servers and DMs) | Text and icons after names in member list and DM rows; an icon in a Tooltip shows it on hover (Windows; hover not checked live yet) |
| MentionAvatars | ❌ | Shows user avatars and role icons inside mentions | Triage: render-only |
| MessageAccessoriesAPI | 🧩 | API to add message accessories. | `runtime/js/@api/MessageAccessories.js` (a slot per message row, `ui/ui_inject.cpp`; Cinder's `{ top: true }` draws an accessory above the message text instead: `ui/message_top.cpp` on Windows, `platform/mac/message_top_mac.cpp` on macOS, checked live there) |
| MessageClickActions | ✅ | Hold Backspace and click to delete, double click to edit/reply | Double-click edit/reply, Backspace+click delete; not on macOS yet. Linux: double-clicks and Backspace+click checked live |
| MessageDecorationsAPI | ✅ | API to add decorations to messages | @api/MessageDecorations (text after the header time); a `Tooltip`'s text in a decoration goes under the full date in Phoenix's own tooltip on the time (checked live on 2.0.101652 with PlatformIndicators) |
| MessageEventsAPI | 🧩 | Api required by anything using message events. | `@api/MessageEvents`, `onBeforeMessageSend`; async listeners are awaited, network included, for up to 5 s (`__native.waitIO`) |
| MessageLatency | ✅ | Displays an indicator for messages that took ≥n seconds to send | Vencord's signal-bars icon after the header time (message decorations), its tooltip as a line in the time's tooltip; bars Vencord greys out are drawn faded (icons in text have one colour) |
| MessageLinkEmbeds | ⚠️ | Adds a preview to messages that link another message | A card under the message (message accessory) with the linked message's place, author, time, text, images, reactions and a line per other file; fetched when not loaded. Vencord's automod embeds setting picks a smaller card (checked live on Linux (2.0.102204)). The text through Cinder's Parser: code blocks, quotes, headings, lists and all-bold lines drawn; other inline styles shown as plain words, spoilers hidden (not checked live yet). Its pictures on Linux: checked against a pretend Discord. Still missing: inline styles mid-line and message components (Phoenix draws Discord's own embed itself, so the card is Cinder's). Checked live |
| MessageLogger | ⚠️ | Temporarily logs deleted and edited messages. | Deletes (bulk deletes too), edit history and deleted attachments kept, red text or red overlay, grey pictures (Linux); no collapsing |
| MessagePopoverAPI | 🧩 | API to add buttons to message popovers. | `messagePopoverButton` and `@api/MessagePopover`, on Windows; elsewhere plugins use the message menu |
| MessageUpdaterAPI | 🧩 | API for updating and re-rendering messages. | `FluxDispatcher.dispatch` of a MESSAGE_UPDATE |
| MoreQuickReactions | ⚠️ | Increases the number of reactions available in the Quick React hover menu | The setting works as in Vencord (0 to 42) on Windows; not on Linux. A changed setting shows when Discord makes the list again. Not checked live yet: needs the next signed map |
| MusicRichPresence | ⚠️ | Rich Presence for Last.FM/Listenbrainz | Song added to your presence; a new one shows at the next presence update, as with CustomRPC. Last.fm only with your own API key. Checked live on Linux (2.0.102204) with a ListenBrainz-compatible server of our own; Last.fm and listenbrainz.org not yet |
| MutedServersActivityBadge | ❌ | Keeps the servers activity badge visible even when server is muted. | Triage: server list render condition |
| MutualGroupDMs | ✅ | See which group DMs you share with the author in the message menu. | Ported. Checked live on Linux (2.0.102204) |
| NewGuildSettings | ✅ | Automatically mute new servers and change various other settings upon joining | Ported. Checked live on Linux (2.0.102204): "Apply NewGuildSettings" in the server menu; joining a server not tried |
| NoBlockedMessages | ⚠️ | Hides all blocked/ignored messages from chat completely | Drops live messages and filters history pages. On Windows and Linux, pages before or after a message are fetched at twice their size while anyone is blocked or ignored and cut back natively to the size asked (the messages next to the anchor), so scrolling up doesn't stop early (checked live on Windows). Messages loaded before the block still show as Discord's row "N blocked messages"; on macOS, where Cinder rewrites no URLs, a filtered page can come back short |
| NoDevtoolsWarning | 🚫 | Disables the 'HOLD UP' banner in the console. As a side effect, also prevents Discord from hiding your token, which prevents random logouts. | JS devtools only |
| NoF1 | ✅ | Disables F1 help bind. | Ported |
| NoMaskedUrlPaste | ⚠️ | Pasting a link while having text selected will not paste as masked URL | Pasting a link over selected text pastes the link: the rich text editors' paste-a-link hook answers "not a link", so no `[text](link)` is made. Windows only. Checked live on Windows (2.0.102170) |
| NoMiddleClickPaste | 🚫 | Disable Linux middle-click paste - Linux only | Linux DOM only |
| NoMosaic | ❌ | Removes Discord image mosaic | Triage 2026-12-19: on 2.0.101989 no column count to force; the grid is a layout function's rows of tiles (Rust Vecs Phoenix frees), with fixups after it keyed to the item count. 2.0.101321 and 2.0.101652 lay out media with other code (mana_gpui layout_image) |
| NoOnboardingDelay | 🏠 | Skips the slow and annoying onboarding delay | Phoenix's onboarding cover has no fixed delay: it only waits for the onboarding data (static, 2.0.101989); not checked live |
| NoPendingCount | ⚠️ | Hide the friend request badge and the Message Requests badge, and leave both out of the combined count. | Nitro offers keep their count. Windows and Linux Stable (2.0.102204), checked live on Linux. |
| NoProfileThemes | ✅ | Hide other users' profile themes when Discord fetches their profiles. | Cached profiles can keep their previous colours until the next fetch. Your own profile is unchanged. Checked live (2.0.102170). |
| NoReplyMention | ✅ | Disables reply pings by default | With Shift inversion enabled, Shift changes the suggested mention for a double-click reply if MessageClickActions has no required modifier. The final send check applies your lists and leaves a disabled ping off. Checked live on Linux (2.0.102204) |
| NormalizeMessageLinks | 🏠 | Rewrites ptb./canary. Discord message links to plain discord.com links | Equicord plugin; Phoenix already copies discord.com links |
| NoServerEmojis | ⚠️ | Do not show server emojis in the autocomplete menu. | Server emoji left out of the `:` autocomplete (onlyUnicode / currentServer / all, as Vencord). Off on 2.0.101321 (its row drop is not found). Windows only. Checked live (2.0.102170), with the plugin off and on |
| NoSystemBadge | ⚠️ | Disables the taskbar and system tray unread count badge. | No unread badge on the taskbar button (Phoenix's SetOverlayIcon is set without its icon), and the tray shows its plain icon instead of the unread one (the tray loader's unread state is read as plain; in a call, muted and the rest stay). Windows only. Checked live (2.0.102170) |
| NoticesAPI | 🧩 | Fixes notices being automatically dismissed | `@api/Notices` in Phoenix's notice bar (`core/notice.cpp`): text, colour, button and close, queued like Vencord's |
| NotificationVolume | ⚠️ | Save your ears and set a separate volume for notifications and in-app sounds | The app's own sounds play at the plugin's share of the volume; Windows and Linux Stable (2.0.102204), checked live on Linux |
| NoTrack | ✅ | Disable Discord's tracking (analytics/'science'), metrics and Sentry crash reporting | Analytics batches blocked (checked live); crash reports off via the patcher |
| NoTypingAnimation | ⚠️ | Disables the CPU-intensive typing dots animation | The typing dots stay still: their call to gpui's animation driver gets a no-animation spec, so Phoenix draws them as when not animating and schedules no frames for them. Windows only. Not checked live yet |
| NoUnblockToJump | ⚠️ | Allows you to jump to messages of blocked or ignored users and likely spammers without unblocking them | A jump to a blocked or ignored user's message, or a likely spammer's, goes to the message instead of Phoenix's "unblock to jump" dialog (and moderators' "Are you sure?"), as Vencord's (moderators' "Are you sure?" for a likely spammer goes too): Phoenix's jump rejection check answers allowed, for every jump (pins, search, inbox, replies and message links). Windows only. A reply's jump checked live on 2.0.102170 with a made-up block |
| oneko | ⚠️ | Cat follow mouse (real) | The cat of oneko.js walks in a small click-through window of Cinder's own above Discord, while Discord is in front. Windows only. Checked live on Windows (2.0.102170) |
| OnePingPerDM | ✅ | If unread messages are sent by a user in DMs multiple times, you'll only receive one audio ping. Read the messages to reset the limit | Later DM messages marked silent while the DM is unread. Checked live on Linux (2.0.102204) with made-up DMs |
| OpenInApp | ✅ | Open links in their respective apps instead of your browser | Ported |
| OverrideForumDefaults | ✅ | Allows you to override default forum layout/sort order. you can still change it on a per-channel basis | Native: Phoenix's forum default getters answer with the settings, as Vencord; Windows and Linux Stable (2.0.102204); Gallery by Date Posted checked live on Windows (2.0.102170) and Linux |
| PauseInvitesForever | ✅ | Brings back the option to pause invites indefinitely that stupit Discord removed. | Ported. On Linux (2.0.102204) the menu item and its question were checked live; Discord refused the pause on the test server (Missing Access) |
| PermissionFreeWill | ⌛ | Disables the client-side restrictions for channel permission management. | Needs hooks on the server settings lockout guards |
| PermissionsViewer | ✅ | View the permissions a user or channel has, and the roles of a server | Modal from user, channel and server menus; no View As Role |
| petpet | ✅ | Adds a /petpet slash command to create headpet gifs from any image | /petpet url:, user: or image (the attachment option opens the system Open dialog when the command runs, @api/Commands); the GIF is sent right away |
| PictureInPicture | ⚠️ | Keep videos and voice messages playing in Discord's floating player when scrolling or switching channels. | Phoenix's floating player: Phoenix's own media picture-in-picture (`2026-11-media-picture-in-picture`) is forced on while the plugin is, so a playing video or voice message keeps playing in a floating card when you switch channels or scroll away (drag, move to a corner, jump to the message, close). Not Vencord's pop-out button (no browser PiP window on Phoenix) and no "loop" setting. Windows only. No effect seen live on 2.0.102170: the player needs a Discord setting that wasn't found |
| PinDMs | ✅ | Allows you to pin private channels to the top of your DM list. To pin/unpin or re-order pins, right click DMs | Pins and categories, grouped by category as Vencord shows them. Closed pinned DMs stay pinned when reopened. Pins sit right under Phoenix's own pinned DMs (checked live on 2.0.101989). Phoenix limit for now: category headers aren't drawn, because Phoenix's DM list can't be made to leave room for them yet (a taller row overlapped the next one, live). Until then "Pin DMs" in a DM's menu opens a window to choose, edit, move and delete categories |
| PlainFolderIcon | ❌ | Dont show the small guild icons in folders | Triage: render-only |
| PlatformIndicators | ⚠️ | Adds platform indicators (Desktop, Mobile, Web...) to users | Icons in messages (20 px with a gap on Windows, not seen in a real Discord yet), member list and DMs; profile badges as Cinder-server emoji; tooltips in messages, and on hover in the member list and DMs on Windows, hosted by the server list's Home button (badges and the member list's tooltips checked live on Windows 2.0.102170) |
| PreviewMessage | ⚠️ | Lets you preview your message before sending it. | Chat bar button and /preview; attachments not previewed (Phoenix's pending uploads have no reader; docs/plugin-status.md) |
| QuickMention | ✅ | Adds a quick mention button to the message actions bar | Vencord's button over a message (Windows; elsewhere a message menu item): adds `<@id> ` to the end of the message box. Checked live |
| QuickReply | ⚠️ | Reply to (ctrl + up/down) and edit (ctrl + shift + up/down) messages via keybinds | Ctrl(+Shift)+Up/Down start Phoenix's Reply/Edit on the next message (plugin keybinds; native runs them by id). Checked live on 2.0.101652. Jumps to a message more than 10 from where the view is (Phoenix doesn't tell plugins what is on screen), and back down; the reply starts once the jump has moved the view (a held key's presses wait too). Reply and the jump up checked live on 2.0.102170; the way back down and Edit after a jump not. With a thread open beside its channel, the keys work in the chat you clicked last (reply and edit checked live on Windows 2.0.102170) |
| ReactErrorDecoder | 🚫 | Replaces "Minified React Error" with the actual error. | React only |
| ReadAllNotificationsButton | ✅ | Mark unread channels across all servers as read from the server menu. | Choose Read All Notifications (All Servers). Where server menus are unavailable, the command appears in the message menu. |
| RelationshipNotifier | ✅ | Notifies you when a friend, group chat, or server removes you. | Ported |
| ReplaceGoogleSearch | ✅ | Replaces the Google search with different Engine(s) | Searches the whole message text (no text selection on Phoenix). Checked live on Linux (2.0.102204) |
| ReplyTimestamp | ✅ | Shows a timestamp on replied-message previews | Native: "Name [6:39 PM]" on reply previews (calendar format on other days, Phoenix's 12/24 h clock); the time sits inside the name, so it takes the name's colour |
| RevealAllSpoilers | ⚠️ | Reveal text spoilers in the selected message or in cached messages in the channel. | Ctrl-click a message or choose Reveal Spoilers from its menu. Ctrl+Shift-click also includes the open channel's cached messages (up to 500). The reveal resets on a channel change and leaves images and files alone. Only on Windows (2.0.101989, 2.0.102170, 2.0.102335 and 2.0.102344) and Linux Stable (2.0.102204), not on Linux Canary yet. Checked live on 2.0.101989, 2.0.102170 and Linux. |
| ReverseImageSearch | ✅ | Use Search Image in the message menu to search for its first available image. | Search Image uses the first usable image attachment, then falls back to an embed image or thumbnail. The selected engine receives the image link. |
| ReviewDB | ⚠️ | View user and server reviews from menus. Sign in to ReviewDB to write a review. | View Reviews in the user and server menus and a profile's "..." menu opens the reviews modal; reviews have Discord's markdown. Logged in (asks first, in the modal or settings): write, vote, delete, report, block, new-review and ReviewDB notices. No profile card (native). Markdown, badge names on hover and the profile menu not checked live yet |
| RoleColorEverywhere | ⚠️ | Adds the top role color anywhere possible | Voice list (not on Windows 2.0.102170), mentions, role headers, also with the name colors of EditUsers (checked live in mentions); not reactors, polls, message text |
| SecretRingToneEnabler | ⚠️ | Always play the secret version of the discord ringtone (except during special ringtone events) | The incoming call ring is always a secret one; Windows and Linux Stable (2.0.102204), checked live on Linux |
| SendTimestamps | ✅ | Send timestamps easily via chat box button & text shortcuts. The settings show examples. | Text shortcut and picker modal; the date is a text field |
| ServerInfo | ✅ | Allows you to view info about a server | Vencord's modal with its four tabs; the server icon (acronym when there is none), the banner, the owner's avatar and member avatars, user tabs list members Cinder has seen |
| ServerListAPI | 🧩 | Api required for plugins that modify the server list | `@api/ServerList` slots below the Home button |
| ServerListIndicators | ✅ | Add online friend count or server count in the server list | Ported. Checked live on Linux (2.0.102204) |
| Settings | 🧩 | Adds Settings UI and debug info | Cinder's own settings pages, plus the Cinder version row in the footer |
| ShikiCodeblocks | ⚠️ | Apply VS Code theme colours to Discord's built-in code highlighting. | Theme colours on Phoenix's tokens in every Discord theme, theme background at bgOpacity, a preview in the settings; inline code changes too; no language name, icons or line numbers. Checked live on Windows. |
| ShowAllMessageButtons | ✅ | Always show all message buttons no matter if you are holding the shift key or not. | Hover bar always has the Shift extras; unlike Vencord, the quick reactions and "…" stay (Vencord: Delete in place of "…") |
| ShowConnections | ✅ | Choose Connections in a message menu to see the author's public linked accounts. | Ported |
| ShowHiddenChannels | ✅ | Shows hidden channels. Discord heavily limited this functionality. More info in the plugin settings. | Local overwrites, on and off without a restart; nothing sent to Discord for a hidden channel (voice join kept out, typing/sending/fetching blocked); lock icon (Windows; elsewhere a 🔒 prefix); lock screen as a modal (on open and from the channel menu), no paid tiers; not checked live yet |
| ShowHiddenThings | ⚠️ | Show member timeouts in chat and paused invites in the server menu. | Timeouts; paused invites as a greyed out row in the server menu, not a tooltip (checked live on Windows). Mod view needs a UI hook |
| ShowMeYourName | ✅ | Display usernames next to nicks, or no nicks at all | Header author name; the suffix is not dimmed. In Replies is Windows only, not checked live yet |
| ShowTimeoutDuration | ✅ | Open a message menu to see the time left on the author's timeout. | Ported. Checked live on Linux (2.0.102204) |
| SilentMessageToggle | ✅ | Adds a button to the chat bar to toggle sending a silent message. | Vencord's chat bar button (bell, crossed out while off; checked live in a test server), flag `SUPPRESS_NOTIFICATIONS` on send, also for files that take long to upload (not checked live). The slash is not red (icons are one colour). With a thread open beside its channel, each message box has its own button; turning one on turns the other off (checked live on Windows 2.0.102170) |
| SilentTyping | ✅ | Hide that you are typing | The typing request (`POST /channels/:id/typing`) is blocked; Vencord's chat bar button (`showIcon`, checked live: toggles `isEnabled`) and `/silenttype`. Not here: the message box context menu entry (Phoenix's message box has none Cinder can extend) |
| SortFriendRequests | ❌ | Sorts friend requests by date of receipt | Triage: Friends UI |
| SpotifyControls | ✅ | Adds a Spotify player above the account panel | Player above the account panel (on 2.0.101989, where the panel is a frame region, its slot goes into the panel's own cards: not checked live yet). Phoenix limit: its menus have no slider row, so the volume slider is Lower/Raise menu items. Follows Discord's zoom, as everything Cinder draws does (not seen in a real Discord yet) |
| SpotifyCrack | ⚠️ | Changes Spotify's automatic pause behavior in voice chat. | The idle activity setting records what happens for testing. There is no listen-along option. |
| SpotifyShareCommands | ✅ | Share your current Spotify track, album or artist via slash command (/track, /album, /artist) | /track, /album, /artist |
| StartupTimings | 🚫 | Adds Startup Timings to the Settings menu | Electron/React timings |
| StickerPaste | ⚠️ | Makes picking a sticker in the sticker picker insert it into the chatbox instead of instantly sending | A sticker from the picker goes in the message box, as Phoenix does when there is text there. Autocomplete and suggestions keep Phoenix's choice. Windows only (2.0.101989, 2.0.102170, 2.0.102335 and 2.0.102344): elsewhere, or when the client is busy, a picked sticker is still sent at once. Not checked live yet |
| StreamerModeOnStream | ⌛ | Automatically enables streamer mode when you start streaming in Discord | Needs a way to toggle Phoenix's streamer mode |
| Summaries | 🚫 | Shows Discord's AI conversation summaries in channels that have them | Removed from Vencord; Discord killed the feature |
| SuperReactionTweaks | ⌛ | Customize the limit of Super Reactions playing at once, and super react by default | Play limit: nothing to limit (Phoenix played no burst animations for incoming super reactions in the sandbox); super react by default needs Nitro to test, picker toggle not located |
| SupportHelper | 🚫 | Helps us provide support to you | Vencord support server tooling |
| TextReplace | ✅ | Replace text in your messages. You can find pre-made rules in the #textreplace-rules channel in Vencord's Server | Vencord's rules and editor; Move Up/Down instead of dragging. Checked live on Linux (2.0.102204) |
| ThemeAttributes | 🚫 | Adds data attributes to various elements for theming purposes | CSS only |
| ToneIndicators | ✅ | Show what tone indicators like /srs, /gen, etc. mean, under the message they are in. | Not in Vencord: A line under the message instead of a tooltip. From Equicord; checked live on Windows (2.0.102170) |
| Translate | ✅ | Translate messages with Google Translate, DeepL or Kagi. | Click the Translate button to open language settings. Shift-click (not on macOS) or right-click it to toggle Auto Translate. |
| TypingIndicator | ⚠️ | Show who is typing with avatars or dots beside supported channel names. | Right on voice rows; text, forum and thread rows show typing late and keep it too long (seen on Windows 2.0.102170; needs a new finder); not on macOS |
| TypingTweaks | ⚠️ | Show avatars and role colours in the typing indicator | Role colours, avatars, several-typers text with avatars and, on Windows, role colours on its names (checked live on Windows), also with the name colors of EditUsers; only colours on macOS |
| Unindent | ✅ | Trims leading indentation from codeblocks | Ported. Checked live on Linux (2.0.102204) |
| UnitConverter | ✅ | Converts metric units to Imperial units and vice versa | Not in Vencord: An entry in the message menu. From Equicord; checked live on Windows (2.0.102170) |
| UnlockedAvatarZoom | ❌ | Allows you to zoom in further in the image crop tool when changing your avatar | Triage: avatar crop tool UI |
| UnsuppressEmbeds | ✅ | Allows you to unsuppress embeds in messages | Ported. Checked live on Linux (2.0.102204) |
| UpsideDownText | ✅ | Flips your messages upside down before they are sent | Not in Vencord: a third-party plugin (see THIRD_PARTY_NOTICES.md). Checked live on Windows (2.0.102170) |
| UserMessagesPronouns | ✅ | Adds pronouns to chat user messages | Pronouns after the header time, once Discord has fetched the profile (seen live on Windows, 2.0.102170) |
| UserSettingsAPI | 🚫 | Patches Discord's UserSettings to expose their group and name. | Discord's web settings proto |
| UserVoiceShow | ✅ | Shows an indicator when a user is in a Voice Channel | Ported |
| USRBG | ❌ | Displays user banners from USRBG, allowing anyone to get a banner without Nitro | Triage: external banner URLs; Phoenix loads CDN hashes only |
| ValidReply | ✅ | Choose Load Replied Message in the message menu to fetch a missing reply preview. | The message comes in a notification; on Linux (2.0.102204), seen live, the line above the reply still says it could not be loaded |
| ValidUser | ✅ | Choose Fix Unknown Mentions in the message menu to look up missing names. | Asks for the profile, as Phoenix does itself: Discord refuses it the plain user look-up (403). Says so when Discord doesn't tell who somebody is. Checked live on Linux (2.0.102204) |
| VcNarrator | ✅ | Announces when users join, leave, or move voice channels via narrator | Windows narrator voices (SAPI), speech-dispatcher on Linux (one SSIP connection, spd-say if its socket is missing); own mute/deafen from what Phoenix sends; no macOS yet; own mute and unmute checked live on Linux (2.0.102204), others joining or leaving not yet |
| VencordToolbox | 🚫 | Adds a button to the titlebar that houses Vencord quick actions | Vencord's own titlebar menu |
| VesktopPatches | 🚫 | Contains patches for Vesktop | Vesktop only |
| ViewIcons | ⚠️ | Open avatars, decorations, banners and icons from user, server and group DM menus. | Menu items open icons, also in a profile's "..." menu, with the profile's banner and server banner; View Avatar and a server's View Icon and View Banner checked live on Windows (2.0.102170), View Icon's menu entry on Linux (2.0.102204), the others not. On Linux, where Cinder can't draw pictures yet, they open in the browser. Phoenix opens the avatar itself in the full profile (its own image viewer, checked live on 2.0.101989); banner click and popout avatar click not ported (Triage 2026-12-19: both are built inline in the profile renders, with no click target to hook) |
| ViewRaw | ✅ | Copy and view the raw content/data of any message, channel or guild | Vencord's modal from the server, channel, thread, group DM, user, role and message menus and a profile's "..." menu, and Vencord's button over a message (Windows; elsewhere the message menu always has View Raw and Copy Raw) |
| VoiceChatDoubleClick | ⚠️ | Join voice chats via double click instead of single click | A second click joins a voice or stage channel, invites still join by themselves; Windows only, not on Linux yet. Passed in the Windows sandbox, Narrator not tested |
| VoiceDownload | ✅ | Open a voice message's audio file in your browser from the message menu. | Ported. Checked live on Linux (2.0.102204) |
| VoiceMessages | ✅ | Send an Ogg Opus file as a voice message with /voicemessage. | /voicemessage sends an Ogg file. Phoenix records voice messages itself ("Record Voice Message" in the + menu), so Cinder adds no recorder; the waveform estimate for speech-mode audio is kept on purpose |
| VolumeBooster | ⚠️ | Raise user and stream volume above the default maximum. | Above 200% for the session. Across restarts as Vencord: synced as 200, kept here and put back when it comes back unchanged (not checked live; docs/triage/volume-booster.md) |
| WebContextMenus | 🚫 | Re-adds context menus missing in the web version of Discord: Links & Images (Copy/Open Link/Image), Text Area (Copy, Cut, Paste, SpellCheck) | Web only |
| WebKeybinds | 🚫 | Re-adds keybinds missing in the web version of Discord. Only works fully on Vesktop/Legcord, not inside your browser | Web only |
| WebPWA | 🚫 | Makes Discord installable as an App (PWA). Enables notification badges, global key-binds and Discord's custom title bar. | Browser only |
| WebRichPresence (arRPC) | 🚫 | Client plugin for arRPC to enable RPC on Discord Web (experimental) | Web only |
| WebScreenShare | 🚫 | Adds a screenshare options menu. Allows for changing resolution, framerate, encoding hints, and system audio settings. | Browser only |
| WebScreenShareFixes | 🚫 | Removes 2500kbps bitrate cap on chromium and vesktop clients, enables stereo stream audio with a higher bitrate, raises the start bitrate of streams, uses hardware H264 encoding, fixes CPU usage growing endlessly while screensharing and prevents local audio playback during thumbnail generation. | Web only |
| WhoReacted | ⚠️ | Choose Who Reacted from the message menu to see names and avatars grouped by reaction. | Friends appear first. Cinder initially requests up to 100 people per reaction. Later reaction events can add more. Clicking a row opens the person's profile if Clickable Avatars is on. Window checked live. |
| XSOverlay | ✅ | Forwards discord notifications to XSOverlay, for easy viewing in VR | WebSocket or UDP from native code; Discord's should-notify rebuilt from the stores (mutes, levels, mentions); not checked live yet |
| YoutubeAdblock | 🚫 | Blocks ads in YouTube embeds | Merged into BetterYouTubeEmbeds; Electron webview |

## Platforms

| Platform | Status | Notes |
|---|:-:|---|
| Windows (x64) | ✅ | Main platform: plugin statuses above are for Windows unless the note says otherwise |
| macOS (arm64) | ⚠️ | Installer, gateway, REST, settings pages, chat bar buttons, decorations, message menu, toasts and notices work. Stubbed for now (`runtime/platform/mac/unported_mac.cpp`): themes, modals, reading or writing the message box draft, MessageClickActions' click position, menus opened by plugins, images inside text |
| Linux (x86-64) | ⚠️ | Early. Works: the runtime, JS plugins, incoming gateway events (from the first one on) and rewrites, REST and outgoing gateway hooks (RestAPI, HTTP and gateway-send rewrites, #43), the open channel from the chat pane, plugin chat-bar buttons (#43), the Cinder settings pages, themes, text icons (#45), pictures in plugins' windows and cards (checked against a pretend Discord), plugin items in the right-click menus (#192; all eight clicked on 2.0.101989), toasts (#248), hover on plugin buttons (#262), double-clicks on a message (edit, reply) and elements under a message (#271), Backspace+click to delete (#405), copying and web links through Phoenix's own functions, notifications and file dialogs through the desktop's (not checked live yet). Not yet: plugin keybinds, message decorations and other rendering hooks, composer hooks (slash commands) |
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
| Windows update watcher | ✅ | Runs while Discord is open (`--watch`), patches each Discord update as it installs |
| macOS installer | ✅ | `CinderInstaller.dmg` (not notarized); "Open Cinder when Discord opens" takes over Dock, links and login item ([docs/mac-install.md](docs/mac-install.md)) |
| macOS: stock and Cinder at once | ➖ | Should work (separate data folders), not tested yet |
| Linux install | ✅ | `install-linux.sh` plus the `cinder` launcher (`--status`, `--doctor`, `--links`, `--rescan`, `--update`, `--uninstall`) |
| Linux: Phoenix builds | ⚠️ | The one of Discord's own package, followed through its updates (not checked live yet); else `install.sh` downloads Discord's build when there is none, and `install-linux.sh` needs one that is already there |
| Sandbox test runs | ✅ | Windows Sandbox configs for offline test runs (`sandbox/`) |

## Settings

| Part | Status | Notes |
|---|:-:|---|
| Cinder pages in Discord's settings | ✅ | "Cinder" row in User Settings (or Ctrl+Shift+F10): Cinder, Plugins, Themes |
| Plugin settings | ✅ | Per-plugin settings modals from `definePluginSettings` |
| Backup and Restore | ✅ | Export to a file; import a Cinder or a Vencord settings backup: it shows its changes first, and keeps a copy of the settings from before |
| Settings footer | ✅ | "Cinder X.Y.Z (commit)" and "Phoenix X.Y.Z" under Discord's build line, like Vencord's row |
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
| User plugins | ✅ | Windows 1.0.1 accepts JavaScript. The [1.2.0 guide](docs/writing-plugins.md#user-plugins-in-120) covers TypeScript, JSX, TSX, folders, ZIPs and platform differences. |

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
| Updating Cinder on Windows | ✅ | Checks every 6 hours and asks before it installs; can also do it by itself or stay off. Goes back to the last version if the new one can't patch Discord |
| Updating Cinder on Linux | ✅ | By itself: downloads a new release in the background and puts it in the next time Discord starts, and renews the Discord it downloaded the same way. `cinder --updates notify` makes it ask first. Also the Updater page and `cinder --update`. An install from a git checkout pulls and reinstalls |
| Updating Cinder on macOS | ⚠️ | Run a newer installer and click Repair / Update; Cinder doesn't update itself there yet |
| Updater page | ⚠️ | **Plugins → Updater**: check, update now, restart. On Windows and Linux; not on macOS yet |
| Public release | ⚠️ | [Windows x64 1.0.1](https://github.com/cindermod/cinder/releases/tag/v1.0.1). On Linux and Mac, [build from source](docs/development.md). |

## Known issues

| Issue | Status | Notes |
|---|:-:|---|
| Toasts on Windows 2.0.101652 | 🚧 | `showToast` reaches Phoenix's toast function without an error, but nothing shows (Phoenix's own "Copy Message Link" shows none either); being looked into |
| Sending our own presence | ⌛ | Cinder only changes the presence updates Discord sends, so CustomRPC's and MusicRichPresence's changes show with the next one |

## Keeping this up to date

Every PR that changes a plugin's status updates its row here and its row, if it has one, in [docs/plugin-status.md](docs/plugin-status.md) in the same PR, and moves the "Last updated" date. Keep notes to one short line; one of more than 300 characters goes in `plugin-status.md`, by name, with a short one here. Recount the Summary when a status changes. New parts of Cinder that aren't plugins get a row in the section they belong to (or a new section).
