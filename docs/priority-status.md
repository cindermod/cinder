# Priority plugins: status

Every plugin from `priority-plugins.txt` (Inimi's enabled Vencord plugins). Status: **done** (a
Cinder plugin), **core** (what Vencord's API plugin provides is part of Cinder), **stock** (Discord
does it itself now), **n/a** (React/Electron/CSS only), **todo X** (tier X of
`vencord-triage.md`, with what it needs), **unknown** (source not found).

Counts: core 10, done 53, partial 19, n/a 13, stock 4, todo 6

| Plugin | Status | Notes |
|---|---|---|
| AccountPanelServerProfile | partial | As in Vencord: right-click your account panel (bottom left) for "View Server Profile" (cinder/ui `addElementContextMenu("account-panel")`, checked live), which opens Phoenix's own profile of you in the server you are in through the user menu's Profile request (`phoenixAction`). Also in the account popout's "..." menu. Outside a server no menu opens (Vencord shows the item disabled). No "Prioritize Server Profile" (would mean replacing the panel's left click). |
| AddAttachments | done | message menu item (no hover bar or paste in Phoenix); Windows file picker, @api/Upload |
| AlwaysExpandRoles | done | native: profile role lists start expanded with a working collapse button, as Vencord's |
| BadgeAPI | partial | `@api/Badges`: badges are added to the `GET /users/:id/profile` response, which Phoenix draws (icons from `cdn.discordapp.com/badge-icons/<icon>.png`; a relative icon like `../emojis/<id>` loads any image on Discord's CDN). Checked live: start/end order, a badge icon hash and an emoji image, `getBadges`. The badges are also listed in \"Your badges\" (`GET /users/@me/badges`, opened by clicking a badge on your own profile) with name and rarity, checked live. The badge editor on your profile ("Customize your badges") lists them too; Cinder strips its ids from what that saves (`/users/@me/badges/settings`: `display_order`, `hidden_badges`), untested because the editor does not react to synthetic clicks. Click on other users' profiles untested. Tooltips did not show on hover for Discord's own badges either (synthetic mouse input), so they are unchecked. Not possible: images on other hosts (so no Vencord donor badges, which are hosted on badges.vencord.dev; the contributor badge's icon is on the CDN), `component` badges, `onClick` |
| BetterFormatting | partial | in Inimi's Vencord settings, so most likely a userplugin (only `enabled` is saved; its source was not found). Ported instead from BetterDiscord's BetterFormattingRedux (Zerebos, MIT), in `runtime/plugins/betterFormatting`: all ten wrapper formats, chaining and options, applied on send (same output as the original on a test set; checked live). The formatting toolbar above the chat box is not ported (Phoenix's composer is native) |
| BetterRoleContext | partial | "Copy Role Color" (checked live) and "View Role Icon" (untested here: no role with an icon) in the role menu (right-click a role in a profile; navId "dev-context" with `{ id }`). Not ported: "Edit Role" (Cinder cannot open server settings at a role), "View Role Members" (a popout) and role-header menus in the member list (Phoenix has none). Needs Developer Mode on (no role menu without it; Vencord turns it on, Cinder cannot yet) The member-list role-header menu (openContextMenu) has no trigger: Phoenix draws no role headers. |
| BetterSessions | done | `runtime/plugins/betterSessions` |
| BetterSubstitutions | n/a | not in Vencord, Equicord (current or history) or BetterDiscord; skipped (Inimi) |
| BetterUploadButton | done | `runtime/plugins/betterUploadButton` (native: a click passes Phoenix's own double-click-to-upload, a right press on the "+" opens the menu) |
| BiggerStreamPreview | done | `runtime/plugins/biggerStreamPreview`: "View Stream Preview" in the user menu of someone who is live; the preview (`GET /streams/<key>/preview`) opens in the browser (plugins cannot open Phoenix's image viewer). Checked live with Develini's own Go Live in the forge. Phoenix has no stream context menu. New stores: `ApplicationStreamingStore` (from voice states) and `ApplicationStreamPreviewStore` |
| CallTimer | partial | native: "Voice Connected 00:42" in the voice panel, both of Vencord's formats, ticks every second; the voice member hover-card timer is not ported |
| CharacterCounter | done | native: Phoenix's composer counter shown whenever the draft is not empty, as "count/max"; colours stay Phoenix's (Vencord's colorEffects setting not ported) |
| ChatInputButtonAPI | done | `@api/ChatButtons` (`addChatBarButton`, `chatBarButton` in definePlugin, `ChatBarButton`): buttons left of Phoenix's gift button, as Vencord unshifts them. Phoenix builds the chat bar from six builders registered per kind (gift, GIF, sticker, emoji, apps, send; `ui/ui_inject.cpp`); the slot goes before the first one that draws. Main message box only (not the edit box), none where you can't send. Checked live: click, redraw after a click, placement, tooltip on hover (above the button). Icons are one colour |
| ClearURLs | done | `runtime/plugins/clearURLs` |
| CommandsAPI | core | `@api/Commands`: `/name ...` sent from the message box runs the command (`ui/composer.cpp` hooks Phoenix's submit, and skips its command picker for Cinder commands unless the picker shows a match); not listed in Phoenix's picker |
| ConcatenatedComponentExtractor | n/a | webpack internals |
| ContextMenuAPI | core | `contextMenus` + `@api/ContextMenu`; `ContextMenuApi.openContextMenu` opens a plugin's menu as a Phoenix menu at the click (Phoenix's context menu opener in its hook table, the one the role menu uses; checked live with SpotifyControls) |
| CopyEmojiMarkdown | done | "Copy Emoji Markdown" in the emoji picker's menu (custom emoji), with the Copy icon; checked live (the pasted text renders as the emoji). Needed the builder-chain menu support in `ui/nav_menus.cpp` (navId "expression-picker") |
| CopyFileContents | done | `runtime/plugins/copyFileContents` |
| CrashHandler | n/a | React crash recovery |
| DontRoundMyTimestamps | done | native: replaces Phoenix's relative-time bucket (its port of moment) with the same logic using floor; labels may refresh up to half a unit late |
| DynamicImageModalAPI | n/a | React modals |
| Experiments | done | staff bit on your own user flags (READY/USER_UPDATE) unlocks Phoenix's DevTools sidebar (Experiments, Stores, Triggers, Playgrounds); Ctrl+Shift+I |
| ExpressionCloner | partial | Ported as Vencord's current `ExpressionManager` (`runtime/plugins/expressionManager`; settings move over with `migratePluginSettings`, checked live). In the emoji picker's menu: "Clone Emoji to <open server>" (when you may create emojis there; uploads at once, as Phoenix has no upload dialog Cinder can open) and "Delete Emoji" (a second click confirms). Checked live in forge: clone (a static emoji), then delete; cloning an animated emoji (uploaded as GIF) is untested. Not ported: Edit (Discord's emoji studio), stickers, Remove From Recents, clone from the message/image menus |
| FakeNitro | done | `runtime/plugins/fakeNitro` |
| FavoriteEmojiFirst | done | native: favourites first in the `:` autocomplete, kept in sync with the account's favourites (frecency settings via Phoenix's REST client and gateway updates). Vencord's maxCount lift is not ported (Phoenix's list looks capped at 50, not Discord's 10) |
| FixCodeblockGap | stock | Phoenix leaves no gap between a code block and the text below it (checked live) |
| FixDiscordCss | n/a | CSS only |
| FixSpotifyEmbeds | n/a | Electron webview audio |
| FixYoutubeEmbeds | n/a | Electron webview (merged into BetterYoutubeEmbeds) |
| ForceOwnerCrown | done | native: member list rows take the crown from GuildStore's owner (MemberRowProps +0x29e), as Vencord's. Checked: a hoisted Administrator role makes Phoenix hide the crown; the plugin brings it back |
| FriendInvites | done | `runtime/plugins/friendInvites` |
| FriendsSince | stock | now a stock Discord feature (removed from Vencord 2026-06-24) |
| FullSearchContext | partial | `runtime/plugins/fullSearchContext` + `ui/nav_menus.cpp` (`menu_search_result_build`): a search result's menu keeps Phoenix's items (Copy Author ID, which Vencord adds, is already there) and gets every plugin item of the message menu; search responses are cached so the items get the whole message. Checked live: Search Text on a result searched its text. Missing: Phoenix's stock message-menu items (Reply, Copy Text, reactions, ...), not attempted yet |
| FullUserInChatbox | stock | now a stock Discord feature (removed from Vencord 2026-11-10) |
| GameActivityToggle | done | `runtime/plugins/gameActivityToggle` |
| ImplicitRelationships | todo D | needs UI_INJECT |
| MemberCount | done | `runtime/plugins/memberCount` |
| MemberListDecoratorsAPI | partial | text and `<svg>` icons after the name in server member list rows (`ui/member_row.cpp`, `@api/MemberListDecorators`, icons by `core/inline_icons.cpp`); no tooltips, text takes the name's colour. DM list (`ui/dm_row.cpp`, `props.type` "dm" with `channel`): every DM row (checked live on a styled name, a bot and Discord's system DM; group DMs untested) |
| MessageAccessoriesAPI | core | `runtime/js/@api/MessageAccessories.js` (a slot per message row, `ui/ui_inject.cpp`) |
| MessageClickActions | done | double-click edit/reply via Phoenix's own commands (row hook), Backspace+click delete via REST |
| MessageDecorationsAPI | done | @api/MessageDecorations (text after the header time) |
| MessageEventsAPI | core | `@api/MessageEvents`, `onBeforeMessageSend`; async listeners are awaited, network included, for up to 5 s (`__native.waitIO`) |
| MessageLatency | done | delay shown as text after the header time (message decorations); no icon/tooltip |
| MessageLogger | done | `runtime/plugins/messageLogger` |
| MessagePopoverAPI | core | message context menu |
| MessageUpdaterAPI | core | `FluxDispatcher.dispatch` of a MESSAGE_UPDATE |
| MutualGroupDMs | done | `runtime/plugins/mutualGroupDMs` |
| NewGuildSettings | done | `runtime/plugins/newGuildSettings` |
| NoDevtoolsWarning | n/a | JS devtools only |
| NoF1 | done | `runtime/plugins/noF1` |
| NoOnboardingDelay | todo D | untestable here (forge has no onboarding) and the delay is not located: Vencord drops the web client's 3 s delay ("3e3") on the onboarding cover; Phoenix's cover is ONBOARDING_COVER_WELCOME_SUBTITLE in fn 0x2192597 (built from 0x217967a). No 3000 ms / 3e9 ns / 3.0 / secs=3 (mov or push/pop) found in it, 0x217967a, their callers, or 465 functions called or lea-referenced three deep, so either the cover has no delay or it lives elsewhere |
| NoTrack | done | `runtime/plugins/noTrack` |
| NoUnblockToJump | todo C | untestable here (needs a blocked user's message): the "unblock to jump" dialog is built by `0xaac2d00`, opened from `0x835ce82` (6 callers); the jump-vs-dialog decision is upstream of that |
| NormalizeMessageLinks | stock | Equicord plugin: only rewrites the host of copied message links; Phoenix stable already copies discord.com links |
| NoticesAPI | core | `@api/Notices` in Phoenix's notice bar (`core/notice.cpp`): text, colour, button and close, queued like Vencord's |
| OpenInApp | done | `runtime/plugins/openInApp` |
| PauseInvitesForever | done | `runtime/plugins/pauseInvitesForever` |
| PermissionsViewer | done | `runtime/plugins/permissionsViewer`: Vencord's permissions modal from the user, channel and server menus; role icons and member avatars in the list; right-click a row for Vencord's role menu (Copy Role Color, View Role Icon, Copy Role ID; checked live) or user menu (Copy User ID); no "View As Role", no profile role-list button (popout) or permission descriptions yet |
| PictureInPicture | todo D | needs UI_INJECT |
| PinDMs | done | `runtime/plugins/pinDms` (Vencord's pins, categories and menu items; Phoenix's DM list ordered natively, pins on top by last message or custom order; categories have no headers yet; "Add Category" opens Vencord's category modal, swatches and a hex field for the colour); no category header menu (Vencord opens it with openContextMenu from the headers it draws; Phoenix's DM list has no headers to right-click) |
| PlatformIndicators | partial | Vencord's icons, coloured by status (Cinder draws `<svg>` in text): after the header time in messages, after the name in the server member list and in DM rows; tooltips and profile badges not on Phoenix yet |
| PreviewMessage | partial | `runtime/plugins/previewMessage`: Vencord's chat bar button (shown while the message box has text, reads it through `DraftStore`) shows the message as you, only to you (checked live); also /preview <message>. Missing: attachments are not previewed (Phoenix's pending uploads are not readable) |
| ReactErrorDecoder | n/a | React only |
| ReadAllNotificationsButton | done | `runtime/plugins/readAllNotificationsButton` |
| RelationshipNotifier | done | `runtime/plugins/relationshipNotifier` |
| ReplyTimestamp | done | native: "Name [6:39 PM]" on reply previews (calendar format on other days, Phoenix's 12/24 h clock); the time sits inside the name, so it takes the name's colour |
| ReverseImageSearch | done | `runtime/plugins/reverseImageSearch` |
| RoleColorEverywhere | partial | voice user list and user mentions (chat and message box, checked live in forge: `@Develini` takes the member's role colour; the pill background stays Phoenix's); member list role headers (a hoisted role's name, checked live: "cinder pink" header in its pink); Phoenix colours authors/member list names itself; reactors, polls, message text not yet |
| SendTimestamps | done | `runtime/plugins/sendTimestamps`: the `HH:MM` text shortcut, and the chat bar button with the timestamp picker modal (Copy, Insert, the 9 formats). Differs: the date is a text field ("YYYY-MM-DD HH:MM"; Phoenix has no date picker) with step buttons beside it, and the previews are en-US text, not Discord's parser |
| ServerInfo | done | `runtime/plugins/serverInfo`: Vencord's modal with its four tabs; the server icon (acronym when there is none) and member avatars, user tabs list members Cinder has seen |
| ServerListAPI | core | `@api/ServerList`: UI slots (`js/cinder/ui.js`, `ui/ui_inject.cpp`), below the Home button |
| ServerListIndicators | done | `runtime/plugins/serverListIndicators` (Vencord's, unchanged) |
| Settings | core | Cinder's settings pages |
| ShikiCodeblocks | partial | `runtime/plugins/shikiCodeblocks`: Phoenix highlights code blocks itself (Discord's highlight.js classes); the chosen theme (Vencord's list and URLs, or customTheme) is fetched, its TextMate scopes resolved to those classes, and the runs recoloured at paint time (checked live in forge with Dark+ and Monokai, switching live; un-highlighted blocks take the theme's foreground, no other UI text uses that colour). Tokens stay Discord's, not Shiki's grammars; the background stays Phoenix's, so light themes are left out; language icons and bgOpacity not ported |
| ShowAllMessageButtons | done | native: the hover bar always gets the Shift extras: Copy ID, Copy Link, Mark Unread, Bookmark and Reply, plus Pin and Create Thread when the selected channel's permissions allow them (Pin: DMs, `PIN_MESSAGES` or `MANAGE_MESSAGES`; Thread: text or announcement channels with `CREATE_PUBLIC_THREADS`), decided in JS (`C.messageExtraKinds`) since Phoenix's own Shift check is not mapped. Checked live in the forge: all seven buttons |
| ShowConnections | done | `runtime/plugins/showConnections` |
| ShowHiddenChannels | done | `runtime/plugins/showHiddenChannels` |
| ShowHiddenThings | partial | `runtime/plugins/showHiddenThings`: showTimeouts. Phoenix draws Discord's timeout icon before the name only when you can moderate the author; for other timed-out authors (yourself included) Cinder adds a red clock after the message time, so every timeout shows. Both cases checked live in forge with local fixtures. Invites-paused tooltip and mod view not yet |
| ShowTimeoutDuration | done | `runtime/plugins/showTimeoutDuration` |
| SilentMessageToggle | done | `runtime/plugins/silentMessageToggle`: Vencord's chat bar button (bell, crossed out while off; checked live in forge), flag `SUPPRESS_NOTIFICATIONS` on send. The slash is not red (icons are one colour) |
| SilentTyping | done | `runtime/plugins/silentTyping`: the typing request (`POST /channels/:id/typing`) is blocked; Vencord's chat bar button (`showIcon`, checked live: toggles `isEnabled`) and `/silenttype`. Not here: the message box context menu entry (Phoenix's message box has none Cinder can extend) |
| SpotifyControls | partial | `runtime/plugins/spotifyControls` (Vencord's player above the account panel: song/artist/album links, seek bar, shuffle/prev/play/next/repeat via Spotify's Web API with your Spotify connection's token; drawn on a zIndex layer over the channel list; checked with real playback: state, progress, pause/resume, next/previous, shuffle and repeat (seek only on a fake track); album cover (click: image viewer; both checked with real playback); "Show controls on hover" (onMouseEnter/Leave; checked); right-click menus on song/artist/album (Copy Name, Copy Link, Open in Spotify) and the cover (Open Album, View Album Cover), checked live; no volume slider in the cover menu) |
| SpotifyCrack | partial | `runtime/plugins/spotifyCrack`: noSpotifyAutoPause answers Phoenix's auto-pause task (`0xf8c0c20`, the async poll behind PUT `/me/player/pause`, "spotify: auto pause") as done on its first poll, so nothing is sent (hook checked live; the trigger itself, about 30 s of transmitting in voice while Spotify plays, untested: the sandbox would send the host's real microphone). Not ported: the premium spoof for listen-along (Phoenix's product check not found) and keepSpotifyActivityOnIdle |
| SpotifyShareCommands | done | /track /album /artist checked live with real playback (Develini, Spotify connected). The track comes from your Spotify activity; when it has no album/artist ids (a connection-published activity), `SpotifyStore` looks the track up on Spotify's Web API once (`cinder/stores.js`). `/artist` needs a space after it while Phoenix's picker lists `/gif` for it |
| StartupTimings | n/a | Electron/React timings |
| Summaries | n/a | was a Vencord plugin (4f2c2b8e), removed in 452241cf: "Discord killed this feature". Phoenix still has the SUMMARIES_* strings, but no summaries arrive |
| SuperReactionTweaks | todo D | untestable here (needs Nitro super reactions). Only a coarse hook found: add-reaction route `0xa46edbc`, arg 6 = type (1 = burst); the picker toggle's initial value was not located |
| SupportHelper | core | n/a (Vencord support server tooling) |
| Translate | done | `runtime/plugins/translate` (the translation is Vencord's accessory under the message, with Dismiss); the chat bar button opens Vencord's Translate modal (the four language selects with search, the Auto Translate switch; checked live), a right-click toggles Auto Translate with Vencord's first-time notice (checked live), and the settings page has Vencord's "Customize translation languages" button (checked live). Auto Translate checked live earlier: "good morning" was sent as "Guten Morgen". Not on Cinder: Shift+click, the "Auto Translate Enabled" tooltip |
| TypingIndicator | partial | Discord's three typing dots after the channel name in the server channel list (text and voice rows), as an inline icon. TypingStore now hears TYPING_START and the typer's MESSAGE_CREATE through gateway interceptors, before Phoenix (Flux events arrive after Phoenix has handled them), and typing ends after 9 s. Voice rows: checked live with faked typing on a non-selected row, dots within ~60 ms and gone ~9 s later. Text rows: Phoenix builds them when the server's list opens and keeps them (a TYPING_START or hover does not rebuild them; measured: 0 rebuilds in 3 cycles), so text rows mostly miss typing. Needs a notify on the channel list view (the row renderer is reached through a boxed `dyn Fn` from `0x8766175`), or gpui's `Window.refreshing` (a frame with it set re-renders cached views): Cinder's redraw (message 0x405) forces a frame but leaves cached views as they are. Tried: sampling the Window's bytes in and between frames around resizes pointed at +0x2b28, but that is the inline buffer of a SmallVec (length at +0x2c28, 32 inline); setting it crashed Phoenix, so `refreshing` is still unlocated. No animation, avatars or tooltip; `indicatorMode` has no effect |
| TypingTweaks | partial | `runtime/plugins/typingTweaks`: role colours on the names in Phoenix's "X is typing..." bar (each name is its own text run, recoloured at paint time; checked live in forge with a faked TYPING_START). alternativeFormatting: with more than three people typing, Phoenix's "**Several people** are typing..." becomes Vencord's "A, B, and N others are typing..." (SmolStr filter on Phoenix's text; checked live with four faked typers). The names in that text are plain (no role colours). showAvatars: each typer's avatar before their name in the bar, drawn as an inline image inside Phoenix's own text (the name's SmolStr gets an image marker while the typing view builds; checked live in forge). Names inside the "A, B, and N others" text have no avatars. |
| Unindent | done | `runtime/plugins/unindent` |
| UnsuppressEmbeds | done | `runtime/plugins/unsuppressEmbeds` |
| UserSettingsAPI | n/a | Discord's web settings proto |
| UserVoiceShow | done | `runtime/plugins/userVoiceShow` |
| ValidReply | done | `runtime/plugins/validReply` |
| ValidUser | done | `runtime/plugins/validUser` |
| ViewRaw | done | `runtime/plugins/viewRaw`: Vencord's modal from the server, channel, thread, group DM, user, role and message menus; no message popover yet, so the message menu always has View Raw and Copy Raw |
| VoiceDownload | done | `runtime/plugins/voiceDownload` |
| VoiceMessages | partial | /voicemessage sends a chosen Ogg Opus file as a voice message (estimated waveform); recording is stock on Phoenix ("Record Voice Message" in the + menu) |
| VolumeBooster | partial | `runtime/plugins/volumeBooster`: the User/Stream Volume slider in the user menu goes to 200 x multiplier (slider constructor hooked for that one call, the volume-to-position curve's 200 cap lifted), like Vencord's desktop maxValue patch; a volume above 200% is set and shown for the session (checked with a local fake voice state), but comes back as 200% after a restart: the saved value is capped somewhere not yet found (lifting the MediaEngineStore localVolumes loader's clamp at 0x7ff3710 did not change it). The voice engine's handling of it (no clamp in Phoenix's setter, 0x530112e) is unheard: the sandbox has no audio |
| WhoReacted | done | `runtime/plugins/whoReacted` |
| YoutubeAdblock | n/a | Electron webview (merged into BetterYoutubeEmbeds) |
| petpet | done | /petpet url: or user:; the GIF is sent right away; no image attachment option |
